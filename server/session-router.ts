import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { appSettings, commercialTeam } from "@db/schema";
import { getDb } from "./queries/connection";
import { adminQuery, createRouter } from "./middleware";
import { bumpGlobalSessionEpoch, bumpSessionVersion, getGlobalSessionEpoch, getSessionVersion } from "./session-store";
import { previousSecretStatus } from "./lib/jwt-secrets";
import { emit } from "./outbox";

async function setAppSetting(key: string, value: string) {
  await getDb().insert(appSettings).values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
}

async function readAppSetting(key: string): Promise<string | null> {
  const [row] = await getDb().select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).limit(1);
  return row?.value ?? null;
}

const sessionRole = z.enum(["customer", "driver", "merchant", "admin", "commercial"]);

export const sessionRouter = createRouter({
  // Estado de la tienda de revocación y de la ventana de rotación de APP_SECRET (sin exponer secretos).
  status: adminQuery.query(async () => {
    const [globalEpoch, appSecretRotatedAt, sessionsRevokedAt] = await Promise.all([
      getGlobalSessionEpoch(),
      readAppSetting("app_secret_rotated_at"),
      readAppSetting("sessions_revoked_at"),
    ]);
    return {
      globalEpoch,
      previousSecret: previousSecretStatus(),
      appSecretRotatedAt,
      sessionsRevokedAt,
    };
  }),

  version: adminQuery
    .input(z.object({ role: sessionRole, subjectId: z.number().int().positive() }))
    .query(async ({ input }) => ({
      role: input.role,
      subjectId: input.subjectId,
      version: await getSessionVersion(input.role, input.subjectId),
    })),

  // Revoca todas las sesiones de un usuario/rol incrementando su versión.
  revoke: adminQuery
    .input(z.object({ role: sessionRole, subjectId: z.number().int().positive() }))
    .mutation(async ({ input }) => {
      const version = await bumpSessionVersion(input.role, input.subjectId);
      await setAppSetting("sessions_revoked_at", new Date().toISOString());
      emit("admin:dashboard", { type: "dashboard_update" });
      return { success: true, role: input.role, subjectId: input.subjectId, version };
    }),

  // Cierra todas las sesiones de la plataforma (época global + equipo comercial).
  revokeAll: adminQuery.mutation(async () => {
    const globalEpoch = await getDb().transaction(async (tx) => {
      const epoch = await bumpGlobalSessionEpoch(tx);
      await tx.update(commercialTeam).set({ sessionVersion: sql`${commercialTeam.sessionVersion} + 1` });
      return epoch;
    });
    await setAppSetting("sessions_revoked_at", new Date().toISOString());
    emit("admin:dashboard", { type: "dashboard_update" });
    return { success: true, globalEpoch };
  }),

  // Paso 1 de la rotación controlada: invalida todas las sesiones y guía el cambio de secreto con ventana de gracia.
  prepareAppSecretRotation: adminQuery.mutation(async ({ ctx }) => {
    const globalEpoch = await getDb().transaction(async (tx) => {
      const epoch = await bumpGlobalSessionEpoch(tx);
      await tx.update(commercialTeam).set({ sessionVersion: sql`${commercialTeam.sessionVersion} + 1` });
      return epoch;
    });
    const rotatedAt = new Date().toISOString();
    const graceUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    await setAppSetting("app_secret_rotated_at", rotatedAt);
    await setAppSetting("sessions_revoked_at", rotatedAt);
    emit("admin:dashboard", { type: "dashboard_update" });
    return {
      success: true,
      globalEpoch,
      rotatedAt,
      rotatedBy: ctx.admin.id,
      graceUntil,
      instructions: [
        "1. Genera un secreto nuevo (node scripts/generate-app-secret.mjs) y guárdalo en el gestor de secretos.",
        `2. Configura en el entorno APP_SECRET=<nuevo>, APP_SECRET_PREVIOUS=<anterior> y APP_SECRET_PREVIOUS_EXPIRES_AT=${graceUntil} (ventana máxima recomendada de 15 minutos).`,
        "3. Despliega: las sesiones ya quedaron cerradas por época global y los tokens nuevos se firman solo con el secreto nuevo.",
        "4. Pasada la ventana, elimina APP_SECRET_PREVIOUS y APP_SECRET_PREVIOUS_EXPIRES_AT del entorno y vuelve a desplegar.",
      ],
    };
  }),
});
