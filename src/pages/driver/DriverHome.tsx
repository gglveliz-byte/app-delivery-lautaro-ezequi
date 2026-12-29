import { useNavigate } from "react-router";
import { MapPin, Navigation, User, Settings, List, BarChart3, Loader2, Package } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useDriverSession } from "@/hooks/useDeliveryData";
import { useDriverEvents } from "@/hooks/useOrderEvents";
import { useDriverNotification } from "@/hooks/useDriverNotification";
import { useState } from "react";
import { useDriverLocation } from "@/hooks/useDriverLocation";

interface OfferCommerce {
  commerceId: number;
  name: string;
  status: string;
  ready: boolean;
}

interface DriverOffer {
  id: number;
  commerceName: string | null;
  commerceCount: number;
  commerces: OfferCommerce[];
  lat: string | null;
  lng: string | null;
  deliveryFee: string | null;
  destinationZone: string;
  total: string;
  paymentMethod: "cash" | "transfer";
  transferRecipient: "driver" | null;
  estimatedEarnings: string;
  amountToCollect: string;
  isPrepaid: boolean;
  mustNotAdvance: boolean;
}

function getDistance(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const stable = Math.min(1, Math.max(0, a));
  const c = 2 * Math.atan2(Math.sqrt(stable), Math.sqrt(1 - stable));
  return R * c;
}

