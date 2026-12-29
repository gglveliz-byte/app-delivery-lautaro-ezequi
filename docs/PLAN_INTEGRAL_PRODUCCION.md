# Plan integral de auditoría, corrección y preparación para producción de Ya Llega — v2 (corregido)

**Revisión:** v2 · 29 de diciembre de 2026
**Estado:** plan de trabajo. Este documento no modifica código ni base de datos por sí mismo.
**Base:** plan original + revisión técnica del 29-dic-2026. Las correcciones incorporadas se listan en §7.
**Línea base parcial ya desplegada:** `docs/AUDITORIA_PRODUCCION.md` (commit `b7fdf6a`, 26-dic-2026) reporta correcciones ya aplicadas (chat validado por sesión, throttle de login, redondeo en centavos, CSP, contadores del dashboard, etc.). El inventario de Fase 0 debe verificar cada hallazgo contra el HEAD real antes de reabrirlo o darlo por cerrado.

---

## 1. Objetivo y diagnóstico

Dejar Ya Llega preparado para operar comercialmente, verificando cada pantalla, formulario, botón, operación financiera, transición de estado, notificación y comunicación entre los cinco perfiles del sistema (cliente, negocio, motociclista, administrador y equipo comercial).

La revisión se realiza siguiendo el recorrido real de un pedido, desde el registro del cliente hasta la última liquidación del administrador.

**Estado actual: 🔴 NO-GO para producción.**

| Hallazgo adicional | Gravedad |
|---|---|
| Eliminar un motociclista puede borrar sus ganancias históricas por eliminación en cascada (`driver_earnings.driver_id` es `ON DELETE CASCADE`) | 🔴 Crítica |
| La eliminación de motociclistas omite determinados pedidos activos (solo bloquea `driver_assigned`, `picked_up`, `on_the_way`) | 🔴 Crítica |
| La desactivación de negocios omite estados de pedidos en curso (`picked_up`, `pending_payment`, `payment_rejected`) | 🔴 Crítica |
| Eliminar productos vendidos falla por referencias históricas (hoy solo traduce el error de FK; no archiva) | 🟠 Alta |
| Los formularios de reclamos y arrepentimiento generan tickets únicamente locales (`localStorage`) | 🔴 Crítica |
| Cerrar sesión no desvincula explícitamente el dispositivo de notificaciones en los flujos revisados | 🟠 Alta |
| El administrador no recibe notificaciones push nativas mediante el registro actual | 🟠 Alta |
| Las migraciones posteriores a la 0013 quedan fuera del proceso automático de actualización (`scripts/upgrade-production-schema.mjs` filtra `idx <= 13`) | 🔴 Crítica |
| El cierre de solicitudes de eliminación de cuenta registra la resolución, pero no ejecuta por sí mismo la eliminación | 🟠 Alta |
| El registro de notificaciones móviles puede perder eventos porque `register()` se llama antes de suscribir el listener `registration` | 🟠 Alta |

Estos hallazgos se suman a los problemas financieros, de pedidos y de sincronización identificados anteriormente.

La revisión actual es estática y parcialmente unitaria. La certificación funcional completa queda incluida en las siguientes fases.

---

## 2. Reglas definitivas del negocio

| Regla | Funcionamiento obligatorio |
|---|---|
| Pago anticipado | Transferencia al administrador y aprobación previa |
| Efectivo | Cobro por el motociclista al entregar |
| Transferencia al recibir | Por defecto, al motociclista con verificación y rendición |
| Adelanto del motociclista | Nunca adelanta dinero |
| Pago al negocio | La plataforma liquida sus ventas descontando la comisión |
| Envío | Precio fijo por pedido |
| Multicomercio | Un pedido puede contener varios negocios |
| Aceptación | Independiente por negocio |
| Rechazo | Solamente afecta los productos rechazados |
| Asignación | Cuando todos los negocios restantes hayan aceptado |
| Retiro | Individual por negocio cuando esté listo |
| Motociclista | Un solo pedido activo |
| GPS | Icono en la ubicación real del motociclista |
| Entrega | La completa el motociclista |
| Confirmación del cliente | Adicional y opcional |
| Liquidaciones | Periodicidad controlada por el administrador |
| Historial | Permanente y auditable |

### Decisiones predeterminadas

- La transferencia contra entrega continuará dirigida al motociclista y se contabilizará como dinero recaudado por él.
- Ante un rechazo parcial, los demás productos continúan automáticamente y se notifica al cliente.
- Si un negocio no responde durante cinco minutos, el administrador recibe una alerta para intervenir.
- Si todos los negocios rechazan, el pedido se cancela completamente.
- Si el pedido anticipado disminuye de valor, se genera automáticamente una obligación de devolución.
- Si el importe disminuye por rechazo, se conserva el envío fijo siempre que existan productos por entregar.
- Las transferencias bancarias y liquidaciones se verifican manualmente hasta disponer de una integración bancaria autorizada.
- La confirmación adicional del cliente no bloquea indefinidamente al motociclista.

### 2.1. Precisiones que cierran ambigüedades (corrección v2)

Estas reglas se aplican en el servidor y tienen prueba propia.

1. **Redondeo (half-up, un solo redondeo por componente).** Se reutiliza `contracts/money.ts`: importes en centavos enteros (`moneyToCents`), cantidades en milésimas (`quantityToMillis`), línea = `lineTotalCents(precio, cantidad)` redondeada una sola vez, comisión de negocio = `percentOfCents(subtotal_negocio, tasa)`, parte del motociclista = `percentOfCents(envío, tasa_motociclista)`. Los totales son siempre suma de componentes ya redondeados (`total = subtotal + envío`), nunca un segundo redondeo. Cualquier diferencia de 1 centavo entre la suma de movimientos y el total del pedido bloquea la liquidación (ver §1 de la Fase 1).
2. **Rechazo parcial: reparto del envío y comisiones.**
   - El envío es un único importe fijo por pedido y **no se reparte entre negocios**. Se conserva completo mientras quede al menos un producto por entregar.
   - La comisión de cada negocio se calcula sobre el subtotal de sus productos **no rechazados**, con la tasa congelada al confirmar el pedido (snapshot por pedido y negocio, no la tasa vigente al entregar).
   - La parte del motociclista se calcula sobre el envío con la tasa congelada al asignarse el pedido; un rechazo parcial no la altera.
   - La devolución al cliente por rechazo parcial es exactamente la suma de los productos rechazados (el envío no se devuelve). Si todos los negocios rechazan, se devuelve el total completo (productos + envío) y el pedido se cancela.
   - El costo del envío no lo asume ningún negocio: la ganancia de la plataforma es `comisiones de negocios + envío − parte del motociclista`.
