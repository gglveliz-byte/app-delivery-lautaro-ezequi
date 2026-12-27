#!/usr/bin/env node
import { createServer } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

const root = fileURLToPath(new URL("..", import.meta.url));
const argv = process.argv.slice(2);
if (argv.includes("--help")) {
  console.log("node scripts/simulator.mjs [--db-url postgresql://ya_test@127.0.0.1:55439/ya_sim_dev] [--port 4173] [--built] [--test]");
  process.exit(0);
}
const opts = new Map();
for (let i = 0; i < argv.length; i++) {
  const key = argv[i];
  if (["--built", "--test"].includes(key) && !opts.has(key)) { opts.set(key, true); continue; }
  const value = argv[++i];
  if (!["--db-url", "--port"].includes(key) || !value || value.startsWith("--") || opts.has(key)) {
    console.error("Argumentos inválidos. Usa --help.");
    process.exit(1);
  }
  opts.set(key, value);
}
const port = Number(opts.get("--port") ?? 4173);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error("El puerto de la app debe estar entre 1024 y 65535.");
  process.exit(1);
}

const host = "127.0.0.1";
const token = randomBytes(8).toString("hex");
const container = `ya-llega-sim-${token}`;
const dbName = `ya_sim_${token}`;
const disposable = mkdtempSync(join(tmpdir(), "yallega-simulator-"));
const emptyEnv = join(disposable, "simulator.env");
writeFileSync(emptyEnv, "");
let containerStarted = false;
let app;
let otpStub;
let cleaned = false;

function docker(args) {
  const run = spawnSync("docker", args, { cwd: root, encoding: "utf8", windowsHide: true, timeout: 240_000 });
  if (run.error || run.status !== 0) {
    throw new Error(run.error ? (run.error.code === "ENOENT" ? "Docker no está instalado; instálalo o usa --db-url con una base de pruebas vacía." : "Docker no respondió a tiempo.") :
      (run.stderr || "Docker no pudo iniciar PostgreSQL.").trim());
  }
  return run.stdout.trim();
}
function cleanup(code) {
  if (cleaned) return;
  cleaned = true;
  if (app && app.exitCode === null) app.kill("SIGTERM");
  otpStub?.close();
  if (containerStarted) {
    try { docker(["rm", "-f", container]); }
    catch { console.error(`No pude detener el contenedor de prueba ${container}. Puedes quitarlo con docker rm -f ${container}.`); }
  }
  rmSync(disposable, { recursive: true, force: true });
  process.exitCode = code;
}
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => cleanup(0));

function validate(url) {
  let db;
  try { db = new URL(url); } catch { throw new Error("URL de PostgreSQL no válida."); }
  if (!["postgres:", "postgresql:"].includes(db.protocol) ||
      db.hostname !== host || db.username !== "ya_test" ||
      !/^\/ya_sim_[a-z0-9_]+$/.test(db.pathname) || !db.port ||
      db.search || db.hash) {
    throw new Error("Solo se acepta PostgreSQL en 127.0.0.1, con usuario ya_test, puerto explícito y una base ya_sim_*.");
  }
}
async function initialize(url) {
  validate(url);
  const pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 1500 });
  try {
    let ready = false;
    for (let i = 0; i < 35; i++) {
      if (cleaned) throw new Error("Simulador detenido.");
      try { await pool.query("select 1"); ready = true; break; }
      catch { await new Promise((r) => setTimeout(r, 700)); }
    }
    if (!ready) throw new Error("No pude abrir el PostgreSQL de prueba.");
    const flag = await pool.query("select to_regclass('public.yallega_simulator_marker') as marker");
    if (!flag.rows[0]?.marker) {
      const userObjects = await pool.query(`select 1 from information_schema.tables
        where table_schema not in ('pg_catalog', 'information_schema') limit 1`);
      if (userObjects.rowCount) throw new Error("La base no está vacía ni fue creada para el simulador. No la modifiqué.");
      await pool.query("create table public.yallega_simulator_marker(initialized_at timestamptz not null default now())");
    }
    await migrate(drizzle(pool), { migrationsFolder: join(root, "db", "migrations") });
  } finally { await pool.end(); }
}

