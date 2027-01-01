# Auditoría de producción de Ya Llega — avance

Fecha: 26 de diciembre de 2026 (hora de Ecuador). Estado: **núcleo auditado y desplegado; quedan pendientes no bloqueantes al final**.

## Qué se comprobó

- Línea base: `npm run check` OK; 42 pruebas unitarias OK; las 4 integraciones existentes se omitían por falta de base; `npm run lint` con 344 errores en 69 archivos.
- Simulador local con PostgreSQL 16 desechable (puerto 55439), Chromium y OTP simulado: **43 comprobaciones de interfaz en verde**, cubriendo admin, comercio, equipo comercial, cliente y repartidor, pedidos por efectivo y transferencia, mapa, comisiones, bajas, WhatsApp OTP y anchos de 320/390/1280 px.
- Producción: `/api/health` = `ready:true`; se verificó el bundle desplegado contra el build local.
- `WAITING_FOR_REVIEW` en App Store Connect al momento de esta actualización.

## Correcciones ya desplegadas (commit `d948074`)

1. **Chat protegido.** `chat.send/getByOrder/markAsRead` ya no son públicos: la identidad sale de la sesión firmada, se valida que el actor participe en el pedido y se ignora cualquier `senderId`, `senderName` o `senderType` enviado por el cliente. Se quitaron esos campos de las pantallas de cliente y repartidor.
2. **Acceso reforzado.** Se eliminó la mutación pública `login.seedAdmin`; se agregó bloqueo temporal después de 5 intentos fallidos por identidad + IP para admin, comercio y repartidor. Pruebas unitarias, de integración y smoke en producción (el intento 6 devuelve 429).
3. **Credenciales débiles de producción rotadas.** Se cambiaron las contraseñas de administrador, comercio de prueba y repartidor que todavía aceptaban las claves documentadas. Las nuevas credenciales quedaron en archivos locales no versionados; las claves anteriores fueron rechazadas. **Segundo factor pendiente:** no se rotó `APP_SECRET`; las cookies ya emitidas podrían seguir vigentes hasta expirar y hay que decidir si se cierran todas las sesiones.
4. **Privilegio de comercio.** Un comercio pendiente ya no puede autoactivarse pasando `status: "active"` a `commerce.update`; el estado solo lo cambia administración. Hay una prueba de regresión.
5. **Matemática exacta.** Se creó `contracts/money.ts` para calcular en centavos/milésimas y redondear half-up. El servidor ya no pierde un centavo en cantidades fraccionadas como `19.99 × 2.5` (ahora 49.98, antes 49.97), y el carrito, la barra de compra y el selector por kilo/importe usan la misma aritmética. Hay pruebas unitarias y de integración multi-comercio.
6. **País/teléfono correctos.** Registro e ingreso de cliente ya no abren Chile: usan Ecuador por defecto y Argentina si el navegador está en `es-AR`; se corrigió formato de fecha `es-CL` en bajas. El simulador se actualizó a teléfonos de Ecuador/Argentina y el OTP simulado acepta +593, +54 y +56.
7. **Resiliencia de interfaz.** Se agregó Error Boundary global en español con botón Reintentar; se ocultó React Query Devtools fuera de desarrollo.
8. **Limpieza de producción.** El comercio “Ya Llega Demo” pasó a `pending`: ya no aparece en el catálogo público, pero la cuenta de revisión sigue entrando y ve sus tres productos. La cuenta demo no tiene privilegios de administración.
9. **Pruebas nuevas.** 19 archivos y 62 pruebas en verde, incluidas integración real con base desechable: chat, throttle de login, privilegios de comercio, catálogo, pagos, comisiones, preparación multi-comercio, matemática de pedidos y finanzas. El simulador completo volvió a pasar 43/43 tras los cambios.
10. **Contadores del panel admin.** PostgreSQL devuelve `COUNT(*)` como texto; `totalDrivers` se estaba concatenando (`"0" + "4" = "04"`). Ahora todos los contadores del dashboard se convierten a número. Verificado en producción tras el despliegue: `totalDrivers = 4`, `totalOrders = 48` (números).
11. **Tipografía y CSP.** El HTML pedía Outfit a Google Fonts pero el CSP bloqueaba el CSS y las fuentes, generando errores en consola y usando una tipografía de reemplazo. El CSP ahora permite `fonts.googleapis.com` para estilos y `fonts.gstatic.com` para fuentes; comprobado en producción que Outfit carga y ya no hay errores CSP.
12. **Liquidaciones claras y sin doble envío.** Los botones de comisiones ahora dicen **“Registrar cobro”** o **“Registrar pago”** según la intención, muestran un aviso de confirmación con entidad, cantidad y monto, y aclaran que solo marcan movimientos como saldados sin mover dinero. Los botones se bloquean mientras se procesa; el servidor es idempotente ante una doble pulsación (regresión concurrente: solo 1 de 2 solicitudes aplica el cambio). El resultado informa monto/entidad y cada fila muestra el estado **Pendiente de saldar** o **Saldado**.

