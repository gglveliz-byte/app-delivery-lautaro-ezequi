import { useState, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router";
import {
  LayoutDashboard, Package, DollarSign, User, LogOut, Store, Menu, X,
} from "lucide-react";
import { trpcMutate } from "@/hooks/useDeliveryData";

const navItems = [
  { icon: LayoutDashboard, label: "Inicio", path: "/driver" },
  { icon: Package, label: "Pedidos", path: "/driver/order" },
  { icon: DollarSign, label: "Ganancias", path: "/driver/earnings" },
  { icon: User, label: "Perfil", path: "/driver/profile" },
];

export default function DriverLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const handleLogout = async () => {
    await trpcMutate("login.logout", {}).catch(() => {});
    localStorage.removeItem("driver_user");
    localStorage.removeItem("qs_session");
    navigate("/login");
  };

  const isActive = (path: string) => {
    if (path === "/driver") return location.pathname === "/driver" || location.pathname.startsWith("/driver/order");
    if (path === "/earnings") return location.pathname.startsWith("/driver/earnings");
    if (path === "/profile") return location.pathname.startsWith("/driver/profile");
    if (path === "/history") return location.pathname.startsWith("/driver/history");
    return false;
  };

  return (
    <div className="min-h-screen bg-gray-900 flex flex-col overflow-hidden">
      <header
        className="lg:hidden fixed top-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-b border-gray-200/80 px-4 py-3 shadow-sm transition-all"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gray-800 flex items-center justify-center shadow-xs">
              <User className="w-4 h-4 text-gray-300" />
            </div>
            <div>
              <span className="font-semibold text-gray-100 text-sm tracking-tight">CONDUCTOR</span>
              <span className="text-xs text-gray-400 font-medium tracking-widest uppercase">Panel Conductor</span>
            </div>
          </div>
          <button
            onClick={() => setDrawerOpen(true)}
            className="w-10 h-10 rounded-xl bg-gray-800 flex items-center justify-center hover:bg-gray-700 active:scale-95 transition-all"
            aria-label="Abrir menú"
          >
            <Menu className="w-5 h-5 text-gray-300" />
          </button>
        </div>
      </header>

      {drawerOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/50 backdrop-blur-sm z-50 animate-fade-in"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-72 max-w-[80vw] h-full bg-white shadow-2xl flex flex-col animate-slide-in-left" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between p-4 border-b border-gray-100 shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 bg-gray-800 rounded-xl flex items-center justify-center shadow-xs">
                  <User className="w-4 h-4 text-gray-300" />
                </div>
                <div>
                  <span className="font-semibold text-gray-100 text-sm tracking-tight">CONDUCTOR</span>
                  <span className="text-xs text-gray-400 font-medium tracking-widest uppercase">Panel Conductor</span>
                </div>
              </div>
              <button
                onClick={() => setDrawerOpen(false)}
                className="w-8 h-8 rounded-full hover:bg-gray-700 text-gray-400 hover:text-gray-200 transition-colors"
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
                <LogOut className="w-5 h-5 text-red-500" />
                Cerrar Sesión
              </button>
            </div>
          </div>
        </div>
      )}

      <aside className="hidden md:flex w-64 bg-white border-r border-gray-200 flex-col fixed h-full top-0 left-0 z-40">
        <div className="p-5 border-b border-gray-100">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gray-800 flex items-center justify-center shadow-xs">
              <User className="w-4 h-4 text-gray-300" />
            </div>
            <div>
              <span className="font-semibold text-gray-100 text-sm tracking-tight">CONDUCTOR</span>
              <span className="text-xs text-gray-400 font-medium tracking-widest uppercase">Panel Conductor</span>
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
        <div className="p-4 border-t border-gray-100">
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-semibold text-red-600 hover:bg-red-50 rounded-xl transition-colors"
          >
            <LogOut className="w-5 h-5 text-red-500" />
            Cerrar Sesión
          </button>
        </div>
      </aside>

      <main className="flex-1 pt-20 pb-16 sm:pb-18 lg:pb-0 flex flex-col overflow-y-auto">
        {children}
      </main>

      <nav
        aria-label="Navegación principal móvil"
        className="lg:hidden fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-gray-200/90 z-40 shadow-[0_-4px_20px_rgba(0,0,0,0.06)] px-2 pt-1.5 pb-[max(0.35rem,env(safe-area-inset-bottom,6px))] z-30 shadow-lg"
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
                    ? "text-gray-900 font-bold bg-gray-100"
                    : "text-gray-300 hover:text-gray-400 font-medium"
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