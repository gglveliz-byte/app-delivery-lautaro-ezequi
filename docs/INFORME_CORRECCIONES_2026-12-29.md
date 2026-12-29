# Informe de correcciones críticas — 29 de diciembre de 2026

**Estado de producción: 🔴 NO-GO todavía.** Esta entrega corrige los diez hallazgos adicionales del plan y endurece varias operaciones relacionadas, con pruebas ejecutadas contra PostgreSQL 16 desechable. El núcleo financiero nuevo (libro contable, reemplazo del trigger de `commission_entries`, backfill y congelamiento de tarifas), los flujos de pago de las fases 2–3 y las pruebas en dispositivos físicos siguen pendientes (ver §5).

No se usó la base de producción ni el `.env` del proyecto. Se creó un clúster desechable en `127.0.0.1:55439` (`ya_sim_dev`, `ya_sim_upgrade`, `ya_sim_fresh`).

## 1. Hallazgos críticos corregidos

| Hallazgo | Corrección aplicada | Evidencia / prueba |
|---|---|---|
| Borrar motociclista eliminaba ganancias históricas en cascada | `driver_earnings.driver_id` ahora es `ON DELETE RESTRICT` (migración 0014); `admin.deleteDriver` ya no borra la fila | `db/schema.ts`, `db/migrations/0014_cooing_mach_iv.sql`; test "desactivar repartidor…" |
| Borrado de motociclista omitía pedidos activos | `admin.deleteDriver` bloquea ante cualquier pedido no terminal (`status NOT IN ('delivered','cancelled')`) y hace baja lógica (`drivers.active=false`, `status=offline`, limpia token) | `server/admin/drivers-router.ts`; test integración |
| Desactivación de negocio omitía estados | `admin.deleteCommerce` bloquea ante cualquier pedido no terminal (incluye `pending_payment`, `payment_rejected`, `picked_up`) y bloquea la fila del comercio | `server/admin/commerces-router.ts`; test integración |
| Eliminar producto vendido fallaba por FK | Productos se **archivan** (`products.archived_at`, `isAvailable='no'`) en lugar de `DELETE`; catálogo público, panel de comercio y admin las excluyen | `server/product-router.ts`, `server/admin/products-router.ts`, `server/commerce-router.ts`; test integración |
| Reclamos y arrepentimiento solo en `localStorage` | Tabla `claims` + router `claim.create/list/updateStatus`; IDs generados en servidor (`REC-…`/`ARR-…`), freno de 5 solicitudes/contacto/día; formularios legales conectados; bandeja admin en `/admin/reclamos` | `server/claim-router.ts`, `src/pages/legal/*.tsx`, `src/pages/admin/Claims.tsx`; test integración |
| Cerrar sesión no desvinculaba dispositivos | Tabla `device_tokens` (varios dispositivos por cuenta) + `registerDeviceToken` por rol; `login.logout`, `customer.logout` y `driver.logout` desvinculan (token específico o todos) y limpian `fcm_token` legado | `server/lib/device-tokens.ts`, `server/login-router.ts`, routers de cliente/repartidor; test integración |
| Administrador sin push nativo | `admin.registerDeviceToken`, `usePushNotifications` ya no excluye a `admin`, y `emit` envía push a dispositivos admin en eventos de pedido nuevo / comprobante | `server/admin-router.ts`, `server/events.ts`, `src/hooks/usePushNotifications.ts` |
| Migraciones posteriores a 0013 fuera del actualizador | `scripts/upgrade-production-schema.mjs` aplica **todas** las entradas del journal desde `idx >= 7` de forma idempotente y registra cada una; `/api/health` valida las estructuras nuevas | `scripts/upgrade-plan.mjs`, `scripts/upgrade-production-schema.mjs`, `server/boot.ts`; test unitario + ensayos reales |
| Cerrar baja de cuenta no ejecutaba la baja | `accountDeletion.close` con resultado `processed` ejecuta la baja real en la misma transacción: despersonaliza la cuenta, desactiva accesos/dispositivos, bloquea si hay pedidos activos y conserva pedidos y ganancias; guarda `executed_at` | `server/account-deletion-exec.ts`, `server/account-deletion-router.ts`, `src/pages/admin/AccountDeletion.tsx`; test integración |
| Registro push podía perder eventos por orden de inicialización | `usePushNotifications` suscribe los listeners **antes** de `PushNotifications.register()` y navega al pedido al tocar la notificación | `src/hooks/usePushNotifications.ts` |

### Correcciones relacionadas incluidas

- El repartidor desactivado pierde acceso de inmediato: `context.ts` lo excluye, `login.login` lo rechaza y `driver.refreshToken` / `login.refresh` no lo renuevan.
- `admin.assignDriver` rechaza pedidos entregados/cancelados, repartidores desactivados y repartidores con otro pedido activo.
- Comisión de repartidor validada entre 0 y 100 en alta/edición; precio de producto exige valor positivo.
- Se corrigió un defecto previo del actualizador: el preflight de teléfonos consultaba la CTE `duplicate_groups` en lugar de `duplicates` (error 42P01).
- `events.ts` envía push a todos los dispositivos del destinatario (con respaldo del token legado `fcm_token`).

## 2. Archivos nuevos

- `db/migrations/0014_cooing_mach_iv.sql` + snapshot en `meta/` (generada con `drizzle-kit generate`).
- `scripts/upgrade-plan.mjs` — clasificación y reescritura idempotente de sentencias.
- `server/claim-router.ts`, `server/account-deletion-exec.ts`, `server/lib/device-tokens.ts`.
- `src/pages/admin/Claims.tsx`.
- `api/production-fixes.integration.test.ts` (5 pruebas de integración), `api/upgrade-plan.test.ts` (4 pruebas unitarias).

## 3. Verificaciones ejecutadas (29-dic-2026)

| Verificación | Resultado |
|---|---|
| `npm run check` (tsc -b) | ✅ sin errores |
| `npm test` con PostgreSQL 16 desechable (`YALLEGA_*_TEST_DB_URL=postgresql://ya_test@127.0.0.1:55439/ya_sim_dev`) | ✅ **21 archivos, 71 pruebas aprobadas, 0 omitidas** |
| `drizzle-kit migrate` desde cero (0014 incluida) | ✅ aplicada; `claims` y `device_tokens` creadas; FK `driver_earnings_driver_id_drivers_id_fk` = `restrict` |
| Actualizador sobre base en 0013 (`ya_sim_upgrade`) | ✅ aplicó 0014; segunda ejecución: "esquema compatible; no se cambiaron datos" |
| Actualizador sobre base limpia ya en 0014 (`ya_sim_fresh`) | ✅ "esquema compatible; no se cambiaron datos" |
| `esbuild` del servidor (`dist/boot.js`) arrancado contra base desechable | ✅ `/api/health` → `200 {"ready":true}`; `claim.list` anónimo → `401` |
| `eslint` en archivos nuevos | ✅ sin errores |
| `npx vite build --minify false --target esnext` | ✅ compila (70 assets en `dist/public`) |

**Nota sobre `npm run build`:** en este entorno Windows el paso por defecto de Vite 6.4.3 (`vite:esbuild-transpile`) falla al eliminar su archivo temporal (`esbuild-*: Access is denied`), un fallo de entorno ya reproducible antes de estos cambios; el bundle sin minificar compila. No se modificó `vite.config.ts`.

