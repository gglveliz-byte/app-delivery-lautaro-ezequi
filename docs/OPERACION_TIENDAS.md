# Ya Llega — contexto operativo persistente

**Última actualización: 1-ene-2027, 15:09 (hora de Ecuador/Colombia).**

Esta carpeta es la copia de trabajo oficial del proyecto. Se guardó acá para que la información de App Store, Google Play, Render, llaves y evidencia no vuelva a perderse.

> **Cuidado con secretos:** `.gh-tools/` y `app/.env` contienen credenciales y tokens reales. Nunca imprimir su contenido, nunca commitearlos, nunca mandarlos a Git. Las contraseñas rotadas están en `.gh-tools/prod-credential-rotations.json`.

## Dónde está todo

- `app/` — repositorio Git (React/Vite + Hono/tRPC + PostgreSQL y Capacitor Android/iOS). El repo se llama `app-delivery-lautaro-ezequi`.
- `.gh-tools/` — scripts privados de operación, evidencia, credenciales. **NO forma parte de Git.**
- `.gh-tools/apple/` — copias consolidadas de las llaves de Apple (`AuthKey_CFN5HAH47Z.p8` APNs y `AuthKey_RW33U4XN77.p8` App Store Connect) y `upload_cert.der`.
- `.gh-tools/firebase-google-services.json` — copia de respaldo del google-services descargado el 29-dic.
- `.audit-tmp/` — temporales de build/tests (no es documentación).
- `.playwright-mcp/` — datos de automatización (no es fuente de verdad).
- Copia original que quedó en `C:\Users\HP\Downloads\app deliver lautaro ezequiel`: **es respaldo**. No se pudo mover porque la sesión tenía la carpeta en uso. La fuente de verdad es esta carpeta de Documents/GitHub.

## URLs y servicios

- Web de producción: https://app-delivery-lautaro-ezequi.onrender.com
- Health: `GET https://app-delivery-lautaro-ezequi.onrender.com/api/health` → `{"ready":true}`
- Render service ID: `srv-d8ncjiurnols73djri8g` — proyecto **NEURO IA**. El deploy de Render es automático al pushear a `master`.
- Repositorio GitHub: https://github.com/gglveliz-byte/app-delivery-lautaro-ezequi
- App Store (EC): https://apps.apple.com/ec/app/ya-llega/id6852565083
- App Store (AR): https://apps.apple.com/ar/app/ya-llega/id6852565083
- Google Play: https://play.google.com/store/apps/details?id=com.yallega.delivery

No confundir: `com.yallega.app` sigue siendo el bundle de iOS. **Android/Play ahora usa `com.yallega.delivery`**.

## App Store / iOS — estado al 29-dic-2026 (sin cambios al 1-ene-2027)

- App Store Connect App ID: **6852565083**
- Bundle ID: `com.yallega.app`
- Team ID: `6BRS6467N6`
- Versión publicada: **1.0**, estado **READY_FOR_SALE / READY_FOR_DISTRIBUTION**.
- Visible en App Store de **Ecuador y Argentina**. La ficha pública confirmada por iTunes lookup.
- Seller actual: nombre personal. Para ocultarlo hay que ser Organization; una cuenta Individual no puede usar alias. No tocar sin decisión del dueño.
- App Store Connect API Key: Key ID `RW33U4XN77`, issuer `e39c1a94-a253-4b62-a048-198097dec72a`. El archivo original está en `C:\Users\HP\Downloads\AuthKey_RW33U4XN77.p8` y hay copia en `.gh-tools/apple/`.
- **APNs:** Auth Key `CFN5HAH47Z`, Team `6BRS6467N6`, Production, Team Scoped. Archivo original en `C:\Users\HP\Downloads\AuthKey_CFN5HAH47Z.p8` y copia en `.gh-tools/apple/`.
- Render tiene `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_KEY_P8`, `APNS_BUNDLE_ID=com.yallega.app`. Se validó contra Apple: con token inválido respondió `400 BadDeviceToken` (JWT/HTTP2 OK). **Falta una prueba de recepción en un iPhone físico:** no había tokens iOS registrados en producción.
- Docs: `app/docs/IOS_APP_STORE.md`, `app/docs/AUDITORIA_PRODUCCION.md`.

