import assert from "node:assert/strict";

export async function runNeuroConnector({ browser, baseURL, accounts, evidence }) {
  const admin = await browser.newContext({ viewport: { width: 320, height: 760 } });
  const guest = await browser.newContext();
  const page = await admin.newPage();
  page.setDefaultTimeout(12000);
  const base = new URL(baseURL);
  const url = (path) => new URL(path, base).href;
  const rpc = (ctx, method, path, data) => method === "GET"
    ? ctx.request.get(url("/api/trpc/" + path))
    : ctx.request.post(url("/api/trpc/" + path), { data: { json: data } });
  try {
    assert.equal((await rpc(guest, "GET", "neuroConnector.status")).status(), 401);
    await page.goto(url("/login"));
    await page.locator('input[type="email"]').fill(accounts.adminEmail);
    await page.locator('input[type="password"]').fill(accounts.password);
    await page.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
    await page.waitForURL(/\/admin$/);
    await page.getByRole("button", { name: "Más", exact: true }).click();
    await page.getByRole("button", { name: "WhatsApp para códigos", exact: true }).click();
    await page.getByText("Todavía no hay un número propio conectado.").waitFor();
    await page.getByRole("region", { name: "Remitente activo" }).getByText(/Remitente configurado:.*0000 0100/).waitFor();
    // This intercept never sends a request to NeuroAPI or Meta.
    await admin.route("https://neurochat.com.ec/connect/session?*", async route => {
      const target = new URL(new URL(route.request().url()).searchParams.get("sim_return"));
      assert.equal(target.pathname, "/admin/whatsapp-otp");
      assert.match(target.searchParams.get("intento"), /^[\da-f-]{36}$/);
      await route.fulfill({ status: 302, headers: { location: url(target.pathname + target.search) }, body: "" });
    });
    await page.getByRole("button", { name: "Conectar mi WhatsApp" }).click();
    await page.getByText("La línea propia quedó activa.").waitFor();
    await page.getByRole("region", { name: "Remitente activo" }).getByText(/Remitente configurado:.*0000 0199/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await evidence(page, "conector-otp-remitente");
    for (const [phone, code] of [["+56900000077", "654321"], ["+56900000088", "123456"]]) {
      const sent = await rpc(guest, "POST", "customer.requestOtp", { phone, purpose: "login" });
      assert.equal(sent.status(), 200);
      const { challengeId } = (await sent.json()).result.data.json;
      const verified = await rpc(guest, "POST", "customer.login", { phone, challengeId, code });
      assert.equal(verified.status(), 200);
      assert.deepEqual((await verified.json()).result.data.json, { success: false, customer: null }, "Valid code with no registered account");
    }
    await page.getByRole("button", { name: "Usar solo línea Neuro", exact: true }).click();
    await page.getByRole("region", { name: "Remitente activo" }).getByText(/Remitente configurado:.*0000 0100/).waitFor();
    return [
      "NeuroAPI: Admin inicia Embedded Signup simulado y vuelve a Ya Llega con la línea propia seleccionada.",
      "NeuroAPI: OTP con identificador de emisión, línea propia y respaldo ante rechazo explícito; no se envió nada real.",
    ];
  } finally { await Promise.all([admin.close(), guest.close()]); }
}