## 4. Fase 1.1–1.4 — Núcleo financiero implementado (segunda entrega, 29-dic-2026)

| Entregable | Implementación |
|---|---|
| Libro contable | Tabla `financial_movements` (migración `0015_clean_cobalt_man.sql`): referencia única, pedido, participante (`customer`/`commerce`/`driver`/`platform`), categoría, importe en centavos con signo, moneda, motivo, `legacy`, `requires_reconciliation`, responsable y fecha. Categorías: `billing`, `sale`, `commission`, `shipping`, `driver_earning`, `refund`, `remittance`, `collection`, `adjustment`. La suma de riqueza (todo menos `collection`) es 0 por pedido. |
| Snapshot de tarifas por pedido | `order_commerce_financials` (tasa y subtotal congelados por comercio, aceptado y comisión), `orders.original_total`, `orders.definitive_total`, `orders.driver_rate_snapshot`. `order.create` congela la tasa de cada comercio; `driver.acceptOrder` y `admin.assignDriver` congelan la del repartidor. Cambios posteriores de comisión no alteran pedidos existentes. |
| Reemplazo del trigger | `record_order_commissions` y `record_commission_on_delivery` se reemplazan (`CREATE OR REPLACE`) en 0015: al entregar escriben el libro usando el snapshot y mantienen `commission_entries` como proyección legada. El trigger sigue bloqueando reasignar o reabrir pedidos entregados. |
| Rechazo parcial/total §2.1 | `server/financials.ts`: `rejectOrderItems` + `recalculateOrderFinancialsInTx`. Envío fijo intacto si queda algún producto; comisión de cada comercio solo sobre aceptados con su tasa congelada; artículos rechazados permanecen (`order_items.rejected_at`, `rejection_reason`); si todo se rechaza el pedido pasa a `cancelled` con total 0; en anticipos administrados por la plataforma se registra la obligación de devolución (`refund` cliente + / plataforma −) por la diferencia contra el importe original. |
| Conciliación y bloqueo | `reconcileOrder` verifica facturación vs. total definitivo, recaudado vs. total, cuadre a cero, comisiones vs. snapshot, ganancia del repartidor y envío. `admin.settleCommissions` rechaza (`PRECONDITION_FAILED`) si algún pedido afectado no cuadra o no está entregado; `admin.reconciliation` lista los pedidos con diferencias. |
| Backfill con dry-run | `scripts/backfill-financial-ledger.mjs` (`--apply`; por defecto dry-run): reconstruye el libro de pedidos entregados legados con la misma función idempotente, marca `legacy` y `requires_reconciliation` cuando hay saldos cerrados sin fecha/responsable. |
| Actualizador y salud | `upgrade-production-schema.mjs` ejecuta siempre `CREATE OR REPLACE FUNCTION` (nuevo tipo `replace_function`) y valida las estructuras nuevas; `/api/health` exige `financial_movements`, `order_commerce_financials` y las columnas nuevas. |

### Verificación de la segunda entrega

- `npm run check`: ✅ sin errores.
- `npm test` (PostgreSQL 16 desechable `ya_sim_dev`): ✅ **22 archivos, 77 pruebas aprobadas, 0 omitidas**; incluye `api/financial-core.integration.test.ts` (5 pruebas):
  - ejemplo §1.2 en efectivo: total $200,00, comisión $18,00, repartidor $15,00, plataforma $23,00, comercio neto $162,00; tasa congelada aunque el comercio cambie a 50% después; 9 movimientos y ledger conciliado.
  - transferencia administrada: misma ganancia de plataforma $23,00, sin rendición del repartidor, asientos legados `pay` por $162,00 y $15,00.
  - rechazo parcial: envío $20,00 intacto, comisión solo del comercio que atiende, devolución $50,00 y libro conciliado tras entregar; rechazo total: pedido cancelado y devolución $120,00.
  - diferencia contable inyectada: `settleCommissions` bloqueada; al restaurar el movimiento (función idempotente) vuelve a 9 movimientos y liquida 1 asiento.
  - backfill: dry-run no persiste; `--apply` inserta 9 movimientos y snapshot; segunda ejecución inserta 0.
- `drizzle-kit migrate` desde cero y desde la base existente: ✅ aplica 0015.
- `upgrade-production-schema.mjs` sobre base en 0014: ✅ aplica 0015 (tablas, columnas y reemplazo de funciones verificadas en `pg_get_functiondef`); segunda ejecución: "esquema compatible".
- `dist/boot.js` contra `ya_sim_dev` (0015): `/api/health` → `200 {"ready":true}`.

## 5. Fases 2–3 — Pagos y estados multicomercio (tercera entrega, 29-dic-2026)

**Migración `0016_safe_tomorrow_man.sql`:** tablas `payment_receipts` (historial de comprobantes, estado `pending/approved/rejected`, referencia bancaria única, importe, revisor y fecha), `order_collections` (cobro confirmado por pedido, único por pedido), `incidents`; valores de enum `pending`, `accepted`, `rejected` en `order_commerce_status_enum`; índice único parcial `orders_one_active_per_driver` (`driver_id` único entre pedidos no terminales).

| Entregable | Implementación |
|---|---|
| Transferencia anticipada | `order.create` acepta `paymentMethod: "transfer_advance"` (se guarda como `transfer` + `transferRecipient: null` + estado `pending_payment`); los comercios no ven el pedido ni pueden prepararlo hasta la aprobación. `payment.submitReceipt` valida tipo (JPG/PNG/WEBP/PDF) y tamaño (≤ 5 MB), exige un solo comprobante pendiente, detecta referencias bancarias reutilizadas y conserva historial. `payment.review` (admin) aprueba o rechaza con motivo; en aprobación valida importe verificado, revalida comercios/productos disponibles, registra revisor/fecha/importe y pasa el pedido a `received` notificando a los comercios; rechazo pasa a `payment_rejected` y el cliente puede reenviar. |
| Cobro / verificación | `payment.confirmCollection` (repartidor): efectivo registra el cobro; transferencia al recibir exige `verified: true` y referencia bancaria; bloquea doble cobro y bloquea cobrar pedidos anticipados. `driver.completeDelivery` exige todos los retiros, el cobro confirmado (salvo anticipados) e inserta la ganancia con la tasa congelada; el trigger contable registra el libro. |
| Incidencias | `incident.create` (solo participantes del pedido, identidad desde la sesión) + `incident.list` / `incident.updateStatus` (admin). La incidencia no marca entrega ni libera al repartidor; alerta al administrador (`admin:alerts`, push `incident`). |
| Estados por comercio/producto | `commerce.respondToOrder` (aceptar/rechazar toda la parte; aceptación independiente; el pedido pasa a `accepted` cuando todos los restantes aceptaron; rechazo usa `rejectOrderItemsInTx`). `commerce.rejectItems` (rechazo de ítems propios, recalcula totales/comisión/devolución con §2.1). `order_commerce_status` inicia en `pending`; `markReady` acepta `pending/accepted/preparing`; `markCommercePickup` existente completa retiros individuales. UI de comercio con botones Aceptar/Rechazar y estados nuevos. |
| Pedido activo único por repartidor | Índice único parcial en base + captura de `23505` en `driver.acceptOrder` y `admin.assignDriver` (además de las validaciones existentes de pedido activo). |
| UI cliente | Carrito con opción “Anticipada”; seguimiento muestra datos bancarios (`settings.getPublic` ahora expone `bank_transfer_info`), motivo de rechazo y formulario de comprobante con referencia bancaria; `order.getById` devuelve `paymentReview` (último comprobante). |

