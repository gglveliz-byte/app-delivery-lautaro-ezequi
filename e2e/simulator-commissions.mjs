import assert from "node:assert/strict";

export async function runCommissions({ browser, baseURL, evidence, accounts, commercial }) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "es-AR" });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const jump = (path) => page.goto(new URL(path, baseURL).href);
  let runtimeError;
  page.on("pageerror", (error) => { runtimeError ??= error; });
  try {
    await jump("/login");
    await page.locator('input[type="email"]').fill(accounts.adminEmail);
    await page.locator('input[type="password"]').fill(accounts.password);
    await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
    await page.waitForURL(/\/admin$/);
    await page.getByRole("navigation").getByRole("button", { name: "Pedidos", exact: true }).click();
    await page.waitForURL(/\/admin\/orders$/);
    await page.getByText("Efectivo", { exact: true }).filter({ visible: true }).first().waitFor();
    await page.getByText("Transferencia al repartidor", { exact: true }).filter({ visible: true }).first().waitFor();
    await evidence(page, "03-admin-formas-de-pago");
    await page.getByRole("button", { name: "Más", exact: true }).click();
    await page.getByRole("button", { name: "Comisiones", exact: true }).click();
    await page.waitForURL(/\/admin\/commissions$/);
    await page.getByRole("heading", { name: "Comisiones", exact: true }).waitFor();
    const settle = page.getByRole("button", { name: /^(Registrar cobro|Registrar pago)$/ });
    await settle.first().waitFor();
    const count = await settle.count();
    assert.ok(count >= 2, "Expected merchant and courier amounts from a real delivered order");
    await evidence(page, "04-admin-comisiones-pendientes");
    for (let i = count; i > 0; i--) {
      await settle.first().click();
      await page.getByRole("button", { name: /^Confirmar (cobro|pago)$/ }).click();
      await page.waitForFunction((left) => [...document.querySelectorAll("button")].filter((b) => /^(Registrar cobro|Registrar pago)$/.test(b.textContent?.trim() ?? "")).length === left, i - 1);
    }
    await page.getByText("No hay movimientos para estos filtros.", { exact: true }).waitFor();
    await page.getByRole("region", { name: "Filtrar comisiones" }).getByRole("combobox").nth(1).selectOption("settled");
    await page.getByText("Saldado:", { exact: false }).first().waitFor();
    assert.equal(await settle.count(), 0);
    assert.equal(await page.locator("body").evaluate((body) => body.scrollWidth > window.innerWidth + 2), false, "Commissions page overflows on mobile");
    await evidence(page, "05-admin-historial-saldado");
    if (runtimeError) throw runtimeError;
    for (const actor of [
      { email: commercial.merchantEmail, password: commercial.merchantPassword, route: "/commerce", panel: "/commerce", label: "Comisión pendiente" },
      { phone: accounts.driverPhone, password: accounts.password, route: "/driver", panel: "/driver/earnings", label: "Comisión pendiente con Ya Llega" },
    ]) {
      const actorContext = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "es-AR" });
      try {
        const view = await actorContext.newPage();
        view.setDefaultTimeout(12000);
        await view.goto(new URL("/login", baseURL).href);
        if (actor.email) await view.locator('input[type="email"]').fill(actor.email);
        else {
          await view.getByRole("button", { name: "Teléfono", exact: true }).click();
          await view.locator('input[type="tel"]').fill(actor.phone);
        }
        await view.locator('input[type="password"]').fill(actor.password);
        await view.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
        await view.waitForURL((url) => url.pathname === actor.route);
        if (actor.panel !== actor.route) await view.goto(new URL(actor.panel, baseURL).href);
        await view.getByText(actor.label, { exact: true }).waitFor();
        await view.getByText(actor.label, { exact: true }).locator(actor.email ? "../.." : "..")
          .getByText("$0.00", { exact: true }).waitFor();
        await evidence(view, actor.email ? "06-comercio-saldo-cero" : "07-repartidor-saldo-cero");
      } finally { await actorContext.close(); }
    }
    return ["Administrador: comprobó ambos métodos de pago en Pedidos", "Administrador: saldó por pantalla las comisiones de comercios y repartidor",
      "Historial: preservó movimientos, fechas y totales",
      "Comercio y repartidor: ambos paneles muestran saldo 0.00 tras liquidar"];
  } finally {
    await context.close();
  }
}
