import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const password = 'Simulador-YaLlega-2026!';
const viewports = { desktop: { width: 1440, height: 900 }, mobile: { width: 320, height: 740 } };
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
    assert.equal(await sales.locator('input[name=whatsapp]').isVisible(), false);
    await sales.getByRole('button', { name: 'Ubicar en el mapa' }).click();
    const picker = sales.getByRole('region', { name: 'Mapa para seleccionar ubicación' });
    await picker.locator('.leaflet-map-pane').waitFor({ state: 'attached' });
    await picker.click({ position: { x: 90, y: 100 } });
    await visible(sales.getByRole('status').filter({ hasText: 'Ubicación seleccionada' }));
    await sales.getByRole('button', { name: 'Ocultar mapa' }).click();
    await sales.getByText('Datos opcionales', { exact: true }).click();
    await sales.getByText('Coordenadas manuales', { exact: true }).click();
    await visible(sales.locator('input[name=lat]'));
    assert.ok(await sales.locator('input[name=lat]').inputValue());
    assert.ok(await sales.locator('input[name=lng]').inputValue());
    for (const [name, value] of Object.entries(fields)) await sales.locator(`form [name="${name}"]`).fill(value);
    const category = sales.locator('select[name=category]');
    await category.waitFor({ state: 'visible' });
    await category.selectOption({ index: 1 });
    await sales.getByText('Datos opcionales', { exact: true }).click();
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
    await merchant.getByRole('link', { name: 'Inicio', exact: true }).click();
    await merchant.waitForURL('**/commerce');
    await visible(merchant.getByText('Tienda Abierta', { exact: true }));
    await record(merchant, 'merchant-opened-shop');

    if (mode === 'mobile') {
      // Also cover compact Android widths rather than assuming the 390px layout fits.
      await merchant.setViewportSize({ width: 320, height: 740 });
      const nav = merchant.getByRole('navigation', { name: 'Navegación principal móvil' });
      await visible(merchant.getByRole('heading', { name: 'Pedidos que requieren atención' }));
      await record(merchant, 'merchant-home-320');
      await nav.getByRole('link', { name: 'Productos', exact: true }).click();
      await visible(merchant.getByText(product, { exact: true }));
      await merchant.getByRole('combobox', { name: 'Categoría de productos' }).selectOption('Panadería');
      const card = merchant.getByRole('article').filter({ hasText: product });
      const availability = card.getByRole('button', { name: /Disponibilidad/ });
      await availability.click();
      await merchant.waitForFunction((productName) => [...document.querySelectorAll('article')].some((card) =>
        card.innerText.includes(productName) && card.innerText.includes('Pausado')), product);
      await availability.click();
      await merchant.waitForFunction((productName) => [...document.querySelectorAll('article')].some((card) =>
        card.innerText.includes(productName) && card.innerText.includes('Activo')), product);
      await card.getByRole('button', { name: /Editar/ }).click();
      assert.equal(await merchant.getByPlaceholder('Ej: Hamburguesa Doble').inputValue(), product);
      await merchant.getByPlaceholder('0.00').fill('1490');
      await merchant.getByRole('button', { name: 'Guardar cambios', exact: true }).click();
      await visible(card.getByText('$1490.00', { exact: true }));
      await record(merchant, 'merchant-products-320');

      const disposableName = `Temporal ${slug}`;
      await merchant.getByRole('button', { name: 'Nuevo', exact: true }).click();
      await merchant.getByPlaceholder('Ej: Hamburguesa Doble').fill(disposableName);
      await merchant.getByPlaceholder('0.00').fill('250');
      await merchant.getByPlaceholder('Ej: Principales').fill('Panadería');
      await merchant.getByRole('button', { name: 'Crear producto', exact: true }).click();
      const disposableCard = merchant.getByRole('article').filter({ hasText: disposableName });
      await visible(disposableCard);
      const editDisposable = () => disposableCard.getByRole('button', { name: /Editar/ }).click();
      const openConfirm = async () => {
        await editDisposable();
        await merchant.getByRole('dialog').getByRole('button', { name: 'Eliminar', exact: true }).click();
        const dialog = merchant.getByRole('alertdialog');
        await visible(dialog.getByText(disposableName, { exact: false }));
        return dialog;
      };
      const cancelDelete = await openConfirm();
      await cancelDelete.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await visible(disposableCard);
      const confirmDelete = await openConfirm();
      await confirmDelete.getByRole('button', { name: 'Eliminar', exact: true }).click();
      await disposableCard.waitFor({ state: 'detached' });
      report.checks.push({ key: 'merchant-product-edit-and-delete-320' });
      await nav.getByRole('link', { name: 'Perfil', exact: true }).click();
      await visible(merchant.getByLabel('Nombre de la tienda'));
      assert.equal(await merchant.getByRole('main').getByRole('button', { name: 'Guardar', exact: true }).count(), 1);
      await merchant.getByLabel('Horario', { exact: true }).fill('Lun a vie 10 a 20');
      await merchant.getByRole('button', { name: 'Fotos', exact: true }).click();
      await visible(merchant.getByText('Cambiar logo', { exact: true }));
      await record(merchant, 'merchant-profile-photos-320');
      await merchant.getByRole('button', { name: 'Datos', exact: true }).click();
      assert.equal(await merchant.getByLabel('Horario', { exact: true }).inputValue(), 'Lun a vie 10 a 20');
      await merchant.getByRole('button', { name: 'Guardar', exact: true }).click();
      await visible(merchant.getByRole('button', { name: 'Guardado', exact: true }));
      await merchant.reload();
      await visible(merchant.getByLabel('Horario', { exact: true }));
      assert.equal(await merchant.getByLabel('Horario', { exact: true }).inputValue(), 'Lun a vie 10 a 20');
      await record(merchant, 'merchant-profile-data-320');
      await nav.getByRole('link', { name: 'Resumen', exact: true }).click();
      await visible(merchant.getByRole('heading', { name: 'Resumen de ventas' }));
      await record(merchant, 'merchant-stats-320');
    }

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
