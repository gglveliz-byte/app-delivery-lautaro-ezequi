import { useState, useMemo } from "react";
import {
  Plus, Search, Pencil, Star, Package, LoaderCircle
} from "lucide-react";
import {
  useCreateProduct,
  useDeleteProduct,
  useMerchantCommerceId,
  useProductsByCommerce,
  useUpdateProduct,
} from "@/hooks/useDeliveryData";
import CommerceLayout, { CommerceHeading, commercePageClass } from "@/components/CommerceLayout";
import ProductModal from "@/components/commerce/ProductModal";
import DeleteConfirmModal from "@/components/commerce/DeleteConfirmModal";

export default function CommerceProducts() {
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState<any>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [productError, setProductError] = useState("");

  const { commerceId } = useMerchantCommerceId();
  const { data: products = [], loading } = useProductsByCommerce(commerceId || 0);
  const createProduct = useCreateProduct(commerceId || 0);
  const updateProduct = useUpdateProduct(commerceId || 0);
  const deleteProductMutation = useDeleteProduct(commerceId || 0);

  // Extract unique categories
  const categories = useMemo(() => {
    const set = new Set<string>();
    products.forEach((p: any) => {
      if (p.category && p.category.trim()) {
        set.add(p.category.trim());
      }
    });
    return Array.from(set);
  }, [products]);

  // Filter products
  const filtered = products.filter((p: any) => {
    const matchesSearch =
      p.name?.toLowerCase().includes(search.toLowerCase()) ||
      p.description?.toLowerCase().includes(search.toLowerCase());
    const matchesCategory =
      selectedCategory === "all" || p.category?.trim().toLowerCase() === selectedCategory.toLowerCase();
    return matchesSearch && matchesCategory;
  });

  const openAdd = () => {
    setEditing(null);
    setShowModal(true);
  };

  const openEdit = (p: any) => {
    setEditing(p);
    setShowModal(true);
  };

  const handleSaveProduct = async (formData: any) => {
    setSaving(true);
    try {
      if (editing) {
        await updateProduct.mutateAsync({ id: editing.id, ...formData });
      } else {
        await createProduct.mutateAsync(formData);
      }
      setShowModal(false);
      setEditing(null);
    } catch (err: any) {
      alert(err?.message || "Error al guardar producto");
    } finally {
      setSaving(false);
    }
  };

  const toggleAvailable = async (id: number, current: string) => {
    if (updateProduct.isPending) return;
    setProductError("");
    const newVal = current === "yes" ? "no" : "yes";
    try {
      await updateProduct.mutateAsync({ id, isAvailable: newVal });
    } catch {
      setProductError("No se pudo cambiar la disponibilidad. Inténtalo de nuevo.");
    }
  };

  const confirmDelete = async () => {
    if (!confirmingDelete) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteProductMutation.mutateAsync({ id: confirmingDelete.id });
      setConfirmingDelete(null);
    } catch (err: any) {
      setDeleteError(err?.message || "No se pudo eliminar el producto.");
    } finally {
      setDeleting(false);
    }
  };

  const filtering = Boolean(search || selectedCategory !== "all");

  return (
    <CommerceLayout>
      <div className={commercePageClass}>
        <CommerceHeading title="Productos">
          <button type="button" onClick={openAdd} className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-xs font-bold text-white hover:bg-emerald-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700">
            <Plus className="size-4" aria-hidden="true" /> Nuevo
          </button>
        </CommerceHeading>

        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)] gap-2 rounded-xl border border-slate-200 bg-white p-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
          <div className="relative min-w-0">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
            <input type="search" aria-label="Buscar productos" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar productos" className="min-h-11 w-full min-w-0 rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-2 text-sm text-slate-800 placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-emerald-600" />
          </div>
          <select aria-label="Categoría de productos" value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)}
            className="min-h-11 w-full min-w-0 truncate rounded-lg border border-slate-200 bg-slate-50 px-2 text-xs font-semibold text-slate-700 focus-visible:outline-2 focus-visible:outline-emerald-600">
            <option value="all">Categorías</option>
            {categories.map((category) => <option value={category} key={category}>{category}</option>)}
          </select>
        </div>

        {loading && (
          <div role="status" className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-6 text-sm text-slate-600">
            <LoaderCircle className="size-4 animate-spin text-emerald-700" aria-hidden="true" />
            Cargando productos…
          </div>
        )}

        {!loading && filtered.length === 0 && (
          <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <Package className="size-5 shrink-0 text-emerald-700" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">Sin productos</h2>
              <p className="text-xs leading-5 text-slate-600">
                {filtering ? "No hay productos que coincidan con la búsqueda." : "Aún no tienes productos en tu menú. Crea el primero para empezar."}
              </p>
            </div>
          </div>
        )}

        {productError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-sm text-red-800">{productError}</p>}
        {!loading && filtered.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
            {filtered.map((p) => {
              const isAvail = p.isAvailable === "yes";
              return (
                <article key={p.id} className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <div className="relative grid h-18 place-items-center border-b border-slate-100 bg-slate-100 sm:h-24">
                    <Package className="size-5 text-slate-500" aria-hidden="true" />
                    {p.image && <img key={p.image} src={p.image} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover"
                      onError={(event) => { event.currentTarget.hidden = true; }} />}
                    {p.isFeatured === "yes" && (
                      <span role="img" aria-label="Destacado" className="absolute top-1.5 left-1.5 grid size-6 place-items-center rounded-md bg-white text-amber-800" title="Destacado">
                        <Star className="size-3.5 fill-amber-300" aria-hidden="true" />
                      </span>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col px-2.5 pt-2">
                    <h3 className="line-clamp-2 text-sm leading-snug font-bold text-slate-900" title={p.name}>{p.name}</h3>
                    <p className="mt-0.5 truncate text-xs text-slate-600" title={p.category || "General"}>{p.category || "General"}</p>
                    <p className="mt-auto pt-1.5 pb-2.5 text-sm font-bold break-all text-emerald-800 tabular-nums">
                      {`$${Number(p.price || 0).toFixed(2)}`}{p.unitType === "kg" && <span className="ml-0.5 text-xs font-medium text-slate-600"> / kg</span>}
                    </p>
                  </div>
                  <div className="grid grid-cols-[minmax(0,1fr)_2.75rem] border-t border-slate-100 bg-slate-50/70">
                    <button type="button" aria-label={`Disponibilidad de ${p.name}`} aria-pressed={isAvail} disabled={updateProduct.isPending} onClick={() => toggleAvailable(p.id, p.isAvailable)}
                      className={`flex min-h-11 min-w-0 items-center justify-center gap-1.5 px-1 text-xs font-semibold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-60 ${isAvail ? "text-emerald-800 hover:bg-emerald-50" : "text-slate-700 hover:bg-slate-100"}`}>
                      <span className={`size-1.5 shrink-0 rounded-full ${isAvail ? "bg-emerald-600" : "bg-slate-500"}`} aria-hidden="true" />
                      {isAvail ? "Activo" : "Pausado"}
                    </button>
                    <button type="button" onClick={() => openEdit(p)} aria-label={`Editar ${p.name}`} className="grid min-h-11 place-items-center border-l border-slate-100 text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-emerald-700">
                      <Pencil className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {showModal && (
          <ProductModal
            isOpen={showModal}
            onClose={() => {
              setShowModal(false);
              setEditing(null);
            }}
            onSave={handleSaveProduct}
            onDelete={editing ? () => { setConfirmingDelete(editing); setDeleteError(null); setShowModal(false); } : undefined}
            initialData={editing}
            saving={saving}
          />
        )}

        <DeleteConfirmModal
          isOpen={!!confirmingDelete}
          onClose={() => setConfirmingDelete(null)}
          onConfirm={confirmDelete}
          productName={confirmingDelete?.name || ""}
          deleting={deleting}
          error={deleteError}
        />
      </div>
    </CommerceLayout>
  );
}
