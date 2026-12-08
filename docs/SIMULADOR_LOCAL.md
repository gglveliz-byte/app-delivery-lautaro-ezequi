# Simulador local de Ya Llega

Usa la aplicación real (cliente, repartidor, comercio, admin y ventas) con un PostgreSQL recién creado y datos ficticios. No usa el `.env` del proyecto ni se conecta a una base de producción. El sitio queda limitado a `127.0.0.1`. No hay cobros, WhatsApp ni notificaciones push reales.

## Cómo iniciarlo

1. Instala Node.js 22 o superior y abre Docker Desktop, o inicia Docker Engine en Linux.
2. En la raíz del proyecto, ejecuta:

   ```sh
   npm ci
   node scripts/simulator.mjs
   ```

3. Abre `http://127.0.0.1:4173`. Ctrl+C detiene la app y borra el contenedor temporal, incluyendo los pedidos de esa sesión.

Para probar el servidor HTTP **compilado**, primero ejecuta `npm run build`, luego `node scripts/simulator.mjs --built`. Puedes cambiar el puerto de la app con `--port 4174`.

Sin Docker, puedes usar un PostgreSQL local desechable. Crea una base vacía `ya_sim_dev` con el usuario `ya_test`, y ejecuta:

```sh
node scripts/simulator.mjs --db-url postgresql://ya_test@127.0.0.1:55439/ya_sim_dev
```

Adapta el puerto y la clave de esa **base ficticia** si hace falta. El lanzador rechaza hosts que no sean `127.0.0.1`, bases que no empiecen por `ya_sim_` y bases no vacías que no hayan sido marcadas por el simulador. Si usas tu propio PostgreSQL, el simulador no lo borra al salir.

## Cuentas ficticias

| Perfil | Pantalla | Usuario |
| --- | --- | --- |
| Admin | `/login` | `admin@ya-llega.example.test` |
| Comercio | `/login` | `comercio@ya-llega.example.test` |
| Equipo comercial | `/comercial` | `ventas@ya-llega.example.test` |
| Repartidor | `/login` | `0005550101` |
| Cliente | `/customer-login` | `0005550102` |

Contraseña del admin, comercio, equipo comercial y repartidor: `Simulador-YaLlega-2026!`. El cliente entra solo con el teléfono, conforme al flujo de esta versión. Para probar varios perfiles en paralelo, usa ventanas con almacenamiento separado (perfiles distintos del navegador), porque los perfiles comparten cookies en una misma sesión.

El comercio abierto `Almacén Simulado` tiene `Sándwich de prueba` (100) y `Jugo de prueba` (50). El envío cuesta 20. Si el comercio, el cliente y el repartidor usan mapas sin internet, los paneles siguen accesibles pero las imágenes del mapa base pueden no cargar.

## Ejecutar el recorrido de interfaz

Para crear una base vacía, levantar el servidor compilado, ejecutar el recorrido y cerrarlo al terminar:

```sh
npx playwright-core install chromium
npm run build
npm run simulator -- --built --test
```

Si ya tienes el simulador abierto, en otra terminal:

```sh
npx playwright-core install chromium
npm run simulator:test
```

Si cambiaste el puerto, define `YA_SIM_URL` con la URL local del simulador. Si ya tienes Chromium, puedes indicar su binario en `YA_SIM_CHROMIUM`. El recorrido usa sesiones aisladas para cada rol y el servidor real contra PostgreSQL. Para que no dependa de proveedores, las teselas del mapa se sustituyen por una cuadrícula de prueba y el navegador no envía ningún dato a servicios externos.

Para comprobar el mapa con internet y `curl` instalado, repite el comando con la variable `YA_SIM_REAL_TILES=1` (PowerShell: `$env:YA_SIM_REAL_TILES="1"`). Solo se envían solicitudes de imágenes de OpenStreetMap correspondientes a coordenadas ficticias, sin cookies, direcciones ni datos de cuenta. El modo real exige que el navegador decodifique teselas del proveedor en el comercio, el cliente y el repartidor; `resultado.json` distingue el modo usado.

Al terminar, revisa `.simulator/evidence/resultado.json` y las capturas PNG. Si un paso falla, el reporte indica en cuál se detuvo. Reinicia el simulador con una base nueva para obtener una corrida limpia.