3. **Zona horaria de liquidaciones.** Los cortes diario, semanal, quincenal y mensual se calculan en la zona horaria configurada en `app_settings.platform_timezone` (valor inicial propuesto: `America/Guayaquil`, país de operación por defecto de la app; confirmar antes del piloto). Todos los timestamps nuevos se guardan con `timestamptz` (UTC) y se convierten solo para mostrar y para calcular cortes.
4. **Moneda.** Una sola moneda por despliegue, configurada en `app_settings.currency`. Cada movimiento contable guarda su moneda. Operar dos países con monedas distintas a la vez queda fuera del alcance de esta entrega y debe quedar bloqueado por validación.
5. **Cantidad cero (T20).** Cuando la cantidad de un producto llega a cero se elimina **del carrito**, nunca la fila del producto. El producto se conserva siempre por archivado lógico.
6. **Productos y cuentas históricas.** Ningún borrado físico de productos vendidos, motociclistas, negocios, pedidos, movimientos ni comprobantes. La baja de cuenta despersonaliza datos personales y conserva los movimientos contables según la política de retención.

---

## 3. Plan de implementación por fases

### Fase 0 — Protección del proyecto y auditoría de referencia

**Prioridad crítica.**

- [ ] Inventariar todos los archivos propios del proyecto (frontend, backend, contratos, base de datos, aplicaciones móviles y despliegue).
- [ ] Verificar cada hallazgo contra el HEAD real y contra `docs/AUDITORIA_PRODUCCION.md`; clasificar como abierto, corregido con prueba o corregido sin prueba.
- [ ] Identificar y preservar modificaciones locales preexistentes. Al 29-dic-2026 `git status` en `app/` muestra: modificados `.gitignore`, `android/app/build.gradle`, `android/app/capacitor.build.gradle`, `android/capacitor.settings.gradle`; sin trackear `android/upload_certificate.pem`. No descartarlos ni incluirlos en commits de la corrección sin revisión.
- [ ] Construir una matriz de todas las rutas y procedimientos tRPC con su permiso efectivo: middleware (`publicQuery`, `customerQuery`, `driverQuery`, `merchantQuery`, `adminQuery`) **y** controles dentro del handler. Un `publicQuery` con validación interna (p. ej. `chat.*`, `order.updateStatus`) no es una operación abierta, pero debe documentarse como tal y migrarse a middleware por rol.
- [ ] Inventariar formularios, botones, consultas, mutaciones y eventos.
- [ ] Relacionar cada interacción visual con su operación real en el servidor.
- [ ] Identificar funcionalidades simuladas, incompletas, duplicadas o abandonadas.
- [ ] Comparar el esquema declarado con las migraciones y la estructura efectiva del entorno de pruebas.
- [ ] Documentar la deuda de migraciones conocida: `0005` (`ADD COLUMN` sin `IF NOT EXISTS`, default 80) y `0006` (`ADD COLUMN IF NOT EXISTS`, default 75) agregan ambas `drivers.commission_rate`; `0000` no trae `commission_rate` en `drivers`; `meta/_journal.json` define el orden real y no toda entrada tiene snapshot (`0005`, `0007`, `0008` sin snapshot); `0000` crea tablas sin FK y `0002` las agrega. Verificar el replay completo en una instalación limpia antes de tocar nada; no reescribir migraciones ya aplicadas en producción.
- [ ] Preparar una base de datos de pruebas independiente (PostgreSQL desechable, distinta de producción).
- [ ] Preparar respaldo verificable y procedimiento de restauración antes de cualquier migración real (ver §6).
- [ ] Registrar los resultados iniciales para poder comparar cada corrección.

**Criterio de aceptación:** cada funcionalidad tendrá un registro con su pantalla, acción, validación, operación, efecto esperado y prueba correspondiente.

---

### Fase 1 — Reconstrucción financiera y contable

**Prioridad máxima. Bloquea el lanzamiento.**

#### 1.1. Registro financiero

Implementar un registro contable de movimientos que permita identificar permanentemente quién recibió el dinero y quién se lo debe a quién.

Registrar:

- Importe original del pedido y versión de tarifas congelada (comisión por negocio, tasa del motociclista, envío).
- Importe definitivo.
- Importe por negocio (incluidos productos rechazados, que permanecen inmutables).
- Tarifa de envío.
- Comisión individual de cada negocio.
- Ganancia del motociclista.
- Ganancia de la plataforma.
- Destinatario del pago.
- Dinero recaudado.
- Dinero pendiente de rendición.
- Dinero pendiente de pagar.
- Devoluciones.
- Liquidaciones.
- Ajustes y anulaciones.

Cada movimiento tendrá pedido, participante, importe, moneda, motivo, fecha, responsable y referencia única. Los ajustes se registran mediante movimientos compensatorios, conservando los originales.

#### 1.2. Modelo económico

Ejemplo obligatorio de prueba:

| Concepto | Importe |
|---|---:|
| Productos | $18.000 |
| Envío | $2.000 |
| Total | $20.000 |
| Comisión negocios | $1.800 |
| Ganancia motociclista | $1.500 |
| Ganancia plataforma | $2.300 |
| Pago neto a negocios | $16.200 |

**Si cobra el administrador:**

- El administrador recibe $20.000.
- Debe pagar $16.200 a negocios.
- Debe pagar $1.500 al motociclista.
- Conserva $2.300.

**Si cobra el motociclista:**

- El motociclista recibe $20.000.
- Conserva $1.500.
- Debe rendir $18.500.
- La plataforma debe pagar $16.200 a negocios.
- La plataforma conserva $2.300.

