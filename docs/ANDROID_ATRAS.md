# Probar Atrás en Android

Para compilar una APK de prueba que no sustituya la versión instalada:

```sh
npm ci
npm run build
npx cap sync android
cd android
bash gradlew :app:assembleDebug -PyallegaQa=true
```

Esta variante se instala como **Ya Llega (Prueba)** (`com.yallega.app.qa`). Carga el mismo servidor que el APK normal y no configura Firebase. Usar solo datos o cuentas de prueba. Si se compila sin `-PyallegaQa=true`, se mantiene el paquete de producción y su configuración habitual. No publicar la APK de prueba en Play.

En un Android físico, probar el botón y el gesto de Atrás: abrir un comercio, añadir un producto, entrar al carrito y abrir «Dirección de entrega». El primer Atrás cierra la dirección sin enviar el pedido; el segundo vuelve al comercio. En Inicio, Atrás sale. Probar también un pedido abierto directamente, sin historial: debe volver a Inicio, no cerrar la app. Las comprobaciones automatizadas simulan el evento de Capacitor y no sustituyen estas pruebas físicas.

El despliegue web no instala el plugin nativo en APKs antiguos. Compilar y firmar con la clave habitual antes de subir una actualización al canal de Play correspondiente.