function runNode(args, env, failureMessage = "No se pudieron preparar los datos de prueba.") {
  return new Promise((resolve, reject) => {
    const run = spawn(process.execPath, args, { cwd: root, env, stdio: "inherit" });
    run.once("error", reject);
    run.once("exit", (code) => code === 0 ? resolve() : reject(new Error(failureMessage)));
  });
}

async function startOtpStub(key) {
  const pending = new Map();
  let linked = false;
  const shared = { phone_number_id: "888777666555444", phone_number: "+56 9 0000 0100", service_type: "otp", token_status: "active", templates_approved: true, is_own_number: false, is_shared: true, is_system_default: true };
  const own = { phone_number_id: "123456789012345", phone_number: "+56 9 0000 0199", service_type: "otp", token_status: "active", templates_approved: true, is_own_number: true, is_shared: false };
  otpStub = createServer(async (req, res) => {
    const reply = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.headers["x-api-key"] !== key) return reply(401, { success: false });
    if (req.method === "GET" && req.url === "/api/v1/otp/numbers") {
      return reply(200, { success: true, data: linked ? [own, shared] : [shared] });
    }
    if (req.method === "GET" && req.url.startsWith("/api/v1/otp/status/")) {
      return pending.has(req.url.split("/").at(-1))
        ? reply(200, { success: true, data: { status: "sent" } })
        : reply(404, { success: false });
    }
    if (req.method !== "POST") return reply(405, { success: false });
    try {
      const body = JSON.parse(await new Promise((resolve, reject) => {
        let data = "";
        req.on("data", chunk => { data += chunk; if (data.length > 4096) req.destroy(); });
        req.on("end", () => resolve(data));
        req.on("error", reject);
      }));
      if (req.url === "/api/v1/neuroapi/connect/sessions" && body.service_type === "otp") {
        const sessionId = randomUUID();
        const url = new URL("https://neurochat.com.ec/connect/session");
        url.searchParams.set("id", sessionId);
        url.searchParams.set("sim_return", body.return_url);
        linked = true;
        return reply(200, { success: true, data: {
          session_id: sessionId, url: url.href, expires_at: new Date(Date.now() + 900000).toISOString(),
        } });
      }
      if (req.url === "/api/v1/otp/send" && /^(?:54|56|593)[0-9]{9}$/.test(body.to) &&
          body.length === 6 && body.expiry === 5 &&
          (body.from === "system" || (linked && body.from === own.phone_number_id))) {
        // Simulate a provider-declared sender rejection, never a timeout.
        if (body.from === own.phone_number_id && body.to.endsWith("00088")) {
          return reply(400, { success: false, code: "TEMPLATES_NOT_APPROVED" });
        }
        const otpId = randomUUID();
        const code = body.from === "system" ? "123456" : "654321";
        pending.set(otpId, code);
        return reply(201, { success: true, data: { otp_id: otpId, status: "sent" } });
      }
      if (req.url === "/api/v1/otp/verify" && typeof body.otp_id === "string" && !("to" in body)) {
        const valid = pending.has(body.otp_id) && pending.get(body.otp_id) === body.code;
        if (valid) pending.delete(body.otp_id);
        return reply(200, { success: true, data: { valid, status: valid ? "verified" : "pending" } });
      }
      return reply(400, { success: false });
    } catch {
      return reply(400, { success: false });
    }
  });
  await new Promise((resolve, reject) => {
    otpStub.once("error", reject);
    otpStub.listen(0, host, resolve);
  });
  return `http://${host}:${otpStub.address().port}`;
}