## Google Play / Android — estado al 1-ene-2027

- Play Console developer ID: `8973163605945805248`
- App ID de Play Console: `4975158539883960484`
- Nombre: **Ya Llega**; cuenta/desarrollador: **NEURO IA**.
- Package de la app publicada: **`com.yallega.delivery`** (no `com.yallega.app`).
- Producción actual: **2 (1.1) PUBLICADA el 1-ene-2027 a las 2:55 p.m. UTC-5 (Envío 8, “Publicado”)**, despliegue gradual al **100% en Argentina y Ecuador únicamente** (Play la presentó como “Iniciar el lanzamiento en etapas para un 100% en 2 países o regiones: Argentina, Ecuador”). La 1.0.0 anterior tenía 3 países, 16 instalaciones al 29-dic; la 1.1 reemplaza la versión publicada. La ficha pública sigue disponible en EC y AR.
- La app ya está aprobada/publicada en Play.

### Firma de Android — MUY IMPORTANTE

- La **upload key registrada en Play** para la app de delivery tiene SHA-256 **`EF:52:D3:45:A6:56:F5:D0:96:E6:65:54:50:30:08:AD:56:DE:6C:74:8C:12:E0:9A:6A:1E:EA:2F:65:0D:7F:E6`**. Su clave privada NO está en esta PC (se buscó en repo, Antigravity, OneDrive, Downloads, Documents, Desktop, `.android`, basura y Git; no aparece).
- El keystore local `app/android/yallega-upload.jks` (alias `upload`) tiene SHA-256 **`8E:A9:24:66:09:F4:E0:92:DE:5F:12:4F:63:64:53:A8:B9:72:AE:CE:02:C3:FA:2C:B7:11:B5:72:AB:60:14:EC`** (SHA-1 `4A:58:53:20:29:D8:40:BF:54:8D:33:DE:E2:C6:01:A9:6B:D1:16:EE`). **No era la upload key original**, pero **desde el 1-ene-2027 es la upload key activa** tras el restablecimiento.
- El **29-dic-2026** se solicitó en Play Console el **restablecimiento de la clave de carga** con `app/android/upload_certificate.pem` (certificado del keystore nuevo). Play mostró: **“Se está procesando tu nueva clave de carga y entrará en vigencia el 31 de diciembre de 2026 a la(s) 7:01 p.m.”** El correo de Google del 29-dic lo confirma: **1-ene-2027 a las 00:01 UTC** (= 31-dic 7:01 p.m. UTC-5) y da como huellas nuevas SHA-1 `4A:58:53:20:29:D8:40:BF:54:8D:33:DE:E2:C6:01:A9:6B:D1:16:EE` y MD5 `B8:30:FF:4B:F7:B0:86:2D:D1:91:FA:01:6C:7B:D2:8F`. El correo advierte que no se pueden subir AAB/APK nuevos hasta que la clave nueva sea válida.
- **1-ene-2027, 19:33 UTC:** verificado en Play Console que la upload key activa ya es `yallega-upload.jks` (SHA-256 8E:A9...).
- No tocar/borrar la ficha de Play ni la versión publicada 1.1.
- No tocar el keystore de **Rapidy** en OneDrive (`...\Rapidy\android\app\rapidy-release.jks`, SHA-256 `FD:29:...`). Solo se leyó para comparar.

### Cambios de Android ya hechos (29-dic, locales)

