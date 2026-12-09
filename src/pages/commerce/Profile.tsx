import { Link } from "react-router";
import { useState, useEffect, useRef } from "react";
import {
  Camera, Store, LocateFixed, MapPin, Save, Check, Image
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

const profileSections = [
  { id: "datos", label: "Datos", Icon: Store },
  { id: "ubicacion", label: "Ubicación", Icon: MapPin },
  { id: "fotos", label: "Fotos", Icon: Image },
] as const;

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
  const [saveError, setSaveError] = useState(false);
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
    setSaveError(false);
    try {
      const { lat, lng, ...profile } = form;
      const coordinates = mapCoordinates(lat, lng);
      await updateCommerceProfile.mutateAsync(coordinates ? { ...profile, lat, lng } : profile);
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
    } catch {
      setSaveError(true);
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
        <div className={commercePageClass}>
          <CommerceHeading title="Mi negocio" />
          <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">Cargando datos del negocio…</p>
        </div>
      </CommerceLayout>
    );
  }

  const fieldClass = "min-h-11 w-full min-w-0 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-sm text-slate-900 placeholder:text-slate-500 hover:border-slate-300 focus:border-emerald-600 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600/15";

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
          <button type="button" onClick={handleSave} disabled={saving || !commerce}
            className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-sm font-semibold text-white hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-50">
            {saved ? <Check className="size-4" aria-hidden="true" /> : <Save className="size-4" aria-hidden="true" />}
            {saving ? "Guardando…" : saved ? "Guardado" : "Guardar"}
          </button>
        </CommerceHeading>
        {saveError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">No se pudo guardar el perfil. Vuelve a intentarlo.</p>}

        <div role="group" aria-label="Secciones del perfil" className="grid grid-cols-3 gap-1 rounded-xl border border-slate-200 bg-white p-1 sm:max-w-xl">
          {profileSections.map(({ id, label, Icon }) => (
            <button key={id} type="button" onClick={() => setSection(id)} aria-pressed={section === id}
              className={`flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-1 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 sm:text-sm ${section === id ? "bg-emerald-50 text-emerald-800" : "text-slate-600 hover:bg-slate-50"}`}>
              <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>

        {section === "datos" && (
          <section aria-label="Datos del comercio" className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="grid grid-cols-2 gap-x-2.5 gap-y-2.5 p-3 sm:grid-cols-4 sm:gap-3 sm:p-4">
              <div className="col-span-2">{field("name", "Nombre de la tienda")}</div>
              {field("phone", "Teléfono", "+54 9 11…")}
              {field("openHours", "Horario", "Lun–Vie 11 a 23 h")}
              <div className="col-span-2 grid grid-cols-2 gap-2.5 sm:gap-3">
                {field("minOrder", "Pedido mínimo ($)", "0.00")}
                {field("deliveryTime", "Tiempo de entrega", "30–45 min")}
              </div>
              <label className="col-span-2 block space-y-1 text-xs font-semibold text-slate-700">
                <span>Descripción de la tienda</span>
                <textarea rows={2} value={form.description} onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))} className={fieldClass + " block py-2"} />
              </label>
            </div>
          </section>
        )}

        {section === "ubicacion" && (
          <section aria-label="Ubicación del local" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="space-y-2 p-3 sm:p-4">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
                <label htmlFor="merchant-address" className="block min-w-0 space-y-1 text-xs font-semibold text-slate-700">
                  <span>Dirección del Local</span>
                  <input id="merchant-address" type="text" value={form.address} onChange={(e) => setForm((prev) => ({ ...prev, address: e.target.value }))}
                    placeholder="Ej: Av. Corrientes 1234, CABA" className={fieldClass} />
                </label>
                <button type="button" onClick={handleGetLocation} disabled={geoLoading}
                  className="flex min-h-11 w-fit items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-50">
                  <LocateFixed className="size-4" aria-hidden="true" />
                  <span>{geoLoading ? "Obteniendo..." : "Mi Ubicación"}</span>
                </button>
              </div>
              <div className="relative isolate h-[clamp(12rem,40dvh,22rem)] overflow-hidden rounded-lg border border-slate-200">
                <div ref={containerRef} aria-label="Mapa de ubicación del comercio" className="absolute inset-0" />
                {tileState === "unavailable" && <MapTileWarning onRetry={retryTiles} />}
              </div>
              {geoError && <p role="status" className="rounded-lg bg-amber-50 px-2.5 py-2 text-xs text-amber-800">{geoError}</p>}
              <p className="text-xs text-slate-600">Toca el mapa o arrastra el marcador para marcar el local.</p>
            </div>
          </section>
        )}

        {section === "fotos" && (
          <section aria-label="Fotos del comercio" className="grid grid-cols-2 gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            {([
              ["Logo", form.logo, "logo", handleLogoFile],
              ["Portada", form.coverImage, "cover", handleCoverFile],
            ] as const).map(([label, src, preset, onChange]) => (
              <label key={preset} className="block min-w-0 cursor-pointer overflow-hidden rounded-xl border border-slate-200 bg-white hover:border-emerald-300 focus-within:ring-2 focus-within:ring-emerald-600">
                <span className="relative grid h-28 place-items-center overflow-hidden bg-slate-100 text-slate-500 sm:h-36">
                  {src ? <img src={safeImage(src, preset)} alt={label} className={`absolute inset-0 h-full w-full ${preset === "logo" ? "object-contain" : "object-cover"}`} /> : <Image className="size-6" aria-hidden="true" />}
                </span>
                <span className="flex min-h-11 items-center justify-center gap-1.5 px-1 text-center text-xs font-semibold text-emerald-800">
                  <Camera className="size-4 shrink-0" aria-hidden="true" /> Cambiar {label.toLowerCase()}
                </span>
                <input type="file" accept="image/*" onChange={onChange} aria-label={`Cambiar ${label.toLowerCase()}`} className="sr-only" />
              </label>
            ))}
          </section>
        )}
        <Link to="/eliminar-cuenta?tipo=merchant" className="inline-flex min-h-11 items-center text-xs font-semibold text-slate-700 underline">Eliminar cuenta y datos</Link>
      </div>
    </CommerceLayout>
  );
}