Ambos escenarios deben producir exactamente la misma ganancia económica. Se aplican las precisiones de §2.1 (redondeo half-up y reparto en rechazo parcial).

#### 1.3. Protecciones monetarias

- [ ] Utilizar centavos enteros para todas las operaciones (base existente: `contracts/money.ts`).
- [ ] Utilizar milésimas enteras para productos por peso.
- [ ] Prohibir importes negativos e inválidos.
- [ ] Validar porcentajes entre 0 y 100.
- [ ] Aplicar el pedido mínimo al confirmar la compra.
- [ ] Congelar precios, porcentajes y tarifas por pedido; ningún cambio posterior de tasa altera pedidos ya creados.
- [ ] Impedir comisiones duplicadas (restricción única por pedido, participante y tipo).
- [ ] Impedir liquidaciones duplicadas (restricción única e idempotencia en el servidor).
- [ ] Comprobar los importes reales afectados por cada liquidación.
- [ ] Separar facturación, recaudación y ganancias.
- [ ] Impedir la eliminación de registros necesarios para reconstruir operaciones históricas.
- [ ] Conciliar automáticamente las sumas de cada pedido (tabla de conciliación diaria; ver §6).

**Criterio de aceptación:** ninguna operación podrá generar una diferencia contable de un centavo sin quedar identificada y bloquear su liquidación automática.

#### 1.4. Reconciliación con el registro contable existente (corrección v2)

Hoy la migración `0009_commission_ledger.sql` crea el trigger `orders_record_commissions_on_delivery` → `record_order_commissions(...)`, que al pasar un pedido a `delivered` inserta filas en `commission_entries` (tipos `commerce`/`driver`, dirección `collect`/`pay`, únicas por pedido y participante) calculando con `commerces.commission_rate` y `driver_earnings` del momento de la entrega. Además existen los flags legados `orders.commerce_settled` / `orders.driver_settled` y `driver_earnings`.

- [ ] Decidir y documentar una única fuente de verdad. Propuesta: el nuevo libro de movimientos es la fuente de verdad; el trigger se reemplaza en la misma migración por escritura transaccional dentro de los casos de uso (cobro/entrega) con restricciones únicas equivalentes. Si por costo se conserva el trigger, solo puede escribir en la tabla nueva; **nunca** deben coexistir dos escrituras (riesgo de doble contabilización).
- [ ] Backfill idempotente desde `commission_entries`, `driver_earnings` y flags legados hacia el libro nuevo, etiquetado como `legacy`, conservando fechas originales.
- [ ] Informe de dry-run: conteos y sumas por pedido y por participante (origen vs. destino). Debe cuadrar al centavo antes de escribir.
- [ ] Los saldos legados ambiguos (p. ej. `settled=true` sin fecha ni responsable) se marcan `requiere_conciliación`, no se liquidan automáticamente y se someten a revisión administrativa firmada.
- [ ] Tras el corte, `commission_entries` queda de solo lectura; ninguna liquidación nueva lo modifica.

#### 1.5. Permisos y cierre temprano de superficie sensible (corrección v2)

- [ ] Completar la matriz de permisos de la Fase 0 y migrar a middleware por rol los procedimientos que hoy validan solo dentro del handler (`chat.*`, `order.updateStatus`, etc.), con pruebas por rol.
- [ ] Revisar que `order.getById`, `order.list`, `customer.list`, `driver.getById`, comprobantes y datos bancarios no expongan datos de terceros; cualquier acceso se valida en el servidor con pruebas de regresión.
- [ ] Esta revisión se ejecuta en la Fase 1 (no al final) por ser de bajo costo y alto impacto.

---

### Fase 2 — Métodos de pago

#### 2.1. Transferencia anticipada

```text
Cliente confirma compra
        ↓
Consulta datos bancarios
        ↓
Realiza transferencia
        ↓
Adjunta comprobante
        ↓
Pendiente de aprobación
        ↓
Administrador verifica el ingreso
        ↓
Aprobado → Negocios reciben pedido
Rechazado → Cliente recibe motivo y puede reenviar
```

- [ ] Validar tipo y tamaño del comprobante.
- [ ] Conservar historial de comprobantes.
- [ ] Impedir que los negocios preparen antes de la aprobación.
- [ ] Impedir aprobaciones repetidas.
- [ ] Registrar quién aprobó, cuándo y por qué importe.
- [ ] Asociar la referencia bancaria para detectar reutilizaciones.
- [ ] Revalidar disponibilidad de los negocios antes de liberar el pedido.
- [ ] Gestionar pagos recibidos de pedidos que ya no puedan atenderse (devolución registrada como movimiento).

#### 2.2. Efectivo contra entrega

- [ ] Mostrar al motociclista el importe exacto.
- [ ] Mostrar claramente que no debe adelantar dinero.
- [ ] Registrar el cobro confirmado.
- [ ] Permitir completar la entrega después del cobro.
- [ ] Generar la deuda del motociclista.
- [ ] Generar los saldos correspondientes a los negocios.

#### 2.3. Transferencia contra entrega

- [ ] Mostrar destinatario correcto.
- [ ] Informar al cliente sobre el procedimiento.
- [ ] Exigir al receptor verificar el ingreso.
- [ ] Registrar importe, destinatario y referencia disponible.
- [ ] Evitar que una imagen de comprobante por sí sola confirme el cobro.
- [ ] Impedir el doble cobro en pedidos anticipados.

#### 2.4. Incidencias

Si el cliente no paga, no aparece o rechaza la entrega, registrar una incidencia y avisar al administrador. Conservar la asignación y la información de los productos hasta resolver su destino. No generar automáticamente una entrega exitosa.

---

### Fase 3 — Estados y pedidos multicomercio

Separar el estado general del pedido, la preparación de cada negocio, el pago y la asignación del motociclista.

#### Estados por negocio

| Estado | Significado |
|---|---|
| Pendiente | Todavía no respondió |
| Aceptado | Confirmó que atenderá |
| Preparando | Está preparando |
| Listo | Se puede retirar |
| Retirado | El motociclista recibió los productos |
| Rechazado | No puede atender su parte |

#### Flujo general

