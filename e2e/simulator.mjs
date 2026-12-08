import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runCommercial } from "./simulator-commercial.mjs";
import { runOrders } from "./simulator-orders.mjs";
import { runCommissions } from "./simulator-commissions.mjs";

const baseURL = new URL(process.env.YA_SIM_URL || "http://127.0.0.1:4173");
if (baseURL.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(baseURL.hostname) ||
    !baseURL.port || baseURL.username || baseURL.password || baseURL.pathname !== "/" || baseURL.search || baseURL.hash) {
  throw new Error("El simulador solo puede usar una instancia local de Ya Llega.");
}
const out = resolve(process.env.YA_SIM_EVIDENCE || ".simulator/evidence");
await mkdir(out, { recursive: true });
const playwright = process.env.YA_SIM_PLAYWRIGHT
  ? await import(pathToFileURL(resolve(process.env.YA_SIM_PLAYWRIGHT)).href)
  : await import("playwright-core");
const browser = await playwright.chromium.launch({
  headless: true,
  executablePath: process.env.YA_SIM_CHROMIUM || undefined,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--lang=es-AR"],
});
// Only the local app sees the synthetic data. External basemap requests get a
// deterministic tile; requests to any other external service are not sent.
const realBrowser = browser;
const localBrowser = {
  async newContext(options) {
    const context = await realBrowser.newContext(options);
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === baseURL.origin || url.protocol === "data:" || url.protocol === "blob:") return route.continue();
      if (url.hostname === "tile.openstreetmap.org") {
        const tile = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="#e7efdf"/><path d="M0 180L90 105L256 60M130 0L118 104L210 256" fill="none" stroke="#b6c7a8" stroke-width="6"/></svg>';
        return route.fulfill({ status: 200, contentType: "image/svg+xml", body: tile });
      }
      return route.abort();
    });
    return context;
  },
};
const accounts = {
  adminEmail: "admin@ya-llega.example.test",
  merchantEmail: "comercio@ya-llega.example.test",
  commercialEmail: "ventas@ya-llega.example.test",
  driverPhone: "0005550101",
  customerPhone: "0005550102",
  password: "Simulador-YaLlega-2026!",
};
const checks = [];
const evidence = async (page, name) => {
  assert.match(name, /^[a-zA-Z0-9_-]+$/);
  await page.screenshot({ path: resolve(out, `${name}.png`), fullPage: true, animations: "disabled" });
};
try {
  const health = await fetch(new URL("/api/simulator-status", baseURL));
  assert.equal(health.status, 200, "Levanta Ya Llega con el lanzador del simulador");
  assert.deepEqual(await health.json(), { simulator: true });
  const base = { browser: localBrowser, baseURL: baseURL.origin, evidence, accounts };
  const commercial = await runCommercial(base);
  checks.push(...(commercial.checks || []));
  const orders = await runOrders({ ...base, commercial });
  checks.push(...(orders.checks || []));
  checks.push(...await runCommissions({ ...base, commercial }));
  const result = { result: "PASS", timestamp: new Date().toISOString(), environment: "localhost, PostgreSQL de prueba con datos ficticios", checks, orderIds: orders.orderIds ?? [] };
  await writeFile(resolve(out, "resultado.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  await writeFile(resolve(out, "resultado.json"), JSON.stringify({ result: "FAIL", checks, error: String(error?.stack || error) }, null, 2) + "\n");
  throw error;
} finally {
  await browser.close();
}
