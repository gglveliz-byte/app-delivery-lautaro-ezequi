import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const password = 'Simulador-YaLlega-2026!';
const viewports = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
const visible = locator => locator.waitFor({ state: 'visible' });

async function go(page, path, app) {
  await page.goto(new URL(path, app).href, { waitUntil: 'domcontentloaded' });
}
async function login(page, path, email, secret, app) {
  await go(page, path, app);
  await page.locator('form input[type=email]').fill(email);
  await page.locator('form input[type=password]').fill(secret);
  await page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click();
}
async function run(browser, mode, viewport, { app, email, secret, evidence }) {
  const slug = randomUUID().slice(0, 8);
  const staff = `Comercial Sim ${mode} ${slug}`;
  const staffEmail = `ventas-${slug}@ya-llega.example.test`;
  const shop = `Despensa Sim ${mode} ${slug}`;
  const shopEmail = `tienda-${slug}@ya-llega.example.test`;
  const product = `Pan Sim ${slug}`;
  const contexts = [];
  const runtimeErrors = [];
  const report = { mode, checks: [], runtimeErrors };
  const pages = {};
  async function isolated(role) {
    const context = await browser.newContext({ viewport, isMobile: mode === 'mobile', hasTouch: mode === 'mobile', locale: 'es-AR' });
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', err => runtimeErrors.push({ role, text: err.message }));
    pages[role] = page;
    return page;
  }
  async function record(page, key) {
    await page.evaluate(() => document.fonts.ready);
    const boxes = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      content: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
    }));
    assert.ok(boxes.content <= boxes.width + 2, `${mode}/${key}: horizontal overflow ${boxes.content} > ${boxes.width}`);
    await evidence(page, `commercial-${mode}-${key}`);
    report.checks.push({ key });
  }
  try {
    const admin = await isolated('admin');
    await login(admin, '/login', email, secret, app);
    await admin.waitForURL('**/admin');
    if (mode === 'mobile') await admin.getByRole('button', { name: 'Más', exact: true }).click();
    await admin.getByRole('button', { name: 'Equipo comercial', exact: true }).click();
    await admin.waitForURL('**/admin/equipo-comercial');
    await visible(admin.getByRole('navigation').getByRole('button', { name: 'Comercios', exact: true }));
    await admin.getByLabel('Nombre', { exact: true }).fill(staff);
    await admin.getByLabel('Correo', { exact: true }).fill(staffEmail);
    await admin.getByLabel('Contraseña inicial').fill(password);
    await admin.getByRole('button', { name: 'Crear cuenta comercial' }).click();
    await visible(admin.getByText(staffEmail, { exact: true }));
    await record(admin, 'admin-created-team-member');

    const sales = await isolated('sales');
    await login(sales, '/comercial', staffEmail, password, app);
    await sales.getByRole('button', { name: 'Nuevo comercio' }).click();
    const fields = {
      name: shop, owner: 'Responsable de Pruebas', email: shopEmail, password, phone: '0005550143',
      whatsapp: '0005550144', address: 'Calle Simulada 101', lat: '-38.5326', lng: '-72.4409',
      description: 'Registro ficticio creado desde el simulador.',
    };
    for (const [name, value] of Object.entries(fields)) await sales.locator(`form [name="${name}"]`).fill(value);
    const category = sales.locator('select[name=category]');
    await category.waitFor({ state: 'visible' });
    await category.selectOption({ index: 1 });
    await record(sales, 'sales-create-form');
    await sales.getByRole('button', { name: 'Crear comercio y acceso' }).click();
    await visible(sales.getByText('Comercio registrado.', { exact: false }));
    await visible(sales.getByText('Pendiente', { exact: true }));
    await record(sales, 'sales-pending-shop');

    await admin.getByRole('navigation').getByRole('button', { name: 'Comercios', exact: true }).click();
    await admin.getByPlaceholder('Buscar comercio...').fill(shop);
    await visible(admin.getByText(shop, { exact: true }).filter({ visible: true }));
    await visible(admin.getByText(/^(Pendiente|Pend)$/).filter({ visible: true }));
    await admin.getByTitle('Activar', { exact: true }).filter({ visible: true }).click();
    await visible(admin.getByText('Activo', { exact: true }).filter({ visible: true }));
    await record(admin, 'admin-activated-shop');

    const merchant = await isolated('merchant');
    await login(merchant, '/login', shopEmail, password, app);
    await merchant.waitForURL('**/commerce');
    await go(merchant, '/commerce/products', app);
    await merchant.getByRole('button', { name: 'Nuevo', exact: true }).click();
    await merchant.getByPlaceholder('Ej: Hamburguesa Doble').fill(product);
    await merchant.getByPlaceholder('0.00').fill('1450');
    await merchant.getByPlaceholder('Ej: Principales').fill('Panadería');
    await merchant.getByRole('button', { name: 'Crear producto' }).click();
    await visible(merchant.getByText(product, { exact: true }));
    await record(merchant, 'merchant-product-published');
    await merchant.getByRole('button', { name: 'Volver', exact: true }).click();
    await merchant.waitForURL('**/commerce');
    await visible(merchant.getByText('Tienda Abierta', { exact: true }));
    await record(merchant, 'merchant-opened-shop');

    await sales.getByRole('button', { name: 'Volver a comercios' }).click();
    await sales.getByRole('textbox', { name: 'Buscar comercio o responsable' }).fill(shop);
    await sales.getByRole('button', { name: new RegExp(shop) }).click();
    await visible(sales.getByText(product, { exact: true }));
    await visible(sales.getByText('Panadería', { exact: true }));
    assert.doesNotMatch(await sales.getByRole('main').innerText(), /1450|comisiones|facturación|liquidaciones|ganancias/i);
    await record(sales, 'sales-catalog-without-finance');

    await go(sales, '/admin/commissions', app);
    await sales.waitForURL('**/login');
    report.checks.push({ key: 'sales-cannot-open-admin-commissions' });
    await go(sales, '/comercial', app);
    await sales.getByRole('button', { name: 'Salir', exact: true }).click();
    await visible(sales.getByRole('button', { name: 'Iniciar sesión' }));
    await sales.reload({ waitUntil: 'domcontentloaded' });
    await visible(sales.getByRole('button', { name: 'Iniciar sesión' }));
    report.checks.push({ key: 'sales-logout-survives-reload' });
    assert.deepEqual(runtimeErrors, []);
    return { checks: report.checks.map(({ key }) => `${mode}: ${key}`), shopName: shop, productName: product, merchantEmail: shopEmail, merchantPassword: password };
  } catch (error) {
    for (const [role, page] of Object.entries(pages)) {
      await evidence(page, `commercial-${mode}-failure-${role}`).catch(() => {});
    }
    throw error;
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}

export async function runCommercial({ browser, baseURL, evidence, accounts }) {
  const app = new URL(baseURL);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(app.hostname), 'Simulation only supports local app URLs');
  const opts = { app, evidence, email: accounts.adminEmail, secret: accounts.password };
  const desktop = await run(browser, 'desktop', viewports.desktop, opts);
  const mobile = await run(browser, 'mobile', viewports.mobile, opts);
  return { ...desktop, checks: [...desktop.checks, ...mobile.checks] };
}
