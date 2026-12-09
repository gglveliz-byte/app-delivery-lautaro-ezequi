import { useEffect } from "react";
import L from "leaflet";
import { MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDeliveryMap } from "@/hooks/useDeliveryMap";

export type Coordinates = { lat: number; lng: number };

export default function CommercialLocationPicker({ position, onSelect }: {
  position: Coordinates | null;
  onSelect: (position: Coordinates) => void;
}) {
  const { map, containerRef, tileState, retryTiles } = useDeliveryMap();

  useEffect(() => {
    if (!map) return;
    const select = (event: L.LeafletMouseEvent) => onSelect(event.latlng.wrap());
    map.on("click", select);
    return () => { map.off("click", select); };
  }, [map, onSelect]);

  const lat = position?.lat;
  const lng = position?.lng;
  useEffect(() => {
    if (!map || lat === undefined || lng === undefined) return;
    const pin = L.marker([lat, lng], { title: "Ubicación seleccionada" }).addTo(map);
    if (!map.getBounds().contains(pin.getLatLng())) map.setView(pin.getLatLng(), 14);
    return () => { pin.remove(); };
  }, [map, lat, lng]);

  return <div className="overflow-hidden rounded-lg border bg-white">
    <p className="px-3 py-2 text-xs text-slate-600">Acerca el mapa y toca la ubicación del negocio.</p>
    <div ref={containerRef} aria-label="Mapa para seleccionar ubicación" role="region" className="relative isolate z-0 h-56 w-full bg-slate-100" />
    <div className="flex flex-wrap items-center gap-2 p-2">
      {tileState === "ready" &&
        <Button type="button" variant="outline" size="sm" className="min-h-10" onClick={() => {
          if (map) onSelect(map.getCenter().wrap());
        }}><MapPin aria-hidden className="size-4" /> Marcar centro del mapa</Button>}
      {tileState === "loading" && <p role="status" className="px-1 text-xs text-slate-600">Cargando mapa…</p>}
      {tileState === "unavailable" && <>
        <p role="status" className="text-xs text-slate-700">No se cargó el mapa. Puedes ingresar las coordenadas manualmente.</p>
        <Button type="button" variant="outline" size="sm" onClick={retryTiles}>Reintentar mapa</Button>
      </>}
    </div>
  </div>;
}
