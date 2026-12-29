# Ensayo de respaldo/restauración (T40) y pruebas en dispositivos físicos (T01–T47)

Fecha: 29-dic-2026. Este documento deja ejecutable lo que no puede completarse sin recursos externos
(acceso al proveedor de la base de producción, equipos Android/iPhone y credenciales APNs/FCM).
El sistema permanece **NO-GO** hasta ejecutar y firmar estas listas.

## 1. Ensayo de respaldo y restauración verificada (T40)

### 1.1 Lo que ya se verificó en esta sesión (base desechable, no producción)

Se ensayó el procedimiento completo de punta a punta contra PostgreSQL 16 local (`127.0.0.1:55439`,
base `ya_sim_dev`, migraciones 0000–0020):

| Paso | Comando (binarios `C:\Program Files\PostgreSQL\16\bin`) | Resultado |
|---|---|---|
| Volcado comprimido | `pg_dump -h 127.0.0.1 -p 55439 -U ya_test -d ya_sim_dev -Fc -f yallega_rehearsal.dump` | exit 0, archivo de 138.089 bytes |
| Restauración en base aislada | `dropdb --if-exists ya_restore_check` → `createdb -O ya_test ya_restore_check` → `pg_restore -h 127.0.0.1 -p 55439 -U ya_test -d ya_restore_check --no-owner --no-privileges --exit-on-error yallega_rehearsal.dump` | exit 0, sin errores |
| Conciliación de conteos | consulta de conteos en origen y restaurada | idénticos: `orders=24`, `customers=24`, `users=25`, `commerces=0`, `order_items=0`, `financial_movements=42`, `commission_entries=7`, `settlements=0`, `settlement_items=0`, `outbox_events=88`, `migrations=21` |

Esto valida la mecánica del runbook (formato `-Fc`, restauración aislada con `--exit-on-error`,
consulta de conciliación y cantidad de migraciones del journal `drizzle.__drizzle_migrations`).
**No sustituye T40**: la copia real, su antigüedad (RPO) y el tiempo de restauración (RTO) dependen
del proveedor de producción.

### 1.2 Procedimiento para producción (requiere recursos del usuario)

**Recursos necesarios (solicitar al usuario):**
1. Acceso de lectura al proveedor de la base de producción (Neon/Supabase/Render Postgres u otro) o una
   URL de réplica de lectura; idealmente un backup reciente descargable.
2. Ventana acordada y valores objetivo de **RPO** (pérdida máxima aceptable de datos) y **RTO**
   (tiempo máximo de restauración).
3. Una base PostgreSQL aislada de ensayo (nunca producción) y la `DATABASE_URL` de esa base.

**Pasos:**
1. Registrar fecha/hora UTC del último backup del proveedor y el RPO medido (diferencia con la hora del incidente simulado).
2. Descargar el backup (o `pg_dump -Fc` desde la réplica de lectura) a un equipo seguro; registrar tamaño y SHA-256.
3. Crear base aislada `yallega_restore_<fecha>` y restaurar con `pg_restore --no-owner --no-privileges --exit-on-error`.
4. Aplicar migraciones pendientes con `node scripts/upgrade-production-schema.mjs` (idempotente, usa `DATABASE_URL` de la base restaurada) y comprobar `GET /api/health` → `{"ready":true}`.
5. Ejecutar la conciliación de la aplicación (`admin.reconciliation` / `runReconciliation`) y confirmar `ok=true`, `issuesCount=0`.
6. Comparar contra origen: conteos por tabla, suma de `financial_movements.amount_cents` por categoría y por pedido entregado, `commission_entries` pendientes vs. liquidadas, y el último `id` de `outbox_events`.
7. Cronometrar el tiempo total desde el inicio de la restauración hasta datos conciliados (RTO medido).
8. Archivar como evidencia: fecha, backup usado, SHA-256, RPO/RTO medidos, salida de conteos y de conciliación, y responsable.

**Criterios de aceptación T40:**
- Restauración sin errores en base aislada.
- Conteos y saldos idénticos (o diferencia explicada únicamente por escrituras posteriores al backup, dentro del RPO acordado).
- Conciliación financiera sin diferencias y liquidaciones bloqueadas correctamente si hubiera diferencias.
- RTO medido menor o igual al acordado.

### 1.3 Ensayo ejecutado con copia real de producción (29-dic-2026)

Se realizó con el entorno de producción entregado por el usuario, sin modificar la base Neon:

| Paso | Resultado |
|---|---|
| Diagnóstico producción (solo lectura) | PostgreSQL 18.7 (Neon), 6 migraciones registradas (0000–0005), 48 pedidos (30 received, 10 ready_for_pickup, 8 delivered), 81 ítems, 16 comisiones legadas, 24 clientes, 11 usuarios, 14 comercios, 37 productos. |
| `pg_dump` 18.7 en vivo (`-Fc`) | 8.957.342 bytes, SHA-256 `543042a3…f57b`, 16,5 s. |
| `pg_restore --exit-on-error` en PostgreSQL 18.7 aislado | 1,9 s; conteos idénticos al origen. |
| `scripts/upgrade-production-schema.mjs` sobre la copia | 1,2 s; `drizzle.__drizzle_migrations` 6 → 21 (registra 0006 verificando sus objetos); segunda pasada idempotente (`esquema compatible; no se cambiaron datos`). |
| `scripts/backfill-financial-ledger.mjs --apply` | 8 entregados → 72 `financial_movements`, 8 `order_commerce_financials`; legado intacto; segunda pasada `processedOrders: 0`. |
| `dist/boot.js` sobre la copia actualizada | `/api/health` → `200 {"ready":true}`; login admin de ensayo OK; `settlement.runReconciliation` → `ok=true`, `checkedOrders=3`, `issuesCount=0`, `alertsCreated=0`; `admin.dashboard` y `admin.commissions` → 200. |
| Credenciales push | FCM OAuth 200 + `messages:send` `validate_only` con token ficticio → `INVALID_ARGUMENT` (credenciales/API OK); APNs producción con token ficticio → `BadDeviceToken` (clave/Key ID/Team ID/tópico OK). No se notificó a ningún usuario real. |

Los archivos de dump y las bases locales de ensayo se eliminaron al terminar. La base de producción no recibió escrituras.

## 2. Pruebas en dispositivos físicos (T01–T47 y T31–T34)

### 2.1 Recursos necesarios (solicitar al usuario)

| Recurso | Detalle |
|---|---|
| Android físico | Al menos 2 equipos (p. ej. Android 12 y 14), con Google Play Services y Chrome actualizado; aceptar instalación de APK firmado. |
| iPhone físico | Al menos 1–2 equipos (iOS 16+), cuenta Apple/TestFlight o instalación de desarrollo; aceptar perfil de desarrollo. |
| FCM | Proyecto Firebase y `FIREBASE_SERVICE_ACCOUNT_JSON` (cuenta de servicio con permiso de envío FCM v1). |
| APNs | Clave `.p8` de Apple (Key ID, Team ID, Bundle ID) y variables `APNS_*` configuradas en el backend. |
| Backend de pruebas | URL pública HTTPS del entorno de staging (Render) con `NODE_ENV=production`, DB de staging y `APP_SECRET` de staging. Credenciales de prueba de admin, comercio, repartidor y cliente. |
| Otros | Cuenta de Google Maps/geocodificación si se valida geocodificación inversa; acceso al panel de Render para validar reinicio, despliegue y `APP_SECRET` con gracia. |

### 2.2 Preparación

1. Instalar la app en cada dispositivo (APK/TestFlight) apuntando al backend de staging.
2. Registrar un dispositivo por rol (cliente, comercio, repartidor, admin) y verificar que los tokens quedan en `device_tokens` (no se mezclan entre cuentas al cerrar sesión).
3. Activar permisos de ubicación (mientras se usa y siempre) y notificaciones.
4. Preparar pedidos de prueba con productos de 3 comercios, productos por kg y un pedido prepagado.

### 2.3 Guion de pruebas

Ejecutar cada fila de la matriz T01–T47 del `docs/PLAN_INTEGRAL_PRODUCCION.md` en al menos un Android
y un iPhone, registrando: dispositivo, SO, versión de app, resultado (OK/FALLA), evidencia (captura o video)
y observaciones. Puntos críticos por bloque:

| Bloque | Pruebas | Qué observar |
|---|---|---|
| Pedidos y pagos | T01–T08, T14–T19 | Estados de pago, comprobante rechazado con reintento, rechazo parcial/total, devolución, idempotencia con doble toque, recálculo por precio/stock/mínimo, kg decimales. |
| Concurrencia y bloqueos | T09–T13, T21–T22, T27 | Un solo repartidor gana la aceptación simultánea; segundo pedido bloqueado; doble asignación admin bloqueada; pedido cancelado no avanza; doble entrega no duplica ganancia; liquidación simultánea no paga dos veces. |
| Evidencia y comisiones | T23–T30 | Confirmación de recepción guardada; reporte de problema crea incidencia; cambio de comisión no altera historial; desactivación de repartidor conserva historial; producto vendido archivado. |
| GPS y segundo plano | T31–T34 | GPS denegado muestra aviso y permite dirección alternativa; al recuperar permiso vuelve la posición; con app en segundo plano y pantalla bloqueada el seguimiento continúa o se recupera al volver; cambio de cuenta no muestra datos/avisos de la cuenta anterior. |
| Resiliencia | T35–T40 | Reinicio del backend conserva pedidos y el outbox reentrega; reclamo visible en admin; baja de cuenta completa; fallo de push reintenta sin duplicar; fallo al guardar configuración no deja cambios parciales; restauración (sección 1). |
| Matriz v2 | T41–T47 | Permisos por rol sin IDOR; rechazo parcial en 3 negocios con sumas exactas; periodo de liquidación en hora local; entrega duplicada no duplica asientos; redondeo half-up; migración desde copia de producción; diferencia de 1 centavo detectada y bloqueada. Varios de estos quedaron cubiertos por pruebas automatizadas (ver informe §11), pero deben repetirse como humo en staging con datos reales de dispositivos. |
| Notificaciones reales | T38 y flujos de §11 | Push FCM (Android) y APNs (iPhone) llegan con la app cerrada, en segundo plano y en primer plano; tocar la notificación abre la pantalla/rol correcto; no llegan avisos cruzados entre cuentas ni a repartidores desactivados. |