## Smoke real en producción después del despliegue

- Chat anónimo (`getByOrder` y `send`): HTTP 401.
- `login.seedAdmin`: ya no existe (404).
- Sexto intento de login fallido: HTTP 429.
- Login nuevo de admin, comercio y repartidor: OK; `admin123`, `comercio123` y `moto123` rechazados.
- Panel admin, panel comercio y panel repartidor: cargan sin errores JavaScript ni respuestas 5xx en Chromium.
- Se recorrieron **19 rutas de producción** de Admin (10), Comercio (5) y Repartidor (4) a 1280 px: todas cargaron en la ruta esperada, sin errores de página, sin respuestas 5xx y sin desborde horizontal.
- Registro e ingreso de clientes: Ecuador muestra +593; Argentina muestra +54; cero errores de página.
- Comercio demo: fuera de `commerce.list` público, con 3 productos visibles solo para su dueño.

## Prueba real de escritura en producción (26-dic-2026)

- Se creó una cuenta de cliente marcada **QA Auditoría** y un repartidor QA temporal, y se reabrió momentáneamente el comercio demo (luego volvió a `pending`).
- El pedido real #49 recorrió **creado → preparando → listo → repartido → en camino → entregado** por las APIs reales de producción. Total calculado: `4.50 + 1500.00 = 1504.50` (el precio de envío global estaba en 1500; los productos demo eran de 4.50). El pedido generó 1 fila de ganancia del repartidor, 2 de comisiones, 7 de historial y 1 de items.
- Al terminar se eliminaron **pedido, items, historial, comisiones, ganancias, cliente QA y repartidor QA**; la base confirmó conteo 0 en todas las tablas y el comercio demo quedó `pending`. No se cobró ni se movió dinero real.
- No se usó OTP real: la sesión de cliente QA se firmó con el secreto de la app exclusivamente para esta prueba controlada. Es distinto de un cliente real que entra por OTP de WhatsApp.
- **Registro real por OTP:** se completó el formulario de producción con el número ecuatoriano autorizado por el dueño; NeuroAPI envió el código por WhatsApp, el dueño lo pasó, se verificó en la UI y la cuenta real (customer id 17) entró a `/home`. Esa cuenta queda registrada porque es el número de prueba del dueño.
- **Compra real por UI, transferencia y GPS:** la cuenta OTP navegó Home → búsqueda → comercio demo → carrito → checkout. Eligió **Transferencia**, usó **Ubicación actual** (GPS), confirmó el pedido #50 y abrió el seguimiento. El mapa renderizó con Leaflet y **14 respuestas HTTP 200 de `tile.openstreetmap.org`**, sin errores JS ni 5xx. Luego se completó por las APIs reales: preparando → listo → retirado → en camino → entregado. La UI mostró el estado en camino, el repartidor QA y el mapa. Contabilidad: 1 earning, 2 commissions, 7 history, 1 item. El pedido y el repartidor QA se eliminaron y el comercio demo volvió a `pending`.
- **Liquidación real de comisiones:** en un pedido QA adicional en producción, `admin.settleCommissions` marcó como `settled=true` el asiento del comercio (0.45) y el del repartidor (375.00), ambos con `settledCount:1`. Luego se eliminaron los asientos QA, el pedido y el repartidor, y se restauró el comercio demo a `pending`. Quedó confirmado que la cuenta de prueba id17 sigue registrada y sin pedidos QA pendientes.

## Verificación APNs

