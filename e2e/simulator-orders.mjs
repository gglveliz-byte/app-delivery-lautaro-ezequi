import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomInt } from "node:crypto";
import { pathToFileURL } from "node:url";

const password = process.env.SIMULATOR_PASSWORD ?? "Simulador-YaLlega-2026!";
const seed = {
  shopName: process.env.SIMULATOR_SHOP ?? "Almacén Simulado",
  productName: process.env.SIMULATOR_PRODUCT ?? "Sándwich de prueba",
  merchantEmail: process.env.SIMULATOR_MERCHANT_EMAIL ?? "comercio@ya-llega.example.test",
  merchantPassword: process.env.SIMULATOR_MERCHANT_PASSWORD ?? password,
  driverPhone: process.env.SIMULATOR_DRIVER_PHONE ?? "0005550101",
  driverPassword: process.env.SIMULATOR_DRIVER_PASSWORD ?? password,
};
const route = (page, pathname) => page.waitForURL((url) => url.pathname === pathname);
const visible = (locator, timeout = 20_000) => locator.waitFor({ state: "visible", timeout });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const heading = (page, name) => page.getByRole("heading", { name, exact: true });

async function staffLogin(page, baseURL, { email, phone, password: credential, pathname }) {
  await page.goto(new URL("/login", baseURL).href);
  if (email) {
    await page.locator('input[type="email"]').fill(email);
  } else {
    await button(page, "Teléfono").click();
    await page.locator('input[type="tel"]').fill(phone);
  }
  await page.locator('input[type="password"]').fill(credential);
  await button(page, "Iniciar sesión").click();
  await route(page, pathname);
}

async function assertDecodedBasemap(page, label) {
  const selector = `[aria-label="${label}"] .leaflet-tile-loaded`;
  await page.waitForFunction((tiles) => [...document.querySelectorAll(tiles)].some(
    (image) => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0
  ), selector, { timeout: 20_000 });
}

export async function runMerchantBasemap({ browser, baseURL, evidence }) {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, locale: "es-AR" });
  try {
    const merchant = await context.newPage();
    await staffLogin(merchant, baseURL, {
      email: seed.merchantEmail, password: seed.merchantPassword, pathname: "/commerce",
    });
    const tileRoute = "https://tile.openstreetmap.org/**/*.png";
    const failTile = (request) => request.abort();
    await merchant.route(tileRoute, failTile);
    await merchant.goto("/commerce/profile");
    await button(merchant, "Ubicación").click();
    const mapRoot = merchant.locator('[aria-label="Mapa de ubicación del comercio"]');
    // Pick a point without saving it; retry must retain its exact marker.
    await mapRoot.click({ position: { x: 100, y: 100 } });
    const marker = mapRoot.locator(".leaflet-marker-icon");
    await marker.evaluate((element) => { element.dataset.retryMarker = "kept"; });
    const retry = button(merchant, "Reintentar");
    await visible(retry);
    await merchant.unroute(tileRoute, failTile);
    await retry.click();
    await assertDecodedBasemap(merchant, "Mapa de ubicación del comercio");
    await visible(mapRoot.locator('[data-retry-marker="kept"]'));
    assert.equal(await retry.isVisible(), false, "El aviso desaparece al cargar el mapa");
    await evidence?.(merchant, "mapa-real-comercio");
  } finally {
    await context.close();
  }
}

