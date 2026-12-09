# Solicitudes de eliminación de cuenta

La ruta pública `/eliminar-cuenta` no requiere sesión. Una solicitud genera un
folio solo tras guardarse en base de datos. Reintentar la misma operación usa
el mismo folio. No se consulta la existencia de la cuenta en la ruta pública.

## Operación (solo Admin → Más → Solicitudes de baja)

1. El responsable de privacidad revisa **Pendientes** cada día hábil. La bandeja
   no envía correos ni notificaciones automáticas.
2. Usa el contacto **ya registrado en el sistema**, no solo el que escribió la
   persona en el formulario. Verifica por ese canal que controla la cuenta y
   que solicitó la eliminación; no pidas contraseñas ni códigos de acceso.
   Registra el resultado. Si no se puede confirmar, no borres la cuenta.
3. Si se confirma, el responsable aplica el procedimiento de privacidad
   autorizado: revoca el acceso y elimina los datos de la cuenta que corresponda,
   conservando solo los registros que el operador deba retener. Determina
   el plazo y el tratamiento de pedidos, pagos y registros relacionados con el
   responsable de privacidad antes de borrar. Comunica el resultado al titular.
4. Marca **Procesada** solo después del paso anterior, o **Cerrar sin borrar**
   para duplicados, solicitudes inválidas o no verificadas. Ambas opciones
   quitan el dato de contacto de la bandeja y conservan folio, fechas y auditoría
   interna. Acceder a Admin no ejecuta por sí solo la supresión.

Las solicitudes producidas por la versión anterior no están en el servidor:
no se lee ni se importa lo almacenado en los navegadores. Si alguien recibió
la confirmación anterior, debe presentar una nueva solicitud en el formulario
actualizado. No se promete un plazo automático de eliminación.

Antes de remitir la app a una tienda, asigna un responsable real y verifica con
datos de QA que pueda completar también el paso manual del borrado.
