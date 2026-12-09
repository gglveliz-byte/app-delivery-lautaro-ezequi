import { useAndroidBackDismiss } from "@/hooks/useAndroidBack";
import { useState } from "react";
import { X, Camera, Image as ImageIcon, Sparkles, PackageCheck, LoaderCircle } from "lucide-react";

interface ProductModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDelete?: () => void;
  onSave: (form: {
    name: string;
    description: string;
    price: string;
    category: string;
    image: string;
    unitType: string;
    isFeatured: string;
    isAvailable: string;
  }) => Promise<void>;
  initialData?: {
    name?: string;
    description?: string;
    price?: string;
    category?: string;
    image?: string;
    unitType?: string;
    isFeatured?: string;
    isAvailable?: string;
  } | null;
  saving?: boolean;
}

function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export default function ProductModal({
  isOpen,
  onClose,
  onDelete,
  onSave,
  initialData,
  saving = false,
}: ProductModalProps) {
  const [form, setForm] = useState({
    name: initialData?.name || "",
    description: initialData?.description || "",
    price: initialData?.price ? String(initialData.price) : "",
    category: initialData?.category || "",
    image: initialData?.image || "",
    unitType: initialData?.unitType || "unit",
    isFeatured: initialData?.isFeatured || "no",
    isAvailable: initialData?.isAvailable || "yes",
  });
  const [activeImageTab, setActiveImageTab] = useState<"file" | "url">("file");

  useAndroidBackDismiss(isOpen, () => { if (!saving) onClose(); });
  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.price.trim()) return;
    await onSave(form);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      try {
        const base64 = await readFileAsDataURL(file);
        setForm((prev) => ({ ...prev, image: base64 }));
      } catch (err) {
        console.error("Error al leer archivo:", err);
      }
    }
  };

  const fieldClass = "min-h-11 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 text-sm text-slate-900 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-emerald-600";
  const labelClass = "block min-w-0 space-y-1 text-xs font-semibold text-slate-700";
  const controlClass = "min-h-11 rounded-lg px-2 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-60";

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center overflow-hidden bg-slate-950/45 sm:items-center sm:p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="product-dialog-title"
        className="flex h-dvh w-full flex-col overflow-hidden bg-slate-50 sm:h-auto sm:max-h-[90dvh] sm:max-w-lg sm:rounded-xl sm:shadow-xl">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 pt-[max(0.375rem,env(safe-area-inset-top,0px))] pb-1 sm:px-4">
          <h2 id="product-dialog-title" className="text-lg leading-tight font-bold text-slate-900">
            {initialData ? "Editar producto" : "Nuevo producto"}
          </h2>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Cerrar modal"
            className={controlClass + " grid min-w-11 place-items-center text-slate-700 hover:bg-slate-100"}>
            <X className="size-5" aria-hidden="true" />
          </button>
        </div>

        <form id="product-form" onSubmit={handleSubmit} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 py-3 sm:px-4">
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-white p-2.5">
            <label className={labelClass}>
              <span>Nombre <span className="text-red-700" aria-hidden="true">*</span></span>
              <input type="text" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Ej: Hamburguesa Doble" className={fieldClass} />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className={labelClass}>
                <span>Precio ($) <span className="text-red-700" aria-hidden="true">*</span></span>
                <input type="number" inputMode="decimal" step="0.01" min="0" required value={form.price}
                  onChange={(e) => setForm({ ...form, price: e.target.value })} placeholder="0.00" className={fieldClass + " tabular-nums"} />
              </label>
              <label className={labelClass}>
                <span>Categoría</span>
                <input type="text" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}
                  placeholder="Ej: Principales" className={fieldClass} />
              </label>
            </div>

            <fieldset className="min-w-0">
              <legend className="mb-1 text-xs font-semibold text-slate-700">Tipo de cobro</legend>
              <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                {([["unit", "Por unidad"], ["kg", "Por kilo"]] as const).map(([value, label]) => (
                  <button type="button" key={value} aria-pressed={form.unitType === value} onClick={() => setForm({ ...form, unitType: value })}
                    className={controlClass + (form.unitType === value ? " bg-emerald-100 text-emerald-900" : " text-slate-700 hover:bg-white")}>{label}</button>
                ))}
              </div>
            </fieldset>

            <label className={labelClass}>
              <span>Descripción</span>
              <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Ingredientes, acompañamientos o notas..." className={fieldClass + " py-2"} />
            </label>
          </div>

          <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <p className="text-xs font-semibold text-slate-700">Foto del producto</p>
              <div role="group" aria-label="Origen de la foto" className="flex gap-0.5 rounded-lg bg-slate-50 p-0.5">
                {([["file", "Subir"], ["url", "Enlace"]] as const).map(([value, label]) => (
                  <button type="button" key={value} aria-pressed={activeImageTab === value} onClick={() => setActiveImageTab(value)}
                    className={controlClass + (activeImageTab === value ? " bg-emerald-100 text-emerald-900" : " text-slate-700 hover:bg-white")}>{label}</button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="relative grid size-14 shrink-0 place-items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                <ImageIcon className="size-5 text-slate-500" aria-hidden="true" />
                {form.image && (
                  <img key={form.image} src={form.image} alt="Vista previa de la foto" className="absolute inset-0 size-full object-cover"
                    onError={(event) => { event.currentTarget.hidden = true; }} />
                )}
              </div>
              <div className="min-w-0 flex-1">
                {activeImageTab === "file" ? (
                  <label className="relative flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-dashed border-emerald-300 bg-emerald-50 px-1.5 text-center text-xs font-semibold text-emerald-900 hover:bg-emerald-100 focus-within:outline-2 focus-within:outline-emerald-700">
                    <Camera className="size-4 shrink-0" aria-hidden="true" />
                    Seleccionar imagen
                    <input type="file" accept="image/*" onChange={handleFileChange} className="sr-only" />
                  </label>
                ) : (
                  <input type="url" aria-label="Enlace de la foto" value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value })}
                    placeholder="https://ejemplo.com/foto.jpg" className={fieldClass} />
                )}
                {form.image && (
                  <button type="button" onClick={() => setForm({ ...form, image: "" })}
                    className={controlClass + " inline-flex items-center text-red-800 hover:bg-red-50"}>
                    Quitar foto
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white px-2.5">
            {([
              ["isAvailable", "Stock disponible", "Los clientes podrán pedirlo ahora", PackageCheck],
              ["isFeatured", "Destacar producto", "Aparece en la parte superior", Sparkles],
            ] as const).map(([key, label, hint, Icon]) => (
              <label key={key} className="flex min-h-11 cursor-pointer items-center gap-2 py-1.5">
                <Icon className="size-4 shrink-0 text-emerald-700" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-slate-800">{label}</span>
                  <span className="block text-[11px] leading-tight text-slate-600">{hint}</span>
                </span>
                <input type="checkbox" checked={form[key] === "yes"}
                  onChange={(event) => setForm({ ...form, [key]: event.target.checked ? "yes" : "no" })}
                  className="size-4 shrink-0 accent-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700" />
              </label>
            ))}
          </div>
        </form>

        <div className="grid shrink-0 grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)] gap-2 border-t border-slate-200 bg-white px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom,0px))] sm:px-4">
          <button type="button" onClick={onDelete ?? onClose} disabled={saving}
            className={controlClass + (onDelete ? " border border-red-200 text-red-800 hover:bg-red-50" : " border border-slate-200 text-slate-700 hover:bg-slate-50")}>
            {onDelete ? "Eliminar" : "Cancelar"}
          </button>
          <button type="submit" form="product-form" disabled={saving}
            className={controlClass + " inline-flex items-center justify-center gap-1.5 bg-emerald-700 text-white hover:bg-emerald-800"}>
            {saving ? <><LoaderCircle className="size-4 animate-spin" aria-hidden="true" /> Guardando...</>
              : initialData ? "Guardar cambios" : "Crear producto"}
          </button>
        </div>
      </div>
    </div>
  );
}