```text
PEDIDO CONFIRMADO
       ↓
VALIDACIÓN DEL PAGO, SI CORRESPONDE
       ↓
RESPUESTA INDIVIDUAL DE NEGOCIOS
       ↓
RECÁLCULO POR RECHAZOS (con reglas de §2.1)
       ↓
TODOS LOS RESTANTES ACEPTARON
       ↓
DISPONIBLE PARA MOTOCICLISTAS
       ↓
MOTOCICLISTA ASIGNADO
       ↓
RETIROS INDIVIDUALES
       ↓
TODOS LOS PRODUCTOS RETIRADOS
       ↓
EN CAMINO
       ↓
PAGO VERIFICADO
       ↓
ENTREGADO
       ↓
CONFIRMACIÓN ADICIONAL DEL CLIENTE
```

#### Controles obligatorios

- [ ] Un negocio solamente modifica su propia parte.
- [ ] Un negocio puede rechazar productos individuales o toda su parte.
- [ ] El primer negocio que acepta no modifica la aceptación de los demás.
- [ ] Los artículos rechazados permanecen en el historial.
- [ ] El total se recalcula en el servidor (con snapshot de tarifas y §2.1).
- [ ] El cliente recibe el motivo y el nuevo importe.
- [ ] El motociclista solamente acepta cuando todos los negocios restantes respondieron favorablemente.
- [ ] Puede retirar de los negocios listos mientras otros preparan.
- [ ] Solamente puede iniciar el viaje al cliente cuando completó todos los retiros.
- [ ] Un pedido cancelado nunca puede volver a avanzar mediante acciones normales.
- [ ] Después de un retiro, cualquier cancelación o reasignación requiere una incidencia administrativa documentada.
- [ ] Un pedido entregado permanece cerrado.
- [ ] Cada cambio se ejecuta dentro de una transacción.

Proteger la asignación simultánea mediante bloqueos transaccionales y una restricción de unicidad para impedir más de un pedido activo por motociclista, incluyendo las asignaciones administrativas.

---

### Fase 4 — Panel del cliente

| Pantalla | Verificaciones |
|---|---|
| Bienvenida | Navegación y acceso |
| Registro | Campos, teléfono, duplicados y código |
| Inicio de sesión | Validación, errores y recuperación de sesión |
| Inicio | Negocios activos, categorías y disponibilidad |
| Búsqueda | Productos, resultados vacíos y filtros |
| Negocio | Productos, precios, imágenes y disponibilidad |
| Carrito | Cantidades, importes, mínimos y envío |
| Confirmación | Dirección, GPS, pago y prevención de duplicados |
| Seguimiento | Estados, negocios, motociclista y mapa |
| Chat | Envío, recepción y mensajes pendientes |
| Perfil | Datos, dirección, historial y cierre de sesión |
| Reclamos | Registro real y seguimiento |

Correcciones particulares:

- [ ] Separar el carrito por cuenta.
- [ ] Normalizar cantidades por peso (kg con 3 decimales internos; producto por unidad sin fracciones).
- [ ] Impedir fracciones de productos por unidad.
- [ ] Informar de precios modificados antes de confirmar.
- [ ] Crear una referencia única por intento de compra (idempotencia en `order.create`).
- [ ] Recuperar pedidos confirmados aunque se pierda la conexión.
- [ ] Mostrar artículos rechazados y devoluciones (importe exacto según §2.1).
- [ ] Mostrar estados individuales de cada negocio.
- [ ] Evitar redirecciones automáticas que impidan leer información importante.

**Confirmación de entrega.** El cliente verá:

```text
El motociclista marcó tu pedido como entregado.

¿Recibiste tu pedido correctamente?

[ Sí, recibí mi pedido ]

[ Tengo un problema ]

[ Continuar ]
```

La respuesta podrá registrarse una sola vez. Una incidencia queda visible para el administrador y conserva toda la evidencia del pedido.

---

### Fase 5 — Panel del negocio

- [ ] Revisar creación, edición y desactivación de productos.
- [ ] Validar precios, cantidades y unidades.
- [ ] Conservar productos históricos mediante archivado lógico (nunca `DELETE` físico de productos vendidos).
- [ ] Revisar imágenes y errores de carga.
- [ ] Comprobar apertura y cierre.
- [ ] Validar ubicación y dirección.
- [ ] Permitir aceptación independiente.
- [ ] Permitir rechazo con motivos.
- [ ] Permitir preparación y marcado como listo.
- [ ] Mostrar retiros confirmados.
- [ ] Evitar mostrar información bancaria ajena.
- [ ] Corregir estadísticas históricas.
- [ ] Mostrar ventas brutas, comisiones y ventas netas.
- [ ] Mostrar dinero pendiente de recibir.
- [ ] Mostrar liquidaciones anteriores.

El comercio debe poder conocer exactamente cuánto vendió, cuánto le descontó la plataforma y cuánto dinero le corresponde recibir.

---

### Fase 6 — Panel del motociclista

#### Antes de aceptar

Mostrar: número de pedido, cantidad de negocios, negocios participantes, estado individual de preparación, distancia aproximada, zona de destino, tarifa de envío, ganancia real, método de pago, importe que deberá cobrar e indicación de que no debe adelantar dinero.

#### Después de aceptar

- [ ] Habilitar información completa del destino.
- [ ] Mostrar en el mapa negocios, motociclista y cliente.
- [ ] Permitir navegación hacia cada negocio.
- [ ] Mostrar el estado actualizado de preparación.
- [ ] Confirmar cada retiro.
- [ ] Habilitar chat y contacto.
- [ ] Confirmar viaje hacia el cliente.
- [ ] Verificar el cobro.
- [ ] Completar entrega.
- [ ] Recuperar disponibilidad automáticamente cuando corresponda.

#### Ganancias y rendición

Separar estos conceptos:

```text
Dinero recaudado
Ganancias propias
Dinero pendiente de rendir
Dinero ya rendido
Ganancias pendientes de recibir
Historial de liquidaciones
```

Sustituir la eliminación física de motociclistas por desactivación lógica (`active=false` / estado `inactive`), conservando todas sus entregas, ganancias, rendiciones y movimientos históricos. Ninguna FK de histórico puede quedar en `ON DELETE CASCADE` hacia `drivers` o hacia participantes del pedido.

