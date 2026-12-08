# Panel de negocio en móvil

## Cambios de navegación

- **Inicio** es una bandeja operativa: estado real de la tienda, pedidos por atender y comisión pendiente. Los accesos duplicados y las métricas generales salieron de Inicio.
- **Pedidos** abre en Activos. Historial separa las entregas y cancelaciones; Todos mantiene la vista completa. El nombre, estado e importe del comercio se ven en la cabecera del pedido; los productos y el contacto van en el detalle. Solo los estados que requieren acción muestran botones. La comisión pendiente se consulta en Inicio.
- **Productos** muestra dos columnas en teléfono, con buscador y categoría en la misma fila. La disponibilidad se cambia sin abrir el producto. Editar abre el formulario con los datos actuales; eliminar queda dentro de Editar y pide confirmación.
- **Resumen** concentra las ventas brutas, pedidos entregados, ticket medio y detalle de ventas. No repite el catálogo.
- **Perfil** separa Datos, Ubicación y Fotos sin perder lo editado entre secciones. Hay un único Guardar y una sola salida visible. El mapa se activa al abrir Ubicación.

## Acabado visual de las cuatro pantallas

Los encabezados, tarjetas, bordes, controles y tamaños de texto comparten el estilo de Inicio; Inicio no se modificó en esta ronda.

- **Productos:** buscador, categoría y conteo juntos; nombre, precio y disponibilidad se distinguen de las acciones. El editor agrupa datos, foto y publicación sin quitar opciones.
- **Pedidos:** número, estado e importe se leen sin expandir. El detalle separa artículos y contacto; las acciones operativas conservan su flujo.
- **Estadísticas:** ventas brutas, entregados y ticket medio por encima de dos secciones compactas: histórico por día de la semana y ranking. No se cambió el cálculo.
- **Perfil:** formulario de dos columnas, secciones claras y un solo Guardar con confirmación visible. Ubicación y fotos mantienen las herramientas existentes.

Referencias de organización: [manual oficial de PedidosYa Partner](https://doc.peya.co/portal/manual-de-uso-pedidosya.pdf) para disponibilidad operativa; [documentación de Salesforce Mobile](https://help.salesforce.com/s/articleView?id=sf.salesforce_app_data.htm&language=en_US&type=5) para navegación por registros y acceso al detalle.

## Cómo comprobar

Ejecuta `npm run check`, `npm run build` y el simulador descrito en [SIMULADOR_LOCAL.md](SIMULADOR_LOCAL.md). El recorrido del comercio revisa inicio, catálogo y perfil a 320 px; cambia disponibilidad, abre el formulario de edición y comprueba que el horario persiste al volver a cargar la página. El recorrido también verifica edición y eliminación de un producto ficticio y revisa las cuatro pantallas con datos a 320, 390 y 1280 px.

La prueba en navegador local no sustituye la revisión del APK en un teléfono. Antes de actualizar Render, validar en staging toda la rama (incluidas las migraciones y el saldo histórico de comisiones).
