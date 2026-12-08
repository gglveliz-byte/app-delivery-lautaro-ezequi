import assert from "node:assert/strict";

const visible = (locator) => locator.waitFor({ state: "visible", timeout: 15_000 });
const merchantLogin = async (page, email, password) => {
  await page.goto("/login");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/commerce");
};

export async function runMerchantLayout({ browser, baseURL, evidence, accounts, commercial, orders, widths = [320, 390, 1280] }) {
  const app = new URL(baseURL);
  assert.ok(app.protocol === "http:" && ["127.0.0.1", "localhost"].includes(app.hostname), "Solo localhost");
  assert.ok(orders.orderIds.length >= 2, "Se necesitan pedidos entregados de la simulación");
  const checks = [];
  for (const width of widths) {
    const mobile = width < 768;
    const height = mobile ? (width === 320 ? 740 : 844) : 900;
    const context = await browser.newContext({
      baseURL, viewport: { width, height }, isMobile: mobile, hasTouch: mobile, locale: "es-AR",
    });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const main = page.getByRole("main");
      const button = (name) => main.getByRole("button", { name, exact: true });
      const check = async (name) => {
        await page.evaluate(() => document.fonts.ready);
        const overflows = await page.evaluate(() =>
          Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) > window.innerWidth + 2,
        );
        assert.equal(overflows, false, `${name}: se corta contenido a ${width}px`);
        await evidence?.(page, `negocio-${width}-${name}`);
      };

      // Existing seeded catalog has two products, so side-by-side is tested
      // against actual occupied cards rather than a CSS class name.
      await merchantLogin(page, accounts.merchantEmail, accounts.password);
      await page.goto("/commerce/products");
      await visible(main.getByText("Jugo de prueba", { exact: true }));
      const [a, b] = await Promise.all(
        ["Jugo de prueba", "Sándwich de prueba"].map((name) =>
          main.getByRole("article").filter({ has: page.getByText(name, { exact: true }) }).boundingBox(),
        ),
      );
      assert.ok(a && b && Math.abs(a.y - b.y) < 2 && Math.abs(a.x - b.x) > 20, "Productos lado a lado");
      await check("productos");

      // Use a fresh auth cookie to show orders/statistics for the business
      // created through the sales flow rather than mixing tenant records.
      await context.clearCookies();
      await page.evaluate(() => localStorage.clear());
      await merchantLogin(page, commercial.merchantEmail, commercial.merchantPassword);

      await page.goto("/commerce/orders");
      await main.getByRole("button", { name: /^Historial/ }).click();
      for (const orderId of orders.orderIds) await visible(main.getByText(`Pedido #${orderId}`, { exact: true }));
      const details = main.getByRole("button", { name: /productos? pedidos?/ }).first();
      await details.click();
      assert.equal(await details.getAttribute("aria-expanded"), "true");
      await visible(main.getByText(commercial.productName, { exact: false }).first());
      await check("pedidos");

      await page.goto("/commerce/stats");
      await visible(main.getByRole("heading", { name: "Resumen de ventas", exact: true }));
      await visible(main.getByText(commercial.productName, { exact: true }));
      await visible(main.getByText("$2900.00", { exact: true }).first());
      await check("estadisticas");

      await page.goto("/commerce/profile");
      const shopName = main.getByLabel("Nombre de la tienda", { exact: true });
      await visible(shopName);
      await page.waitForFunction((expected) => [...document.querySelectorAll("main input")].some((i) => i.value === expected), commercial.shopName);
      assert.equal(await shopName.inputValue(), commercial.shopName);
      assert.equal(await button("Guardar").count(), 1);
      await check("perfil");
      await button("Ubicación").click();
      await visible(main.getByLabel("Mapa de ubicación del comercio", { exact: true }));
      await check("ubicacion");
      await button("Fotos").click();
      await visible(main.getByText("Cambiar logo", { exact: true }));
      await check("fotos");

      assert.deepEqual(errors, [], `Errores de JavaScript a ${width}px`);
      checks.push(`Negocio a ${width}px: catálogo en columnas, historial expandible, ventas reales de prueba y secciones del perfil sin desborde.`);
    } finally {
      await context.close();
    }
  }
  return checks;
}