export async function runOrdersSimulator({ browser, baseURL, fixture = seed, artifactsDir, evidence, useRealTiles }) {
  const origin = new URL(baseURL);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname), "Simulador de pedidos: solo localhost");
  const details = { ...seed, ...fixture };
  const address = "Av. Simulación 100, Lautaro";
  // Reserve the local 000 prefix for synthetic numbers; no calls/messages are made.
  const customerPhone = `90${randomInt(1000000, 10000000)}`;
  const contexts = [];
  const namedPages = new Map();
  const runtimeErrors = [];
  let step = "iniciar navegador";
  async function openPage(name, geolocation) {
    const context = await browser.newContext({
      baseURL, viewport: { width: 430, height: 910 }, locale: "es-AR",
      ...(geolocation ? { geolocation, permissions: ["geolocation"] } : {}),
    });
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    page.on("pageerror", (error) => runtimeErrors.push(`${name}: ${error.message}`));
    namedPages.set(name, page);
    return page;
  }

  try {
    step = "registrar cliente nuevo";
    const position = { latitude: -38.5301, longitude: -72.4384, accuracy: 12 };
    const registration = await openPage("alta-cliente", position);
    await registration.goto("/register");
    await registration.getByPlaceholder("Tu nombre").fill("Cliente");
    await registration.getByPlaceholder("Tu apellido").fill("Simulador");
    await registration.locator('input[type="tel"]').fill(customerPhone);
    await registration.getByPlaceholder("Calle, número, colonia, ciudad").fill(address);
    await button(registration, "Enviar código").click();
    await registration.getByLabel("Código de WhatsApp").fill("123456");
    await button(registration, "Verificar y crear cuenta").click();
    await route(registration, "/home");

    step = "ingresar con cliente desde una sesión nueva";
    const customer = await openPage("cliente", position);
    await customer.goto("/customer-login");
    await customer.locator('input[type="tel"]').fill(customerPhone);
    await button(customer, "Enviar código").click();
    await customer.getByLabel("Código de WhatsApp").fill("000000");
    await button(customer, "Verificar y entrar").click();
    await customer.getByRole("alert").getByText(/incorrecto o venció/).waitFor();
    assert.equal(new URL(customer.url()).pathname, "/customer-login");
    await customer.getByLabel("Código de WhatsApp").fill("123456");
    const verification = customer.waitForRequest(req => req.method() === "POST" && req.url().includes("/api/trpc/customer.login"));
    await button(customer, "Verificar y entrar").click();
    await route(customer, "/home");
    const validProof = (await verification).postDataJSON();
    const sameCode = await customer.request.post(new URL("/api/trpc/customer.login", baseURL).href, {data: validProof});
    assert.equal(sameCode.status(), 400, "Un código no inicia otra sesión después de consumirse");

    step = "ingresar con comercio y repartidor";
    const merchant = await openPage("comercio");
    await staffLogin(merchant, baseURL, {
      email: details.merchantEmail, password: details.merchantPassword, pathname: "/commerce",
    });
    const driver = await openPage("repartidor", { latitude: -38.5304, longitude: -72.4385, accuracy: 8 });
    await staffLogin(driver, baseURL, {
      phone: details.driverPhone, password: details.driverPassword, pathname: "/driver",
    });
    await visible(heading(driver, "Pedidos disponibles"));
    const connect = button(driver, "Conectarme");
    const online = button(driver, "Desconectarme");
    await visible(connect.or(online));
    if (await connect.isVisible()) await connect.click();
    await visible(online);

    const results = [];
    for (const payment of ["Efectivo", "Transferencia"]) {
      step = `comprar con ${payment}`;
      await customer.goto("/search");
      await customer.getByPlaceholder("Buscar productos o comercios...").fill(details.shopName);
      await customer.getByText(details.shopName, { exact: true }).click();
      await visible(heading(customer, details.shopName));
      await visible(customer.getByText("Abierto", { exact: true }));
      await heading(customer, details.productName).locator("../..").getByRole("button").click();
      await customer.goto("/cart");
      await visible(customer.getByText(details.productName, { exact: true }));
      await button(customer, payment).click();
      await button(customer, "Continuar con la entrega").click();

      if (payment === "Transferencia") {
        await visible(heading(customer, "Transferencia al repartidor"));
        await visible(customer.getByText(/No hace falta subir un comprobante/));
        await customer.getByRole("button", { name: /Ubicación actual/ }).click();
        await visible(customer.getByText("Ubicación capturada para este pedido"));
        await customer.getByPlaceholder("Ej. portón azul, timbre 2").fill(`${address} (GPS)`);
      }

      await button(customer, "Confirmar pedido").click();
      await visible(heading(customer, "Pedido confirmado!"));
      await button(customer, "Seguir pedido").click();
      await customer.waitForURL(/\/order\/\d+$/);
      const orderId = Number(new URL(customer.url()).pathname.split("/").at(-1));
      assert.ok(orderId > 0);
      await visible(heading(customer, `Pedido #${orderId}`));
      if (payment === "Transferencia") {
        await visible(customer.getByText("Transferencia al repartidor", { exact: true }));
        assert.equal(await customer.getByText(/no tiene un punto de entrega guardado/).count(), 0);
      } else {
        await visible(customer.getByText("Efectivo", { exact: true }));
      }
      assert.equal(await customer.getByText(/comisi[oó]n/i).count(), 0);

      step = `aceptar y preparar orden ${orderId} en el comercio`;
      await merchant.goto("/commerce/orders");
      await merchant.getByRole("textbox", { name: "Buscar pedido" }).fill(String(orderId));
      await visible(merchant.getByText(`Pedido #${orderId}`, { exact: true }));
      await button(merchant, "Aceptar y Preparar").click();
      await button(merchant, "Marcar como Listo para Retiro").click();
      await visible(merchant.getByText("Listo para retirar", { exact: true }));

      step = `tomar oferta ${orderId} y reabrirla desde el panel del repartidor`;
      await driver.goto("/driver");
      const offer = driver.getByRole("heading", { name: details.shopName, exact: true }).locator("../../..");
      await visible(offer.getByText(payment === "Efectivo" ? /\| Efectivo$/ : /\| Transferencia al repartidor$/));
      await button(offer, "Aceptar").click();
      await route(driver, `/driver/order/${orderId}`);
      await visible(heading(driver, `Pedido #${orderId}`));
      await visible(driver.getByText(payment === "Efectivo" ? /^Pago en efectivo$/i : "Transferencia a tu cuenta"));
      await driver.goto("/driver");
      const active = driver.getByRole("article").filter({ has: heading(driver, `Pedido activo #${orderId}`) });
      await button(active, "Continuar pedido").click();
      await route(driver, `/driver/order/${orderId}`);

      step = `retirar y seguir orden ${orderId} en el mapa`;
      const pickupLink = driver.getByRole("link", { name: "Cómo llegar al comercio" });
      await visible(pickupLink);
      const pickupDestination = new URL(await pickupLink.getAttribute("href")).searchParams.get("destination");
      await button(driver, "Recoger").click();
      const deliveryLink = driver.getByRole("link", { name: "Cómo llegar al cliente" });
      await visible(deliveryLink);
      const deliveryDestination = new URL(await deliveryLink.getAttribute("href")).searchParams.get("destination");
      assert.notEqual(pickupDestination, deliveryDestination, "Navegación distingue retiro de entrega");
      await button(driver, "Camino al cliente").click();
      await visible(button(driver, "Completar entrega"));
      await visible(customer.getByText("Repartidor en camino", { exact: true }));
      const map = customer.locator('[aria-label="Mapa del pedido"].leaflet-container');
      await visible(map);
      assert.equal(await map.locator(".leaflet-overlay-pane path").count(), 0, "No se dibuja una ruta vial falsa");
      assert.equal(await driver.locator('[aria-label="Mapa del reparto"] .leaflet-overlay-pane path').count(), 0);
      if (payment === "Transferencia") await visible(button(customer, "Ver todos los puntos"));
      if (useRealTiles) {
        step = `cargar teselas reales del pedido ${orderId} en cliente y repartidor`;
        await assertDecodedBasemap(customer, "Mapa del pedido");
        await assertDecodedBasemap(driver, "Mapa del reparto");
      }
      const follow = button(customer, "Seguir al repartidor en el mapa");
      if (payment === "Transferencia") {
        step = `propagar movimiento GPS con el repartidor en el detalle de la orden ${orderId}`;
        const markerSelector = '[aria-label="Mapa del pedido"] .leaflet-marker-icon:has([style*="driverPulse"])';
        const marker = customer.locator(markerSelector);
        await visible(marker);
        const before = await marker.evaluate((element) => element.style.transform);
        await customer.bringToFront();
        const moved = { latitude: -38.5362, longitude: -72.4473, accuracy: 8 };
        const update = driver.waitForResponse(
          (response) => response.url().includes("/api/trpc/driver.updateLocation") &&
            response.ok() && (response.request().postData() ?? "").includes(String(moved.latitude)),
          { timeout: 25_000 },
        );
        const clientRead = customer.waitForResponse(async (response) =>
          response.ok() && response.url().includes("/api/trpc/order.getById") &&
          (await response.text().catch(() => "")).includes(String(moved.latitude)),
          { timeout: 35_000 });
        await Promise.all([update, clientRead, driver.context().setGeolocation(moved)]);
        await customer.waitForFunction(({ selector, before }) => {
          const element = document.querySelector(selector);
          return element?.style.transform && element.style.transform !== before;
        }, { selector: markerSelector, before }, { timeout: 15_000 });
        assert.equal(new URL(driver.url()).pathname, `/driver/order/${orderId}`);
      }
      await follow.click();
      assert.equal(await follow.getAttribute("aria-pressed"), "true");
      assert.equal(await customer.locator("body").evaluate((el) => el.scrollWidth > window.innerWidth + 2), false, "Seguimiento se corta en pantalla móvil");
      if (evidence) await evidence(customer, `pedido-${orderId}-seguimiento`);
      if (artifactsDir) {
        await mkdir(artifactsDir, { recursive: true });
        await customer.screenshot({ path: join(artifactsDir, `pedido-${orderId}-seguimiento.png`), fullPage: true });
      }

      step = `confirmar entrega ${orderId} en ambos paneles`;
      await button(driver, "Completar entrega").click();
      await Promise.all([
        visible(driver.getByText("Entrega completada!", { exact: true })),
        visible(heading(customer, "¡Pedido entregado!")),
      ]);
      await route(driver, "/driver");
      results.push({ orderId, payment, trackingMap: true, liveGpsChecked: payment === "Transferencia", delivered: true });
    }
    assert.deepEqual(runtimeErrors, [], "Errores de JavaScript durante el flujo de pedidos");
    return { registration: true, customerLogin: true, orders: results };
  } catch (cause) {
    if (evidence) {
      await Promise.allSettled([...namedPages].map(([name, page]) => evidence(page, `pedidos-error-${name}`)));
    }
    if (artifactsDir) {
      await mkdir(artifactsDir, { recursive: true });
      await Promise.allSettled([...namedPages].map(([name, page]) =>
        page.screenshot({ path: join(artifactsDir, `pedidos-error-${name}.png`), fullPage: true, timeout: 4_000 }),
      ));
    }
    throw new Error(`Falló el simulador de pedidos al ${step}: ${cause.message}`, { cause });
  } finally {
    await Promise.allSettled(contexts.map((context) => context.close()));
  }
}

