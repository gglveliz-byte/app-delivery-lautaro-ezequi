# Ya Llega en el App Store (iOS) — estado y operación

Última actualización: 26 de diciembre de 2026.

## Estado actual

- **Versión 1.0 (build 5) enviada a revisión de Apple** desde App Store Connect.
- Estado verificado por API: **`WAITING_FOR_REVIEW`**. Apple avisa por correo cuando termina la revisión; el tiempo estimado en pantalla es de hasta 48 horas.
- **Publicación:** automática después de la aprobación (`AFTER_APPROVAL`).
- **App Store Connect app ID:** `6852565083`; **Bundle ID:** `com.yallega.app`; **SKU:** `YALLEGA-IOS-001`.
- **Cuenta:** Apple Developer Program Individual, Team ID `6BRS6467N6`.
- **Precio:** gratis ($0.00), disponible al publicarse en **Ecuador y Argentina**.
- **Categorías:** Food & Drink (principal) / Shopping (secundaria).
- **Privacidad de la app:** respuestas publicadas; 11 tipos de datos declarados, vinculados al usuario, usados para funcionalidad de la app, sin seguimiento.
- **Clasificación por edades:** cuestionario completado (chat, contenido generado por usuarios y ubicación compartida declarados). El resultado se muestra en la ficha de App Store Connect.

## Ficha y capturas

- Localización principal: **español (México)**.
- Descripción, texto promocional, palabras clave, URL de soporte (`/legal`), URL de marketing (raíz) y URL de privacidad (`/politica-de-privacidad`) completados.
- **iPhone 6.9"**: 4 capturas de 1320 × 2868 (bienvenida, registro, acceso de clientes y acceso de comercio/repartidor), en el conjunto `APP_IPHONE_67`.
- **iPad 13"**: 3 capturas de 2064 × 2752 (bienvenida, registro y acceso de clientes), en el conjunto `APP_IPAD_PRO_3GEN_129`. Son obligatorias porque el proyecto es universal.
- Las capturas se tomaron de la app web real en producción con Playwright (Chromium), no son ilustraciones generadas.

## Cuenta demo para App Review

- **Email:** `apple-review@yallega.app` · el **password** está únicamente en App Review Information de App Store Connect y en el archivo local no versionado `.gh-tools/reviewer-demo.json`.
- Es una cuenta **solo de comercio** (usuario id 127), asociada al comercio **“Ya Llega Demo”** (id 15), ubicado en Quito. El comercio está en estado `pending` (no visible en el catálogo público); el dueño sigue viendo su catálogo al iniciar sesión.
- Tiene tres productos marcados “(demo)”: café, sándwich y jugo. Se crearon solo para mostrar el panel de comercio.
- **Cómo ingresar:** pantalla de bienvenida → «¿Eres comercio o repartidor? Ingresa aquí» → pestaña **Email** → email y contraseña demo. Abre el panel del comercio con Inicio, Pedidos, Productos, Resumen y Perfil.
- El registro/ingreso de clientes usa OTP por WhatsApp a un número real y no tiene contraseña. Por eso la revisión usa el acceso por email de comercios. Si Apple pide probar el flujo de cliente, hay que agregar una cuenta de cliente reviewer y una verificación de código controlada.
- Contacto de revisión: Luis Damian Veliz Mantuano, `info@neurochat.com.ec`, `+593985137510`.

## Build iOS y CI

- Proyecto Capacitor 8.5 con Swift Package Manager en `ios/`; shell remoto a `https://app-delivery-lautaro-ezequi.onrender.com`.
- Workflow `.github/workflows/ios-testflight.yml` (`workflow_dispatch`), runner `macos-26-intel`, Node 22, Xcode 26.6 / SDK iOS 26.5.
- Firma manual: certificado Apple Distribution + perfil App Store “Ya Llega App Store CI”; se cargan desde GitHub Actions Secrets. No versionar `.p8`, `.p12`, perfiles, cookies ni `.gh-tools/`.
- Última ejecución con build válido: run `52017961740`; el archivo se procesó como build **5** en App Store Connect, quedó **VALID** y está adjunto a la versión 1.0.
- El `ls` final que marcaba la ejecución como roja se quitó en el commit `5fbc01e`; no se relanzó solo para tener el check verde.

## Pendientes / riesgos conocidos

- **Push en iOS configurado y pendiente de prueba en dispositivo real:** APNs Auth Key `CFN5HAH47Z` (Team `6BRS6467N6`, Production, Team Scoped), creada y guardada fuera del repo en `C:\Users\HP\Downloads\AuthKey_CFN5HAH47Z.p8`. Se cargaron en Render `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8` y `APNS_BUNDLE_ID=com.yallega.app`, y el redeploy quedó Live. Una prueba con token inválido recibió `400 BadDeviceToken` desde Apple, validando JWT/HTTP2 y la credencial; todavía no hay un token iOS real registrado para confirmar recepción en un iPhone. Para sandbox opcional: `APNS_USE_SANDBOX=1`.
- **Regla 4.2 (Minimum Functionality):** la app es una WebView con `server.url` a Render. Apple puede considerar que es una web empaquetada. Si lo objeta, hay que empaquetar el frontend en la app y mantener el backend en Render, o reforzar funciones nativas y explicar en Review Notes.
- **Demo de cliente:** no hay un camino de OTP controlado para el revisor; solo la cuenta demo de comercio. Si Apple lo pide, agregar una cuenta de cliente reviewer con código controlado y seguro (sin afectar cuentas reales).
- **Disponibilidad:** Ecuador y Argentina, ambos como «Disponible al publicarse la app». Se confirmó el 26-dic-2026 después de corregir la selección inicial que solo incluía Ecuador. Los 173 países o regiones restantes quedan no disponibles por ahora.
- **Actualización de SDK:** a partir de abril de 2027 Apple exigirá compilar con Xcode 27 / SDK iOS 27. Antes de esa fecha hay que actualizar el runner y regenerar el build.
- **Credenciales locales:** `.gh-tools/` contiene tokens, cookies temporales y credenciales de la cuenta demo; está fuera de Git y no debe compartirse ni subirse.

## Notas de mantenimiento

- Para cambios de ficha o estado, la API de App Store Connect se usa con la clave `RW33U4XN77` (el `.p8` está fuera del repo, en `C:\Users\HP\Downloads\AuthKey_RW33U4XN77.p8`).
- Para un nuevo build: Actions → **iOS TestFlight** → Run workflow → `marketing_version` (por ejemplo `1.0.1`). Cada ejecución incrementa `CURRENT_PROJECT_VERSION` con el número de run.
- Después de un build nuevo: esperar procesamiento en App Store Connect, adjuntarlo a la versión y volver a enviar a revisión.