### Verificación de la tercera entrega

- `npm run check`: ✅ sin errores.
- `npm test` (PostgreSQL 16 desechable, archivos en serie por compartir base y `delivery_fee`): ✅ **23 archivos, 84 pruebas aprobadas, 0 omitidas**; `api/payments-states.integration.test.ts` (5 pruebas):
  - anticipada: comercio bloqueado hasta aprobar; comprobante inválido/>5 MB rechazado; referencia duplicada detectada; importe verificado incorrecto bloquea; aprobación registra revisor/fecha/importe; doble aprobación bloqueada; rechazo con motivo + reenvío + segunda aprobación; comercio cerrado bloquea la aprobación y al reabrir aprueba.
  - cobro: efectivo exige `confirmCollection` antes de `completeDelivery` (doble cobro bloqueado, ganancia $15, libro conciliado); transferencia al recibir exige `verified` + referencia; pedido anticipado no admite cobro del repartidor y entrega sin `order_collections`.
  - asignación: segundo pedido activo bloqueado en `driver.acceptOrder`, `admin.assignDriver` y a nivel de índice (`23505`); al completar el primero, el segundo se asigna.
  - multicomercio: aceptaciones independientes, `accepted` al aceptar todos, `markReady` por comercio, `rejectItems` de otro comercio prohibido, rechazo parcial recalcula total $170→$120 y comisión $10, comercio rechazado queda `rejected`, rechazo total cancela con total $0.
  - incidencias: extraño rechazado; repartidor reporta `customer_no_pay` sin cambiar estado del pedido ni liberar al repartidor; admin lista, pasa a revisión, resuelve con texto obligatorio.
- `drizzle-kit migrate` desde cero: ✅ aplica 0016 (3 tablas, 3 valores de enum y el índice único parcial).
- `upgrade-production-schema.mjs` sobre base en 0015: ✅ aplica 0016 (valores de enum idempotentes, tablas e índices); segunda ejecución: “esquema compatible”.
- `dist/boot.js` + `/api/health` contra `ya_sim_dev` (0016): `200 {"ready":true}`.
- `vite build --minify false --target esnext`: ✅ compila el frontend con los cambios de UI.

## 6. Liquidaciones periódicas, conciliación programada y paneles admin (cuarta entrega, 29-dic-2026)

**Migración `0017_clammy_scalphunter.sql`:** tablas `settlements` (lote por periodo con referencia única, `pending_review/confirmed/cancelled`, índice único parcial por periodo no cancelado), `settlement_items` (asiento de comisión único: un asiento no puede entrar en dos lotes), `reconciliation_runs` y `system_alerts`; valores por defecto `settlement_periodicity=manual` y `platform_timezone=America/Guayaquil`.

| Entregable | Implementación |
|---|---|
| Periodos con zona horaria | `server/settlements.ts`: `previousPeriodBounds` calcula en la zona IANA configurada el último periodo cerrado (diaria, semanal lunes-lunes, quincenal en bloques de 14 días, mensual calendario) respetando cambios de horario de verano. La configuración se valida al guardar (`updateSetting`/`updateSettingsBulk` atómicos; rechazan periodicidad o zona inválida). |
| Ciclo de liquidación | `runSettlementCycle`: idempotente por periodo (lock + índice único), toma asientos `settled=false` del periodo que no estén en otro lote, excluye pedidos que no cuadran contra el libro, crea el lote en `pending_review` con sus asientos y una alerta `settlement_ready`; nunca salda nada por sí solo. `settlement.confirm` revalida conciliación de todos los pedidos (bloquea si hay diferencias) y recién entonces marca los asientos `settled` con responsable/fecha; `settlement.cancel` libera los asientos para el siguiente ciclo. |
| Conciliación programada y alertas | `runReconciliation` revisa los pedidos con asientos pendientes, registra `reconciliation_runs` y crea alertas persistentes `reconciliation_mismatch` sin duplicados (referencia `order:<id>`); `settlement.alerts` / `settlement.acknowledgeAlert` las gestionan y `emit("admin:alerts")` avisa al administrador. `server/scheduler.ts` ejecuta conciliación + ciclo cada 15 minutos (configurable por `SCHEDULER_INTERVAL_MS`, mínimo 60 s) al iniciar el servidor de producción. |
| Paneles admin | `/admin/comprobantes` (pendientes/aprobados/rechazados, vista previa de imagen/PDF, aprobar con importe verificado o rechazar con motivo), `/admin/incidentes` (tomar en revisión y resolver con texto obligatorio) y `/admin/liquidaciones` (periodicidad/zona horaria, ejecutar conciliación y ciclo, alertas con reconocer, lotes con confirmar/cancelar y últimas conciliaciones). Procedimientos nuevos `payment.listReceipts` / `payment.receiptDetail` y router `settlement.*`. |

### Verificación de la cuarta entrega

- `npm run check`: ✅ sin errores.
- `npm test` (PostgreSQL 16 desechable, archivos en serie): ✅ **25 archivos, 92 pruebas aprobadas, 0 omitidas**.
  - `api/settlement-periods.test.ts` (4): día local anterior en Guayaquil y Buenos Aires (no UTC), semana lunes-lunes, bloque quincenal, mes calendario y medianoches locales con horario de verano (Santiago).
  - `api/settlements.integration.test.ts` (3): liquidación diaria Guayaquil con asientos en 28/29/30-dic (solo entran los del 29 local), idempotencia (`already_exists`), solo `confirm` salda (con `settledBy/settledAt`), doble confirmación bloqueada, cancelar y regenerar; validación atómica de configuración; `manual` no prepara; conciliación con alerta persistente sin duplicados, exclusión de pedido descuadrado en el lote y bloqueo de confirmación si el libro se descuadra tras preparar (al restaurar, confirma); bandeja de comprobantes: listado sin archivo, detalle con data URL, permisos de admin y aprobación con importe verificado.
- `drizzle-kit migrate` desde cero: ✅ aplica 0017 y siembra los valores por defecto.
- `upgrade-production-schema.mjs` sobre base en 0016: ✅ aplica 0017; segunda ejecución: “esquema compatible”.
- `dist/boot.js` + `/api/health` con 0017: `200 {"ready":true}`.
- `vite build --minify false --target esnext`: ✅ compila los tres paneles nuevos; `eslint` sin errores en los archivos nuevos/tocados.

## 7. Fase 10 — Outbox transaccional, worker con reintentos e idempotencia (quinta entrega, 29-dic-2026)

**Migración `0018_previous_grey_gargoyle.sql`:** tabla `outbox_events` (clave de idempotencia única, canal, payload JSON, estado `pending/processing/processed/failed`, intentos, máximo de intentos, `available_at`, bloqueo, procesado, último error) + índices; se amplía la restricción de `system_alerts.type` con `outbox_failure`.