- `app/android/app/build.gradle` quedó con `applicationId "com.yallega.delivery"`, `versionCode 2`, `versionName "1.1"`, signing config con `yallega-upload.jks`. `namespace` sigue siendo `com.yallega.app` (correcto; no hace falta mover clases).
- `app/android/app/google-services.json` ahora incluye `com.yallega.app` **y** `com.yallega.delivery`.
- Se registró la app Android `com.yallega.delivery` en el proyecto Firebase **`ya-llega-a43cb`** (alias "Ya Llega delivery"). El archivo `google-services.json` renovado está en `app/android/app/`.
- **AAB 1.1:** `app/android/app/build/outputs/bundle/release/app-release.aab` — `versionCode 2`, `versionName 1.1`, package `com.yallega.delivery`, 5.797.863 bytes, firmado con `yallega-upload.jks` (8E:A9...). Manifiesto incluye `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`, plugin `@capacitor/geolocation`. **Publicado el 1-ene-2027: primero en Pruebas internas y luego, con OK del dueño, promovido a Producción (Envío 8, “Publicado”, lanzamiento al 100% en Argentina y Ecuador).**
- Enlace oficial de Pruebas internas para testers: https://play.google.com/apps/internaltest/4701051077766697143 (lista interna `ya llega`, 30 usuarios; en la verificación del 1-ene se vio también la lista `verificadores pros`, 17 usuarios).
- Play marcó dos advertencias no bloqueantes: sin archivo de desofuscación y sin símbolos de depuración. El upload pasó como “App bundle 2 (1.1)”.
- El AAB anterior (com.yallega.app) quedó reemplazado por la copia del build; no es válido para la ficha de Play actual.
- `app/android/upload_certificate.pem` es el certificado público nuevo (8E:A9...). `app/android/upload_certificate.pem` no es un secreto, pero no hace falta commitearlo.

### Estado al 1-ene-2027 (15:09 UTC-5) y próximos pasos

1. ✅ Clave nueva activa confirmada en Play Console.
2. ✅ AAB 1.1 subido a **Pruebas internas** y luego **promovido a Producción** con autorización del dueño.
3. ✅ **Producción actual: 2 (1.1), “Publicado” el 1-ene-2027, Envío 8**, al **100% en Argentina y Ecuador**. El aviso de Play: “Se publicó la actualización de la app. Los usuarios deberían ver los cambios de inmediato, pero es posible que demore un poco más.”
4. ✅ **Conflicto de estado de comerciante corregido:** Play bloqueaba el envío porque faltaba la declaración de estado de comerciante a nivel de app. Se respondió “Sí, mi estado de comerciante se aplica a esta app” y se guardó el enlace de **Condiciones del Servicio**: https://app-delivery-lautaro-ezequi.onrender.com/terminos-y-condiciones. El envío quedó publicado.
5. ⏳ **Prueba en dispositivo real de Android:** falta confirmar desde Play Store que el teléfono del dueño recibe la 1.1 y que aparece el diálogo nativo de permiso de ubicación al usar “Usar mi ubicación actual”.
6. ✅ **Seguridad de los datos (leída de la ficha pública de Play):** el desarrollador declara **no compartir datos con terceros**; declara que la app **puede recoger Ubicación aproximada** e **Información personal (Nombre, Correo electrónico y Número de teléfono)**; datos cifrados en tránsito; el usuario puede solicitar eliminación de datos. Revisar si se agrega ubicación precisa: la declaración pública actual dice “Ubicación aproximada”, mientras el manifiesto pide ACCESS_FINE_LOCATION y ACCESS_COARSE_LOCATION. Revisar la declaración en Play Console cuando sea accesible la sección Contenido de la app.
7. Observed en la consola el 1-ene: la sección “Contenido de la app” no aparecía en el menú lateral colapsado; “Estado de comerciante a nivel de la app y Condiciones del Servicio” sí se abrió desde la verificación de publicación. Para futuros cambios revisar el Centro de políticas y Contenido de la app.
8. No borrar la app de Play ni tocar la App Store.

## Cuentas y datos de prueba

