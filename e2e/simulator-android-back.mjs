import assert from "node:assert/strict";

export async function runAndroidBack({ browser, baseURL, accounts }) {
  const app = new URL(baseURL);
  assert.ok(["localhost", "127.0.0.1"].includes(app.hostname), "Solo simulador local");
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await context.addInitScript(() => {
      // Simulate the Capacitor Android bridge, not a physical Android gesture.
      window.androidBridge = {};
      const callbacks = new Map();
      let counter = 0;
      window.__exitCalls = 0;
      window.__back = (canGoBack) => {
        for (const callback of callbacks.values()) callback({ canGoBack });
      };
      window.__backListeners = () => callbacks.size;
      window.Capacitor = {
        PluginHeaders: [{ name: "App", methods: [
          { name: "addListener", rtype: "callback" },
          { name: "removeListener", rtype: "callback" },
          { name: "exitApp", rtype: "promise" },
        ] }],
        nativeCallback: (plugin, method, options, callback) => {
          if (plugin !== "App") return;
          if (method === "removeListener") return callbacks.delete(options.callbackId);
          if (method !== "addListener" || options.eventName !== "backButton") return;
          const id = ++counter;
          callbacks.set(id, callback);
          return id;
        },
        nativePromise: async (plugin, method) => {
          if (plugin === "App" && method === "exitApp") window.__exitCalls++;
        },
      };
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const goto = async (path) => {
      await page.goto(new URL(path, app).href, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => window.__backListeners?.() === 1);
    };
    const press = async (canGoBack) => page.evaluate((can) => window.__back(can), canGoBack);

    await goto("/customer-login");
    await page.locator('input[type="tel"]').fill(accounts.customerPhone);
    await page.getByRole("button", { name: "Enviar código", exact: true }).click();
    await page.getByLabel("Código de WhatsApp").fill("123456");
    await page.getByRole("button", { name: "Verificar y entrar", exact: true }).click();
    await page.waitForURL("**/home");
    await goto("/search");
    await page.getByPlaceholder("Buscar productos o comercios...").fill("Almacén Simulado");
    await page.getByText("Almacén Simulado", { exact: true }).click();
    await page.waitForURL(/\/commerce\/\d+$/);
    const shopPath = new URL(page.url()).pathname;
    await page.getByRole("heading", { name: "Sándwich de prueba", exact: true }).locator("../..").getByRole("button").click();
    await page.getByRole("button", { name: /Ver mi pedido/ }).click();
    await page.waitForURL("**/cart");
    await page.getByRole("button", { name: "Continuar con la entrega", exact: true }).click();
    const panel = page.getByRole("heading", { name: "Dirección de entrega", exact: true });
    await panel.waitFor({ state: "visible" });
    await press(true);
    await panel.waitFor({ state: "hidden" });
    assert.equal(new URL(page.url()).pathname, "/cart");
    await press(true);
    await page.waitForURL("**" + shopPath);
    assert.equal(await page.evaluate(() => window.__exitCalls), 0);

    // A screen opened directly must fall back to its home, not leave the WebView.
    await goto("/search");
    await press(false);
    await page.waitForURL("**/home");
    assert.equal(await page.evaluate(() => window.__exitCalls), 0);
    await press(true);
    await page.waitForFunction(() => window.__exitCalls === 1);
    return [
      "Android simulado: Atrás cierra primero la dirección del carrito.",
      "Android simulado: Atrás vuelve al comercio y mantiene la app abierta.",
      "Android simulado: acceso directo vuelve al Inicio; solo Inicio solicita salir.",
    ];
  } finally {
    await context.close();
  }
}
