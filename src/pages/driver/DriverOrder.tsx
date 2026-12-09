import { useEffect, useRef } from "react";
import { useParams, useNavigate } from "react-router";
import {
  ArrowLeft,
  Phone,
  Navigation,
  Package,
  CheckCircle,
  Loader2,
  Store,
  Home,
  Check,
} from "lucide-react";
import { trpc } from "@/providers/trpc";
import { useOrderEvents } from "@/hooks/useOrderEvents";
import { useDriverSession } from "@/hooks/useDeliveryData";
import { useDriverLocation } from "@/hooks/useDriverLocation";
import L from "leaflet";
import { useDeliveryMap } from "@/hooks/useDeliveryMap";
import { escapeMapLabel, mapCoordinates } from "@/lib/mapCoordinates";
import MapTileWarning from "@/components/MapTileWarning";
import ChatBubble from "@/components/ChatBubble";

if (typeof document !== "undefined") {
  const style = document.createElement("style");
  style.textContent = `@keyframes driverPulse { 0% { box-shadow: 0 3px 12px rgba(46,125,50,0.4); } 50% { box-shadow: 0 3px 20px rgba(46,125,50,0.7); } 100% { box-shadow: 0 3px 12px rgba(46,125,50,0.4); } }`;
  document.head.appendChild(style);
}

const activeDriverStatuses = new Set(["ready_for_pickup", "driver_assigned", "picked_up", "on_the_way"]);

const orderSteps = [
  { key: "ready_for_pickup", label: "Retirar del local" },
  { key: "picked_up", label: "Camino al cliente" },
  { key: "on_the_way", label: "Entregado" },
];