---

### Fase 7 — Mapas y ubicación GPS

Mantener el mapa actual con el icono de la motocicleta, sin optimización compleja de rutas.

- [ ] Comprobar la posición real del motociclista.
- [ ] Mostrar los negocios con coordenadas válidas.
- [ ] Mostrar el destino cuando existan coordenadas.
- [ ] Permitir dirección escrita cuando el cliente no comparte GPS.
- [ ] Evitar ubicaciones inventadas.
- [ ] Mostrar la fecha de la última posición.
- [ ] Advertir cuando la ubicación esté desactualizada.
- [ ] Recuperar seguimiento después de una desconexión.
- [ ] Comprobar permisos de Android y iOS.
- [ ] Verificar comportamiento al abrir Google Maps.
- [ ] Verificar funcionamiento con pantalla bloqueada.
- [ ] Detener el seguimiento del pedido al terminar o cancelar.
- [ ] Evitar enviar posiciones a participantes anteriores después de una reasignación.

Mantener inicialmente el intervalo actual de 15 segundos y evaluar precisión, batería y continuidad en dispositivos físicos. Si el navegador móvil interrumpe el seguimiento durante una entrega activa, incorporar seguimiento nativo con los permisos correspondientes.

---

### Fase 8 — Panel administrativo

#### Dashboard

Separar indicadores de: pedidos solicitados, pedidos en preparación, pedidos entregados, pedidos cancelados, ventas entregadas, dinero recibido, deudas de motociclistas, pagos pendientes a negocios, ganancias pendientes de motociclistas, devoluciones y ganancia neta de la plataforma. Todo indicador se calcula desde el libro de movimientos, no desde sumas ad hoc de columnas.

#### Comercios

- [ ] Crear propietario y negocio en una sola operación.
- [ ] Validar correo y teléfono.
- [ ] Registrar dirección y coordenadas.
- [ ] Configurar comisión.
- [ ] Revisar altas comerciales pendientes.
- [ ] Impedir activaciones incompletas.
- [ ] Gestionar suspensión sin perder pedidos e historial (bloqueo de desactivación si existe pedido activo en cualquier estado no terminal, incluidos `pending_payment`, `payment_rejected` y `picked_up`).

#### Motociclistas

- [ ] Crear y editar cuentas.
- [ ] Validar porcentajes.
- [ ] Consultar disponibilidad real.
- [ ] Consultar pedido activo.
- [ ] Gestionar rendiciones.
- [ ] Suspender o desactivar conservando historial (sin `DELETE`).
- [ ] Impedir asignaciones incompatibles.

#### Pedidos

- [ ] Consultar los importes original y definitivo.
- [ ] Revisar comprobantes.
- [ ] Aprobar y rechazar pagos.
- [ ] Consultar preparación por negocio.
- [ ] Consultar retiros.
- [ ] Consultar ubicación.
- [ ] Gestionar incidencias.
- [ ] Consultar historial completo.
- [ ] Registrar motivos de intervenciones administrativas.

#### Comisiones y liquidaciones

Permitir periodicidad manual, diaria, semanal, quincenal o mensual, configurable por el administrador. Los periodos automáticos preparan liquidaciones pendientes de revisión. El movimiento se marca pagado o cobrado únicamente después de confirmación administrativa. Los cortes usan `platform_timezone` (§2.1) y una liquidación nunca incluye movimientos ya liquidados ni marcados `requiere_conciliación`.

#### Configuración

Guardar todos los cambios relacionados mediante una operación transaccional. Comprobar que cada configuración guardada tenga un efecto real en el sistema (incluidas `platform_timezone` y `currency`).

---

### Fase 9 — Equipo comercial

- [ ] Alta y desactivación de integrantes.
- [ ] Inicio y cierre de sesión.
- [ ] Registro de nuevos negocios.
- [ ] Verificación de correos duplicados.
- [ ] Selección de categoría.
- [ ] Selección de ubicación.
- [ ] Creación de credenciales.
- [ ] Aprobación administrativa.
- [ ] Consulta de negocios y catálogos.
- [ ] Restricción de acceso a información financiera y administrativa.
- [ ] Registro del comercial responsable de cada alta.

---

### Fase 10 — Notificaciones, tiempo real y chat

Crear una matriz única de eventos compartida por frontend y backend.

| Evento | Destinatarios |
|---|---|
| Transferencia pendiente | Administrador |
| Transferencia aprobada | Cliente y negocios |
| Transferencia rechazada | Cliente |
| Pedido nuevo | Negocios participantes y administrador |
| Negocio acepta | Cliente |
| Negocio rechaza | Cliente y administrador |
| Total modificado | Cliente y participantes afectados |
| Todos aceptaron | Motociclistas disponibles |
| Motociclista asignado | Cliente y negocios |
| Negocio listo | Motociclista asignado |
| Retiro individual | Cliente y negocio correspondiente |
| En camino | Cliente |
| Cobro registrado | Administrador y receptor |
| Entrega completada | Cliente, negocios y administrador |
| Incidencia | Administrador y participantes afectados |
| Pedido cancelado | Todos los involucrados |
| Mensaje de chat | Destinatario correspondiente |
| Liquidación confirmada | Beneficiario correspondiente |
| Devolución registrada | Cliente |

#### Fiabilidad

- [ ] Guardar los eventos pendientes dentro de la misma transacción del cambio (outbox).
- [ ] Publicarlos después de confirmar la operación.
- [ ] Implementar reintentos persistentes.
- [ ] Evitar notificaciones duplicadas mediante identificadores únicos.
- [ ] Sincronizar eventos entre instancias del servidor (el bus SSE actual es un `Map` en memoria; no sirve con más de una instancia).
- [ ] Recuperar información perdida tras reconexiones.
- [ ] Suscribir los listeners de push (`registration`, `registrationError`, recepción y acción) **antes** de llamar a `PushNotifications.register()`, para no perder el token.
- [ ] Registrar dispositivos en una tabla por usuario (varios dispositivos por cuenta) con token, plataforma y fecha; desvincularlos al cerrar sesión y al desactivar la cuenta.
- [ ] Traducir todos los estados a español.
- [ ] Habilitar avisos administrativos (incluido push nativo para administradores; hoy `usePushNotifications` retorna si el rol es `admin`).
- [ ] Abrir el pedido correcto al tocar una notificación (`pushNotificationActionPerformed` hoy solo registra en consola).