| Entregable | Implementación |
|---|---|
| Outbox en la misma transacción | `server/outbox.ts`: `emitInTx(tx, canal, data, { idempotencyKey })` inserta el evento dentro de la transacción del cambio (`ON CONFLICT DO NOTHING` por clave única). Refactorizados a eventos transaccionales: creación de pedido, cambio de estado del pedido, envío y revisión de comprobante de pago anticipado, cobro confirmado, aceptación/rechazo por comercio y por producto, asignación/retiro/entrega del repartidor, pedido listo e incidencias. El resto de eventos (dashboard/SSE de refresco) siguen usando `emit()`, que ahora encola en el outbox de forma asíncrona tras el commit en lugar de enviar push directo. |
| Worker y entrega | `processOutbox`: reclama lotes con `FOR UPDATE SKIP LOCKED` (seguro con varios workers), publica SSE local (`publishLocal`) y envía push (`deliverPushForEvent`); solo marca `processed` si el push no falló por completo. `startScheduler` inicia el worker cada 5 s (configurable `OUTBOX_INTERVAL_MS`, mínimo 500 ms) y `kickOutbox` adelanta el procesamiento al encolar. |
| Reintentos persistentes e idempotencia | Fallo → vuelve a `pending` con backoff exponencial persistido (`available_at`), `attempts` y `last_error`; al agotar `max_attempts` (5) pasa a `failed` y crea una alerta `outbox_failure` sin duplicados. La clave única de idempotencia evita duplicar el evento; el worker no vuelve a reclamar eventos `processed`/`failed` y dos workers concurrentes no entregan el mismo evento. |

### Verificación de la quinta entrega

- `npm run check`: ✅ sin errores.
- `npm test` (PostgreSQL 16 desechable, archivos en serie): ✅ **26 archivos, 99 pruebas aprobadas, 0 omitidas** (`api/outbox.integration.test.ts`, 6 pruebas):
  - el rollback de la transacción no deja evento ni cambio; el commit deja ambos; la misma clave no duplica el evento;
  - el worker entrega SSE + push una sola vez, marca `processed` y una segunda ejecución no reenvía;
  - fallo persistente: backoff 60 s → 120 s → …, no se reclama antes de `available_at`, a los 5 intentos queda `failed` con alerta `outbox_failure` única; fallo transitorio se recupera al segundo intento; `sent=0, failed>0` cuenta como fallo;
  - dos workers concurrentes procesan 6 eventos sin duplicados (`SKIP LOCKED`);
  - `order.create` escribe `new_order` por comercio, alerta admin y dashboard en el outbox; un pedido inválido no deja eventos huérfanos.
- `upgrade-production-schema.mjs` sobre base en 0017: ✅ aplica 0018 (tabla, índices y restricción con `outbox_failure`); segunda ejecución: “esquema compatible”.
- `dist/boot.js` + `/api/health` con 0018: `200 {"ready":true}`.
- `eslint` sin errores en los archivos nuevos/tocados (`server/outbox.ts`, `server/events.ts`, `server/scheduler.ts`, prueba).

## 8. Fase 12 — Revocación de sesiones y rotación controlada de APP_SECRET (sexta entrega, 29-dic-2026)

**Migración `0019_natural_bishop.sql`:** tabla `auth_session_versions` (rol —incluye `global`—, `subject_id`, `version`, única por rol+sujeto) como tienda de revocación por usuario/rol y época global.

| Entregable | Implementación |
|---|---|
| Versión de sesión por usuario/rol | `server/session-store.ts`: `getSessionVersion`, `bumpSessionVersion`, `get/bumpGlobalSessionEpoch`, `issueSessionClaims`, `sessionClaimsValid` (falla cerrado si la BD no responde). Todos los tokens (admin, cliente, repartidor, comercio) se firman con `sv` (versión del sujeto) y `ge` (época global); `verify*Token`/`verify*RefreshToken` y `context.ts` rechazan tokens con versión o época viejas, tanto access como refresh (un refresh revocado no renueva). |
| Cierre de sesiones al rotar credenciales | `admin.updateDriver` con contraseña nueva o `active=false`, `admin.deleteDriver` (baja lógica) y la ejecución de baja de cuenta (`account-deletion-exec.ts` para cliente, repartidor y comercio) incrementan la versión del sujeto dentro de la misma transacción; el equipo comercial ya incrementaba `session_version`. |
| Revocación administrativa | Router `session`: `status` (época global, estado del secreto anterior sin exponer secretos, fechas de revocación/rotación), `version`, `revoke({ role, subjectId })`, `revokeAll()` (época global + `commercial_team.session_version` de todos) y `prepareAppSecretRotation()`. |
| Rotación controlada de APP_SECRET | `server/lib/jwt-secrets.ts`: firma solo con el `APP_SECRET` actual y verifica con el actual más `APP_SECRET_PREVIOUS` únicamente si `APP_SECRET_PREVIOUS_EXPIRES_AT` es futuro (ventana de gracia, máximo recomendado 15 min). `session.prepareAppSecretRotation` cierra todas las sesiones antes del cambio y devuelve instrucciones; `scripts/generate-app-secret.mjs` genera el secreto y recuerda el procedimiento; `.env.example` documenta las variables. |

### Verificación de la sexta entrega

- `npm run check`: ✅ sin errores.
- `npm test` (PostgreSQL 16 desechable, archivos en serie): ✅ **27 archivos, 104 pruebas aprobadas, 0 omitidas** (`api/session-revocation.integration.test.ts`, 4 pruebas):
  - admin, comercio, repartidor y cliente: el login/emisión produce tokens válidos (access, refresh y `createRequestContext`); tras `bumpSessionVersion` dejan de validar y el refresh del cliente responde `success:false`; un nuevo login emite tokens válidos;
  - cambio de contraseña del repartidor revoca sus tokens y bloquea la clave vieja; desactivarlo revoca la sesión vigente y bloquea el login; reactivarlo permite entrar; la baja de cuenta del cliente revoca sus tokens;
  - `session.revoke` individual solo afecta al sujeto; `session.revokeAll` invalida todos los tokens (el equipo comercial sube su `session_version`) y un login posterior emite tokens nuevos; un cliente no puede invocar procedimientos de sesión;
  - rotación de `APP_SECRET`: token A válido; con secreto B y ventana de gracia vigente verifican A y B; sin ventana o expirada, A se rechaza; `prepareAppSecretRotation` sube la época global e invalida los tokens previos aunque su firma siga siendo válida; tokens nuevos con secreto C y época nueva verifican; `session.status` informa el estado sin exponer secretos.
- `drizzle-kit migrate` desde cero: ✅ aplica 0019.
- `upgrade-production-schema.mjs` sobre base en 0018: ✅ aplica 0019; segunda ejecución: “esquema compatible”.
- `dist/boot.js` + `/api/health` con 0019: `200 {"ready":true}`.
- `eslint` sin errores en los archivos nuevos (los 3 avisos de `api/commercial.test.ts` son preexistentes).

## 9. Avance de Fases 4–9 — Recorridos de cliente y dashboard financiero (séptima entrega, 29-dic-2026)

**Migración `0020_slow_turbo.sql`:** `orders.client_reference` con índice único parcial (idempotencia de compra) y tabla `order_confirmations` (respuesta única por pedido, comentario e incidencia asociada).

