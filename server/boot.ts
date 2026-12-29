import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import type { HttpBindings } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import { createContext, createRequestContext } from "./context";
import { env } from "./lib/env";
import { subscribe } from "./events";
import { and, eq, sql } from "drizzle-orm";
import { commerces, orders } from "@db/schema";
import { getDb } from "./queries/connection";

async function seedAdmin() {
  try {
    const { seedAdminUser } = await import("./login-router");
    await seedAdminUser();
  } catch (e) {
    console.warn("[boot] seedAdmin failed:", e);
  }
}

const app = new Hono<{ Bindings: HttpBindings }>();

seedAdmin();

app.use("*", async (c, next) => {
  await next();
  c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // La app carga la tipografía Outfit desde Google Fonts (index.html); el CSP debe permitir su CSS y sus archivos de fuente.
  c.header("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https: https://tile.openstreetmap.org; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://nominatim.openstreetmap.org https://tile.openstreetmap.org https://images.unsplash.com https://picsum.photos; font-src 'self' data: https://fonts.gstatic.com; worker-src 'self' blob:;");
  c.header("X-Frame-Options", "DENY");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "strict-origin-when-cross-origin");
});

app.use(bodyLimit({ maxSize: 50 * 1024 * 1024 }));

function setupSSE(c: any, channel: string, stream: any) {
  c.header("Cache-Control", "no-cache, no-transform");
  c.header("Connection", "keep-alive");
  c.header("X-Accel-Buffering", "no");

  let closed = false;
  const unsubscribe = subscribe(channel, (data: any) => {
    if (closed) return;
    try {
      stream.writeSSE({ data: JSON.stringify(data), event: "update" });
    } catch (err) {
      console.warn(`[SSE] write failed on ${channel}:`, (err as Error)?.message);
    }
  });

  // Clean up when the client disconnects (or the stream is aborted by the framework)
  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      unsubscribe();
    } catch {}
  };

  if (typeof stream.onAbort === "function") {
    stream.onAbort(cleanup);
  }
  const signal = (c.req as any)?.raw?.signal as AbortSignal | undefined;
  if (signal && !signal.aborted) {
    signal.addEventListener("abort", cleanup, { once: true });
  }

  return { cleanup, isClosed: () => closed };
}

// SSE endpoints for real-time updates
app.get("/api/events/orders/:orderId", async (c) => {
  const orderId = Number(c.req.param("orderId"));
  if (!Number.isSafeInteger(orderId) || orderId < 1) return c.text("Invalid order", 400);
  const session = await createRequestContext(c.req.raw, new Headers());
  if (!session.customer && !session.driver && !session.admin) return c.text("Unauthorized", 401);
  if (!session.admin) {
    const [order] = await getDb().select({ customerId: orders.customerId, driverId: orders.driverId })
      .from(orders).where(eq(orders.id, orderId));
    if (!order || (order.customerId !== session.customer?.id && (!session.driver || order.driverId !== session.driver.id))) {
      return c.text("Unauthorized", 401);
    }
  }
  return streamSSE(c, async (stream) => {
    const { cleanup, isClosed } = setupSSE(c, `order:${orderId}`, stream);

    try {
      while (!isClosed()) {
        await stream.sleep(15000);
        if (isClosed()) break;
        try {
          stream.writeSSE({ data: JSON.stringify({ type: "ping" }), event: "update" });
        } catch {}
      }
    } finally {
      cleanup();
    }
  });
});

app.get("/api/events/commerce/:commerceId", async (c) => {
  const commerceId = Number(c.req.param("commerceId"));
  if (!Number.isSafeInteger(commerceId) || commerceId < 1) return c.text("Invalid commerce", 400);
  const session = await createRequestContext(c.req.raw, new Headers());
  if (!session.admin) {
    if (!session.merchant) return c.text("Unauthorized", 401);
    const [shop] = await getDb().select({ id: commerces.id }).from(commerces)
      .where(and(eq(commerces.id, commerceId), eq(commerces.merchantUserId, session.merchant.id)));
    if (!shop) return c.text("Unauthorized", 401);
  }
  return streamSSE(c, async (stream) => {
    const { cleanup, isClosed } = setupSSE(c, `commerce:${commerceId}`, stream);

    try {
      while (!isClosed()) {
        await stream.sleep(15000);
        if (isClosed()) break;
        try {
          stream.writeSSE({ data: JSON.stringify({ type: "ping" }), event: "update" });
        } catch {}
      }
    } finally {
      cleanup();
    }
  });
});

app.get("/api/events/driver/:driverId", async (c) => {
  const driverId = Number(c.req.param("driverId"));
  if (!Number.isSafeInteger(driverId) || driverId < 1) return c.text("Invalid driver", 400);
  const session = await createRequestContext(c.req.raw, new Headers());
  if (!session.admin && session.driver?.id !== driverId) return c.text("Unauthorized", 401);
  return streamSSE(c, async (stream) => {
    const { cleanup, isClosed } = setupSSE(c, `driver:${driverId}`, stream);

    try {
      while (!isClosed()) {
        await stream.sleep(15000);
        if (isClosed()) break;
        try {
          stream.writeSSE({ data: JSON.stringify({ type: "ping" }), event: "update" });
        } catch {}
      }
    } finally {
      cleanup();
    }
  });
});