---

### Fase 11 — Formularios legales, reclamos y cuentas

- [ ] Sustituir los tickets locales simulados (`qs_consumer_claims`, `qs_regret_requests` en `localStorage`) por solicitudes persistentes.
- [ ] Generar identificadores únicos desde el servidor.
- [ ] Enviar las solicitudes al panel administrativo.
- [ ] Permitir estados pendiente, en revisión, resuelto y rechazado.
- [ ] Registrar respuestas y responsables.
- [ ] Conectar reclamos con pedidos y devoluciones.
- [ ] Verificar la identidad en solicitudes de baja.
- [ ] Diferenciar el cierre del trámite de la ejecución real de la baja: el cierre con resultado `processed` dispara una tarea de ejecución verificable (despersonalizar cuenta, revocar sesiones y dispositivos, conservar movimientos contables); hasta que esa ejecución termine, la solicitud no se muestra como completada.
- [ ] Conservar los movimientos contables mediante la política de retención aplicable.
- [ ] Mostrar un error real si la solicitud no pudo registrarse.

---

### Fase 12 — Sesiones, permisos y privacidad

Revisar defensivamente todas las operaciones por rol.

- [ ] Registro y verificación OTP.
- [ ] Caducidad y renovación de sesiones.
- [ ] Cierre de sesión efectivo (cookies limpiadas y dispositivo desvinculado).
- [ ] Tienda de revocación de refresh tokens (hoy los refresh JWT no se pueden revocar).
- [ ] Limpieza de datos locales y cachés al cambiar de usuario.
- [ ] Revocación de acceso a usuarios suspendidos.
- [ ] Separación de información de cada negocio.
- [ ] Acceso exclusivo del motociclista asignado a los datos del pedido.
- [ ] Protección de comprobantes y datos bancarios.
- [ ] Protección de ubicaciones y teléfonos.
- [ ] Restricción de operaciones administrativas.
- [ ] Validación de entradas en el servidor.
- [ ] Manejo de errores sin exponer información interna.
- [ ] Revisión de configuración de producción y gestión de secretos.
- [ ] Rotación de `APP_SECRET` al cerrar el corte, invalidando las cookies emitidas (pendiente registrado en `docs/AUDITORIA_PRODUCCION.md`).

---

## 4. Cambios técnicos necesarios

### Interfaces y API

Conservar React, tRPC, Hono, PostgreSQL, Drizzle y Capacitor.

| Operación | Responsabilidad |
|---|---|
| `order.create` | Crear pedidos sin duplicados (idempotente por referencia de intento) |
| `order.confirmQuote` | Confirmar precios actualizados |
| `payment.submitReceipt` | Registrar comprobantes |
| `payment.review` | Aprobar o rechazar anticipos |
| `commerce.respondToOrder` | Aceptar o rechazar su parte |
| `commerce.rejectItems` | Rechazar productos individuales |
| `driver.acceptOrder` | Aceptar exclusivamente un pedido |
| `driver.markCommercePickup` | Confirmar retiro individual |
| `payment.confirmCollection` | Registrar dinero recibido |
| `driver.completeDelivery` | Finalizar entrega validada |
| `customer.confirmDelivery` | Confirmación adicional |
| `incident.create` | Reportar problemas |
| `refund.register` | Registrar devolución |
| `settlement.confirm` | Confirmar liquidación |
| `claim.create` | Registrar reclamos reales |

Las operaciones críticas incluyen identificador único de idempotencia, versión esperada del pedido y validación del participante autorizado.

### Base de datos

Incorporar o ampliar estructuras para: estados individuales de negocios y productos; importes originales y definitivos con snapshot de tarifas; métodos, destinatarios y estados de pago; referencias y comprobantes; registro de movimientos financieros con moneda; rendiciones; liquidaciones; devoluciones; confirmaciones del cliente; incidencias; reclamos; eventos pendientes de notificación (outbox); dispositivos por usuario; historial administrativo; y `platform_timezone` / `currency` en `app_settings`.

### 4.1. Compatibilidad con datos existentes

- Preservar todos los pedidos y movimientos históricos.
- Versionar el modelo contable para diferenciar operaciones antiguas y nuevas.
- Evitar recalcular automáticamente liquidaciones cerradas.
- Someter los saldos históricos ambiguos a conciliación administrativa.
- Backfill desde `commission_entries`, `driver_earnings` y flags legados con dry-run y firma (§1.4).
- Probar migraciones desde una instalación limpia y desde una instalación existente.
- Comparar cantidades de registros y totales antes y después.
- Mantener una ruta de recuperación sin eliminar datos financieros creados después del cambio.

### 4.2. Proceso automático de migración (corrección v2)

- [ ] Dejar documentado y cubierto por prueba el doble alta de `drivers.commission_rate` (`0005`/`0006`) y los snapshots faltantes (`0005`, `0007`, `0008`): la instalación limpia y la actualización desde producción deben converger al mismo esquema, sin reescribir migraciones ya aplicadas.
- [ ] Sustituir el límite fijo `idx <= 13` de `scripts/upgrade-production-schema.mjs` por un runner que aplique **todas** las entradas del journal posteriores a la última registrada en `drizzle.__drizzle_migrations`, de forma idempotente y transaccional.
- [ ] Eliminar las listas hardcodeadas `additions`/`base` como fuente de verdad; el chequeo de salud (`/api/health`) debe verificar las estructuras nuevas o fallar el despliegue si el esquema no corresponde a la versión del código (hoy una migración posterior a 0013 no se aplica y `/api/health` sigue respondiendo `ready:true`).
- [ ] Probar: instalación limpia, actualización desde copia de producción actual y actualización con migraciones posteriores a la 0013 (T46).

---

## 5. Plan de pruebas de producción

### Pruebas funcionales obligatorias

