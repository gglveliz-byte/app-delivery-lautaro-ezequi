import assert from "node:assert/strict";

export async function runAccountDeletion({ browser, baseURL, evidence, accounts }) {
  const publicContext = await browser.newContext({ viewport: { width: 320, height: 760 } });
  const adminContext = await browser.newContext({ viewport: { width: 320, height: 760 } });
  const page = await publicContext.newPage();
  const admin = await adminContext.newPage();
  page.setDefaultTimeout(12000);
  admin.setDefaultTimeout(12000);
  const go = (tab, path) => tab.goto(new URL(path, baseURL).href);
  const endpoint = (procedure) => new URL("/api/trpc/accountDeletion." + procedure, baseURL).href;
  const submit = page.getByRole("button", { name: "Enviar solicitud" });
  try {
    await go(page, "/eliminar-cuenta");
    await page.getByRole("textbox", { name: "Correo o teléfono registrado" }).fill("baja-simulada@example.test");
    await page.getByRole("checkbox").check();
    let sentBody;
    await page.route(endpoint("submit"), async (route) => {
      // Simulate a lost browser response after the local test server committed.
      sentBody = route.request().postDataJSON();
      const saved = await route.fetch();
      assert.equal(saved.status(), 200);
      await route.fulfill({ status: 503, contentType: "text/plain", body: "Simulated lost response" });
    }, { times: 1 });
    await submit.click();
    await page.getByRole("alert").getByText("No pudimos confirmar el envío. Vuelve a intentarlo.").waitFor();
    assert.equal(await page.getByText("Solicitud registrada").count(), 0);
    await submit.click();
    await page.getByText("Solicitud registrada").waitFor();
    const reference = sentBody.json.reference;
    assert.match(reference, /^[\da-f-]{36}$/);
    await page.getByText(reference, { exact: true }).waitFor();

    const outsider = await publicContext.request.get(endpoint("list") + "?input=" + encodeURIComponent(JSON.stringify({ json: { closed: false } })));
    assert.equal(outsider.status(), 401);
    assert.doesNotMatch(await outsider.text(), /baja-simulada|Folio/);

    await go(admin, "/login");
    await admin.locator('input[type="email"]').fill(accounts.adminEmail);
    await admin.locator('input[type="password"]').fill(accounts.password);
    await admin.getByRole("button", { name: "Iniciar sesión", exact: true }).click();
    await admin.waitForURL(/\/admin$/);
    await admin.getByRole("button", { name: "Más", exact: true }).click();
    await admin.getByRole("button", { name: "Solicitudes de baja", exact: true }).click();
    await admin.waitForURL(/\/admin\/solicitudes-baja$/);
    const card = admin.getByRole("listitem").filter({ hasText: reference });
    await card.getByText("Por verificar", { exact: true }).waitFor();
    assert.equal(await card.count(), 1);
    assert.equal(await card.getByRole("button", { name: "Marcar procesada" }).count(), 0);
    assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await evidence(admin, "baja-admin-pendiente");
    await card.getByRole("button", { name: "Registrar verificación" }).click();
    assert.equal(await card.getByRole("button", { name: "Confirmar", exact: true }).isEnabled(), false);
    await card.getByRole("checkbox").check();
    await card.getByRole("button", { name: "Confirmar", exact: true }).click();
    await card.getByText("Identidad verificada", { exact: true }).waitFor();

    // No fictitious account is deleted; exercise the no-delete close path.
    await card.getByRole("button", { name: "Cerrar sin borrar", exact: true }).click();
    await card.getByRole("checkbox").check();
    await card.getByRole("button", { name: "Confirmar", exact: true }).click();
    await admin.getByText("No hay solicitudes pendientes.").waitFor();
    await admin.getByRole("button", { name: "Cerradas" }).click();
    await card.getByText("Cerrada sin borrar", { exact: true }).waitFor();
    assert.doesNotMatch(await card.innerText(), /baja-simulada@example.test/);
    return [
      "Bajas: formulario público con folio persistente, error visible y reintento sin duplicado.",
      "Bajas: bandeja a 320 px, acceso solo Admin, verificación y cierre sin conservar el contacto.",
    ];
  } finally {
    await Promise.all([publicContext.close(), adminContext.close()]);
  }
}
