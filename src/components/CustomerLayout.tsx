import { useState, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router";
import {
  Search, ShoppingCart, User, X, UtensilsCrossed,
} from "lucide-react";
import { trpcMutate } from "@/hooks/useDeliveryData";

const navItems = [
  { icon: UtensilsCrossed, label: "Inicio", path: "/customer" },
  { icon: Search, label: "Buscar", path: "/search" },
  { icon: ShoppingCart, label: "Carrito", path: "/cart" },
  { icon: User, label: "Perfil", path: "/profile" },
];

export default function CustomerLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const handleLogout = async () => {
    await trpcMutate("login.logout", {}).catch(() => {});
    localStorage.removeItem("qs_session");
    navigate("/login");
  };

  return (
    <div className="min-h-[100dvh] h-screen bg-gray-50 flex flex-col overflow-hidden">
      <div className="lg:hidden fixed top-0 inset-x-0 h-14 bg-white/95 backdrop-blur-md border-b border-gray-200 flex items-center justify-between px-4 z-50">
        <button
          onClick={() => setDrawerOpen(true)}
          className="w-10 h-10 rounded-xl bg-white/15 text-white flex items-center justify-center active:scale-90 transition-all"
          aria-label="Abrir menú"
        >
          <Search className="w-5 h-5 text-gray-700" />
        </button>
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 bg-[#2E7D32] rounded-lg flex items-center justify-center">
            <UtensilsCrossed className="w-5 h-5 text-white" />
          </div>
          <div>
            <span className="font-extrabold text-base tracking-tight text-gray-900 block leading-none">YA LLEGA</span>
            <span className="text-[10px] text-gray-400 font-medium tracking-wide uppercase">Panel Cliente</span>
          </div>
        </div>
        <div className="w-10" />
      </div>

      {drawerOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/50 backdrop-blur-sm z-50 animate-fade-in"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-72 max-w-[80vw] h-full bg-white shadow-2xl flex flex-col animate-slide-in-left" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b border-gray-100 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 bg-[#2E7D32] rounded-xl flex items-center justify-center shadow-sm">
                  <UtensilsCrossed className="w-5 h-5 text-white" />
                </div>
                <div>
                  <span className="font-extrabold text-base tracking-tight text-gray-900 block leading-none">YA LLEGA</span>
                  <span className="text-[10px] text-gray-400 font-medium tracking-wide uppercase">Panel Cliente</span>
                </div>
              </div>
              <button
                onClick={() => setDrawerOpen(false)}
                className="w-8 h-8 rounded-full hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors"
                aria-label="Cerrar menú"
              >
                <X className="w-5 h-5 text-gray-400" />
              </button>
            </div>

            <nav className="flex-1 p-4 space-y-1.5 overflow-y-auto">
              {navItems.map((item) => {
                const isActive = location.pathname === item.path;
                return (
                  <button
                    key={item.path}
                    onClick={() => {
                      navigate(item.path);
                      setDrawerOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
                      isActive
                        ? "bg-gray-800 text-gray-100 shadow-sm shadow-gray-800/20"
                        : "text-gray-300 hover:bg-gray-700 hover:text-gray-900"
                    }`}
                  >
                    <item.icon className="w-4 h-4 shrink-0" />
                    {item.label}
                  </button>
                );
              })}
            </nav>

            <div className="p-4 border-t border-gray-100 shrink-0">
              <button
                onClick={handleLogout}
                className="w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50 rounded-xl transition-colors"
              >
                <X className="w-5 h-5 text-red-500" />
                Cerrar Sesión
              </button>
            </div>
          </div>
        </div>
      )}

      <aside className="hidden md:flex w-64 bg-white border-r border-gray-200 flex-col fixed h-full top-0 left-0 z-40">
        <div className="p-5 border-b border-gray-100">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 bg-[#2E7D32] rounded-xl flex items-center justify-center shadow-sm">
              <UtensilsCrossed className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <h2 className="font-bold text-gray-900 text-sm truncate leading-tight">YA LLEGA</h2>
              <p className="text-[11px] text-gray-400 font-medium truncate">Panel Cliente</p>
            </div>
          </div>
        </div>
        <nav className="flex-1 p-4 space-y-1.5 overflow-y-auto">
          {navItems.map((item) => {
            const isActive = location.pathname === item.path;
            return (
              <button
                key={item.path}
                type="button"
                onClick={() => navigate(item.path)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
                  isActive
                    ? "bg-[#2E7D32] text-white shadow-sm shadow-emerald-600/25"
                    : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                }`}
              >
                <item.icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="p-4 border-t border-gray-100">
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50 rounded-xl transition-colors"
          >
            <X className="w-5 h-5 text-red-500" />
            Cerrar Sesión
          </button>
        </div>
      </aside>

      <main className="flex-1 pt-14 pb-16 sm:pb-18 lg:pb-0 flex flex-col overflow-y-auto">
        {children}
      </main>

      <nav
        aria-label="Navegación principal móvil"
        className="lg:hidden fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-gray-200 z-50 shadow-[0_-4px_20px_rgba(0,0,0,0.06)] px-2 pt-1.5 pb-[max(0.35rem,env(safe-area-inset-bottom,6px))] z-30 shadow-lg"
      >
        <div className="flex items-center justify-around w-full max-w-lg mx-auto">
          {navItems.slice(0, 4).map((item) => {
            const isActive = location.pathname === item.path;
            return (
              <button
                key={item.path}
                onClick={() => navigate(item.path)}
                className={`flex-1 min-h-[44px] max-w-[54px] flex flex-col items-center justify-center gap-0.5 px-0.5 py-1 rounded-lg transition-all active:scale-95 ${
                  isActive
                    ? "text-[#2E7D32] font-bold bg-emerald-50"
                    : "text-gray-400 hover:text-gray-600 font-medium"
                }`}
              >
                <item.icon className="w-4 h-4 sm:w-5 sm:h-5 transition-transform" />
                <span className="text-[7.5px] sm:text-[9px] leading-tight text-center truncate max-w-full font-medium">
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}