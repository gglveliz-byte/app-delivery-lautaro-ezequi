# Comisiones y liquidación en Ya Llega

- **Administración → Comisiones** muestra cobros pendientes de comercios y repartidores. Se puede filtrar por fecha de entrega, entidad, pedido o estado. Para ver fecha de liquidación, selecciona **Saldado**.
- **Marcar saldado** registra un cobro o pago que ya ocurrió; no transfiere dinero. **Saldar visibles** cubre solo los movimientos pendientes visibles del mismo comercio o repartidor y del mismo tipo. Las entregas que se registren después de consultar la página no se liquidan por error y un intento repetido no sobrescribe la fecha ni el usuario.
- El panel de comercio y **Repartidor → Ganancias** muestran sus comisiones pendientes. Los acumulados de ventas y ganancias no se borran. El saldo pendiente vuelve a cero si no queda ningún movimiento por cobrar.
- Para un pedido entregado con pago en efectivo o transferencia directa al repartidor, se registra la comisión de cada comercio según sus propios artículos y la parte de Ya Llega en el flete. La parte del repartidor se toma del registro de ganancias de esa entrega si existe. Las transferencias anteriores que ingresaban a la plataforma aparecen aparte como **por pagar**, según el sistema anterior.
- Los montos nuevos se fijan al entregar. En el historial previo a la migración se usan órdenes entregadas y, cuando existe, la fecha del historial de estados. El sistema viejo no guardaba la tasa individual por pedido ni la fecha de conciliación: se usa la tasa de comercio configurada al migrar y no se inventan fechas de liquidación. Contrasta saldos históricos pendientes con los registros contables antes de cobrarlos.
- Un pedido contabilizado no se puede reabrir ni reasignar a otro repartidor: sería necesario un asiento de corrección explícito. Los flags históricos por pedido se respetan al migrar; en adelante los movimientos se liquidan por entidad sin afectar a los demás comercios del mismo pedido.

## Validar antes de desplegar

1. En una base de pruebas separada, aplica las migraciones con `npm run db:migrate`. No uses `db:push`: no instala el trigger de registro.
2. Ejecuta `psql -v ON_ERROR_STOP=1 -f db/tests/commission-ledger.sql` únicamente en esa base de pruebas.
3. Con usuarios de prueba, abre **Comisiones** como administrador y las pantallas de comercio y reparto. Entrega un pedido, revisa el monto, márcalo saldado y comprueba que baja el saldo y el movimiento sigue visible en **Saldado**. Confirma que el área comercial no pueda acceder.