export default function DriverHome() {
  const navigate = useNavigate();
  const driverSession = useDriverSession();
  const driverId = driverSession?.id ?? null;
  const [actionError, setActionError] = useState<string | null>(null);

  const utils = trpc.useUtils();
  const { notifyNewOrder } = useDriverNotification();

  const { data: driverProfile, isLoading: profileLoading, isError: profileError } =
    trpc.driver.getById.useQuery(
      { id: driverId! },
      { enabled: !!driverId, refetchInterval: 15000 }
    );
  const { data: activeOrders, isLoading: activeLoading, isError: activeError, refetch: refetchActive } =
    trpc.driver.getActiveOrders.useQuery(
      { id: driverId! },
      { enabled: !!driverId, refetchInterval: 10000 }
    );
  const hasActiveOrder = !!activeOrders?.length;
  const isBusy = hasActiveOrder || driverProfile?.status === "busy";
  const isOnline = driverProfile?.status === "online";
  const canTakeOrders = isOnline && !isBusy && !activeLoading && !activeError;
  useDriverEvents(driverId || undefined, utils, canTakeOrders ? notifyNewOrder : undefined);
  const { data: availableOrders, isLoading, isError: offersError, refetch: refetchOffers } =
    trpc.order.getAvailableForDriver.useQuery(
      undefined,
      { enabled: !!driverId && canTakeOrders, refetchInterval: 15000 }
    );

  const { data: earnings } = trpc.driver.getEarnings.useQuery(
    { id: driverId! },
    { enabled: !!driverId }
  );

  const acceptOrderMutation = trpc.driver.acceptOrder.useMutation({
    onSuccess: () => {
      void utils.order.getAvailableForDriver.invalidate();
      if (driverId) {
        void utils.driver.getActiveOrders.invalidate({ id: driverId });
        void utils.driver.getById.invalidate({ id: driverId });
      }
    },
  });

  const updateStatusMutation = trpc.driver.updateStatus.useMutation();
  useDriverLocation(driverId, (isOnline && !profileError) || (hasActiveOrder && !activeError));

  const todayEarnings = earnings?.reduce((acc, e) => {
    const today = new Date().toISOString().split("T")[0];
    const entryDate = e.date;
    if (entryDate === today) return acc + parseFloat(String(e.amount));
    return acc;
  }, 0) || 0;

  const handleAcceptOrder = async (orderId: number) => {
    if (!driverId || !canTakeOrders || acceptOrderMutation.isPending) return;
    setActionError(null);
    try {
      await acceptOrderMutation.mutateAsync({ driverId, orderId });
      navigate(`/driver/order/${orderId}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "No se pudo aceptar el pedido.");
      void utils.order.getAvailableForDriver.invalidate();
    }
  };

  const handleToggleOnline = async () => {
    if (!driverId || !driverProfile || isBusy || activeLoading || activeError || updateStatusMutation.isPending) return;
    setActionError(null);
    try {
      const updated = await updateStatusMutation.mutateAsync({ id: driverId, status: isOnline ? "offline" : "online" });
      utils.driver.getById.setData({ id: driverId }, updated);
      void utils.driver.getById.invalidate({ id: driverId });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "No se pudo actualizar tu disponibilidad.");
    }
  };

  const totalDeliveries = earnings?.filter((entry) => entry.type === "delivery_fee").length || 0;

  return (
    <div className="mobile-container bg-gray-50 min-h-screen pb-20">
      {/* Header */}
      <div className="bg-[#2E7D32] px-4 pt-4 pb-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h1 className="text-xl font-bold text-white">Pedidos disponibles</h1>
            <p className="text-white/70 text-sm mt-0.5">
              {profileLoading ? "Consultando disponibilidad…" : isBusy ? "En reparto" :
                profileError || !driverProfile ? "Disponibilidad no verificada" : isOnline ? (
                  <span className="flex items-center gap-1">
                    <span className="w-2 h-2 bg-green-300 rounded-full animate-pulse" />
                    En línea
                  </span>
                ) : "Desconectado"}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleToggleOnline}
              aria-label={isOnline ? "Desconectarme" : "Conectarme"}
              title={isBusy ? "Finalizá el pedido activo primero" : isOnline ? "Desconectarme" : "Conectarme"}
              disabled={isBusy || !driverProfile || activeLoading || activeError || updateStatusMutation.isPending}
              className="w-10 h-10 bg-white/20 rounded-full flex items-center justify-center disabled:opacity-50"
            >
              <Settings className="w-5 h-5 text-white" />
            </button>
            <button
              onClick={() => navigate("/driver/profile")}
              className="w-10 h-10 bg-white/20 rounded-full flex items-center justify-center"
            >
              <User className="w-5 h-5 text-white" />
            </button>
          </div>
        </div>

        {/* Stats */}
        <div className="flex gap-3">
          <div className="flex-1 bg-white/20 backdrop-blur-sm rounded-xl p-3">
            <p className="text-white/70 text-xs">Hoy</p>
            <p className="text-white font-bold text-lg">${todayEarnings.toFixed(2)}</p>
          </div>
          <div className="flex-1 bg-white/20 backdrop-blur-sm rounded-xl p-3">
            <p className="text-white/70 text-xs">Entregas</p>
            <p className="text-white font-bold text-lg">{totalDeliveries}</p>
          </div>
          <div className="flex-1 bg-white/20 backdrop-blur-sm rounded-xl p-3">
            <p className="text-white/70 text-xs">Rating</p>
            <p className="text-white font-bold text-lg">{driverProfile?.rating?.toString() || "4.8"}</p>
          </div>
        </div>
      </div>

      {actionError && <p role="alert" className="mx-4 mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{actionError}</p>}
      <section aria-label="Pedidos activos" className="px-4 mt-4 space-y-2">
        {activeError && (
          <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            No se pudieron cargar tus pedidos activos.{" "}
            <button type="button" className="font-semibold underline" onClick={() => void refetchActive()}>Reintentar</button>
          </p>
        )}
        {activeOrders?.map((order) => (
          <article key={order.id} className="rounded-xl border border-emerald-200 bg-white p-4">
            <h2 className="font-semibold text-gray-900">Pedido activo #{order.id}</h2>
            <p className="mt-1 text-sm text-gray-600">{order.deliveryAddress}</p>
            <button
              type="button"
              onClick={() => navigate(`/driver/order/${order.id}`)}
              className="mt-3 min-h-10 rounded-lg bg-[#2E7D32] px-4 font-semibold text-white"
            >
              Continuar pedido
            </button>
          </article>
        ))}
      </section>

      {/* Available Orders */}
      <div className="px-4 mt-4">
        <h2 className="text-base font-semibold text-gray-800 mb-3">Cerca de ti</h2>
        {!canTakeOrders ? (
          <p className="rounded-xl bg-white p-4 text-sm text-gray-600">
            {activeLoading || profileLoading ? "Comprobando tus pedidos…" : isBusy ? "Terminá el pedido activo para recibir nuevas ofertas." :
              profileError || activeError || !driverProfile ? "No pudimos comprobar si podés recibir pedidos." :
                "Conectate para ver los pedidos disponibles."}
          </p>
        ) : isLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-[#2E7D32]" />
          </div>
        ) : offersError ? (
          <p role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            No se pudieron cargar las ofertas.{" "}
            <button type="button" className="font-semibold underline" onClick={() => void refetchOffers()}>Reintentar</button>
          </p>
        ) : (
          <div className="space-y-3">
            {availableOrders && availableOrders.length > 0 ? (
              (availableOrders as DriverOffer[]).map((order) => {
                const coordinates = [driverProfile?.currentLat, driverProfile?.currentLng, order.lat, order.lng]
                  .map((value) => value == null || value === "" ? NaN : Number(value));
                const distanceKm = coordinates.every(Number.isFinite)
                  ? getDistance(coordinates[0], coordinates[1], coordinates[2], coordinates[3])
                  : null;
                const deliveryFee = Number.parseFloat(order.deliveryFee ?? "");
                return (
                  <div
                    key={order.id}
                    className="bg-white rounded-xl card-shadow p-4"
                  >
                    <div className="flex items-start justify-between mb-3">
                      <div className="min-w-0">
                        <h3 className="font-medium text-gray-800">
                          Pedido #{order.id} · {order.commerceCount > 1 ? `${order.commerceCount} comercios` : (order.commerceName || "1 comercio")}
                        </h3>
                        <div className="flex items-center gap-1 mt-0.5 text-xs text-gray-500">
                          <MapPin className="w-3 h-3" />
                          <span>{distanceKm === null ? "Distancia no disponible" : `${distanceKm.toFixed(1)} km aprox. al primer comercio`}</span>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-sm font-bold text-[#2E7D32]">${order.estimatedEarnings}</p>
                        <p className="text-xs text-gray-400">tu ganancia</p>
                      </div>
                    </div>

                    <div className="space-y-1.5 mb-3">
                      {order.commerces?.map((commerce) => (
                        <div key={commerce.commerceId} className="flex items-center justify-between gap-2 text-xs text-gray-600">
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="w-2 h-2 bg-[#2E7D32] rounded-full flex-shrink-0" />
                            <Navigation className="w-3 h-3 text-gray-400 shrink-0" />
                            <span className="truncate">{commerce.name}</span>
                          </span>
                          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${commerce.ready ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}>
                            {commerce.ready ? "Listo" : "En preparación"}
                          </span>
                        </div>
                      ))}
                      <div className="flex items-center gap-2 text-xs text-gray-600">
                        <div className="w-2 h-2 bg-blue-500 rounded-full flex-shrink-0" />
                        <MapPin className="w-3 h-3 text-gray-400" />
                        <span className="truncate">Zona de destino: {order.destinationZone || "No indicada"}</span>
                      </div>
                    </div>

                    <div className="rounded-lg bg-gray-50 p-2 text-xs text-gray-700 mb-3 space-y-0.5">
                      <p>
                        Envío: ${Number.isFinite(deliveryFee) ? deliveryFee.toFixed(2) : "—"} ·{" "}
                        {order.paymentMethod === "cash" ? "Efectivo"
                          : order.transferRecipient === "driver" ? "Transferencia al recibir"
                            : "Transferencia anticipada (ya pagado)"}
                      </p>
                      {order.isPrepaid ? (
                        <p className="font-semibold text-emerald-800">Pedido pagado: no cobres al cliente.</p>
                      ) : (
                        <p className="font-semibold text-gray-900">Cobrar al entregar: ${order.amountToCollect}</p>
                      )}
                      {order.mustNotAdvance && <p className="text-amber-800">No adelantes dinero: cobra al entregar.</p>}
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                      <span className="text-xs text-gray-500">Total del pedido: ${order.total}</span>
                      <button
                        onClick={() => handleAcceptOrder(order.id)}
                        disabled={acceptOrderMutation.isPending}
                        className="h-9 px-5 bg-[#2E7D32] text-white text-sm font-medium rounded-lg hover:bg-[#1B5E20] active:scale-95 transition-all disabled:opacity-50"
                      >
                        Aceptar
                      </button>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="bg-white rounded-xl p-6 text-center">
                <p className="text-gray-500 text-sm">No hay pedidos disponibles</p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Driver Bottom Nav */}
      <nav className="fixed bottom-0 left-0 right-0 bg-white border-t border-gray-100 px-4 py-2 flex justify-around items-center z-50" style={{ maxWidth: "480px", margin: "0 auto" }}>
        <button onClick={() => navigate("/driver")} className="bottom-nav-item active">
          <List className="w-5 h-5" />
          <span className="text-[10px]">Pedidos</span>
        </button>
        <button onClick={() => navigate("/driver/earnings")} className="bottom-nav-item">
          <BarChart3 className="w-5 h-5" />
          <span className="text-[10px]">Ganancias</span>
        </button>
        <button onClick={() => navigate("/driver/history")} className="bottom-nav-item">
          <Package className="w-5 h-5" />
          <span className="text-[10px]">Historial</span>
        </button>
        <button onClick={() => navigate("/driver/profile")} className="bottom-nav-item">
          <User className="w-5 h-5" />
          <span className="text-[10px]">Perfil</span>
        </button>
      </nav>
    </div>
  );
}