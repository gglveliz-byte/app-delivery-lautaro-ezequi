import { and, eq, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { appSettings, categories, commercialTeam, commerces, customers, drivers, products, users } from "./schema";
import { getDb } from "../server/queries/connection";

const password = "Simulador-YaLlega-2026!";
const adminEmail = "admin@ya-llega.example.test";
const merchantEmail = "comercio@ya-llega.example.test";
const salesEmail = "ventas@ya-llega.example.test";
const driverPhone = "0005550101";
const customerPhone = "+593900050102";
const shopName = "Almacén Simulado";
const categoryName = "Comidas";
const address = "Dirección ficticia de simulación";

async function seed() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (process.env.YA_SIMULATOR !== "1" || !["postgres:", "postgresql:"].includes(url.protocol) ||
      url.hostname !== "127.0.0.1" || url.username !== "ya_test" ||
      !/^\/ya_sim_[a-z0-9_]+$/.test(url.pathname) || !url.port || url.search || url.hash) {
    throw new Error("Se rechazó una conexión que no pertenece al simulador.");
  }
  const db = getDb();
  const check = await db.execute<{ marker: string | null }>(
    sql`select to_regclass('public.yallega_simulator_marker')::text as marker`,
  );
  if (!check.rows[0]?.marker) throw new Error("Falta la marca de base de simulación.");
  const hash = await bcrypt.hash(password, 10);

  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(8675309)`);
    await tx.insert(users).values([{
      unionId: "simulator-admin", name: "Admin Simulado", email: adminEmail,
      role: "admin", passwordHash: hash,
    }, {
      unionId: "simulator-merchant", name: "Comerciante Simulado", email: merchantEmail,
      role: "merchant", passwordHash: hash,
    }]).onConflictDoNothing({ target: users.unionId });
    await tx.insert(commercialTeam).values({
      name: "Ventas Simuladas", email: salesEmail, passwordHash: hash, active: true,
    }).onConflictDoNothing({ target: commercialTeam.email });
    await tx.insert(customers).values({
      firstName: "Cliente", lastName: "Simulado", phone: customerPhone, address,
    }).onConflictDoNothing({ target: customers.phone });
    const [courier] = await tx.select({ id: drivers.id }).from(drivers).where(eq(drivers.phone, driverPhone)).limit(1);
    if (!courier) await tx.insert(drivers).values({
      name: "Repartidor Simulado", phone: driverPhone, passwordHash: hash,
      vehicle: "Bicicleta simulada", status: "online",
    });
    const [merchant] = await tx.select({ id: users.id }).from(users).where(eq(users.unionId, "simulator-merchant")).limit(1);
    let [category] = await tx.select({ id: categories.id }).from(categories).where(eq(categories.name, categoryName)).limit(1);
    if (!category) [category] = await tx.insert(categories).values({
      name: categoryName, icon: "UtensilsCrossed", color: "#2E7D32", sortOrder: 1,
    }).returning({ id: categories.id });
    let [shop] = await tx.select({ id: commerces.id }).from(commerces).where(eq(commerces.merchantUserId, merchant.id)).limit(1);
    if (!shop) [shop] = await tx.insert(commerces).values({
      name: shopName, description: "Comercio ficticio del simulador",
      categoryId: category.id, address, phone: "0005550103", email: merchantEmail,
      status: "active", isOpen: "open", commissionRate: "10.00",
      lat: "-34.60370000", lng: "-58.38160000", merchantUserId: merchant.id, deliveryTime: "20-30 min",
    }).returning({ id: commerces.id });
    for (const item of [{ name: "Sándwich de prueba", price: "100.00" }, { name: "Jugo de prueba", price: "50.00" }]) {
      const [existing] = await tx.select({ id: products.id }).from(products)
        .where(and(eq(products.commerceId, shop.id), eq(products.name, item.name))).limit(1);
      if (!existing) await tx.insert(products).values({
        ...item, commerceId: shop.id, category: "Menú de pruebas", isAvailable: "yes", isFeatured: "yes",
      });
    }
    await tx.insert(appSettings).values([{ key: "app_name", value: "Ya Llega · Simulador" },
      { key: "delivery_fee", value: "20.00" }]).onConflictDoNothing({ target: appSettings.key });
  });
  console.log(`Datos ficticios listos: ${shopName}.
Admin: ${adminEmail}
Comercio: ${merchantEmail}
Comercial: ${salesEmail}
Repartidor: ${driverPhone}
Contraseña de los cuatro perfiles: ${password}
Cliente: ${customerPhone} (ingreso por teléfono)`);
}

seed().then(() => process.exit(0), (error) => {
  console.error(error instanceof Error ? error.message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[URL]") : "No se generaron los datos ficticios.");
  process.exit(1);
});