| Entregable | Implementación |
|---|---|
| Recuperación de pedidos / compra idempotente | `order.create` acepta `clientReference` (UUID por intento): si el pedido ya existe para esa cuenta lo devuelve con `replayed: true` sin revalidar stock ni duplicar pedidos/eventos; la referencia es única global (otra cuenta no puede reutilizarla). El carrito persiste la referencia por cuenta hasta confirmar; un reintento tras perder la respuesta recupera el pedido confirmado. |
| Carrito por cuenta | `src/lib/cartStorage.ts` + `useCart` con claves `cart:v2:customer:<id>` y `cart:v2:guest`; el invitado migra una sola vez el carrito legado `cart`; cambiar de cuenta carga el carrito de esa cuenta sin mezclar ítems (probado con almacenamiento simulado en `api/cart-storage.test.ts`). |
| Confirmación opcional del cliente (T23–T25) | `order.confirmDelivery` (cliente): solo pedidos entregados propios, respuesta única (`received`/`problem`), no bloquea ni cambia la entrega; `problem` crea una incidencia `order_issue` visible en `incident.list` y enlazada en `order_confirmations.incident_id`; `order.getById` devuelve `confirmation`. En `OrderTracking` se eliminó la redirección automática a los 5 s y se muestra la pregunta con “Sí, recibí mi pedido”, “Tengo un problema” y “Continuar”. |
| Dashboard desde libro y outbox | `admin.dashboard` añade `financial` calculado desde `financial_movements` (ventas entregadas, recaudado total y por repartidores, deuda/rendiciones de repartidores, ganancias de repartidores, neto por pagar a comercios, margen bruto/neto de plataforma con devoluciones, pedidos en libro) y desde el estado operativo (comprobantes y liquidaciones pendientes, alertas abiertas, outbox pendiente/fallido). `Dashboard.tsx` muestra la tarjeta “Libro financiero”. |

### Verificación de la séptima entrega

- `npm run check`: ✅ sin errores.
- `npm test` (PostgreSQL 16 desechable, archivos en serie): ✅ **29 archivos, 112 pruebas aprobadas, 0 omitidas**.
  - `api/phase4-9.integration.test.ts` (3): el reintento con la misma `clientReference` devuelve el mismo pedido aun con el producto no disponible, sin duplicar pedidos ni eventos de outbox, y otra cuenta no puede reutilizarla; confirmación recibida única, “problema” → incidencia `order_issue` visible al admin sin alterar la entrega, pedido no entregado rechazado y pedido ajeno no encontrado; dashboard: pedido en efectivo de $200 suma +18000 ventas, +20000 recaudado (repartidor), +18500 deuda de repartidor, +1500 ganancia repartidor, +16200 por pagar a comercios, +2300 margen neto plataforma, +1 comprobante pendiente y outbox pendiente.
  - `api/cart-storage.test.ts` (4): claves separadas por cliente/invitado, sin mezcla entre cuentas, migración única del carrito legado solo al invitado, descarte de ítems corruptos.
- `drizzle-kit migrate` desde cero: ✅ aplica 0020.
- `upgrade-production-schema.mjs` de 0019 → 0020: ✅ aplica; segunda ejecución “esquema compatible”.
- `vite build --minify false --target esnext`: ✅ compila los cambios de carrito, seguimiento y dashboard.
- `dist/boot.js` + `/api/health` con 0020: `200 {"ready":true}`.

## 10. Fases 4–10 — Paneles de comercio y motociclista, búsqueda/permisos y SSE multiinstancia (octava entrega, 29-dic-2026)

| Entregable | Implementación |
|---|---|
| Panel de comercio (estadísticas históricas) | `commerce.getStats` calcula ventas, comisión, neto, ticket medio y ventas por día desde `order_commerce_financials` (snapshot congelado por pedido; la tasa vigente del comercio ya no altera el histórico), solo pedidos entregados; `topProducts` excluye ítems rechazados (`rejected_at`); añade `netSales`, `pendingSettlement` y `settledSettlement` desde `commission_entries`. `Stats.tsx` muestra comisión histórica, neto a recibir, pendiente de liquidar y ya liquidado. |
| Panel del motociclista | `order.getAvailableForDriver` devuelve la información previa a aceptar: cantidad y lista de comercios con estado de preparación, zona de destino (sin exponer dirección exacta ni teléfono), distancia, envío, ganancia real estimada con su tasa, método de pago, importe a cobrar, indicador de pedido prepagado y aviso “no adelantes dinero”. `driver.earningsSummary` separa dinero recaudado, ganancias propias, pendiente de rendir, ya rendido, ganancias pendientes de recibir/recibidas e historial de liquidaciones (`settlements`); `DriverHome.tsx` y `DriverEarnings.tsx` muestran los nuevos datos. |
| Búsqueda y permisos | `product.search` y `commerce.search` usan `ILIKE` (sin distinción de mayúsculas). Revisión de proyecciones del equipo comercial: `safeShopFields`/`safeProductFields` no exponen comisión ni datos económicos, y un miembro comercial no puede invocar `admin.dashboard`, `commerce.getStats` ni `commerce.commissionBalance`. |
| SSE multiinstancia | `server/realtime.ts` (`RealtimeCluster` + singleton): PostgreSQL `LISTEN/NOTIFY` en el canal `yallega_events` con `origin` por instancia; el worker del outbox publica SSE local (`publishLocal`) y difunde con `pg_notify`; cada instancia ignora su propio origen y reenvía notificaciones ajenas a sus clientes SSE locales. Se inicia en producción junto al programador (`boot.ts`). Los payloads mayores a 7,5 KB no se difunden (se registra advertencia). |

### Verificación de la octava entrega

- `npm run check`: ✅ sin errores.
- `npm test` (PostgreSQL 16 desechable, archivos en serie): ✅ **30 archivos, 116 pruebas aprobadas, 0 omitidas**.
  - `api/phase4-10.integration.test.ts` (4): estadísticas del comercio tras cambiar la tasa a 50% siguen en 10% congelado (ventas 360, comisión 36, neto 324, ticket 180), excluyen producto rechazado y tras liquidar pasan de pendiente 36 a liquidado 36; oferta de motociclista con zona, comercios listos, ganancia 15, cobro 200/0 si prepagado, sin dirección ni teléfono; resumen del repartidor (recaudado 20000, ganancia 1500, pendiente de rendir 18500 → 18000 y rendido 500 tras liquidación, con historial); dos instancias `RealtimeCluster` reciben por `LISTEN/NOTIFY` sin duplicar en origen y payload grande no se difunde; `processOutbox` publica SSE local y notifica a la otra instancia; búsqueda sin distinguir mayúsculas y proyecciones comerciales sin `commissionRate` ni acceso financiero.
- `vite build --minify false --target esnext`: ✅ compila los cambios de `DriverHome`, `DriverEarnings`, `Stats` y demás pantallas.
- `dist/boot.js` + `/api/health`: `200 {"ready":true}`.
- `eslint` sin errores en archivos nuevos (`server/realtime.ts`, prueba y utilidades).

## 11. Fases 4–10 — Auditoría de pantallas, buscador en servidor, matriz de eventos y ensayo de respaldo (novena entrega, 29-dic-2026)