try {
  const built = opts.has("--built");
  const builtEntry = join(root, "dist", "boot.js");
  if (built && !existsSync(builtEntry)) throw new Error("No está el servidor compilado. Ejecuta npm run build primero.");
  let url = opts.get("--db-url");
  if (!url) {
    const password = randomBytes(18).toString("hex");
    docker(["run", "--detach", "--rm", "--name", container, "-p", `${host}::5432`,
      "-e", "POSTGRES_USER=ya_test", "-e", `POSTGRES_PASSWORD=${password}`, "-e", `POSTGRES_DB=${dbName}`, "postgres:16"]);
    containerStarted = true;
    const published = docker(["port", container, "5432/tcp"]);
    const match = published.match(/^127\.0\.0\.1:(\d+)$/);
    if (!match) throw new Error("El contenedor no quedó expuesto únicamente en loopback.");
    url = `postgresql://ya_test:${password}@${host}:${match[1]}/${dbName}`;
  }
  await initialize(url);
  if (cleaned) throw new Error("Simulador detenido.");
  // Do not inherit credentials or deployment configuration from the caller or .env.
  const osKeys = ["PATH", "Path", "HOME", "USERPROFILE", "SystemRoot", "SYSTEMROOT", "WINDIR",
    "TEMP", "TMP", "TMPDIR", "PATHEXT", "ComSpec", "LANG", "LC_ALL"];
  const env = Object.fromEntries(osKeys.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  const otpStubKey = randomBytes(20).toString("hex");
  Object.assign(env, {
    NEUROAPI_KEY: otpStubKey, YA_SIM_OTP_URL: await startOtpStub(otpStubKey),
    DATABASE_URL: url, NODE_ENV: built ? "production" : "development", DOTENV_CONFIG_PATH: emptyEnv,
    YA_SIMULATOR: "1", HOST: host, PORT: String(port),
    APP_ID: "ya-llega-simulator", APP_SECRET: randomBytes(48).toString("hex"),
    GOOGLE_APPLICATION_CREDENTIALS: join(disposable, "no-firebase-credentials"),
  });
  await runNode(["--import", "tsx", join(root, "db", "simulator-seed.ts")], env);
  if (cleaned) throw new Error("Simulador detenido.");
  console.log("OTP solo local: 123456 (no se envían mensajes reales).");
  console.log(`\nSimulador Ya Llega: http://${host}:${port}\nPresiona Ctrl+C para terminar.\n`);
  const appArgs = built ? [builtEntry] : [join(root, "node_modules", "vite", "bin", "vite.js"),
    "--host", host, "--port", String(port), "--strictPort"];
  app = spawn(process.execPath, appArgs, { cwd: root, env, stdio: "inherit" });
  app.on("error", (err) => { console.error(err.message); cleanup(1); });
  app.on("exit", (code) => cleanup(code ?? 0));
  if (opts.has("--test")) {
    const base = `http://${host}:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 60 && !cleaned; attempt++) {
      try {
        const response = await fetch(`${base}/api/simulator-status`, { signal: AbortSignal.timeout(1000) });
        if (response.ok && (await response.json()).simulator === true) { ready = true; break; }
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (!ready) throw new Error("El servidor aislado no estuvo listo para la prueba del navegador.");
    const browserEnv = { ...env, YA_SIM_URL: base };
    delete browserEnv.DATABASE_URL;
    delete browserEnv.APP_SECRET;
    delete browserEnv.NEUROAPI_KEY;
    delete browserEnv.YA_SIM_OTP_URL;
    for (const key of ["YA_SIM_CHROMIUM", "YA_SIM_PLAYWRIGHT", "YA_SIM_EVIDENCE", "PLAYWRIGHT_BROWSERS_PATH", "YA_SIM_REAL_TILES"]) {
      if (process.env[key]) browserEnv[key] = process.env[key];
    }
    if (browserEnv.YA_SIM_REAL_TILES === "1") {
      for (const key of ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "CURL_CA_BUNDLE", "SSL_CERT_FILE", "SSL_CERT_DIR"]) {
        if (process.env[key]) browserEnv[key] = process.env[key];
      }
    }
    await runNode([join(root, "e2e", "simulator.mjs")], browserEnv, "El recorrido de navegador falló; revisa resultado.json.");
    cleanup(0);
  }
} catch (err) {
  // Do not print database credentials or connection strings.
  console.error(err instanceof Error ? err.message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[URL]") : "No se inició el simulador.");
  cleanup(cleaned ? 0 : 1);
}