| ID | Escenario | Resultado esperado |
|---|---|---|
| T01 | Pedido en efectivo | Entrega y rendición correctas |
| T02 | Transferencia anticipada | Negocios esperan aprobación |
| T03 | Transferencia rechazada | Cliente puede reenviar |
| T04 | Transferencia al recibir | Receptor verifica ingreso |
| T05 | Compra en tres negocios | Un solo envío |
| T06 | Un negocio rechaza | Continúan los demás |
| T07 | Todos rechazan | Cancelación completa con devolución total (incluido envío) |
| T08 | Rechazo después de anticipo | Devolución correcta (solo productos rechazados) |
| T09 | Negocio no responde | Alerta administrativa |
| T10 | Un negocio listo antes de los demás | Retiro parcial permitido tras aceptación global |
| T11 | Dos motociclistas aceptan simultáneamente | Solo uno obtiene el pedido |
| T12 | Un motociclista intenta aceptar otro pedido | Operación bloqueada |
| T13 | Administrador intenta doble asignación | Operación bloqueada |
| T14 | Cliente pulsa confirmar repetidamente | Un único pedido |
| T15 | Internet falla después de confirmar | Recuperación sin duplicación |
| T16 | Precio cambia durante la compra | Nueva confirmación |
| T17 | Producto se agota | Aviso y recálculo |
| T18 | Pedido inferior al mínimo | Confirmación bloqueada |
| T19 | Compra por kilogramo | Cantidades e importes exactos |
| T20 | Cantidad llega a cero | Se elimina del carrito, no del catálogo ni de la base |
| T21 | Pedido cancelado intenta avanzar | Operación bloqueada |
| T22 | Motociclista completa dos veces | Una única ganancia |
| T23 | Cliente confirma recepción | Evidencia guardada |
| T24 | Cliente reporta problema | Incidencia administrativa |
| T25 | Cliente no confirma | Entrega permanece finalizada |
| T26 | Cambio de comisión | Historial intacto (snapshot por pedido) |
| T27 | Liquidación simultánea | Ningún pago duplicado |
| T28 | Motociclista con dinero pendiente | Saldo preservado |
| T29 | Desactivación de motociclista | Historial conservado |
| T30 | Eliminación de producto vendido | Historial conservado (archivado) |
| T31 | GPS desactivado | Aviso y dirección alternativa |
| T32 | GPS recuperado | Posición actualizada |
| T33 | Aplicación en segundo plano | Seguimiento comprobado |
| T34 | Cambio de cuenta en el dispositivo | Sin datos ni avisos cruzados |
| T35 | Reinicio del servidor | Pedidos y eventos recuperados |
| T36 | Reclamo del cliente | Ticket real visible para administrador |
| T37 | Solicitud de baja | Proceso completo y verificable (trámite + ejecución) |
| T38 | Fallo de notificación | Reintento sin duplicación |
| T39 | Fallo al guardar configuración | Ningún cambio parcial |
| T40 | Restauración de respaldo | Datos y saldos conciliados |

### Pruebas adicionales derivadas de la revisión (corrección v2)

| ID | Escenario | Resultado esperado |
|---|---|---|
| T41 | Matriz de permisos automatizada: cada procedimiento sensible × rol anónimo/cliente/negocio/motociclista/admin | Solo roles autorizados; sin IDOR en pedidos, chat, comprobantes ni datos bancarios |
| T42 | Rechazo parcial de un ítem en pedido de 3 negocios | Envío intacto; comisión del negocio sobre su subtotal restante; parte del motociclista sin cambio; devolución = productos rechazados; suma de movimientos = totales |
| T43 | Pedido entregado 23:59 hora local del último día del periodo | Cae en el periodo correcto según `platform_timezone`; sin desfase por UTC |
| T44 | Entrega o reintento duplicado sobre el mismo pedido | Exactamente un asiento por participante en el libro nuevo; el trigger legado no duplica; prohibido reabrir entregados |
| T45 | Cantidades fraccionadas + comisiones con redondeo | Redondeo half-up por línea y por comisión; la suma de componentes cuadra al centavo |
| T46 | Migración desde instalación limpia, desde copia de producción y con migración posterior a 0013 | Aplica todas las entradas del journal; `/api/health` refleja el esquema real; totales antes = totales después |
| T47 | Diferencia contable inyectada de 1 centavo | La conciliación la detecta, alerta al administrador y bloquea la liquidación automática |

Estas son las pruebas mínimas de negocio. Se complementan con casos individuales para cada formulario, campo, botón, ruta, permiso y operación descubiertos en el inventario.

### Dispositivos y entornos

Chrome de escritorio; navegador móvil; Android físico; iPhone físico; aplicación instalada; diferentes tamaños de pantalla; internet lento; conexión intermitente; pantalla bloqueada; múltiples usuarios simultáneos; reinicio y despliegue del servidor.

### Evidencias de cada prueba

ID, pantalla, usuario y rol, condiciones iniciales, acción realizada, resultado esperado, resultado obtenido, cambios en base de datos, movimientos financieros, notificaciones recibidas, estado aprobado/fallido/bloqueado, evidencia de la corrección y repetición de la prueba.

---

## 6. Despliegue, respaldo y autorización de producción

### Respaldo y recuperación (corrección v2)

- RPO objetivo ≤ 15 minutos si el proveedor ofrece recuperación a un punto en el tiempo (PITR); en su defecto, volcado lógico automático diario verificado. RTO objetivo ≤ 4 horas.
- Ensayo de restauración documentado antes de cualquier migración real y luego con periodicidad trimestral; registrar tiempo real de restauración y conciliación de totales (T40).
- Retención mínima de respaldos: 30 días; conservar una copia previa a cada migración hasta 30 días después de la puesta en producción.

### Conciliación y alertas (corrección v2)

- Proceso diario de conciliación: suma de movimientos por pedido y participante vs. totales del pedido y liquidaciones.
- Cualquier diferencia distinta de cero alerta al panel administrativo, registra el detalle y bloquea liquidaciones automáticas del periodo afectado (T47).
- Registrar también las alertas operativas: negocio sin responder 5 minutos, pagos pendientes de aprobación, deudas de motociclistas.

### Preparación