- Se creó la APNs Auth Key de producción **`CFN5HAH47Z`** (Team `6BRS6467N6`, Production, Team Scoped) y se cargaron en Render `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` y `APNS_KEY_P8`; Render redeployó correctamente.
- Prueba contra Apple con un token de dispositivo deliberadamente inválido: APNs respondió `400 BadDeviceToken`, lo que valida la autenticación JWT/HTTP2 y que la llave productiva está activa. No hay ningún token iOS real registrado en producción (0 tokens de 64 hex en customers/drivers/users), así que **falta confirmar una notificación recibida en un iPhone real**.

## Pendientes para cerrar la auditoría

- **Lint:** quedan ~344 errores históricos, sobre todo `any`, escapes y silencios de error; no se deben ocultar con supresiones globales.
- **Notificaciones iOS:** la llave APNs y las variables en Render ya están configuradas; la autenticación con Apple fue validada. Falta una prueba de entrega a un iPhone real (no hay ningún token iOS registrado todavía), y verificar el comportamiento de la app en ese dispositivo.
- **Revisión manual completa de UX:** el simulador cubre 43 recorridos, pero no todos los archivos/estados. Queda la pasada final de cada página a 320–1440 px y de estados lentos/error, además de brechas de accesibilidad y copy.
- **App Store:** aprobada y publicada el 28-dic-2026 (1.0, `READY_FOR_SALE`), visible en Ecuador y Argentina. La app cargada en App Store es la web remota, por lo que los fixes ya desplegados los ve el usuario sin subir binario.
- **Seguridad de sesiones:** evaluar rotación de `APP_SECRET` y cierre global de sesiones después de rotar contraseñas.
- **Riesgo 4.2 (histórico):** Apple ya aprobó la 1.0; el riesgo de “web envuelta” quedó superado por la revisión. Reevaluar si cambia sustancialmente la app.

## Google Play / Android (actualizado 29-dic-2026)

- La app de delivery está publicada en Play como **Ya Llega** con package **`com.yallega.delivery`**. La versión de producción vigente es **2 (1.1)**, publicada el **1-ene-2027 a las 2:55 p.m. UTC-5** (Envío 8 “Publicado”), al **100% en Argentina y Ecuador**. La 1.0.0 (3 países, 16 instalaciones al 29-dic) quedó reemplazada. No confundir con la app de tránsito homónima de `com.yallega.app`.
- La upload key original registrada en Play tiene SHA-256 `EF:52:D3:45:A6:56:F5:D0:96:E6:65:54:50:30:08:AD:56:DE:6C:74:8C:12:E0:9A:6A:1E:EA:2F:65:0D:7F:E6`; su clave privada no estaba en la PC ni en Git. El keystore local `yallega-upload.jks` (SHA-256 `8E:A9:24:...)` no coincidía.
- **29-dic-2026:** se solicitó el restablecimiento de la clave de carga con `android/upload_certificate.pem`. Play mostró que la nueva clave entra en vigencia el **31-dic-2026 a las 7:01 p.m. UTC-5 = 1-ene-2027 a las 00:01 UTC**; el correo de confirmación de Google asocia las huellas SHA-1 `4A:58:53:20:...` (las de `yallega-upload.jks`). No subir antes.
- El proyecto local Android ya usa `com.yallega.delivery`, versionCode **2**, versionName **1.1**, y el `google-services.json` incluye el cliente Android nuevo de Firebase (también se registró `com.yallega.delivery` en el proyecto `ya-llega-a43cb`). El AAB corregido está compilado (5.797.863 bytes) e incluye `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION` y `@capacitor/geolocation`.
- La clave nueva quedó activa el 1-ene-2027; se subió el AAB 1.1 a Pruebas internas y luego se promovió a Producción con confirmación del dueño. Pendiente: confirmar en un dispositivo real que Play Store entrega la 1.1 y que el diálogo nativo de ubicación aparece.
- **Estado de comerciante:** Play bloqueó el envío hasta completar la declaración a nivel de app. Se respondió “Sí, mi estado de comerciante se aplica a esta app” y se guardó la URL pública de Condiciones del Servicio. La publicación salió bien.
- **Seguridad de los datos (ficha pública):** no se comparten datos con terceros; se declara recolección de Ubicación aproximada e Información personal (nombre, correo, teléfono); cifrado en tránsito; eliminación de datos a solicitud. Revisar posible desalineación: el manifiesto pide ubicación precisa (ACCESS_FINE_LOCATION) y la declaración pública dice “Ubicación aproximada”.
