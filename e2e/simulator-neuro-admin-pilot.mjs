import assert from "node:assert/strict";

export async function runNeuroAdminPilot({ browser, baseURL, accounts, evidence }) {
  const ctx = await browser.newContext({ viewport: { width: 320, height: 760 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const api = (name, json) => ctx.request.post(`${baseURL}/api/trpc/${name}`, { data: { json } });
  const phone = "+56 9 0000 0102";
  try {
    assert.equal((await api("neuroConnector.sendPilot", { phone })).status(), 401);
    await page.goto(baseURL + "/login");
    await page.locator('input[type="email"]').fill(accounts.adminEmail);
    await page.locator('input[type="password"]').fill(accounts.password);
    await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
    await page.waitForURL(/\/admin$/);
    await page.getByRole("button", { name: "Más", exact: true }).click();
    await page.getByRole("button", { name: "WhatsApp para códigos", exact: true }).click();
    await page.getByText("+56 9 0000 0100").first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const start = page.waitForResponse(r => r.url().includes("neuroConnector.sendPilot") && r.ok());
    await page.getByLabel("WhatsApp de prueba").fill(phone);
    await page.getByRole("button", { name: "Enviar código de prueba" }).click();
    const id = (await (await start).json()).result.data.json.id;
    await page.getByText(/NeuroAPI aceptó el envío/).waitFor();
    assert.equal((await api("neuroConnector.sendPilot", { phone })).status(), 429);
    assert.equal((await api("admin.updateSetting", { key: "neuro_otp_admin_pilot", value: "" })).status(), 400);
    await page.getByLabel("Código recibido").fill("000000");
    await page.getByRole("button", { name: "Verificar código" }).click();
    await page.getByText(/Código incorrecto/).waitFor();
    await page.getByLabel("Código recibido").fill("123456");
    await page.getByRole("button", { name: "Verificar código" }).click();
    await page.getByText(/Código verificado por NeuroAPI/).waitFor();
    const reused = await api("neuroConnector.verifyPilot", { phone, id, code: "123456" });
    assert.equal((await reused.json()).result.data.json.verified, false);
    await evidence(page, "neuro-piloto-admin-320");
    return ["Piloto Neuro solo Admin: usa línea system, verifica, rechaza código incorrecto y reuso, y limita reenvíos a 60 s."];
  } finally { await ctx.close(); }
}