export async function runOrders({ browser, baseURL, evidence, accounts, commercial, useRealTiles }) {
  const result = await runOrdersSimulator({
    browser, baseURL, evidence, useRealTiles,
    fixture: {
      ...(commercial?.shopName ? { shopName: commercial.shopName } : {}),
      ...(commercial?.productName ? { productName: commercial.productName } : {}),
      ...(commercial?.merchantEmail ? { merchantEmail: commercial.merchantEmail } : {}),
      ...(commercial?.merchantPassword ? { merchantPassword: commercial.merchantPassword } : {}),
      driverPhone: accounts?.driver?.phone ?? accounts?.driverPhone ?? seed.driverPhone,
      driverPassword: accounts?.driver?.password ?? accounts?.password ?? seed.driverPassword,
    },
  });
  return {
    checks: [
      "Cliente: registro y acceso desde una sesión nueva.",
      ...(useRealTiles ? ["Teselas reales: comercio, cliente y repartidor. Reintentar conserva el marcador."] : []),
      ...result.orders.map(({ orderId, payment, liveGpsChecked }) =>
        `Pedido #${orderId} (${payment}): compra, preparación, retiro, seguimiento con mapa y entrega.${liveGpsChecked ? " El marcador avanza con el GPS desde el detalle del repartidor." : ""}`,
      ),
    ],
    orderIds: result.orders.map(({ orderId }) => orderId),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { chromium } = await import(process.env.SIMULATOR_PLAYWRIGHT_PATH ?? "../../ya_sim_deps/node_modules/playwright-core/index.mjs");
  const browser = await chromium.launch({ executablePath: process.env.SIMULATOR_CHROMIUM_PATH ?? "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"] });
  const baseURL = new URL(process.env.SIMULATOR_BASE_URL ?? "http://127.0.0.1:4173");
  const localBrowser = {
    async newContext(options) {
      const context = await browser.newContext(options);
      await context.route("**/*", (route) => {
        const url = new URL(route.request().url());
        return url.origin === baseURL.origin || ["blob:", "data:"].includes(url.protocol)
          ? route.continue() : route.abort();
      });
      return context;
    },
  };
  try {
    console.log(JSON.stringify(await runOrdersSimulator({
      browser: localBrowser,
      baseURL: baseURL.origin,
      artifactsDir: process.env.SIMULATOR_ARTIFACTS_DIR,
    })));
  } finally {
    await browser.close();
  }
}