// SSE endpoint para el panel de administración (protegido por token/refresh cookie)
app.get("/api/events/admin-dashboard", async (c) => {
  const session = await createRequestContext(c.req.raw, new Headers());
  if (!session.admin) return c.text("Unauthorized", 401);

  return streamSSE(c, async (stream) => {
    const { cleanup, isClosed } = setupSSE(c, "admin:dashboard", stream);
    try {
      while (!isClosed()) {
        await stream.sleep(30000);
        if (isClosed()) break;
        stream.writeSSE({ data: JSON.stringify({ type: "ping" }), event: "update" });
      }
    } finally {
      cleanup();
    }
  });
});

app.get("/api/events/commerces", async (c) => {
  return streamSSE(c, async (stream) => {
    const { cleanup, isClosed } = setupSSE(c, "commerces:global", stream);

    try {
      while (!isClosed()) {
        await stream.sleep(15000);
        if (isClosed()) break;
        try {
          stream.writeSSE({ data: JSON.stringify({ type: "ping" }), event: "update" });
        } catch {}
      }
    } finally {
      cleanup();
    }
  });
});

app.get("/api/events/products", async (c) => {
  return streamSSE(c, async (stream) => {
    const { cleanup, isClosed } = setupSSE(c, "products:global", stream);

    try {
      while (!isClosed()) {
        await stream.sleep(15000);
        if (isClosed()) break;
        try {
          stream.writeSSE({ data: JSON.stringify({ type: "ping" }), event: "update" });
        } catch {}
      }
    } finally {
      cleanup();
    }
  });
});

app.get("/api/health", async (c) => {
  c.header("Cache-Control", "no-store");
  try {
    // Check the actual app database and required schema without exposing rows.
    const result = await getDb().execute<{ ready: boolean }>(sql`
      SELECT to_regclass('public.commercial_team') IS NOT NULL
        AND to_regclass('public.commission_entries') IS NOT NULL
        AND to_regclass('public.account_deletion_requests') IS NOT NULL
        AND to_regclass('public.claims') IS NOT NULL
        AND to_regclass('public.device_tokens') IS NOT NULL
        AND to_regclass('public.financial_movements') IS NOT NULL
        AND to_regclass('public.order_commerce_financials') IS NOT NULL
        AND to_regclass('public.payment_receipts') IS NOT NULL
        AND to_regclass('public.order_collections') IS NOT NULL
        AND to_regclass('public.incidents') IS NOT NULL
        AND to_regclass('public.settlements') IS NOT NULL
        AND to_regclass('public.settlement_items') IS NOT NULL
        AND to_regclass('public.reconciliation_runs') IS NOT NULL
        AND to_regclass('public.system_alerts') IS NOT NULL
        AND to_regclass('public.outbox_events') IS NOT NULL
        AND to_regclass('public.auth_session_versions') IS NOT NULL
        AND to_regclass('public.order_confirmations') IS NOT NULL
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='orders' AND column_name='client_reference')
        AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='orders_client_reference_unique')
        AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname='public' AND indexname='orders_one_active_per_driver')
        AND (SELECT count(*) FROM information_schema.columns
          WHERE table_schema='public' AND table_name='orders'
            AND column_name IN ('original_total','definitive_total','driver_rate_snapshot')) = 3
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='order_items' AND column_name='rejected_at')
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='customer_otp_challenges' AND column_name='provider_otp_id')
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='commerces' AND column_name='whatsapp')
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='drivers' AND column_name='active')
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='products' AND column_name='archived_at')
        AND EXISTS (SELECT 1 FROM information_schema.columns
          WHERE table_schema='public' AND table_name='account_deletion_requests' AND column_name='executed_at')
        AND (SELECT count(*) FROM information_schema.columns
          WHERE table_schema='public' AND table_name='orders'
            AND column_name IN ('transfer_recipient','delivery_lat','delivery_lng')) = 3
        AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=to_regclass('public.orders')
          AND tgname='orders_record_commissions_on_delivery' AND tgenabled IN ('O','A')) AS ready
    `);
    if (result.rows[0]?.ready) return c.json({ ready: true });
  } catch { /* Do not expose database errors or settings to callers. */ }
  return c.json({ ready: false }, 503);
});

app.all("/api/trpc/*", async (c) => {
  console.log("[tRPC] matched:", c.req.method, c.req.path);
  try {
    return await fetchRequestHandler({
      endpoint: "/api/trpc",
      req: c.req.raw,
      router: appRouter,
      createContext,
      onError({ path, error }) {
        if (path === "login.login") console.warn("[login] response code:", error.code);
      },
    });
  } catch (err) {
    console.error("[tRPC] handler error:", err);
    throw err;
  }
});

if (process.env.YA_SIMULATOR === "1") {
  app.get("/api/simulator-status", (c) => c.json({ simulator: true }));
}

app.all("/api/*", (c) => c.json({ error: "Not Found" }, 404));

export default app;

if (env.isProduction && !process.env.VERCEL) {
  const { serve } = await import("@hono/node-server");
  const { serveStaticFiles } = await import("./lib/vite");
  serveStaticFiles(app);
  const { startScheduler } = await import("./scheduler");
  startScheduler();
  const { startRealtimeCluster } = await import("./realtime");
  void startRealtimeCluster().catch((error: unknown) =>
    console.warn("[realtime] No se pudo iniciar LISTEN/NOTIFY:", (error as Error)?.message),
  );

  const port = parseInt(process.env.PORT || "3000");
  serve({ fetch: app.fetch, port, hostname: process.env.HOST || undefined }, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}
