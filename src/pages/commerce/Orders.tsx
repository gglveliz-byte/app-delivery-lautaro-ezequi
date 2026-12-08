import { useState, useMemo } from "react";
import { useSearchParams } from "react-router";
import {
  CheckCircle, Package, ChevronDown, Phone,
  MessageSquare, Search, AlertCircle, ShoppingBag
} from "lucide-react";
import {
  useMerchantCommerceId,
  useUpdateOrderStatus,
  useMarkCommerceReady,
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

  const handleStatusUpdate = async (orderId: number, status: string) => {
    if (updateOrderStatus.isPending || markCommerceReady.isPending) return;
    setActionError(null);
    try {
      await updateOrderStatus.mutateAsync({ id: orderId, status });
    } catch {
      setActionError({ orderId, message: "No se pudo actualizar el pedido. Volvé a intentarlo." });
    } finally {
      void refetch();
    }
  };

  const isHistory = (status: string) => ["delivered", "cancelled", "payment_rejected"].includes(status);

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
    const config: Record<string, { label: string; bg: string; text: string }> = {
      pending_payment: { label: "Pago pendiente", bg: "bg-amber-100", text: "text-amber-800" },
      payment_rejected: { label: "Pago rechazado", bg: "bg-red-100", text: "text-red-800" },
      received: { label: "Nuevo", bg: "bg-amber-100", text: "text-amber-800" },
      preparing: { label: "Preparando", bg: "bg-indigo-100", text: "text-indigo-800" },
      ready_for_pickup: { label: "Listo para retirar", bg: "bg-purple-100", text: "text-purple-800" },
      picked_up: { label: "En reparto", bg: "bg-blue-100", text: "text-blue-800" },
      on_the_way: { label: "En camino", bg: "bg-blue-100", text: "text-blue-800" },
      delivered: { label: "Entregado", bg: "bg-emerald-100", text: "text-emerald-800" },
      cancelled: { label: "Cancelado", bg: "bg-red-100", text: "text-red-800" },
    };
    const c = config[status] || { label: status, bg: "bg-slate-100", text: "text-slate-800" };
    return (
      <span className={`text-[10px] min-[360px]:text-xs font-bold px-2 py-0.5 rounded-full ${c.bg} ${c.text}`}>
        {c.label}
      </span>
    );
  };

  return (
    <CommerceLayout>
      <div className={commercePageClass}>
        
        <CommerceHeading title="Pedidos" />

        {/* Search Bar */}
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Buscar pedido"
            placeholder="Buscar por número o cliente"
            className="w-full min-h-11 min-[360px]:h-10 pl-9 pr-16 bg-white border border-slate-200/90 rounded-xl text-xs min-[360px]:text-sm focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/20 outline-none text-slate-800 shadow-2xs placeholder:text-slate-400 transition-all"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs px-1"
            >
              Limpiar
            </button>
          )}
        </div>

        <div role="group" aria-label="Filtrar pedidos" className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-white p-1">
          {[
            { key: "active", label: "Activos", count: activeCount },
            { key: "history", label: "Historial", count: orders.length - activeCount },
            { key: "all", label: "Todos", count: orders.length },
          ].map(({ key, label, count }) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
              className={`min-h-11 min-w-0 rounded-lg px-1 text-xs font-semibold ${filter === key ? "bg-emerald-50 text-emerald-800" : "text-slate-600 hover:bg-slate-50"}`}>
              {label} <span className="tabular-nums">({count})</span>
            </button>
          ))}
        </div>

        {/* Loading */}
        {loading && (
          <div className="flex items-center justify-center py-12">
            <div className="w-8 h-8 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        {ordersError && (
          <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            No se pudieron cargar los pedidos.{" "}
            <button type="button" onClick={() => void refetch()} className="font-semibold underline">Reintentar</button>
          </p>
        )}

        {/* Empty state */}
        {!loading && !ordersError && filteredOrders.length === 0 && (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-8 text-center shadow-2xs">
            <ShoppingBag className="w-12 h-12 text-slate-300 mx-auto mb-2" />
            <h3 className="text-sm font-bold text-slate-700">Sin pedidos</h3>
            <p className="text-xs text-slate-400 mt-1 max-w-xs mx-auto">
              {search
                ? "No hay pedidos que coincidan con la búsqueda."
                : "No hay pedidos en este estado en este momento."}
            </p>
          </div>
        )}

        {/* Orders List */}
        {!loading && (
          <div className="grid items-start gap-2 lg:grid-cols-2">
            {filteredOrders.map((order) => {
              const currentStatus = order.displayStatus;
              const isExpanded = expandedOrder === order.id;
              const cleanPhone = (order.customerPhone || "").replace(/\D/g, "");

              return (
                <div
                  key={order.id}
                  className="min-w-0 rounded-xl border border-slate-200 bg-white p-2.5 sm:p-3"
                >
                  {/* Top Bar: Order # + Status + Total */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs min-[360px]:text-sm font-black text-slate-800">
                          Pedido #{order.id}
                        </span>
                        {statusBadge(currentStatus)}
                      </div>
                      <p className="text-[10px] min-[360px]:text-xs text-slate-400 mt-0.5 truncate">
                        {order.customerName || "Cliente"}
                      </p>
                    </div>

                    <div className="text-right flex-shrink-0">
                      <span className="text-sm min-[360px]:text-base font-black text-emerald-700">
                        ${parseFloat(order.total || "0").toFixed(2)}
                      </span>
                      <p className="text-[10px] text-slate-600">Tu importe</p>
                    </div>
                  </div>

                  {/* Items Summary & Toggle Accordion */}
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => setExpandedOrder(isExpanded ? null : order.id)}
                      aria-expanded={isExpanded}
                      className="flex min-h-10 w-full items-center justify-between text-xs font-semibold text-slate-600 hover:text-slate-900"
                    >
                      <span className="flex items-center gap-1">
                        <Package className="w-3.5 h-3.5 text-slate-400" />
                        {order.items?.length || 0} productos pedidos
                      </span>
                      <ChevronDown
                        className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                          isExpanded ? "rotate-180" : ""
                        }`}
                      />
                    </button>

                    {isExpanded && order.items && (
                      <div className="mt-2 p-2.5 rounded-xl bg-slate-50 border border-slate-100 space-y-1.5 text-xs">
                        {order.items.map((item, i) => (
                          <div key={i} className="flex items-center justify-between text-slate-700">
                            <span className="truncate pr-2">
                              <span className="font-bold text-emerald-700">{item.quantity}x</span>{" "}
                              {item.productName}
                            </span>
                            <span className="font-semibold text-slate-800 flex-shrink-0">
                              ${Number(item.unitPrice || 0).toFixed(2)}
                            </span>
                          </div>
                        ))}

                      </div>
                    )}
                  {/* Customer Contact & Quick Phone / WhatsApp actions */}
                  {isExpanded && !isHistory(currentStatus) && cleanPhone && (
                    <div className="flex items-center justify-between py-2 border-b border-slate-100 text-xs">
                      <span className="text-[11px] text-slate-600 truncate">
                        Tel: <span className="font-semibold">{order.customerPhone}</span>
                      </span>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        <a
                          href={`tel:${order.customerPhone}`}
                          className="min-h-10 px-2 rounded-lg bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-[10px] font-bold flex items-center gap-1 transition-colors"
                          title="Llamar al cliente"
                        >
                          <Phone className="w-3 h-3" />
                          <span className="hidden min-[340px]:inline">Llamar</span>
                        </a>
                        <a
                          href={`https://wa.me/${cleanPhone}`}
                          target="_blank"
                          rel="noreferrer"
                          className="min-h-10 px-2 rounded-lg bg-green-50 text-green-700 hover:bg-green-100 text-[10px] font-bold flex items-center gap-1 transition-colors"
                          title="WhatsApp"
                        >
                          <MessageSquare className="w-3 h-3" />
                          <span className="hidden min-[340px]:inline">WhatsApp</span>
                        </a>
                      </div>
                    </div>
                  )}

                  </div>

                  {/* Action Buttons depending on status */}
                  {(currentStatus === "received" || currentStatus === "preparing" || actionError?.orderId === order.id) && <div className="mt-1 border-t border-slate-100 pt-2">
                    {actionError?.orderId === order.id && (
                      <p role="alert" className="mb-2 flex items-center gap-1 text-sm text-red-700">
                        <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
                        {actionError.message}
                      </p>
                    )}
                    {currentStatus === "received" && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleStatusUpdate(order.id, "preparing")}
                          disabled={updateOrderStatus.isPending || markCommerceReady.isPending}
                          className="flex-1 min-h-11 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm shadow-indigo-600/25 active:scale-95 transition-all"
                        >
                          <CheckCircle className="w-3.5 h-3.5" />
                          Aceptar y Preparar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStatusUpdate(order.id, "cancelled")}
                          disabled={updateOrderStatus.isPending || markCommerceReady.isPending}
                          className="h-9 px-3 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 text-xs font-semibold active:scale-95 transition-all"
                        >
                          Rechazar
                        </button>
                      </div>
                    )}

                    {currentStatus === "preparing" && (
                      <button
                        type="button"
                        onClick={() => handleMarkReady(order.id)}
                        disabled={markCommerceReady.isPending || updateOrderStatus.isPending}
                        className="w-full min-h-11 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm shadow-purple-600/25 active:scale-95 transition-all disabled:opacity-50"
                      >
                        {markCommerceReady.isPending ? (
                          <span className="flex items-center gap-1.5">
                            <span className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                            Marcando listo...
                          </span>
                        ) : (
                          <>
                            <CheckCircle className="w-3.5 h-3.5" />
                            Marcar como Listo para Retiro
                          </>
                        )}
                      </button>
                    )}

                  </div>}
                </div>
              );
            })}
          </div>
        )}

      </div>
    </CommerceLayout>
  );
}