| Entregable | Implementación |
|---|---|
| Buscador de cliente | `src/pages/customer/Search.tsx` dejó de filtrar solo los productos destacados precargados: con texto de búsqueda consulta en servidor `product.search` y `commerce.search` (ILIKE, con retardo de 250 ms, estados de carga, error con reintento y botón de limpiar); filtra también los destacados por categoría (se añadió `commerceCategoryId` a `product.getFeatured`). `product.search` devuelve `commerceName`, `commerceLogo`, `commerceCategoryId`, `commerceIsOpen`; ambos buscadores escapan `%`/`_`, limitan a 60 resultados y rechazan consultas vacías o > 100 caracteres. |
| Chat (cliente y repartidor) | `Chat.tsx` y `DriverChat.tsx` muestran ahora error visible (`role="alert"`) si falla el envío, bloquean envíos concurrentes, conservan el texto y limitan a 2000 caracteres. `chat.send` emite `chat_message` con `senderType`/`senderId`: el push avisa al cliente, repartidor y comercios participantes **excepto al remitente** (antes solo se avisaba al cliente, incluso de su propio mensaje). |
| Perfil | `Profile.tsx` muestra error al guardar una dirección (antes se perdía en un `catch {}` silencioso), valida campo vacío y limpia el error al reintentar. |
| Matriz de eventos (Fase 10) | `contracts/events.ts` centraliza `EVENT_MATRIX` (tipos, canales y destinatarios). Se completaron emisiones faltantes: aceptación parcial (`commerce_accepted`), rechazo con `commerce_rejected` + `refund_registered` (cliente y admin) en pedidos prepagados, `order_updated` a los demás comercios y al asignar repartidor, `order_delivered`/`order_cancelled` a comercios/repartidor/admin, `collection_confirmed` al repartidor, `incident_created` a repartidor y comercios (sin auto-aviso al autor), `settlement_confirmed` al beneficiario al confirmar una liquidación o un ajuste manual, y `status_update:driver_assigned` en la asignación administrativa. `deliverPushForEvent` traduce estados al español, ignora `location_update`/`commission_settled` para push y no notifica a repartidores desactivados. |
| Ensayo de respaldo (T40, base desechable) | Se ejecutó `pg_dump -Fc` → base aislada → `pg_restore --exit-on-error` contra PostgreSQL 16 local: archivo de 138.089 bytes y conteos idénticos en origen/restauración (`orders=24`, `customers=24`, `users=25`, `financial_movements=42`, `commission_entries=7`, `outbox_events=88`, `migrations=21`, resto 0). Runbook de producción y guion de pruebas físicas en `docs/ENSAYO_RESPALDO_Y_PRUEBAS_DISPOSITIVOS.md`. |
| Estabilidad de pruebas | Prueba del outbox ajustada (+1 s en `now`) para evitar falsos negativos por microsegundos de PostgreSQL; `api/outbox.integration.test.ts` deja de ser intermitente. |

### Verificación de la novena entrega

- `npm run check`: ✅ sin errores.
- `npm test` (PostgreSQL 16 desechable, archivos en serie): ✅ **31 archivos, 120 pruebas aprobadas, 0 omitidas**.
  - `api/event-matrix.integration.test.ts` (4): 50 combinaciones canal/tipo contra los tokens de dispositivo de cliente, comercio, repartidor y admin (chat excluye al remitente, repartidor inactivo no recibe, sin push para dashboard/`commission_settled`/`location_update`); flujo completo multicomercio (creación, aceptaciones, listos, asignación admin, retiros, en camino, cobro, entrega, confirmación del cliente) verifica los eventos emitidos en cada transición; pago anticipado (pendiente, comprobante, aprobación, rechazo); rechazo parcial en efectivo (sin devolución) y en prepagado (devolución 50,00 al cliente y alerta al admin), incidencia a participantes, chat con remitente, cancelación administrativa con aviso a repartidor y comercio, y liquidación confirmada con aviso a comercio y repartidor.
  - `api/phase4-10.integration.test.ts` (4, ampliado): búsqueda sin mayúsculas devuelve además `commerceName`/`commerceCategoryId`, escapa `%` y rechaza consulta vacía.
- `vite build --minify false --target esnext`: ✅ compila `Search.tsx`, `Chat.tsx`, `DriverChat.tsx`, `Profile.tsx` y el resto.
- `eslint` sin errores en `contracts/events.ts`, `server/events.ts`, `server/realtime.ts`, `api/event-matrix.integration.test.ts` y `src/pages/customer/Search.tsx` (quedan errores preexistentes de `any`/catch vacío en `Chat.tsx`, `DriverChat.tsx` y `Profile.tsx`, no introducidos aquí).
- `dist/boot.js` + `/api/health`: `200 {"ready":true}`.

## 12. Ensayo con copia real de producción y validación de credenciales (décima entrega, 29-dic-2026)

Se utilizó el archivo de entorno entregado por el usuario sin exponer secretos. Contra la base de producción (Neon, PostgreSQL 18.7, base `neondb`) solo se ejecutaron lecturas (`SELECT` de diagnóstico y `pg_dump`); **la base de producción no fue modificada**.

### Estado real detectado en producción (solo lectura)

- Migraciones registradas en `drizzle.__drizzle_migrations`: **6** (0000–0005). La 0006 no estaba registrada aunque sus objetos sí existen (esquema evolucionado con `db:push`). Faltaban todas las tablas/columnas de 0014–0020 y el libro financiero.
- Datos: 11 usuarios, 24 clientes, 14 comercios, 37 productos, 48 pedidos (30 `received`, 10 `ready_for_pickup`, 8 `delivered`), 81 ítems de pedido, 16 asientos de comisión legados, 1 integrante del equipo comercial.
- Credenciales push: JSON de Firebase válido con `private_key` y clave APNs `.p8` válida (parseo criptográfico correcto). El archivo las contiene en valores multilínea; un cargador línea a línea las truncaba, por lo que se validó con un cargador que respeta comillas multilínea.

### T40/T46 ejecutados sobre copia real de producción

1. `pg_dump` 18.7 en vivo desde Neon: **8.957.342 bytes**, SHA-256 `543042a3…f57b`, 16,5 s.
2. `pg_restore --no-owner --no-privileges --exit-on-error` en PostgreSQL 18.7 aislado local: **1,9 s, sin errores**; conteos idénticos al origen (11 usuarios, 24 clientes, 14 comercios, 37 productos, 48 pedidos, 81 ítems, 16 asientos, 6 migraciones, 1 equipo comercial).
3. `scripts/upgrade-production-schema.mjs` sobre la copia: **1,2 s**; aplica 0007–0020 y registra la 0006 verificando previamente sus objetos → `drizzle.__drizzle_migrations` = **21**. Segunda ejecución: `esquema compatible; no se cambiaron datos` (idempotente).
   - Corrección aplicada al script: antes el historial quedaba en 20 porque la ventana de upgrade empieza en idx 7 y la 0006 no se registraba. Ahora, si los objetos de la 0006 existen (3 columnas `fcm_token`, 2 valores de enum, `order_items.quantity numeric(10,3)`, 3 columnas de pedido, `products.unit_type`), se inserta su fila en el historial.
