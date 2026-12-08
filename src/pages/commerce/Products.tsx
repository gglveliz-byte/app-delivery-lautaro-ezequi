import { useState, useMemo } from "react";
import {
  Plus, Search, Pencil, Star,
  Package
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
      await deleteProductMutation.mutateAsync(confirmingDelete.id);
      setConfirmingDelete(null);
    } catch (err: any) {
      setDeleteError(err?.message || "No se pudo eliminar el producto.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <CommerceLayout>
      <div className={commercePageClass}>
        
        <CommerceHeading title="Productos">
          <button type="button" onClick={openAdd} className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-3 text-xs font-bold text-white">
            <Plus className="size-4" aria-hidden="true" /> Nuevo
          </button>
        </CommerceHeading>

        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.7fr)] gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)]">
          <label className="relative min-w-0">
            <Search className="absolute top-3.5 left-2.5 size-4 text-slate-500" aria-hidden="true" />
            <input type="search" aria-label="Buscar productos" value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar productos" className="min-h-11 w-full min-w-0 rounded-lg border border-slate-200 bg-white pr-1 pl-8 text-sm" />
          </label>
          <select aria-label="Categoría de productos" value={selectedCategory} onChange={(e) => setSelectedCategory(e.target.value)}
            className="min-h-11 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold text-slate-700">
            <option value="all">Categorías</option>
            {categories.map((category) => <option value={category} key={category}>{category}</option>)}
          </select>
        </div>

        {/* Loading Spinner */}
        {loading && (
          <div className="flex items-center justify-center py-12">
            <div className="w-8 h-8 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        {/* Empty State */}
        {!loading && filtered.length === 0 && (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-8 text-center shadow-2xs">
            <Package className="w-12 h-12 text-slate-300 mx-auto mb-2" />
            <h3 className="text-sm font-bold text-slate-700">Sin productos</h3>
            <p className="text-xs text-slate-400 mt-1 max-w-xs mx-auto">
              {search || selectedCategory !== "all"
                ? "No hay productos que coincidan con la búsqueda."
                : "Aún no tienes productos en tu menú. ¡Crea el primero ahora!"}
            </p>

          </div>
        )}

        {productError && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{productError}</p>}
        {!loading && (
          <div className="grid grid-cols-2 items-start gap-2.5 sm:grid-cols-3 xl:grid-cols-4">
            {filtered.map((p) => {
              const isAvail = p.isAvailable === "yes";
              return (
                <article key={p.id} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <div className="relative grid h-14 place-items-center bg-slate-100 sm:h-20">
                    <Package className="size-5 text-slate-500" aria-hidden="true" />
                    {p.image && <img src={p.image} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover"
                      onError={(event) => { event.currentTarget.hidden = true; }} />}
                    {p.isFeatured === "yes" && <Star aria-label="Destacado" className="absolute top-1.5 left-1.5 size-5 rounded-md bg-white fill-amber-300 p-0.5 text-amber-800" />}
                  </div>
                  <div className="p-2">
                    <h3 className="line-clamp-2 min-h-9 text-sm leading-tight font-bold text-slate-900" title={p.name}>{p.name}</h3>
                    <p className="truncate text-xs text-slate-600">{p.category || "General"}</p>
                    <p className="mt-1 text-sm font-extrabold text-emerald-800">
                      { `$${Number(p.price || 0).toFixed(2)}` }{p.unitType === "kg" && <span className="text-xs font-normal"> / kg</span>}
                    </p>
                    <div className="mt-1 grid grid-cols-[minmax(0,1fr)_2.5rem] gap-1">
                      <button type="button" aria-label={`Disponibilidad de ${p.name}`} aria-pressed={isAvail} disabled={updateProduct.isPending} onClick={() => toggleAvailable(p.id, p.isAvailable)}
                        className={`min-h-11 rounded-lg px-1 text-xs font-bold ${isAvail ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-700"}`}>
                        {isAvail ? "Activo" : "Pausado"}
                      </button>
                      <button type="button" onClick={() => openEdit(p)} aria-label={`Editar ${p.name}`} className="grid min-h-11 place-items-center rounded-lg bg-slate-50 text-slate-700 hover:bg-emerald-50">
                        <Pencil className="size-4" aria-hidden="true" />
                      </button>
                    </div>

                  </div>
                </article>
              );
            })}
          </div>
        )}

        {/* Responsive Product Modal (Works from 240px to Desktop!) */}
        {showModal && <ProductModal
          isOpen={showModal}
          onClose={() => {
            setShowModal(false);
            setEditing(null);
          }}
          onSave={handleSaveProduct}
          onDelete={editing ? () => { setConfirmingDelete(editing); setDeleteError(null); setShowModal(false); } : undefined}
          initialData={editing}
          saving={saving}
        />}

        {/* Delete Confirmation Modal */}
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