export default function DriverOrder() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const driverId: number | null = useDriverSession()?.id ?? null;
  const { map, containerRef, tileState, retryTiles } = useDeliveryMap();
  const fitted = useRef<{ map: L.Map; key: string } | null>(null);

  const { data: order, isLoading, isError } = trpc.order.getById.useQuery(
    { id: Number(id) },
    { enabled: !!id, refetchInterval: 5_000 }
  );

  useDriverLocation(driverId, !isError && !!order && order.driverId === driverId && activeDriverStatuses.has(order.status));

  const utils = trpc.useUtils();
  useOrderEvents(Number(id), utils);

  const updateStatusMutation = trpc.order.updateStatus.useMutation({
    onSuccess: () => utils.order.getById.invalidate({ id: Number(id) }),
  });
  const acceptOrderMutation = trpc.driver.acceptOrder.useMutation({
    onSuccess: () => utils.order.getById.invalidate({ id: Number(id) }),
  });
  const markCommercePickupMutation = trpc.driver.markCommercePickup.useMutation({
    onSuccess: () => {
      utils.order.getById.invalidate({ id: Number(id) });
      utils.driver.getActiveOrders.invalidate({ id: driverId! });
    },
  });

  const allCommerceIds: number[] = order?.items ? [...new Set(order.items.map((i: any) => i.commerceId as number))] : [];
  const pickedUpCommerceIds: number[] = (order as any)?.pickedUpCommerceIds || [];
  const allPickedUp = allCommerceIds.length > 0 && allCommerceIds.every((id) => pickedUpCommerceIds.includes(id));

  const getCurrentStep = (status: string) => {
    if (status === "ready_for_pickup") return 0;
    if (status === "picked_up") return 1;
    if (status === "on_the_way") return 1;
    if (status === "delivered") return 2;
    return -1;
  };

  const currentStep = order ? getCurrentStep(order.status) : -1;
  const delivered = order?.status === "delivered";
  const isAssigned = order?.driverId === driverId;

  const handleAcceptOrder = async () => {
    if (!id || !driverId) return;
    await acceptOrderMutation.mutateAsync({
      driverId,
      orderId: Number(id),
    });
    utils.order.getById.invalidate({ id: Number(id) });
  };

  const handleMarkCommercePickup = async (commerceId: number) => {
    if (!id || !driverId) return;
    await markCommercePickupMutation.mutateAsync({
      driverId,
      orderId: Number(id),
      commerceId,
    });
  };

  const handleNextStep = async () => {
    if (!id || !order) return;

    if (order.status === "picked_up") {
      await updateStatusMutation.mutateAsync({
        id: Number(id),
        status: "on_the_way",
        driverId: driverId || undefined,
      });
    } else if (order.status === "on_the_way") {
      await updateStatusMutation.mutateAsync({
        id: Number(id),
        status: "delivered",
        driverId: driverId || undefined,
      });
    }
    utils.order.getById.invalidate({ id: Number(id) });
  };

  // Auto-redirect to /driver after 3s on delivery
  useEffect(() => {
    if (delivered) {
      const timer = setTimeout(() => navigate("/driver"), 3000);
      return () => clearTimeout(timer);
    }
  }, [delivered, navigate]);

  const nextPickup = order?.commerces?.find((c) => !pickedUpCommerceIds.includes(c.id) && c.status === "ready_for_pickup")
    ?? order?.commerces?.find((c) => !pickedUpCommerceIds.includes(c.id));
  const routePoint = nextPickup ? mapCoordinates(nextPickup.lat, nextPickup.lng) : mapCoordinates(order?.deliveryLat, order?.deliveryLng);
  const navigationDestination = routePoint ? `${routePoint.lat},${routePoint.lng}`
    : nextPickup ? nextPickup.address : order?.deliveryAddress;
  const navigationHref = navigationDestination?.trim()
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(navigationDestination)}` : null;

  useEffect(() => {
    if (!map || !order) return;

    const markers = L.layerGroup().addTo(map);
    const bounds = L.latLngBounds([]);
    const destCoords = mapCoordinates(order.deliveryLat, order.deliveryLng);
    const picked = order.pickedUpCommerceIds ?? [];

    // All commerce markers
    const commerceCoords: [number, number][] = [];
    if (order.commerces) {
      for (const c of order.commerces) {
        const point = mapCoordinates(c.lat, c.lng);
        if (point) {
          const { lat, lng } = point;
          const isPicked = picked.includes(c.id);
          const cStatus = c.status;
          const isReady = cStatus === "ready_for_pickup";
          commerceCoords.push([lat, lng]);
          L.marker([lat, lng], {
            icon: L.divIcon({
              className: "",
              html: `<div style="display:flex;flex-direction:column;align-items:center;">
                <div style="width:36px;height:36px;background:${isPicked ? "linear-gradient(135deg,#43A047,#2E7D32)" : isReady ? "linear-gradient(135deg,#2E7D32,#1B5E20)" : "linear-gradient(135deg,#9E9E9E,#757575)"};border:3px solid white;border-radius:50%;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.2);">
                  ${isPicked ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : isReady ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>' : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/></svg>'}
                </div>
                <div style="margin-top:2px;background:${isPicked ? "#43A047" : isReady ? "#2E7D32" : "#9E9E9E"};color:white;font-size:7px;font-weight:700;padding:1px 6px;border-radius:4px;border:1px solid white;white-space:nowrap;">${escapeMapLabel(c.name || "Comercio")}</div>
              </div>`,
            }),
          }).addTo(markers);
          bounds.extend([lat, lng]);
        }
      }
    }

    // Driver marker
    const courier = order.status === "delivered" || order.status === "cancelled"
      ? null : mapCoordinates(order.driver?.currentLat, order.driver?.currentLng);
    if (courier) {
      const { lat, lng } = courier;
      L.marker([lat, lng], {
        icon: L.divIcon({
          className: "",
          html: `<div style="width:36px;height:36px;background:linear-gradient(135deg,#1565C0,#0D47A1);border:3px solid white;border-radius:50%;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 12px rgba(21,101,192,0.4);animation:driverPulse 2s infinite;">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M5 18a2 2 0 1 0 4 0a2 2 0 0 0-4 0"/><path d="M15 18a2 2 0 1 0 4 0a2 2 0 0 0-4 0"/><path d="M5 18H3V6a1 1 0 0 1 1-1h10l3 5h2a3 3 0 0 1 3 3v5h-2"/><path d="M9 18h6"/></svg>
          </div>`,
        }),
      }).addTo(markers);
      bounds.extend([lat, lng]);
    }

    // Destination marker
    if (destCoords) {
      L.marker([destCoords.lat, destCoords.lng], {
        icon: L.divIcon({
          className: "",
          html: `<div style="display:flex;flex-direction:column;align-items:center;">
            <div style="width:36px;height:36px;background:linear-gradient(135deg,#E53935,#C62828);border:3px solid white;border-radius:50%;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,0.2);">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
            </div>
            <div style="margin-top:2px;background:#E53935;color:white;font-size:7px;font-weight:700;padding:1px 6px;border-radius:4px;border:1px solid white;white-space:nowrap;">Cliente</div>
          </div>`,
        }),
      }).addTo(markers);
      bounds.extend([destCoords.lat, destCoords.lng]);
    }

    const fitKey = JSON.stringify([order.id, commerceCoords, destCoords, Boolean(courier), picked]);
    if (bounds.isValid() && (fitted.current?.map !== map || fitted.current?.key !== fitKey)) {
      fitted.current = { map, key: fitKey };
      const upcoming = order.commerces?.find((c) => !picked.includes(c.id) && c.status === "ready_for_pickup")
        ?? order.commerces?.find((c) => !picked.includes(c.id));
      const anchor = (upcoming ? mapCoordinates(upcoming.lat, upcoming.lng) : destCoords) ?? courier;
      const nearby = anchor && map.distance(bounds.getSouthWest(), bounds.getNorthEast()) > 30_000
        ? L.latLngBounds([anchor, anchor]) : bounds;
      map.fitBounds(nearby, { padding: [35, 35], maxZoom: 15, animate: false });
    }
    return () => { markers.remove(); };
  }, [map, order]);

  if (isLoading) {
    return (
      <div className="mobile-container bg-gray-50 min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-[#2E7D32]" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="mobile-container bg-gray-50 min-h-screen flex items-center justify-center">
        <p className="text-gray-500">Pedido no encontrado</p>
      </div>
    );
  }

  return (
    <div className="mobile-container bg-gray-50 min-h-screen">
      {/* Header */}
      <div className="bg-[#2E7D32] px-4 pt-4 pb-6">
        <button onClick={() => navigate("/driver")} className="text-white/80 hover:text-white mb-4 touch-target">
          <ArrowLeft className="w-6 h-6" />
        </button>
        <h1 className="text-xl font-bold text-white">Pedido #{id}</h1>
        <p className="text-white/70 text-sm mt-1">
          {delivered ? "Entregado" : currentStep >= 0 ? orderSteps[currentStep]?.label : order.status.replace(/_/g, " ")}
        </p>
      </div>

      {/* Map */}
      <div className="relative isolate z-0 h-52 mx-4 -mt-3 overflow-hidden rounded-xl shadow-lg">
        <div ref={containerRef} aria-label="Mapa del reparto" className="absolute inset-0" />
        {tileState === "unavailable" && <MapTileWarning onRetry={retryTiles} />}
      </div>

      {!mapCoordinates(order.deliveryLat, order.deliveryLng) && (
        <p className="mx-4 mt-2 text-xs text-gray-600">Este pedido no tiene un punto de entrega guardado en el mapa.</p>
      )}

      {/* Order Info */}
      <div className="px-4 mt-4">
        <div className="bg-white rounded-xl card-shadow p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-3">Detalles</h3>
          <div className="mb-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm">
            <p className="font-semibold text-gray-800">
              {order.paymentMethod === "cash" ? "Pago en efectivo"
                : order.transferRecipient === "driver" ? "Transferencia a tu cuenta"
                  : "Transferencia a la administración"}
            </p>
            {order.paymentMethod === "cash" || order.transferRecipient === "driver" ? (
              <p className="mt-0.5 text-xs text-gray-600">
                {order.status === "delivered" || order.status === "cancelled" ? "Total del pedido" : "Total a cobrar"}: ${order.total}
                {order.transferRecipient === "driver" && order.status !== "delivered" && order.status !== "cancelled" &&
                  ". Compartí tu alias o cuenta y verificá que recibiste el importe."}
              </p>
            ) : (
              <p className="mt-0.5 text-xs text-gray-600">Transferencia anterior: no vuelvas a cobrarle al cliente.</p>
            )}
          </div>
          <div className="space-y-3">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 bg-green-100 rounded-lg flex items-center justify-center flex-shrink-0">
                <Store className="w-5 h-5 text-[#2E7D32]" />
              </div>
              <div>
                <p className="text-sm font-medium text-gray-800">
                  {order.commerces?.length === 1
                    ? order.commerces[0].name
                    : `${order.commerces?.length || 0} comercios`}
                </p>
                <p className="text-xs text-gray-500">
                  {allCommerceIds.length > 0
                    ? `Recogidos: ${pickedUpCommerceIds.length}/${allCommerceIds.length}`
                    : "Comercios del pedido"}
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 bg-blue-100 rounded-lg flex items-center justify-center flex-shrink-0">
                <Home className="w-5 h-5 text-blue-600" />
              </div>
              <div>
                <p className="text-sm font-medium text-gray-800">Cliente: {order.customerPhone || "Teléfono no disponible"}</p>
                <p className="text-xs text-gray-500">{order.deliveryAddress}</p>
                <div className="flex gap-2 mt-1">
                  <a href={`tel:${order.customerPhone || ""}`} className="text-xs text-blue-600 flex items-center gap-0.5">
                    <Phone className="w-3 h-3" /> Llamar
                  </a>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Commerce Pickup Checklist — only when driver is assigned but not fully picked up */}
      {isAssigned && !allPickedUp && !delivered && (
        <div className="px-4 mt-4">
          <div className="bg-white rounded-xl card-shadow p-4">
            <h3 className="text-sm font-semibold text-gray-800 mb-3">Recoger en comercios</h3>
            <div className="space-y-2">
              {order.commerces?.map((c: any) => {
                const picked = pickedUpCommerceIds.includes(c.id);
                const cStatus = c.status;
                const isReady = cStatus === "ready_for_pickup";
                const isPreparing = cStatus === "preparing";
                const statusLabel = isPreparing ? "Preparando" : isReady ? "Listo" : "Recogido";
                const statusColor = isPreparing ? "text-indigo-700 bg-indigo-50" : isReady ? "text-purple-700 bg-purple-50" : "text-green-700 bg-green-50";
                return (
                  <div key={c.id} className="flex items-center justify-between gap-3 p-2 rounded-lg bg-gray-50">
                    <div className="flex items-center gap-2">
                      <Store className="w-4 h-4 text-[#2E7D32]" />
                      <div>
                        <p className="text-sm font-medium text-gray-800">{c.name}</p>
                        {c.address && <p className="text-xs text-gray-500">{c.address}</p>}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${statusColor}`}>{statusLabel}</span>
                      {picked ? (
                        <div className="flex items-center gap-1 text-green-700 text-xs font-medium">
                          <Check className="w-4 h-4" />
                          Recogido
                        </div>
                      ) : isReady ? (
                        <button
                          onClick={() => handleMarkCommercePickup(c.id)}
                          disabled={markCommercePickupMutation.isPending}
                          className="h-8 px-3 bg-[#2E7D32] text-white text-xs font-medium rounded-lg hover:bg-[#1B5E20] active:scale-[0.97] transition-all flex items-center gap-1 touch-target"
                        >
                          {markCommercePickupMutation.isPending ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Package className="w-3 h-3" />
                          )}
                          Recoger
                        </button>
                      ) : (
                        <span className="text-xs text-gray-400">Esperando preparación</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Progress Steps */}
      <div className="px-4 mt-4">
        <div className="bg-white rounded-xl card-shadow p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-4">Progreso</h3>
          <div className="relative">
            <div className="absolute left-3.5 top-3 bottom-3 w-0.5 bg-gray-200" />
            <div className="space-y-4">
              {orderSteps.map((step, i) => (
                <div key={step.key} className="flex items-center gap-3 relative z-10">
                  <div
                    className={`w-7 h-7 rounded-full flex items-center justify-center ${
                      i <= currentStep ? "bg-[#2E7D32] text-white" : "bg-gray-200 text-gray-400"
                    }`}
                  >
                    {i < currentStep ? (
                      <CheckCircle className="w-4 h-4" />
                    ) : (
                      <span className="text-xs font-bold">{i + 1}</span>
                    )}
                  </div>
                  <span
                    className={`text-sm ${i <= currentStep ? "text-gray-800 font-medium" : "text-gray-400"}`}
                  >
                    {step.label}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* Action Buttons */}
      {!delivered && order.status === "ready_for_pickup" && !order.driverId && (
        <div className="px-4 mt-4 mb-6">
          <button
            onClick={handleAcceptOrder}
            disabled={acceptOrderMutation.isPending}
            className="w-full h-12 bg-[#2E7D32] text-white font-medium rounded-xl hover:bg-[#1B5E20] active:scale-[0.98] transition-all"
          >
            {acceptOrderMutation.isPending ? "Aceptando..." : "Aceptar pedido"}
          </button>
        </div>
      )}

      {!delivered && allPickedUp && (
        <div className="px-4 mt-4 mb-6">
          {order.status === "picked_up" && (
            <button
              onClick={handleNextStep}
              className="w-full h-12 bg-[#2E7D32] text-white font-medium rounded-xl hover:bg-[#1B5E20] active:scale-[0.98] transition-all"
            >
              Camino al cliente
            </button>
          )}
          {order.status === "on_the_way" && (
            <button
              onClick={handleNextStep}
              className="w-full h-12 bg-[#2E7D32] text-white font-medium rounded-xl hover:bg-[#1B5E20] active:scale-[0.98] transition-all"
            >
              Completar entrega
            </button>
          )}
        </div>
      )}

      {!delivered && order.status !== "cancelled" && navigationHref && (
        <a href={navigationHref} target="_blank" rel="noopener noreferrer"
          className="mx-4 mb-2 h-10 bg-white border border-gray-200 text-gray-700 font-medium rounded-xl hover:bg-gray-50 transition-all flex items-center justify-center gap-2"
        >
          <Navigation className="w-4 h-4 text-[#2E7D32]" />
          {nextPickup ? "Cómo llegar al comercio" : "Cómo llegar al cliente"}
        </a>
      )}

      {!delivered && <ChatBubble orderId={Number(id)} role="driver" />}

      {delivered && (
        <div className="px-4 mt-4 mb-6">
          <div className="bg-green-50 rounded-xl p-4 text-center">
            <CheckCircle className="w-10 h-10 text-[#2E7D32] mx-auto mb-2" />
            <p className="text-sm font-medium text-gray-800">Entrega completada!</p>
            <p className="text-xs text-gray-500 mt-1">Tarifa de envío: ${order.deliveryFee}</p>
            <p className="text-xs text-gray-400 mt-2">Redirigiendo en 3 segundos...</p>
          </div>
        </div>
      )}
    </div>
  );
}
