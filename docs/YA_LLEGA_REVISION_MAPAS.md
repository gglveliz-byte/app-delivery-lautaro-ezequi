# Revisión de Ya Llega: ubicación, mapas y pedidos

## Mapas

- Se usa Leaflet con recursos de marcadores incluidos en la aplicación y un origen estándar para el mapa base. No se necesita una clave de Google Maps. Si no hay conexión con el proveedor aparece un aviso con reintento.
- Los mapas de cliente, repartidor y comercio ajustan el tamaño cuando su panel se vuelve visible. El mapa no coloca un destino aproximado cuando no hay coordenadas.
- Si el cliente elige «Ubicación actual» al confirmar, Ya Llega guarda un punto para ese pedido y permite añadir una referencia. Una dirección manual sigue siendo válida sin GPS. Para pedidos anteriores se conserva la dirección escrita y la navegación externa se abre solo al elegirla.
- En Android, el APK debe volver a compilarse para incluir los permisos de ubicación en primer plano. El usuario debe conceder permiso si decide utilizar el GPS. Verificar en Android con y sin el permiso, y en web con HTTPS.
- Para producción, respetar las [condiciones de uso de mapas de OpenStreetMap](https://operations.osmfoundation.org/policies/tiles/). El servicio público no tiene SLA.

## Otros flujos revisados

- El comercio ve primero el pedido nuevo y puede aceptar o rechazar; dos comercios pueden marcar preparado sin que se pierda el cambio de estado conjunto.
- El repartidor conserva su disponibilidad y puede volver a abrir el pedido activo. La pantalla muestra distancia solo si tiene coordenadas y separa la tarifa de envío de las ganancias.
- El catálogo permite activar/desactivar un producto, y la confirmación comprueba que el producto y el comercio sigan disponibles. Un fallo al confirmar se ve en la misma pantalla.
- La sesión del cliente se comprueba antes de mostrar su panel. El cierre de sesión espera confirmación del servidor.

## Validación y salida

- Correr `npm run check`, `npm run build` y `npm test`. Las pruebas de integración requieren PostgreSQL desechable y migrado, nunca la base del cliente.
- La migración `0010_order_delivery_coordinates` añade campos opcionales sin cambiar las direcciones anteriores. Aplicar por `npm run db:migrate` antes de liberar la versión web y verificar en staging.
- No se modificaron producción ni datos reales.