- [ ] Congelamiento de funcionalidades nuevas durante la ejecución del plan; solo se aceptan correcciones del plan.
- [ ] Compilación limpia de frontend y backend.
- [ ] Pruebas unitarias completas.
- [ ] Pruebas de integración con PostgreSQL aislado.
- [ ] Pruebas de extremo a extremo con usuarios de prueba.
- [ ] Migraciones verificadas (limpia, copia de producción y posterior a 0013).
- [ ] Configuración de Render revisada.
- [ ] Variables de entorno comprobadas sin revelar secretos.
- [ ] WhatsApp OTP validado.
- [ ] Firebase y APNs validados en dispositivos físicos.
- [ ] Copias de seguridad y restauración verificadas (RPO/RTO).
- [ ] Configuración Android e iOS revisada.
- [ ] Monitorización de errores y diferencias contables (conciliación diaria activa).

### Estrategia de ejecución por rebanadas verticales (corrección v2)

El alcance abarca casi todo el proyecto y la red de pruebas actual es parcial (existen pruebas en `api/`, no así en `server/` ni en `src/`). Se ejecuta en rebanadas con compuerta de regresión: ninguna rebanada siguiente inicia hasta que la anterior esté en verde.

| Rebanada | Contenido | Compuerta de salida |
|---|---|---|
| S0 | Fase 0: congelamiento, respaldo/restauración, inventario, matriz de permisos, base de pruebas | Inventario y respaldo verificado |
| S1 | Protecciones de borrado (motociclista, negocio, producto), runner de migraciones > 0013 y corrección de instalación limpia | T29, T30, T46 y regresión de seguridad T41 en verde |
| S2 | Libro financiero, reemplazo del trigger 0009, backfill con dry-run, redondeo half-up; pedido en efectivo punta a punta | T01, T14, T15, T22, T44, T45, T47 en verde |
| S3 | Transferencia anticipada, comprobantes y devoluciones | T02, T03, T08 en verde |
| S4 | Multicomercio: aceptación/rechazo, recálculo y asignación concurrente | T04–T13, T18–T21, T42 en verde |
| S5 | Liquidaciones, zona horaria, rendiciones, bajas lógicas y dashboard contable | T26–T28, T43 y conciliación en verde |
| S6 | Notificaciones/outbox, dispositivos, reclamos, bajas de cuenta, sesiones y dispositivos físicos | T23–T25, T31–T38, T39, T40 en verde |

### Lanzamiento controlado

1. Entorno de pruebas independiente.
2. Simulación completa de todos los roles.
3. Piloto con negocios y motociclistas controlados.
4. Conciliación de cada pedido del piloto.
5. Corrección de incidencias.
6. Apertura progresiva a clientes.

### Condiciones obligatorias para declarar el sistema listo

| Indicador | Exigencia |
|---|---|
| Errores financieros críticos | 0 |
| Diferencias contables sin explicar | $0,00 |
| Pedidos duplicados en pruebas | 0 |
| Cobros duplicados en pruebas | 0 |
| Asignaciones simultáneas indebidas | 0 |
| Pérdida de historial | 0 |
| Formularios simulados presentados como reales | 0 |
| Errores críticos abiertos | 0 |
| Pruebas obligatorias de negocio | 100 % aprobadas (T01–T47) |
| Formularios y acciones inventariados | 100 % revisados |
| Restauración de respaldo | Verificada con RPO/RTO medidos |
| Aplicaciones móviles | Verificadas físicamente |

### Entregables finales

- Informe de auditoría por archivo y módulo.
- Inventario de funcionalidades y formularios.
- Registro de errores encontrados y corregidos.
- Diagrama definitivo de estados.
- Modelo financiero documentado (incluidas decisiones de §2.1).
- Informe de backfill y conciliación del libro legado (§1.4).
- Matriz de permisos con el control efectivo por endpoint (middleware y handler).
- Matriz de notificaciones.
- Pruebas automatizadas de regresión.
- Informe de conciliación financiera.
- Evidencias de pruebas móviles.
- Procedimiento de respaldo y recuperación con RPO/RTO.
- Manual operativo del administrador.
- Informe final de autorización o bloqueo de producción.

**Principio rector:** ninguna funcionalidad se declarará terminada solamente porque aparece en pantalla o porque el código compila. Deberá comprobarse que ejecuta la operación correcta, conserva los datos, actualiza los estados, informa a los participantes correspondientes y mantiene el dinero conciliado.

---

## 7. Registro de correcciones a la versión anterior del plan

| # | Vacío detectado en la revisión | Dónde quedó corregido |
|---|---|---|
| 1 | El trigger contable de `0009` (`orders_record_commissions_on_delivery` → `commission_entries`) no se reconciliaba con el libro nuevo: riesgo de doble contabilización | Fase 1.4, requisitos de compatibilidad y backfill, T44 |
| 2 | Se hablaba de procedimientos públicos como deuda de Fase 12; en realidad `chat.*` y `order.updateStatus` ya validan dentro del handler, pero la verificación de permisos debe hacerse temprano y por endpoint | Fase 0 (matriz con permiso efectivo), Fase 1.5, Fase 12, T41 |
| 3 | Faltaban reglas de redondeo, reparto del envío/comisiones en rechazo parcial, zona horaria de cortes y moneda única | §2.1, Fase 3, Fase 8, T42, T43, T45 |
| 4 | T20 era ambiguo ("producto eliminado correctamente") y chocaba con el archivado histórico | §2.1 punto 5 y tabla de pruebas T20 |
| 5 | El defecto de migraciones `0005`/`0006` y los límites hardcodeados del runner (`idx <= 13`, listas `additions`, `/api/health` que no detecta esquemas nuevos) no eran entregables explícitos | Fase 0, §4.2, T46, rebanada S1 |
| 6 | El plan no definía estrategia de ejecución ni congelamiento; el riesgo de ejecución era el principal | §6 "Estrategia de ejecución por rebanadas verticales" y "Congelamiento" |
| 7 | Faltaban RPO/RTO de respaldo y alertas automáticas por diferencias contables | §6 "Respaldo y recuperación" y "Conciliación y alertas", T47 |

---

*Fin del documento. La versión original del plan queda sustituida por esta versión corregida.*
