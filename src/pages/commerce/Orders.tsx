import { useState, useMemo } from "react";
import { useSearchParams } from "react-router";
import {
  CheckCircle, Package, ChevronDown, Phone,
  MessageSquare, Search, AlertCircle, ShoppingBag, LoaderCircle
} from "lucide-react";
import {
  useMerchantCommerceId,
  useUpdateOrderStatus,
  useMarkCommerceReady,
  trpcMutate,
} from "@/hooks/useDeliveryData";
import CommerceLayout, { CommerceHeading, commercePageClass, useMerchantOrders } from "@/components/CommerceLayout";
import { commerceOrderStatus } from "@/lib/commerceOrderStatus";

export default function CommerceOrders() {
  const [params] = useSearchParams();
  const selectedOrder = Number(params.get("pedido")) || null;
  const [filter, setFilter] = useState(selectedOrder ? "all" : "active");
  const [search, setSearch] = useState(selectedOrder ? String(selectedOrder) : "");
  const [expandedOrder, setExpandedOrder] = useState<number | null>(selectedOrder);
  const [actionError, setActionError] = useState<{ orderId: number; message: string } | null>(null);

  const { commerceId } = useMerchantCommerceId();
  const updateOrderStatus = useUpdateOrderStatus(commerceId || undefined);
  const markCommerceReady = useMarkCommerceReady(commerceId || undefined);
  const { data: rawOrders, isLoading: loading, isError: ordersError, refetch } =
    useMerchantOrders(commerceId);

  const orders = useMemo(() => (rawOrders || []).map((order) => ({
    ...order,
    displayStatus: commerceOrderStatus(order.status, order.myCommerceStatus),
  })), [rawOrders]);

  const handleMarkReady = async (orderId: number) => {
    if (!commerceId || markCommerceReady.isPending || updateOrderStatus.isPending) return;
    setActionError(null);
    try {
      await markCommerceReady.mutateAsync({ orderId, commerceId });
    } catch {
      setActionError({ orderId, message: "No se pudo marcar como listo. Volvé a intentarlo." });
    } finally {
      void refetch();
    }
  };

  const handleRespond = async (orderId: number, decision: "accept" | "reject") => {
    if (!commerceId || markCommerceReady.isPending || updateOrderStatus.isPending) return;
    let reason: string | undefined;
    if (decision === "reject") {
      const entered = window.prompt("Motivo del rechazo (se informará al cliente y al administrador):", "Sin stock");
      if (entered === null) return;
      reason = entered.trim() || "Sin stock";
    }
    setActionError(null);
    try {
      await trpcMutate("commerce.respondToOrder", { orderId, commerceId, decision, ...(reason ? { reason } : {}) });
    } catch (err: any) {
      setActionError({ orderId, message: err?.message || "No se pudo responder el pedido. Volvé a intentarlo." });
    } finally {
      void refetch();
    }
  };

  const isHistory = (status: string) => ["delivered", "cancelled", "payment_rejected", "rejected"].includes(status);

  // Filter & Search logic
  const filteredOrders = useMemo(() => {
    return orders.filter((o) => {
      const currentStatus = o.displayStatus;
      const matchesFilter = filter === "all" || (filter === "history" ? isHistory(currentStatus) : !isHistory(currentStatus));
      const matchesSearch =
        search.trim() === "" ||
        String(o.id).includes(search.trim()) ||
        (o.customerName && o.customerName.toLowerCase().includes(search.toLowerCase())) ||
        (o.customerPhone && o.customerPhone.includes(search));
      return matchesFilter && matchesSearch;
    });
  }, [orders, filter, search]);

  const activeCount = orders.filter((order) => !isHistory(order.displayStatus)).length;

  const statusBadge = (status: string) => {
    const config: Record<string, { label: string; color: string }> = {
      pending_payment: { label: "Pago pendiente", color: "bg-amber-50 text-amber-900" },
      payment_rejected: { label: "Pago rechazado", color: "bg-red-50 text-red-800" },
      received: { label: "Nuevo", color: "bg-amber-50 text-amber-900" },
      pending: { label: "Por confirmar", color: "bg-amber-50 text-amber-900" },
      accepted: { label: "Aceptado", color: "bg-blue-50 text-blue-900" },
      rejected: { label: "Rechazado", color: "bg-red-50 text-red-800" },
      preparing: { label: "Preparando", color: "bg-blue-50 text-blue-900" },
      ready_for_pickup: { label: "Listo para retirar", color: "bg-emerald-50 text-emerald-800" },
      picked_up: { label: "En reparto", color: "bg-blue-50 text-blue-900" },
      on_the_way: { label: "En camino", color: "bg-blue-50 text-blue-900" },
      delivered: { label: "Entregado", color: "bg-emerald-50 text-emerald-800" },
      cancelled: { label: "Cancelado", color: "bg-red-50 text-red-800" },
    };
    const badge = config[status] || { label: status, color: "bg-slate-100 text-slate-800" };
    return <span className={`rounded-md px-1.5 py-0.5 text-[11px] leading-snug font-semibold ${badge.color}`}>{badge.label}</span>;
  };

  const actionPending = updateOrderStatus.isPending || markCommerceReady.isPending;
  const buttonClass = "inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs leading-tight font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-60";
  const primaryAction = buttonClass + " bg-emerald-700 text-white hover:bg-emerald-800";

  return (
    <CommerceLayout>
      <div className={commercePageClass}>
        <CommerceHeading title="Pedidos" />

        <div className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-white p-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
          <div className="relative min-w-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Buscar pedido"
              placeholder="Buscar por número o cliente"
              className={`w-full min-h-11 min-w-0 rounded-lg border border-slate-200 bg-slate-50 pl-8 text-sm text-slate-800 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-emerald-600 ${search ? "pr-17" : "pr-2"}`}
            />
            {search && (
              <button type="button" onClick={() => setSearch("")}
                className="absolute inset-y-0 right-0 rounded-r-lg px-2.5 text-xs font-semibold text-slate-700 hover:text-emerald-800 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700">
                Limpiar
              </button>
            )}
          </div>

          <div role="group" aria-label="Filtrar pedidos" className="grid grid-cols-3 items-stretch gap-0.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            {[
              { key: "active", label: "Activos", count: activeCount },
              { key: "history", label: "Historial", count: orders.length - activeCount },
              { key: "all", label: "Todos", count: orders.length },
            ].map(({ key, label, count }) => (
              <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
                className={`flex min-h-11 min-w-0 flex-wrap items-center justify-center gap-x-1 rounded-md px-1 py-1 text-xs leading-tight font-semibold focus-visible:outline-2 focus-visible:outline-emerald-700 ${filter === key ? "bg-emerald-100 text-emerald-900" : "text-slate-700 hover:bg-white"}`}>
                {label} <span className="tabular-nums">({count})</span>
              </button>
            ))}
          </div>
        </div>

        {loading && (
          <div role="status" className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-6 text-sm text-slate-600">
            <LoaderCircle className="size-4 animate-spin text-emerald-700" aria-hidden="true" />
            Cargando pedidos…
          </div>
        )}

        {ordersError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1 text-sm text-amber-900">
            <span>No se pudieron cargar los pedidos.</span>
            <button type="button" onClick={() => void refetch()} className="min-h-11 rounded-md px-2 font-semibold underline">Reintentar</button>
          </div>
        )}

        {!loading && !ordersError && filteredOrders.length === 0 && (
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <ShoppingBag className="size-5 shrink-0 text-emerald-700" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">Sin pedidos</h2>
              <p className="text-xs leading-5 text-slate-600">
                {search ? "No hay pedidos que coincidan con la búsqueda." : "No hay pedidos en este estado en este momento."}
              </p>
            </div>
          </div>
        )}

        {!loading && filteredOrders.length > 0 && (
          <div className="grid items-start gap-2.5 xl:grid-cols-2">
            {filteredOrders.map((order) => {
              const currentStatus = order.displayStatus;
              const isExpanded = expandedOrder === order.id;
              const cleanPhone = (order.customerPhone || "").replace(/\D/g, "");
              const detailId = `commerce-order-detail-${order.id}`;
              const itemCount = order.items?.length || 0;
              const canRespond = currentStatus === "received" || currentStatus === "pending";
              const canReady = currentStatus === "accepted" || currentStatus === "preparing";
              const hasAction = canRespond || canReady;
              const currentError = actionError?.orderId === order.id ? actionError.message : null;

              return (
                <article key={order.id} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 px-3 pt-2.5 pb-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h2 className="text-sm font-bold text-slate-900">Pedido #{order.id}</h2>
                        {statusBadge(currentStatus)}
                      </div>
                      <p className="mt-1 truncate text-xs text-slate-600" title={order.customerName || undefined}>{order.customerName || "Cliente"}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-sm font-bold text-emerald-800 tabular-nums">${parseFloat(order.total || "0").toFixed(2)}</p>
                      <p className="text-[11px] leading-snug text-slate-600">Tu importe</p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setExpandedOrder(isExpanded ? null : order.id)}
                    aria-expanded={isExpanded}
                    aria-controls={detailId}
                    className="flex min-h-11 w-full items-center justify-between gap-2 border-y border-slate-100 bg-slate-50/70 px-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700"
                  >
                    <span className="flex items-center gap-1.5">
                      <Package className="size-4 shrink-0 text-slate-500" aria-hidden="true" />
                      {itemCount} {itemCount === 1 ? "producto pedido" : "productos pedidos"}
                    </span>
                    <ChevronDown className={`size-4 shrink-0 text-slate-500 transition-transform ${isExpanded ? "rotate-180" : ""}`} aria-hidden="true" />
                  </button>

                  <div id={detailId} hidden={!isExpanded} className="space-y-2 px-3 py-2.5">
                    {isExpanded && order.items && order.items.length > 0 && (
                      <ul className="divide-y divide-slate-100 rounded-lg border border-slate-100 px-2.5 text-xs">
                        {order.items.map((item, i) => (
                          <li key={i} className="flex items-start justify-between gap-2 py-2">
                            <span className="min-w-0 break-words text-slate-700">
                              <span className="font-bold text-emerald-800">{item.quantity}x</span>{" "}{item.productName}
                            </span>
                            <span className="shrink-0 font-semibold text-slate-800 tabular-nums">${Number(item.unitPrice || 0).toFixed(2)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {isExpanded && !isHistory(currentStatus) && cleanPhone && (
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
                        <span className="min-w-0 break-all text-slate-700">Tel: <span className="font-semibold">{order.customerPhone}</span></span>
                        <div className="ml-auto flex items-center gap-1.5">
                          <a href={`tel:${order.customerPhone}`} aria-label="Llamar al cliente" className={buttonClass + " min-w-11 bg-slate-100 text-slate-700 hover:bg-slate-200"}>
                            <Phone className="size-4 shrink-0" aria-hidden="true" />
                            <span className="hidden min-[360px]:inline">Llamar</span>
                          </a>
                          <a href={`https://wa.me/${cleanPhone}`} target="_blank" rel="noreferrer" aria-label="WhatsApp" className={buttonClass + " min-w-11 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"}>
                            <MessageSquare className="size-4 shrink-0" aria-hidden="true" />
                            <span className="hidden min-[360px]:inline">WhatsApp</span>
                          </a>
                        </div>
                      </div>
                    )}
                  </div>

                  {(hasAction || currentError) && (
                    <div className="space-y-2 px-3 py-2">
                      {currentError && <p role="alert" className="flex items-center gap-1.5 rounded-md bg-red-50 px-2 py-1.5 text-xs text-red-800">
                        <AlertCircle aria-hidden="true" className="size-4 shrink-0" />{currentError}
                      </p>}
                      {canRespond && (
                        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                          <button type="button" onClick={() => handleRespond(order.id, "accept")} disabled={actionPending} className={primaryAction}>
                            <CheckCircle className="size-4 shrink-0" aria-hidden="true" /> Aceptar pedido
                          </button>
                          <button type="button" onClick={() => handleRespond(order.id, "reject")} disabled={actionPending}
                            className={buttonClass + " border border-red-200 px-3 text-red-800 hover:bg-red-50"}>
                            Rechazar
                          </button>
                        </div>
                      )}
                      {canReady && (
                        <button type="button" onClick={() => handleMarkReady(order.id)} disabled={actionPending} className={primaryAction + " w-full"}>
                          {markCommerceReady.isPending ? (
                            <><LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden="true" /> Marcando listo...</>
                          ) : (
                            <><CheckCircle className="size-4 shrink-0" aria-hidden="true" /> Marcar como Listo para Retiro</>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </CommerceLayout>
  );
}