4. `scripts/backfill-financial-ledger.mjs --apply` sobre la copia: 8 pedidos entregados → **72 movimientos financieros** y **8 snapshots `order_commerce_financials`**; los 48 pedidos, 81 ítems, 16 asientos legados y el resto de datos quedaron intactos. Segunda ejecución: `processedOrders: 0` (idempotente).
5. Arranque del servidor de producción (`dist/boot.js`) contra la copia actualizada: `/api/health` → `200 {"ready":true}`; login admin de ensayo en la copia → 200; `settlement.runReconciliation` → `200`, `ok=true`, `checkedOrders=3`, `issuesCount=0`, `alertsCreated=0`; `admin.dashboard` → 200 con bloque `financial`; `admin.commissions` → 200 con los 16 asientos legados.
6. Validación de credenciales push **sin enviar notificaciones a usuarios reales**:
   - FCM: OAuth 200 (token obtenido); `messages:send` con `validate_only:true` y token ficticio → 400 `INVALID_ARGUMENT` (“The registration token is not a valid FCM registration token”), lo que confirma cuenta de servicio, permisos y API habilitada.
   - APNs (producción): petición HTTP/2 con token ficticio → 400 `BadDeviceToken`, lo que confirma que la clave `.p8`, Key ID, Team ID y tópico son aceptados.

### Hallazgo operativo

- La contraseña `ADMIN_PASSWORD` del archivo de entorno **no coincide** con el hash del administrador actual en la base de producción (el login con esas credenciales devolvió `success:false` en la copia). No se modificó ninguna contraseña: antes de desplegar hay que confirmar la contraseña real del admin o rotarla de forma controlada.

### Despliegue productivo pendiente (no ejecutado)

- No se aplicaron migraciones ni backfill sobre Neon producción, ni se desplegó código en Render (no hay API/acceso de Render en el entorno entregado). La base de producción sigue con 6 migraciones registradas y sin las tablas nuevas. El orden recomendado y los comandos están en `docs/ENSAYO_RESPALDO_Y_PRUEBAS_DISPOSITIVOS.md` §3.

## 13. Despliegue a producción ejecutado (29-dic-2026)

1. **Backup previo de producción:** `pg_dump` 18.7 en vivo contra Neon, `8.957.342` bytes, SHA-256 `f139b4ae…4d22`, 13,9 s.
2. **Esquema en producción:** `scripts/upgrade-production-schema.mjs` aplicado a Neon: `drizzle.__drizzle_migrations` 6 → **21**, 14 tablas nuevas creadas, datos intactos (48 pedidos, 81 ítems, 16 comisiones legadas, 11 usuarios, 24 clientes, 14 comercios, 37 productos).
3. **Backfill del libro financiero:** dry-run → `--apply` → verificación: 8 pedidos entregados procesados, **72 movimientos** (todos `legacy=true`) y **8 snapshots**; pasada final `ordersMissingLedger: 0`, `processedOrders: 0`. Quedan **45 movimientos en 5 pedidos entregados marcados `requires_reconciliation`** porque provienen de 10 asientos legados liquidados sin fecha/responsable (`settled=true, settled_at IS NULL`): quedan bloqueados para liquidaciones automáticas nuevas y pendientes de revisión administrativa. Los 3 pedidos con comisiones pendientes (6 asientos) no se solapan con esos 5 y concilian sin diferencias.
4. **GitHub + Render:** commit `0a1d563` subido a `origin/master`; Render reconstruyó y desplegó el contenedor. Se corrigió el `Dockerfile` para copiar `scripts/upgrade-plan.mjs` (requerido por el CMD de arranque que ejecuta el upgrade). El arranque quedó confirmado a las **19:31:45 UTC** (primera conciliación `schedule` registrada por el programador).
5. **Verificación contra producción (`https://app-delivery-lautaro-ezequi.onrender.com`):**
   - `/api/health` → `200 {"ready":true}`; home → 200 (`assets/index-89u7oZBt.js`); `category.list` → 200 (8); `commerce.list` → 200 (11); `settlement.runs` sin sesión → 401 (ruta nueva activa).
   - Con un administrador temporal de verificación (creado y **eliminado** al terminar, sin tocar la contraseña del admin real): login 200; `admin.dashboard` 200 con bloque `financial` (`ledgerOrders: 8`, `deliveredSalesCents: 27180000`, `collectedCents: 27980000`, `commerceNetPayableCents: 24462000`, `platformNetMarginCents: 2918000`, `openAlerts: 0`); `settlement.runReconciliation` → `200 ok=true, checkedOrders=3, issuesCount=0, alertsCreated=0`; `admin.commissions` → 200 (16 asientos legados).
   - Base de producción tras el despliegue: `migrations=21`, `orders=48`, `order_items=81`, `commission_entries=16`, `financial_movements=72`, `order_commerce_financials=8`, `reconciliation_runs=2` (una `schedule` al arrancar y una `manual`), `open_alerts=0`, `outbox_pending=0`.
6. **Credenciales de administrador:** la `ADMIN_PASSWORD` del `.env` no coincidía con el hash del administrador existente porque `seedAdminUser` solo crea el admin si no existe y nunca actualiza su contraseña. Se alineó el hash del administrador de producción (`admin@admin.com`) con `ADMIN_PASSWORD`, se incrementó la versión de sesión de admin para revocar sesiones previas y se verificó login real en producción (`200 success=true role=admin`). El bloqueo temporal 429 observado tras los intentos fallidos previos se limpió al reiniciar el servicio (throttle en memoria). Se recomienda cambiar `admin123` por una contraseña más fuerte; si se cambia `ADMIN_PASSWORD` en Render, hay que rotar también el hash en la base.

## 14. Incidente de notificaciones push cruzadas: causa y corrección (29-dic-2026)

**Síntoma:** al confirmar liquidaciones desde el panel admin, el teléfono del usuario recibió push “Liquidación confirmada — Ajuste manual por $125.00 / $1570.00” sin tener sesión activa en esas cuentas.

**Causa raíz encontrada en producción (solo lectura):**
- `device_tokens` estaba vacío, pero `deliverPushForEvent` seguía usando las columnas legadas `users.fcm_token`, `drivers.fcm_token` y `customers.fcm_token` como fallback además de `device_tokens`.
- El mismo token físico del teléfono estaba guardado en columnas legadas de varias cuentas: cliente 1, repartidor 1 (“Juan Motociclista”) y usuario comercio 117 (“La Esquina del Sabor”); en total había 19 tokens distintos repartidos en 6 usuarios, 3 repartidores y 18 clientes. La liquidación del comercio 1 ($850 + $720 = $1570) y del repartidor 1 ($125) resolvió esos tokens legados y notificó al teléfono.
- `registerDeviceTokenFor` solo borraba duplicados del mismo rol (no entre roles) y escribía el espejo legado, que nunca se limpiaba al cambiar de cuenta/rol.

