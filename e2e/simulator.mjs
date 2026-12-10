import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runNeuroConnector } from "./simulator-neuro-connector.mjs";
import { runNeuroAdminPilot } from "./simulator-neuro-admin-pilot.mjs";
import { runAndroidBack } from "./simulator-android-back.mjs";
import { runAccountDeletion } from "./simulator-account-deletion.mjs";
import { runCommercial } from "./simulator-commercial.mjs";
import { runMerchantBasemap, runOrders } from "./simulator-orders.mjs";
import { runCommissions } from "./simulator-commissions.mjs";
import { runMerchantLayout } from "./simulator-merchant-layout.mjs";

const baseURL = new URL(process.env.YA_SIM_URL || "http://127.0.0.1:4173");
if (baseURL.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(baseURL.hostname) ||
    !baseURL.port || baseURL.username || baseURL.password || baseURL.pathname !== "/" || baseURL.search || baseURL.hash) {
  throw new Error("El simulador solo puede usar una instancia local de Ya Llega.");
}
const useRealTiles = process.env.YA_SIM_REAL_TILES === "1";
const tileSource = useRealTiles ? "OpenStreetMap HTTPS (teselas reales)" : "Cuadrícula simulada (sin requests externos)";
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
// The only external request allowed in the opt-in test is a numeric tile path.
const liveTiles = new Map();
const exec = promisify(execFile);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
function liveTile(url) {
  if (!liveTiles.has(url.pathname)) {
    liveTiles.set(url.pathname, (async () => {
      const { stdout: png } = await exec("curl", [
        "--disable", "--fail", "--silent", "--show-error", "--max-time", "15",
        "--proto", "=https", "--max-filesize", "1048576",
        "--user-agent", "YaLlegaLocalSimulator/1.0 (+https://github.com/gglveliz-byte/app-delivery-lautaro-ezequi)",
        url.href,
      ], { encoding: "buffer", maxBuffer: 1_048_576 });
      if (!png.subarray(0, 8).equals(pngSignature)) throw new Error("OpenStreetMap no devolvió un PNG.");
      return png;
    })().catch((error) => {
      liveTiles.delete(url.pathname);
      throw error;
    }));
  }
  return liveTiles.get(url.pathname);
}
const realBrowser = browser;
const localBrowser = {
  async newContext(options) {
    const context = await realBrowser.newContext(options);
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === baseURL.origin || url.protocol === "data:" || url.protocol === "blob:") return route.continue();
      if (url.origin === "https://tile.openstreetmap.org" && !url.search && /^\/\d{1,2}\/\d+\/\d+\.png$/.test(url.pathname)) {
        if (useRealTiles) {
          try {
            return await route.fulfill({ status: 200, contentType: "image/png", body: await liveTile(url) });
          } catch (error) {
            console.warn(`No cargó una tesela real: ${error.message}`);
            return route.abort();
          }
        }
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
  customerPhone: "900050102",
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
  const base = { browser: localBrowser, baseURL: baseURL.origin, evidence, accounts, useRealTiles };
  if (useRealTiles) {
    await runMerchantBasemap(base);
    checks.push("Mapa del comercio: teselas reales y reintento sin perder el marcador.");
  }
  checks.push(...await runNeuroAdminPilot(base));
  checks.push(...await runAndroidBack(base));
  checks.push(...await runAccountDeletion(base));
  const commercial = await runCommercial(base);
  checks.push(...(commercial.checks || []));
  const orders = await runOrders({ ...base, commercial });
  checks.push(...(orders.checks || []));
  checks.push(...await runMerchantLayout({ ...base, commercial, orders }));
  checks.push(...await runCommissions({ ...base, commercial }));
  checks.push(...await runNeuroConnector(base));
  const result = { result: "PASS", timestamp: new Date().toISOString(), environment: "localhost, PostgreSQL de prueba con datos ficticios", tileSource, checks, orderIds: orders.orderIds ?? [] };
  await writeFile(resolve(out, "resultado.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  await writeFile(resolve(out, "resultado.json"), JSON.stringify({ result: "FAIL", tileSource, checks, error: String(error?.stack || error) }, null, 2) + "\n");
  throw error;
} finally {
  await browser.close();
}
