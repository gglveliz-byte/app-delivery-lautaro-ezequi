# Ya Llega en el App Store (iOS) — guía y estado

Última actualización: 17 de diciembre de 2026.

## Resumen

- **Bundle ID:** `com.yallega.app` (el mismo identificador que Android).
- **App:** Ya Llega, shell Capacitor 8.5 que carga `https://app-delivery-lautaro-ezequi.onrender.com` (mismo Render que ya usan en producción).
- **Cuenta:** la tiene que crear el titular (Lautaro / el dueño legal). Apple exige Apple Account con 2FA, verificación de identidad, aceptación de contratos y pago. Yo no puedo crear la cuenta, aceptar esos contratos ni pagar por vos; sí puedo dejarte todo lo demás listo y guiarte paso a paso.
- **Mac:** no hace falta. El repo es público y ya tiene GitHub Actions; el workflow `iOS TestFlight` usa un runner `macos-26` (Xcode 26.6) de GitHub sin costo para repositorios públicos.
- **Costo Apple:** 99 USD/año (puede variar en moneda local). Se paga al inscribirse al Apple Developer Program.
- **Requisito vigente:** desde el 28 de abril de 2026, App Store Connect solo acepta apps compiladas con Xcode 26 o superior (SDK iOS 26). El workflow ya usa `macos-26` con Xcode 26.6.

