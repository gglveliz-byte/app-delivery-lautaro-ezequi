import { Link } from "react-router";
import { useState } from "react";
import { ArrowRight, Power, ShoppingBag, Wallet } from "lucide-react";
import {
  useMerchantCommerceId, useCommerce, useToggleCommerceStatus,
} from "@/hooks/useDeliveryData";
import CommerceLayout, { CommerceHeading, commercePageClass, useMerchantOrders } from "@/components/CommerceLayout";
import { trpc } from "@/providers/trpc";
import { commerceOrderStatus } from "@/lib/commerceOrderStatus";

export default function CommerceDashboard() {
  const { commerceId } = useMerchantCommerceId();
  const balance = trpc.commerce.commissionBalance.useQuery(
    { id: commerceId ?? 0 }, { enabled: Boolean(commerceId), refetchInterval: 15_000 },
  );
  const { data: commerce } = useCommerce(commerceId || 0);
  const { data: orders, isError, refetch } = useMerchantOrders(commerceId);
  const toggleCommerceStatus = useToggleCommerceStatus(commerceId || 0);
  const [storeError, setStoreError] = useState("");
  const isOpen = commerce?.isOpen === "open";
  const openOrders = (orders ?? []).flatMap((order) => {
    const status = commerceOrderStatus(order.status, order.myCommerceStatus);
    return status === "received" || status === "preparing" ? [{ order, status }] : [];
  });

  async function handleToggleStore() {
    if (!commerce || toggleCommerceStatus.isPending) return;
    setStoreError("");
    try { await toggleCommerceStatus.mutateAsync(); }
    catch { setStoreError("No se pudo cambiar el estado de la tienda. Inténtalo de nuevo."); }
  }

  return (
    <CommerceLayout>
      <div className={commercePageClass}>
        <CommerceHeading title="Inicio" />
        <section className="flex items-center justify-between gap-2 rounded-xl bg-emerald-950 px-3 py-2 text-white">
          <div className="min-w-0">
            <p className="text-xs text-emerald-200">Estado de la tienda</p>
            <p className="text-sm font-semibold">{!commerce ? "Sin confirmar" : isOpen ? "Tienda Abierta" : "Tienda Cerrada"}</p>
          </div>
          <button type="button" onClick={handleToggleStore} disabled={!commerce || toggleCommerceStatus.isPending}
            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-white px-3 text-xs font-bold text-emerald-950 disabled:opacity-50">
            <Power className="size-4" aria-hidden="true" /> {toggleCommerceStatus.isPending ? "Cambiando…" : isOpen ? "Cerrar" : "Abrir"}
          </button>
        </section>
        {storeError && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{storeError}</p>}

        <div className="grid grid-cols-2 gap-2">
          <Link to="/commerce/orders" className="min-w-0 rounded-xl border border-slate-200 bg-white p-2.5 hover:border-emerald-500">
            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
              <ShoppingBag className="size-4 shrink-0 text-emerald-700" aria-hidden="true" /> Por atender
            </div>
            <p className="mt-1 flex items-center justify-between text-xl font-extrabold tabular-nums">
              {orders ? openOrders.length : "—"}
              <ArrowRight className="size-4 text-emerald-700" aria-hidden="true" />
            </p>
          </Link>
          <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-2.5">
            <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600">
              <Wallet className="size-4 shrink-0 text-emerald-700" aria-hidden="true" />
              <span>Comisión pendiente</span>
            </div>
            <p className="mt-1 break-words text-xl font-extrabold tabular-nums">
              {balance.data ? `$${Number(balance.data.pending).toFixed(2)}` : "—"}
            </p>
            {balance.isError && <p className="text-xs text-red-800">Saldo no disponible</p>}
          </div>
        </div>
        {balance.data && Number(balance.data.receivable) > 0 && (
          <p className="text-xs text-slate-600">Transferencias anteriores por recibir: {`$${Number(balance.data.receivable).toFixed(2)}`}</p>
        )}

        <section className="rounded-xl border border-slate-200 bg-white">
          <h2 className="px-3 pt-2.5 text-sm font-bold">Pedidos que requieren atención</h2>
          {isError ? <p role="alert" className="p-3 text-sm text-red-800">No se pudieron cargar los pedidos. <button type="button" onClick={() => void refetch()} className="underline">Reintentar</button></p>
            : !orders ? <p className="p-3 text-sm text-slate-600">Consultando pedidos…</p>
            : !openOrders.length ? <p className="p-3 text-sm text-slate-600">No hay pedidos por atender.</p>
            : <ul className="mt-1 divide-y divide-slate-100">
              {openOrders.slice(0, 3).map(({ order, status }) => (
                <li key={order.id}>
                  <Link to={`/commerce/orders?pedido=${order.id}`} className="flex min-h-11 items-center gap-2 px-3 py-1.5 text-xs hover:bg-slate-50">
                    <span className="shrink-0 font-bold">#{order.id}</span>
                    <span className="min-w-0 flex-1 truncate text-slate-700">{order.customerName || "Cliente"}</span>
                    <span className="shrink-0 rounded-md bg-emerald-50 px-1.5 py-1 font-medium text-emerald-900">
                      {status === "received" ? "Nuevo" : "Preparando"}
                    </span>
                    <ArrowRight className="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>}
        </section>
      </div>
    </CommerceLayout>
  );
}
