# Panel de negocio en móvil

## Cambios de navegación

- **Inicio** es una bandeja operativa: estado real de la tienda, pedidos por atender y comisión pendiente. Los accesos duplicados y las métricas generales salieron de Inicio.
- **Pedidos** abre en Activos. Historial separa las entregas y cancelaciones; Todos mantiene la vista completa. El nombre, estado e importe del comercio se ven en la cabecera del pedido; los productos y el contacto van en el detalle. Solo los estados que requieren acción muestran botones. La comisión pendiente se consulta en Inicio.
- **Productos** muestra dos columnas en teléfono, con buscador y categoría en la misma fila. La disponibilidad se cambia sin abrir el producto. Editar abre el formulario con los datos actuales; eliminar queda dentro de Editar y pide confirmación.
- **Resumen** concentra las ventas brutas, pedidos entregados, ticket medio y detalle de ventas. No repite el catálogo.
- **Perfil** separa Datos, Ubicación y Fotos sin perder lo editado entre secciones. Hay un único Guardar y una sola salida visible. El mapa se activa al abrir Ubicación.

Referencias de organización: [manual oficial de PedidosYa Partner](https://doc.peya.co/portal/manual-de-uso-pedidosya.pdf) para disponibilidad operativa; [documentación de Salesforce Mobile](https://help.salesforce.com/s/articleView?id=sf.salesforce_app_data.htm&language=en_US&type=5) para navegación por registros y acceso al detalle.

## Cómo comprobar

Ejecuta `npm run check`, `npm run build` y el simulador descrito en [SIMULADOR_LOCAL.md](SIMULADOR_LOCAL.md). El recorrido del comercio revisa inicio, catálogo y perfil a 320 px; cambia disponibilidad, abre el formulario de edición y comprueba que el horario persiste al volver a cargar la página.

La prueba en navegador local no sustituye la revisión del APK en un teléfono. Antes de actualizar Render, validar en staging toda la rama (incluidas las migraciones y el saldo histórico de comisiones).