Fuentes: [Apple Developer Program — inscripción](https://developer.apple.com/programs/enroll/), [Apple — requisitos de SDK](https://developer.apple.com/support/upcoming-requirements/), [GitHub — macos-26 disponible](https://github.blog/changelog/2026-02-26-macos-26-is-now-generally-available-for-github-hosted-runners/).

## Lo que ya quedó en el repo (cambios locales, pendientes de commit/push)

| Archivo | Qué hace |
| --- | --- |
| `ios/` | Proyecto nativo iOS generado con Capacitor 8.5 (Swift Package Manager, no CocoaPods). |
| `package.json` / `package-lock.json` | Agregan `@capacitor/ios@8.5.0` (misma versión que core/android). |
| `ios/App/App/Info.plist` | Permisos de ubicación, cámara y fotos; `UIBackgroundModes` remoto; `ITSAppUsesNonExemptEncryption=false`; idioma español; `arm64`. |
| `ios/App/App/AppDelegate.swift` | Callbacks de APNs que exige `@capacitor/push-notifications` en iOS. |
| `ios/App/App/App.entitlements` + `project.pbxproj` | Capability Push Notifications (`aps-environment`). |
| `ios/App/App/Assets.xcassets` | Icono App Store 1024×1024 y splash con la marca Ya Llega (fondo verde `#099C4C`). |
| `ios/App/App.xcodeproj/xcshareddata/xcschemes/App.xcscheme` | Scheme compartido `App` para que `xcodebuild` funcione en CI. |
| `ios/ExportOptions.plist` | Exportación `app-store-connect` con destino `upload` y Team ID reemplazado por el workflow. |
| `.github/workflows/ios-testflight.yml` | Compila, firma automáticamente con App Store Connect API key y sube a App Store Connect / TestFlight. |
| `docs/IOS_APP_STORE.md` | Este documento. |

### Cómo compila el workflow

`npm ci` → `npm run build` → `npx cap sync ios` → `xcodebuild archive` → `xcodebuild -exportArchive` (sube el IPA a App Store Connect).

- `MARKETING_VERSION` = input `marketing_version` (por defecto `1.0.0`).
- `CURRENT_PROJECT_VERSION` = `GITHUB_RUN_NUMBER` (siempre sube).
- Firma: automática con la cuenta de Apple usando una **App Store Connect API key** (Team Key con rol Admin). Los certificados y perfiles los crea `xcodebuild -allowProvisioningUpdates`.
- Al ser repo público, los minutos de runners estándar de GitHub son gratis. No poner nunca llaves o `.p8` en archivos: van en **Actions secrets**.

## Fase 1 — lo que tenés que hacer vos

1. **Apple Account (ex Apple ID)** con verificación en dos factores. Si ya tenés una en el iPhone, mejor usar esa. No compartas tu contraseña ni códigos 2FA.
2. **Inscribirte al Apple Developer Program** en https://developer.apple.com/programs/enroll/ (o desde la app Apple Developer en el iPhone).
   - **Individual:** factura a tu nombre; el nombre legal del titular aparece como vendedor en el App Store.
   - **Organización:** muestra el nombre de la empresa; requiere entidad legal y número D-U-N-S.
   - Completá tus datos reales como figura en tu documento; Apple puede pedir verificación de identidad.
   - Pagá los 99 USD/año (tarjeta). Guardá el correo de confirmación. La aprobación puede tardar de horas a un par de días.
3. Cuando la cuenta esté activa, avisame. Necesito que hagas esto (10 min):
   - **Team ID:** developer.apple.com/account → Membership details (10 caracteres).
   - **App Store Connect API key:** appstoreconnect.apple.com → Users and Access → Integrations → App Store Connect API → pestaña **Team Keys** → `+`. Nombre: `Ya Llega iOS CI`. Rol: **Admin**. Descargá el `.p8` (se descarga una sola vez) y copiá **Key ID** e **Issuer ID**.
   - **Registrar el Bundle ID** `com.yallega.app` en developer.apple.com/account → Certificates, Identifiers & Profiles → Identifiers. Activá la capability **Push Notifications**.
   - **Crear la app en App Store Connect:** Apps → `+` → New app. Plataforma iOS, nombre `Ya Llega` (si está ocupado, `Ya Llega – Delivery`), idioma principal español, Bundle ID `com.yallega.app`, SKU `YALLEGA-IOS-001`.
4. Cargar los 4 secrets en GitHub: repo → Settings → Secrets and variables → Actions → New repository secret.

   | Secret | Valor |
   | --- | --- |
   | `APPLE_TEAM_ID` | Team ID de 10 caracteres |
   | `ASC_KEY_ID` | Key ID de la API key |
   | `ASC_ISSUER_ID` | Issuer ID de la API key |
   | `ASC_KEY_P8` | Todo el contenido de `AuthKey_XXXXXXXXXX.p8` (incluidas las líneas `BEGIN PRIVATE KEY` / `END PRIVATE KEY`) |
5. Avisarme si querés que haga yo el commit y push a `master` (o hacelo vos desde GitHub Desktop). Hay cambios previos sin commitear en `android/` que no son míos; no los mezclo sin que confirmes.
6. Para que las **notificaciones push funcionen en iPhone** hace falta además una llave APNs:
   - developer.apple.com/account → Keys → `+` → marcá **Apple Push Notifications service (APNs)** → descargá el `.p8` y anotá su Key ID.
   - En Render, agregar variables: `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8` (contenido del .p8), `APNS_BUNDLE_ID=com.yallega.app`.
   - Avisame cuando estén: falta implementar en el servidor el envío a APNs (hoy `server/lib/firebase.ts` solo habla FCM; el token de iOS es de APNs).

## Fase 2 — lo que hago yo

Con la cuenta aprobada, los secrets cargados y el push hecho:

1. Disparar **Actions → iOS TestFlight → Run workflow** (versión `1.0.0`).
2. Revisar logs; corregir lo que falle (firma, capabilities, Swift Package Manager, etc.).
3. Cuando el build aparezca en **TestFlight**, avisarte para que lo pruebes en un iPhone real.
4. Completar la ficha de App Store Connect (metadatos, capturas 6.9" para iPhone, privacidad, edad, precio gratis) y enviar a revisión.
5. Responder las dudas de App Review si llegan.

## Riesgos que hay que resolver antes de enviar a revisión

- **Regla 4.2 de Apple (Minimum Functionality):** hoy la app es una WebView con `server.url` apuntando a Render. Apple rechaza apps que parecen "una web envuelta". Hay que reforzar lo nativo (push, ubicación, cámara, cuenta) y probablemente explicar en Review Notes que es un marketplace de delivery real. Alternativa más segura: empaquetar la web (`dist/public`) dentro de la app y apuntar las llamadas `/api/trpc` al backend de Render. Eso requiere cambiar la URL base del cliente y CORS/cookies; lo evaluamos cuando la cuenta esté activa.
- **Push en iOS:** `@capacitor/push-notifications` devuelve el token APNs (64 hex). El backend actual pasa todos los tokens por Firebase Cloud Messaging; eso no funciona con tokens APNs. Hay que agregar envío directo a APNs (HTTP/2 + JWT ES256 con la llave `.p8`) en `server/lib/firebase.ts`.
- **Idioma / textos:** revisar que la ficha esté en español y que la política de privacidad pública cargue (https://app-delivery-lautaro-ezequi.onrender.com/politica-de-privacidad) y la eliminación de cuenta esté accesible desde la app (`/eliminar-cuenta`).
- **iPad:** el proyecto quedó universal (iPhone + iPad). Si no querés soportar iPad, se cambia `TARGETED_DEVICE_FAMILY = 1`; si lo dejamos universal, preparar capturas de iPad.
- **Icono Android:** el proyecto Android local todavía tiene los iconos por defecto de Capacitor en `android/app/src/main/res/mipmap-*`. El icono de iOS ya es el de marca. No es un requisito de App Store, pero conviene alinearlo.

## Pendientes al 17-dic-2026

- [ ] Cuenta Apple Developer creada y pagada (titular).
- [ ] Bundle ID + App record + API key + Team ID + secrets.
- [ ] Commit/push de los cambios de iOS.
- [ ] Primera ejecución del workflow iOS y build en TestFlight.
- [ ] Llave APNs + implementación de envío APNs en el servidor.
- [ ] Capturas 6.9" y ficha de App Store Connect.
- [ ] Envío a App Review.