- Cuenta de cliente de prueba del dueño: customer id **17**, teléfono `+593987865420`, nombre "Luis Prueba QA". Quedó registrada a propósito; no borrar.
- Usuario admin está en `app/.env` (`ADMIN_EMAIL`) y la contraseña actual en `.gh-tools/prod-credential-rotations.json`.
- Credenciales de reviewer demo: `.gh-tools/reviewer-demo.json`.
- **No volver a ejecutar `create-reviewer-demo.mjs`**: reactivaría el comercio demo. El comercio demo id **15** debe quedar `pending`.
- NO crear registros falsos en producción sin limpiarlos. Los QA anteriores se limpiaron.
- El número del dueño se usó para un OTP real y un pedido real de UI (transferencia + GPS); ya está probado. Evidencia en `.gh-tools/prod-*` y `docs/AUDITORIA_PRODUCCION.md`.
- La última prueba de push real en iPhone físico sigue pendiente (no hay token iOS registrado).
- Estado del login/credenciales: se rotaron contraseñas débiles de admin/comercio/repartidor. No se rotó `APP_SECRET`. Evaluar si se hace, con cuidado de no cerrar sesiones activas.

## Secretos — dónde viven (no copiar valores a chats/gits)

- `app/.env` — `DATABASE_URL`, `APP_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, etc. Es de producción.
- `.gh-tools/prod-credential-rotations.json` — contraseñas rotadas actuales.
- `.gh-tools/reviewer-demo.json` — login del revisor demo.
- `.gh-tools/prod-credential-rotations.json` y `app/.env` **nunca** imprimir ni commitear.
- `.gh-tools/apple/*.p8` — llaves privadas de Apple. No commitear; se guardan solo localmente.
- `app/android/yallega-upload.jks` y `app/android/keystore.properties` — firma Android. Están ignorados por Git; no se deben perder. Hacer backup seguro **fuera del repo** cuando se pueda.
- `app/android/google-services.json` está en Git; contiene config de Firebase.
- El `google-services.json` incluye `com.yallega.app` (iOS no aplica) y `com.yallega.delivery`. No eliminarlo.

## Reglas para no romper producción

- No publicar ni borrar nada en App Store o Play sin confirmación.
- No tocar Render env si no es estrictamente necesario. Cualquier variable se carga en Render sin imprimirla.
- Antes de cualquier cambio, verificar el estado actual en Play Console/App Store Connect y no asumir.
- Al probar en producción, limpiar todo registro QA (pedido, items, historial, comisiones, ganancias, cliente/repartidor QA) y restaurar estado del comercio demo a `pending`.
- Evitar notificar a repartidores reales en pruebas: pre-asignar el repartidor QA antes de marcar el comercio listo.
- No usar `git add -A` a ciegas: hay cambios preexistentes no relacionados (`app/.gitignore`, `android/app/build.gradle` de firmas, `android/upload_certificate.pem`) y secretos en `.gh-tools`.
- La App Store y Google Play son tiendas separadas. Cambiar Android no toca iOS. El bundle iOS sigue `com.yallega.app`.

## Comandos rápidos

```powershell
# health producción
Invoke-WebRequest 'https://app-delivery-lautaro-ezequi.onrender.com/api/health' -UseBasicParsing

# App Store Connect (requiere las llaves en .gh-tools/apple; el script usa la copia de Downloads)
cd 'C:\Users\HP\Documents\GitHub\ya-llega\app'; node '..\.gh-tools\asc-inspect.mjs'

# Gradle (JDK 21; el JBR de Android Studio dio Unsupported class version 69)
$env:JAVA_HOME='C:\Users\HP\.jdks\jbr-21.0.11'
cd 'C:\Users\HP\Documents\GitHub\ya-llega\app\android'; .\gradlew.bat bundleRelease --console=plain

# Repo
cd 'C:\Users\HP\Documents\GitHub\ya-llega\app'; git status
```

## Documentación interna útil

- `app/docs/AUDITORIA_PRODUCCION.md` — evidencia completa de auditoría y QA.
- `app/docs/IOS_APP_STORE.md` — App Store / APNs.
- `app/docs/NEUROAPI_OTP.md`, `app/docs/ADMIN_LIVE_ARCHITECTURE_LEDGER.md`, `app/docs/ANDROID_ATRAS.md`, etc.

**Recordatorio:** estamos guardando todo acá para no volver a perder la información de las tiendas, llaves, entregas y estado de publicación.