### 2.4 Evidencia a entregar por el usuario/tester

- Planilla con una fila por prueba × dispositivo: `ID | dispositivo | SO | fecha | resultado | evidencia | notas`.
- Capturas/videos de GPS en segundo plano y de notificaciones FCM/APNs en ambos sistemas.
- Registro de logs del backend durante las pruebas (sin secretos) para verificar reintentos del outbox y ausencia de duplicados.
- Fecha y firma de aceptación; cualquier FALLA vuelve a la lista de bloqueo de producción.

## 3. Runbook de despliegue a producción

**Estado: ejecutado el 29-dic-2026** (commit `0a1d563` en GitHub → deploy Render; backup previo `pg_dump` 18.7 con SHA-256 `f139b4ae…4d22`; esquema 6→21 migraciones y backfill 72 movimientos/8 snapshots aplicados en Neon; `/api/health` producción `200 {"ready":true}`; conciliación `ok=true`, 3 pedidos revisados, 0 diferencias; 45 movimientos legados de 5 pedidos quedan marcados `requires_reconciliation` para revisión administrativa). El runbook se conserva para futuras ventanas:

Estado actual de Neon producción: 6 migraciones registradas (0000–0005), sin tablas de 0014–0020. El código nuevo está en el repositorio local sin commits; el ensayo completo sobre copia real de producción ya pasó (ver §1.3 y el informe §12).

**Variables requeridas en Render (nombres):** `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_PASSWORD`, `APNS_BUNDLE_ID`, `APNS_KEY_ID`, `APNS_KEY_P8`, `APNS_TEAM_ID`, `APP_ID`, `APP_SECRET`, `DATABASE_URL`, `FIREBASE_SERVICE_ACCOUNT_JSON`, `NEUROAPI_KEY`, `OWNER_UNION_ID` (opcionales: `APNS_USE_SANDBOX`, `SCHEDULER_INTERVAL_MS`, `OUTBOX_INTERVAL_MS`, `APP_SECRET_PREVIOUS`, `APP_SECRET_PREVIOUS_EXPIRES_AT`). Cargar los valores directamente en Render; no versionarlos.

**Orden recomendado (ventana de mantenimiento):**

1. Confirmar la contraseña real del administrador: la `ADMIN_PASSWORD` del `.env` no coincide con el hash del admin actual en producción (no se cambió nada). Si se quiere fijar la del `.env`, actualizarla con un script controlado; si no, dejar la actual y corregir la variable.
2. Crear un backup manual/snapshot en Neon y guardar su fecha UTC (inicio de RPO).
3. Aplicar el esquema a producción (idempotente, transaccional):
   ```
   DATABASE_URL="<neon producción>" NEUROAPI_KEY="<real>" node scripts/upgrade-production-schema.mjs
   ```
   Verificar que termina con `actualizado; comercios y pedidos existentes conservados`.
4. Backfill del libro financiero:
   ```
   DATABASE_URL="<neon producción>" node scripts/backfill-financial-ledger.mjs
   DATABASE_URL="<neon producción>" node scripts/backfill-financial-ledger.mjs --apply
   DATABASE_URL="<neon producción>" node scripts/backfill-financial-ledger.mjs
   ```
   La última pasada debe informar `ordersMissingLedger: 0` y `processedOrders: 0`.
5. Desplegar el código nuevo en Render (commit/push o botón Deploy). Esperar `/api/health` → `{"ready":true}`.
6. Con una sesión admin válida ejecutar `settlement.runReconciliation` desde `/admin/liquidaciones` y confirmar `ok=true`, `issuesCount=0`; revisar `/admin` (bloque financiero) y `/admin/liquidaciones`.
7. Prueba de humo: login de los 4 roles, pedido de prueba en staging/producción controlada, verificar envío de push con dispositivo registrado y revisar logs (`outbox`, `[realtime]`, `[schema-upgrade]`, sin secretos).
8. Si algo falla: detener despliegue; restaurar el snapshot de Neon en base aislada, ejecutar conciliación y comparar contra el backup (procedimiento §1.2).