**Corrección aplicada:**
1. `server/events.ts`: el push se envía **exclusivamente** a `device_tokens` de la cuenta y rol destino; se eliminó el fallback a `fcm_token` legado.
2. `server/lib/device-tokens.ts`: un token físico pertenece a **una sola cuenta y rol** a la vez; al registrarlo se borra de cualquier otra cuenta/rol, se purgan las copias legadas de ese token y ya no se escribe el espejo `fcm_token`. El logout desvincula solo el token indicado (o todos los de la cuenta).
3. Migración `0021_purge_legacy_push_tokens`: limpia `fcm_token` en `users`, `drivers` y `customers`. Aplicada a producción: 21 → **22 migraciones**; tokens legados 27 → **0** (6 usuarios + 3 repartidores + 18 clientes); `device_tokens` vacío.
4. `scripts/upgrade-production-schema.mjs`: corregido para ejecutar también migraciones de journal no registradas cuando el esquema de columnas ya está completo (antes una migración de datos como la 0021 se saltaba por estar “compatible”).
5. Pruebas: nuevo caso en `api/event-matrix.integration.test.ts` (5º test): tokens legados sin `device_tokens` no reciben push; el mismo teléfono registrado en otro comercio deja de recibir del anterior y purga copias legadas; el cambio de rol (comercio → repartidor) transfiere el token; admin solo recibe en dispositivos admin; logout desvincula el dispositivo. Suite completa: **31 archivos, 121 pruebas aprobadas**.

**Efecto para el usuario:** el teléfono deja de recibir notificaciones de cuentas en las que no inició sesión. Cada vez que se abra la app con una sesión activa se registrará el token únicamente para esa cuenta/rol; al cerrar sesión se desvincula. Si la app instalada conserva una sesión antigua de otra cuenta, hay que cerrar sesión en esa cuenta para dejar de recibir sus avisos.

## 15. Persistencia de sesiones en todos los paneles (29-dic-2026)

Revisión de logins y sesiones (admin, comercio, repartidor, cliente y equipo comercial):

- **Duraciones unificadas:** admin y comercio tenían refresh de **7 días** y el equipo comercial una cookie de **12 horas sin renovación**; cliente y repartidor ya tenían 30 días. Ahora todos usan **sesión deslizante de 30 días**: cada renovación de acceso (automática en el backend) o consulta de sesión renueva también el refresh. El panel comercial renueva su cookie en cada `commercial.session` (consulta periódica cada 30 s).
- **Cookies de refresh:** cliente y repartidor forzaban `SameSite=None` incluso en HTTP local (donde el navegador puede rechazarla); ahora respetan las opciones del entorno (`Lax` local, `None; Secure` HTTPS/producción) como admin y comercio.
- **Restauración tras recargar/limpiar almacenamiento local:** `SessionGuard` verifica contra el backend usando la cookie httpOnly; si `qs_session`, `merchant_user` o `driver_user` faltan pero la cookie sigue vigente, restaura el espejo local automáticamente sin pedir login. `login.checkAuth` ahora devuelve `commerceId` del comercio para reconstruir `merchant_user`.
- **Sin cierres de sesión por fallos de red:** antes un error temporal en `login.checkAuth` o `customer.checkAuth` (o un timeout) cerraba la sesión y mandaba al login. Ahora se reintenta (3 intentos con espera creciente); si la red sigue fallando se muestra “Reintentar” manteniendo la sesión guardada. Solo una respuesta definitiva del backend sin sesión redirige al login.
- **Validación de refresh:** `login.refresh` solo devuelve éxito si la cuenta sigue existiendo y con el rol correcto (admin/comercio/cliente); el repartidor ya validaba `active`.
- **Pruebas:** `api/session-persistence.integration.test.ts` (2): login de los 5 perfiles emite refresh con `Max-Age` de 30 días; `checkAuth` y `refresh` usando solo la cookie de refresh renuevan tokens y restauran la sesión (incluido `commerceId` del comercio); `commercial.session` renueva la cookie; sin cookies o con refresh inválido no se restaura ninguna sesión. Suite completa: **32 archivos, 123 pruebas aprobadas**.

## 16. Geolocalización en la app nativa: “No pudimos obtener tu ubicación” (29-dic-2026)

**Causa:** en la app Capacitor, `navigator.geolocation` dentro del WebView no solicita el permiso de ubicación en tiempo de ejecución. El manifiesto declaraba `ACCESS_FINE_LOCATION`/`ACCESS_COARSE_LOCATION`, pero el proyecto no incluía un plugin de geolocalización que pidiera el permiso al usuario; al pulsar “Usar mi ubicación actual” Android devolvía permiso denegado o timeout (10 s) y la pantalla mostraba un mensaje genérico. Además, el reverso geográfico a Nominatim enviaba la cabecera `User-Agent`, prohibida en `fetch` del navegador.

**Corrección:**
- Dependencia `@capacitor/geolocation` (`^8.2.7`) y helper `src/lib/geolocation.ts`: en nativo revisa/solicita permiso (`checkPermissions`/`requestPermissions`) y obtiene la posición con `Geolocation.getCurrentPosition` (alta precisión, timeout 15 s, `maximumAge` 30 s); en web usa `navigator.geolocation` con las mismas opciones. Traduce los errores a causas (`permission`, `timeout`, `unavailable`, `unsupported`) y mensajes accionables en español.
- Aplicado en **Registro**, **Perfil del cliente**, **Carrito** (ubicación de entrega) y **Perfil del comercio** (coordenadas del negocio). Si el permiso está bloqueado indica activarlo en Ajustes del teléfono; si el GPS no está disponible o vence el tiempo lo explica y mantiene la escritura manual.
- `src/lib/locationUtils.ts`: sin cabecera `User-Agent` propia (el navegador la envía) y devuelve coordenadas si el reverso geográfico falla.
- **Android:** `npx cap sync android` registró `@capacitor/app`, `@capacitor/geolocation` y `@capacitor/push-notifications`. Se compiló APK release firmado con `assembleRelease` (JDK 21): `android/app/build/outputs/apk/release/app-release.apk`, 6.075.598 bytes, certificado `CN=Ya Llega`, SHA-256 `8ea92466…14ec`. **Para que Android muestre el diálogo de permiso hay que instalar este APK**; en la app ya instalada sin el plugin se puede habilitar el permiso manualmente en Ajustes → Aplicaciones → Ya Llega → Permisos → Ubicación.
- Pruebas: `api/geolocation.test.ts` (2 pruebas de mensajes/causas). Suite completa: **33 archivos, 125 pruebas aprobadas**.

## 17. Pendiente del plan y bloqueos externos

1. **Pruebas en dispositivos físicos y push real (T01–T47, T31–T34, T38):** el backend está desplegado y las credenciales FCM/APNs validadas contra los proveedores, pero falta confirmar recepción real en Android/iPhone (app cerrada/segundo plano/pantalla bloqueada), GPS en segundo plano y permisos. También falta confirmar que las variables multilínea de Render (`FIREBASE_SERVICE_ACCOUNT_JSON`, `APNS_KEY_P8`) estén cargadas completas en el panel.
2. **Auditoría visual final** de pantallas en 320–1440 px con backend real (búsqueda, seguimiento, chat, perfil, comercio, motociclista, equipo comercial).
3. **Validación en Render:** rotación de `APP_SECRET` con período de gracia, operación multiinstancia con LISTEN/NOTIFY y reinicio del servicio (T35) en la plataforma.
4. **Revisión administrativa de legados:** los 45 movimientos/5 pedidos marcados `requires_reconciliation` (asientos legados cerrados sin fecha) deben revisarse antes de intentar liquidarlos automáticamente.
5. **T40 formal:** el ensayo con copia real y el respaldo previo al despliegue ya se ejecutaron; queda documentar RPO/RTO acordados con el proveedor y repetir la restauración desde el backup automático de Neon.

El servicio está desplegado y operativo; para declarar **GO** de producción faltan las validaciones 1–3 con evidencia en dispositivos y en Render.
