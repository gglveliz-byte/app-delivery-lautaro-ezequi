import { useState, useEffect, useRef } from "react";
import {
  Camera, Store, LocateFixed, MapPin, Save
} from "lucide-react";
import { safeImage } from "@/lib/imageUtils";
import {
  useCommerce,
  useMerchantCommerceId,
  useUpdateCommerceProfile,
} from "@/hooks/useDeliveryData";
import CommerceLayout, { CommerceHeading, commercePageClass } from "@/components/CommerceLayout";
import L from "leaflet";
import { useDeliveryMap } from "@/hooks/useDeliveryMap";
import { mapCoordinates } from "@/lib/mapCoordinates";
import MapTileWarning from "@/components/MapTileWarning";

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export default function CommerceProfile() {
  const [section, setSection] = useState<"datos" | "ubicacion" | "fotos">("datos");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const { map, containerRef, tileState, retryTiles } = useDeliveryMap();
  const initializedLocation = useRef(false);
  const markerRef = useRef<L.Marker | null>(null);

  const { commerceId } = useMerchantCommerceId();
  const { data: commerce, loading } = useCommerce(commerceId || 0);

  const [form, setForm] = useState({
    name: "", description: "", address: "", phone: "", email: "",
    logo: "", coverImage: "", minOrder: "", deliveryTime: "", openHours: "",
    lat: "", lng: "",
  });
  const [geoLoading, setGeoLoading] = useState(false);

  const [geoError, setGeoError] = useState<string | null>(null);

  useEffect(() => {
    if (!commerce) return;
    const coords = mapCoordinates(commerce.lat, commerce.lng);
    setForm({
      name: commerce.name || "",
      description: commerce.description || "",
      address: commerce.address || "",
      phone: commerce.phone || "",
      email: commerce.email || "",
      logo: commerce.logo || "",
      coverImage: commerce.coverImage || "",
      minOrder: commerce.minOrder || "",
      deliveryTime: commerce.deliveryTime || "",
      openHours: commerce.openHours || "",
      lat: coords ? String(coords.lat) : "",
      lng: coords ? String(coords.lng) : "",
    });
  }, [commerce]);

  useEffect(() => {
    if (!map) return;
    initializedLocation.current = false;

    function selectPoint(point: L.LatLng) {
      setForm((prev) => ({ ...prev, lat: point.lat.toFixed(6), lng: point.lng.toFixed(6) }));
      setGeoError(null);
    }
    function onMapClick(event: L.LeafletMouseEvent) { selectPoint(event.latlng.wrap()); }
    map.on("click", onMapClick);
    const marker = L.marker([0, 0], { draggable: true, title: "Ubicación del comercio" });
    marker.on("dragend", () => selectPoint(marker.getLatLng().wrap()));
    markerRef.current = marker;
    return () => {
      map.off("click", onMapClick);
      marker.off();
      marker.remove();
      markerRef.current = null;
    };
  }, [map]);

  useEffect(() => {
    if (!map || !markerRef.current) return;
    const marker = markerRef.current;
    const coords = mapCoordinates(form.lat, form.lng);
    if (!coords) {
      marker.remove();
      initializedLocation.current = false;
      return;
    }
    marker.setLatLng(coords).addTo(map);
    if (!initializedLocation.current) {
      map.setView(coords, 15);
      initializedLocation.current = true;
    }
  }, [map, form.lat, form.lng]);

  const updateCommerceProfile = useUpdateCommerceProfile(commerceId || 0);


  const handleSave = async () => {
    if (!commerceId) return;
    setSaving(true);
    setSaved(false);
    try {
      const { lat, lng, ...profile } = form;
      const coordinates = mapCoordinates(lat, lng);
      await updateCommerceProfile.mutateAsync(coordinates ? { ...profile, lat, lng } : profile);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch (err) {
      console.error(err);
      alert("Error al guardar el perfil");
    } finally {
      setSaving(false);
    }
  };

  const handleLogoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await readFileAsDataURL(file);
    setForm((prev) => ({ ...prev, logo: dataUrl }));
  };

  const handleCoverFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const dataUrl = await readFileAsDataURL(file);
    setForm((prev) => ({ ...prev, coverImage: dataUrl }));
  };

  const handleGetLocation = async () => {
    if (!navigator.geolocation) {
      setGeoError("La ubicación no está disponible en este navegador. Puedes marcarla manualmente.");
      return;
    }
    setGeoError(null);
    setGeoLoading(true);
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 10000 })
      );
      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      setForm((prev) => ({ ...prev, lat: lat.toFixed(6), lng: lng.toFixed(6) }));
      map?.setView([lat, lng], 15);
    } catch {
      setGeoError("No se pudo acceder a tu ubicación. Activa el permiso o elige un punto en el mapa.");
    } finally {
      setGeoLoading(false);
    }
  };

  if (loading) {
    return (
      <CommerceLayout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="w-8 h-8 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin" />
        </div>
      </CommerceLayout>
    );
  }

  const fieldClass = "min-h-11 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-900 focus:border-emerald-600 focus:outline-none";

  function field(key: "name" | "phone" | "openHours" | "minOrder" | "deliveryTime", label: string, placeholder?: string) {
    return <label className="block min-w-0 space-y-1 text-xs font-semibold text-slate-700">
      <span>{label}</span>
      <input type={key === "phone" ? "tel" : "text"} inputMode={key === "minOrder" ? "decimal" : undefined} className={fieldClass} value={form[key]} placeholder={placeholder}
        onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))} />
    </label>;
  }

  return (
    <CommerceLayout>
      <div className={commercePageClass}>
        <CommerceHeading title="Mi negocio">
          <button type="button" onClick={handleSave} disabled={saving || !commerce} className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-xs font-bold text-white disabled:opacity-50">
            <Save className="size-4" aria-hidden="true" /> {saving ? "Guardando…" : saved ? "Guardado" : "Guardar"}
          </button>
        </CommerceHeading>

        <div role="group" aria-label="Secciones del perfil" className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-white p-1">
          {([["datos", "Datos"], ["ubicacion", "Ubicación"], ["fotos", "Fotos"]] as const).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setSection(key)} aria-pressed={section === key}
              className={`min-h-11 rounded-lg px-1 text-xs font-bold ${section === key ? "bg-emerald-50 text-emerald-800" : "text-slate-600 hover:bg-slate-50"}`}>{label}</button>
          ))}
        </div>
        <section className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
          {section === "datos" && (
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
              <div className="col-span-2">{field("name", "Nombre de la tienda")}</div>
              {field("phone", "Teléfono", "+54 9 11…")}
              {field("openHours", "Horario", "Lun–Vie 11 a 23 h")}
              {field("minOrder", "Pedido mínimo ($)", "0.00")}
              {field("deliveryTime", "Tiempo de entrega", "30–45 min")}
              <label className="col-span-2 block space-y-1 text-xs font-semibold text-slate-700">
                <span>Descripción de la tienda</span>
                <textarea rows={2} value={form.description} onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))} className={fieldClass + " py-2"} />
              </label>
            </div>
          )}
          {section === "ubicacion" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label htmlFor="merchant-address" className="text-[10px] min-[360px]:text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 text-emerald-600" /> Dirección del Local
              </label>
              <button type="button" onClick={handleGetLocation} disabled={geoLoading} className="min-h-11 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold flex items-center gap-1 transition-colors disabled:opacity-50">
                <LocateFixed className="w-3 h-3" />
                <span>{geoLoading ? "Obteniendo..." : "Mi Ubicación"}</span>
              </button>
            </div>
            <input id="merchant-address" type="text" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="Ej: Av. Corrientes 1234, CABA" className="w-full h-9 min-[360px]:h-10 px-3 bg-white border border-slate-200 rounded-xl text-xs min-[360px]:text-sm focus:border-emerald-600 outline-none text-slate-800" />
            <div className="relative isolate h-[clamp(12rem,40dvh,22rem)] overflow-hidden rounded-lg border border-slate-200">
              <div ref={containerRef} aria-label="Mapa de ubicación del comercio" className="absolute inset-0" />
              {tileState === "unavailable" && <MapTileWarning onRetry={retryTiles} />}
            </div>
            {geoError && <p role="status" className="mt-2 text-xs text-amber-800">{geoError}</p>}
            <p className="mt-2 text-xs text-slate-600">Toca el mapa o arrastra el marcador para marcar el local.</p>
          </div>

          )}
          {section === "fotos" && (
            <div className="grid grid-cols-2 gap-2.5">
              {([
                ["Logo", form.logo, "logo", handleLogoFile],
                ["Portada", form.coverImage, "cover", handleCoverFile],
              ] as const).map(([label, src, preset, onChange]) => (
                <label key={preset} className="block min-w-0 cursor-pointer overflow-hidden rounded-lg border border-slate-200 focus-within:ring-2 focus-within:ring-emerald-600">
                  <span className="grid h-24 place-items-center overflow-hidden bg-emerald-50 text-emerald-700">
                    {src ? <img src={safeImage(src, preset)} alt={label} className="h-24 w-full object-cover" /> : <Store className="size-6" aria-hidden="true" />}
                  </span>
                  <span className="flex min-h-11 items-center justify-center gap-1.5 px-1 text-center text-xs font-semibold">
                    <Camera className="size-4 shrink-0" aria-hidden="true" /> Cambiar {label.toLowerCase()}
                  </span>
                  <input type="file" accept="image/*" onChange={onChange} aria-label={`Cambiar ${label.toLowerCase()}`} className="sr-only" />
                </label>
              ))}
            </div>
          )}
        </section>
      </div>
    </CommerceLayout>
  );
}
