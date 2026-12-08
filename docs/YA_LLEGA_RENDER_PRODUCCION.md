# Ya Llega en Render

El contenedor Docker valida el esquema de PostgreSQL antes de escuchar en el puerto. Si la versión anterior conserva los datos pero le faltan las migraciones 0007–0010, el arranque añade las columnas y tablas, instala el trigger de comisiones y registra el histórico. No elimina ni modifica los pedidos o comercios anteriores. El histórico conserva el estado de liquidación existente; donde no exista una tasa histórica se aplica la regla documentada en Comisiones.

La preparación es transaccional, serializada y con tiempo límite. Si la base no coincide con la versión previa esperada o una sentencia falla, revierte y no arranca el contenedor nuevo. Puede repetirse sin duplicar movimientos. No reemplaza una copia de seguridad externa. Nunca usar `db:push` para sustituir el trigger.

Tras el despliegue, `GET /api/health` debe responder `{"ready":true}`. Verificar también el catálogo público y, en la sesión autorizada de administración, Comercios, Productos, Equipo comercial y Comisiones. No generar pedidos de prueba dirigidos a comercios o repartidores reales; usar el simulador para verificar ese recorrido con datos ficticios.
