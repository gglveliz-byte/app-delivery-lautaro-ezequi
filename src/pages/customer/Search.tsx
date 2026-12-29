import { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Search, X, ArrowLeft, Star, Clock, Plus, Loader2 } from "lucide-react";
import { trpcCall, useCategories, useCommerces, useFeaturedProducts } from "@/hooks/useDeliveryData";
import { useCart } from "@/hooks/useCart";
import { CustomerBottomNav } from "@/components/CustomerBottomNav";
import { safeImage } from "@/lib/imageUtils";

interface SearchProduct {
  id: number;
  commerceId: number;
  name: string;
  price: string;
  image: string | null;
  commerceName: string | null;
  commerceCategoryId?: number | null;
}

interface SearchCommerce {
  id: number;
  name: string;
  logo: string | null;
  deliveryTime: string | null;
  rating: string | number | null;
  isOpen: string;
  categoryId: number;
}

export default function CustomerSearch() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const categoryId = searchParams.get("category");
  const queryParam = searchParams.get("q");

  const { data: categories, loading: categoriesLoading } = useCategories();
  const { data: commerces, loading: commercesLoading } = useCommerces();
  const { data: featuredProducts, loading: productsLoading } = useFeaturedProducts();

  const [query, setQuery] = useState(queryParam || "");
  const [debouncedQuery, setDebouncedQuery] = useState((queryParam || "").trim());
  const [selectedCategory, setSelectedCategory] = useState<number | null>(
    categoryId ? parseInt(categoryId) : null
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sincroniza el filtro cuando cambia la URL (?category=)
    if (categoryId) setSelectedCategory(parseInt(categoryId));
  }, [categoryId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sincroniza el texto cuando cambia la URL (?q=)
    if (queryParam) setQuery(queryParam);
  }, [queryParam]);

  // Búsqueda en servidor (ILIKE, sin distinguir mayúsculas) con un pequeño retardo para no consultar por tecla.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const searching = debouncedQuery.length > 0;
  const productSearch = useQuery({
    queryKey: ["product.search", debouncedQuery],
    queryFn: () => trpcCall<SearchProduct[]>("product.search", { query: debouncedQuery }),
    enabled: searching,
  });
  const commerceSearch = useQuery({
    queryKey: ["commerce.search", debouncedQuery],
    queryFn: () => trpcCall<SearchCommerce[]>("commerce.search", { query: debouncedQuery }),
    enabled: searching,
  });

  const productSource = searching ? (productSearch.data ?? []) : ((featuredProducts || []) as SearchProduct[]);
  const commerceSource = searching ? (commerceSearch.data ?? []) : ((commerces || []) as SearchCommerce[]);

  const filteredProducts = productSource.filter((p) => {
    const matchesQuery = !searching || (p.name || "").toLowerCase().includes(debouncedQuery.toLowerCase());
    const matchesCategory = !selectedCategory || p.commerceCategoryId === selectedCategory;
    return matchesQuery && matchesCategory;
  });

  const filteredCommerces = commerceSource.filter((c) => {
    const matchesQuery = !searching || (c.name || "").toLowerCase().includes(debouncedQuery.toLowerCase());
    const matchesCategory = !selectedCategory || c.categoryId === selectedCategory;
    return matchesQuery && matchesCategory;
  });

  const baseLoading = categoriesLoading || commercesLoading || productsLoading;
  const searchLoading = searching && (productSearch.isLoading || commerceSearch.isLoading);
  const pendingQuery = query.trim() !== debouncedQuery;
  const isLoading = pendingQuery || (searching ? searchLoading : baseLoading);
  const searchError = searching && !pendingQuery && (productSearch.isError || commerceSearch.isError);
  const showingPopular = !searching && !selectedCategory;

  return (
    <div className="mobile-container bg-gray-50 min-h-screen pb-safe-nav">
      {/* Header */}
      <div className="bg-white/95 backdrop-blur-md px-4 pt-safe-top pb-3 sticky top-0 z-20 border-b border-gray-100 shadow-sm">
        <div className="flex items-center gap-2.5">
          <button 
            onClick={() => navigate("/home")} 
            className="w-9 h-9 rounded-xl flex items-center justify-center text-gray-600 hover:bg-gray-100 active:scale-90 transition-transform shrink-0"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar productos o comercios..."
              maxLength={100}
              autoFocus
              className="w-full h-10 pl-9 pr-9 bg-gray-100 rounded-full text-sm focus:outline-none focus:ring-2 focus:ring-[#2E7D32]/20"
            />
            {query && (
              <button
                onClick={() => setQuery("")}
                aria-label="Borrar búsqueda"
                className="absolute right-3 top-1/2 -translate-y-1/2"
              >
                <X className="w-4 h-4 text-gray-400" />
              </button>
            )}
          </div>
        </div>

        {/* Category filter */}
        <div className="flex gap-2 mt-3 overflow-x-auto no-scrollbar">
          <button
            onClick={() => setSelectedCategory(null)}
            className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
              !selectedCategory
                ? "bg-[#2E7D32] text-white"
                : "bg-gray-100 text-gray-600"
            }`}
          >
            Todos
          </button>
          {(categories || []).map((cat) => (
            <button
              key={cat.id}
              onClick={() =>
                setSelectedCategory(
                  selectedCategory === cat.id ? null : cat.id
                )
              }
              className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                selectedCategory === cat.id
                  ? "bg-[#2E7D32] text-white"
                  : "bg-gray-100 text-gray-600"
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>
      </div>

      {/* Results */}
      <div className="px-4 mt-4">
        {isLoading ? (
          <div className="flex justify-center items-center py-12">
            <Loader2 className="w-8 h-8 text-[#2E7D32] animate-spin" />
          </div>
        ) : searchError ? (
          <div role="alert" className="rounded-xl bg-red-50 border border-red-100 p-4 text-center">
            <p className="text-sm text-red-800">No pudimos completar la búsqueda. Revisá tu conexión e intentá de nuevo.</p>
            <button
              onClick={() => { void productSearch.refetch(); void commerceSearch.refetch(); }}
              className="mt-2 h-9 px-4 rounded-lg bg-[#2E7D32] text-white text-xs font-semibold"
            >
              Reintentar
            </button>
          </div>
        ) : showingPopular ? (
          <>
            <h2 className="text-base font-semibold text-gray-800 mb-3">Productos populares</h2>
            {filteredProducts.length > 0 ? (
              <div className="grid grid-cols-2 gap-2 sm:gap-3">
                {filteredProducts.slice(0, 6).map((product) => (
                  <ProductSearchCard key={product.id} product={product} />
                ))}
              </div>
            ) : (
              <p className="text-sm text-gray-500 text-center py-8">Todavía no hay productos destacados.</p>
            )}
          </>
        ) : (
          <>
            {filteredProducts.length > 0 && (
              <>
                <h2 className="text-sm font-medium text-gray-500 mb-2">
                  Productos ({filteredProducts.length})
                </h2>
                <div className="grid grid-cols-2 gap-2 sm:gap-3 mb-4">
                  {filteredProducts.map((product) => (
                    <ProductSearchCard key={product.id} product={product} />
                  ))}
                </div>
              </>
            )}
            {filteredCommerces.length > 0 && (
              <>
                <h2 className="text-sm font-medium text-gray-500 mb-2">
                  Comercios ({filteredCommerces.length})
                </h2>
                <div className="space-y-3">
                  {filteredCommerces.map((commerce) => (
                    <CommerceSearchCard key={commerce.id} commerce={commerce} />
                  ))}
                </div>
              </>
            )}
            {filteredProducts.length === 0 && filteredCommerces.length === 0 && (
              <div className="text-center py-12">
                <Search className="w-12 h-12 text-gray-300 mx-auto mb-3" />
                <p className="text-gray-500 text-sm">No se encontraron resultados</p>
              </div>
            )}
          </>
        )}
      </div>

      <CustomerBottomNav active="search" />
    </div>
  );
}

function ProductSearchCard({ product }: { product: SearchProduct }) {
  const navigate = useNavigate();
  const { addItem } = useCart();

  return (
    <div
      className="bg-white rounded-xl card-shadow overflow-hidden cursor-pointer"
      onClick={() => navigate(`/commerce/${product.commerceId}`)}
    >
      <div
        className="h-28 bg-gray-100 bg-cover bg-center"
        style={{ backgroundImage: `url(${safeImage(product.image, "product")})` }}
      />
      <div className="p-2.5">
        <p className="text-xs text-gray-500 truncate">{product.commerceName}</p>
        <p className="text-sm font-medium text-gray-800 truncate">{product.name}</p>
        <div className="flex items-center justify-between mt-1">
          <span className="text-sm font-bold text-[#2E7D32]">${product.price}</span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              addItem({
                productId: product.id,
                commerceId: product.commerceId,
                name: product.name,
                price: product.price,
                image: product.image ?? "",
                commerceName: product.commerceName ?? "Comercio",
              });
            }}
            className="w-8 h-8 bg-[#2E7D32] text-white rounded-xl flex items-center justify-center hover:bg-[#1B5E20] active:scale-90 transition-transform shadow-sm"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" />
          </button>
        </div>
      </div>
    </div>
  );
}

function CommerceSearchCard({ commerce }: { commerce: SearchCommerce }) {
  const navigate = useNavigate();

  return (
    <div
      className="bg-white rounded-xl card-shadow p-3 flex gap-3 cursor-pointer"
      onClick={() => navigate(`/commerce/${commerce.id}`)}
    >
      <img
        src={safeImage(commerce.logo, "logo")}
        alt=""
        className="w-14 h-14 rounded-xl object-cover"
        onError={(e) => { (e.target as HTMLImageElement).src = safeImage(null, "logo") }}
      />
      <div className="flex-1 min-w-0">
        <h3 className="font-medium text-gray-800 text-sm">{commerce.name}</h3>
        <div className="flex items-center gap-2 mt-1 text-xs text-gray-500">
          <span className="flex items-center gap-0.5">
            <Clock className="w-3 h-3" />
            {commerce.deliveryTime}
          </span>
          <span className="flex items-center gap-0.5">
            <Star className="w-3 h-3 text-[#FFC107]" />
            {commerce.rating}
          </span>
        </div>
        <span
          className={`inline-block mt-1 text-xs font-medium px-2 py-0.5 rounded-full ${
            commerce.isOpen === "open" ? "badge-open" : "badge-closed"
          }`}
        >
          {commerce.isOpen === "open" ? "Abierto" : "Cerrado"}
        </span>
      </div>
    </div>
  );
}
