#!/usr/bin/env node
// Genera un valor aleatorio para APP_SECRET y recuerda el procedimiento de rotación controlada.
import { randomBytes } from "node:crypto";

const secret = randomBytes(48).toString("base64url");
const graceUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();

console.log("APP_SECRET sugerido (no se guarda en ningún lado):\n");
console.log(secret);
console.log("\nRotación controlada:");
console.log("1. Ejecuta la mutación administrativa session.prepareAppSecretRotation (cierra todas las sesiones).");
console.log("2. En el proveedor configura:");
console.log("   APP_SECRET=<el valor de arriba>");
console.log("   APP_SECRET_PREVIOUS=<APP_SECRET anterior>");
console.log(`   APP_SECRET_PREVIOUS_EXPIRES_AT=${graceUntil}   # ventana de gracia de 15 minutos`);
console.log("3. Despliega y verifica /api/health y el login de administración.");
console.log("4. Pasada la ventana, elimina APP_SECRET_PREVIOUS y APP_SECRET_PREVIOUS_EXPIRES_AT y vuelve a desplegar.");
