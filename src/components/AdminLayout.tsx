import { useState, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router";
import {
  LayoutDashboard, ShoppingBag, Store, Truck, Package, Settings, LogOut, Menu as HamburgerIcon, X as CloseIcon,
} from "lucide-react";
import { trpcMutate } from "@/hooks/useDeliveryData";

const navItems = [
  { icon: LayoutDashboard, label: "Dashboard", path: "/admin" },
  { icon: Store, label: "Comercios", path: "/admin/commerces" },
  { icon: Truck, label: "Repartidores", path: "/admin/drivers" },
  { icon: ShoppingBag, label: "Pedidos", path: "/admin/orders" },
  { icon: Package, label: "Productos", path: "/admin/products" },
  { icon: Settings, label: "Config", path: "/admin/settings" },
];

export default function AdminLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [drawerOpen, setDrawerOpen] = useState(false);

  const handleLogout = async () => {
    await trpcMutate("login.logout", {}).catch(() => {});
    localStorage.removeItem("qs_session");
    navigate("/login");
  };

  const handleNav = (path: string) => {
    navigate(path);
    setDrawerOpen(false);
  };

  return (
    <div className="min-h-[100dvh] h-screen bg-gray-50 flex overflow-hidden">
      <div className="lg:hidden fixed top-0 inset-x-0 h-14 bg-white/95 backdrop-blur-md border-b border-gray-200 flex items-center justify-between px-4 z-50">
        <button
          onClick={() => setDrawerOpen(true)}
          className="w-10 h-10 flex items-center justify-center rounded-xl bg-gray-100 hover:bg-gray-200 active:scale-95 transition-all"
          aria-label="Abrir menú"
        >
          <HamburgerIcon className="w-5 h-5 text-gray-700" />
        </button>
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 bg-[#2E7D32] rounded-lg flex items-center justify-center">
            <Package className="w-5 h-5 text-white" />
          </div>
          <div>
            <span className="font-extrabold text-base tracking-tight text-gray-900 block leading-none">YA LLEGA</span>
            <span className="text-[10px] text-gray-400 font-medium tracking-wide uppercase">Panel Admin</span>
          </div>
        </div>
        <div className="w-10" />
      </div>

      {drawerOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/50 backdrop-blur-sm z-50"
          onClick={() => setDrawerOpen(false)}
        />
      )}
      <div
        className={`lg:hidden fixed inset-y-0 left-0 w-72 max-w-[80vw] h-full bg-white shadow-2xl flex flex-col z-50 transition-transform duration-200 ${
          drawerOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex items-center justify-between p-4 border-b border-gray-100 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 bg-[#2E7D32] rounded-xl flex items-center justify-center shadow-sm">
              <Package className="w-5 h-5 text-white" />
            </div>
            <div>
              <span className="font-extrabold text-base tracking-tight text-gray-900 block leading-none">YA LLEGA</span>
              <span className="text-[10px] text-gray-400 font-medium tracking-wide uppercase">Panel Admin</span>
            </div>
          </div>
          <button
            onClick={() => setDrawerOpen(false)}
            className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-gray-100 text-gray-400 hover:text-gray-600 transition-colors"
            aria-label="Cerrar menú"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 p-4 space-y-1.5 overflow-y-auto">
          {navItems.map((item) => {
            const isActive = location.pathname === item.path;
            return (
              <button
                key={item.path}
                onClick={() => handleNav(item.path)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
                  isActive
                    ? "bg-[#2E7D32] text-white shadow-sm shadow-[#2E7D32]/20"
                    : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                }`}
              >
                <item.icon className="w-5 h-5 shrink-0" />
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
            <LogOut className="w-5 h-5 shrink-0" />
            Cerrar Sesión
          </button>
        </div>
      </div>

      <aside className="hidden lg:flex w-64 bg-white border-r border-gray-200 flex-col fixed h-full z-30">
        <div className="p-6 border-b border-gray-100">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 bg-[#2E7D32] rounded-xl flex items-center justify-center shadow-sm">
              <Package className="w-5 h-5 text-white" />
            </div>
            <div>
              <span className="font-extrabold text-base tracking-tight text-gray-900 block leading-none">YA LLEGA</span>
              <span className="text-[10px] text-gray-400 font-medium tracking-wide uppercase">Panel Admin</span>
            </div>
          </div>
        </div>
        <nav className="flex-1 p-4 space-y-1.5 overflow-y-auto">
          {navItems.map((item) => {
            const isActive = location.pathname === item.path;
            return (
              <button
                key={item.path}
                onClick={() => navigate(item.path)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
                  isActive
                    ? "bg-[#2E7D32] text-white shadow-sm shadow-[#2E7D32]/20"
                    : "text-gray-600 hover:bg-gray-100 hover:text-gray-900"
                }`}
              >
                <item.icon className="w-5 h-5 shrink-0" />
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
            <LogOut className="w-5 h-5 shrink-0" />
            Cerrar Sesión
          </button>
        </div>
      </aside>

      <main className="flex-1 lg:ml-64 pt-14 pb-16 sm:pb-18 lg:pb-0 flex flex-col overflow-y-auto">
        {children}
      </main>

      <nav className="lg:hidden fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-gray-200 flex items-center justify-around px-1 pt-1 pb-[max(0.35rem,env(safe-area-inset-bottom,6px))] z-30 shadow-lg">
        {navItems.slice(0, 4).map((item) => {
          const isActive = location.pathname === item.path;
          return (
            <button
              key={item.path}
              onClick={() => navigate(item.path)}
              className={`flex-1 min-h-[44px] max-w-[54px] flex flex-col items-center justify-center gap-0.5 px-0.5 py-1 rounded-xl transition-all active:scale-95 ${
                isActive
                  ? "text-[#2E7D32] font-bold"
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
      </nav>
    </div>
  );
}
