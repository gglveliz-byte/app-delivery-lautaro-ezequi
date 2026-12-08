# Ya Llega: comisiones, transferencias y equipo comercial

## Cambios incluidos

- **Admin → Comisiones** (`/admin/commissions`): importes por comercio y repartidor, fecha, filtros y detalle. Saldar solo registra cobros/pagos ya hechos, no mueve dinero, no borra el historial y no afecta movimientos nuevos que no estaban en la selección.
- **Pedidos**: nuevos pedidos por transferencia van al repartidor sin aprobación del administrador. El repartidor confirma el ingreso fuera de la app, que no da por hecha la transferencia. Admin y repartidor ven el método. El cliente ve subtotal, envío y total, no comisiones. Los comprobantes antiguos siguen su flujo anterior.
- **Admin → Equipo comercial**: alta y revocación de cuentas individuales. El personal entra en `/comercial`, registra comercios y consulta estados, categorías y catálogo sin precios ni datos financieros. Los nuevos comercios reciben acceso con su correo y contraseña inicial; la publicación del comercio queda pendiente de activación administrativa.

## Antes de desplegar

1. Respaldar la base y probar en staging con copia anonimizada o datos de prueba.
2. Aplicar `npm run db:migrate` antes de iniciar la versión nueva. No usar `db:push`: no instala el trigger de la liquidación. Esta rama también corrige la columna duplicada en la migración anterior para bases nuevas.
3. Revisar conciliación histórica: las fechas de saldos antiguos no existían y no se inventan; la tasa del comercio para importación histórica es la configurada, si el pedido no guardaba un desglose por local. Ver [notas de comisiones](YA_LLEGA_COMISIONES.md).
4. No copiar datos, claves, tokens ni archivos de producción a las pruebas. No se desplegó ni se migró producción.

## Pruebas

- `npm run build` y `npm test`.
- Para las dos integraciones, iniciar Postgres **desechable** en `127.0.0.1:55439`, usuario `ya_test`, aplicar migraciones y apuntar `YALLEGA_COMMERCIAL_TEST_DB_URL` a esa base. No usar un servidor real.
- `db/tests/commission-ledger.sql` ejecuta sus casos en un bloque que termina en rollback.
