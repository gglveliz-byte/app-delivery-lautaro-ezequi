import { useAndroidBackDismiss } from "@/hooks/useAndroidBack";
import { useState, type ReactNode } from "react";
import { useNavigate, useLocation } from "react-router";
import {
  LayoutDashboard, ShoppingBag, Store, Truck, Package, Settings, LogOut, Ellipsis, Percent, UsersRound, ShieldCheck, MessageCircle, ClipboardList,
  CreditCard, AlertTriangle, Wallet,
} from "lucide-react";
import { trpcMutate } from "@/hooks/useDeliveryData";

const navItems = [
  { icon: LayoutDashboard, label: "Dashboard", path: "/admin" },
  { icon: Store, label: "Comercios", path: "/admin/commerces" },
  { icon: Truck, label: "Repartidores", path: "/admin/drivers" },
  { icon: ShoppingBag, label: "Pedidos", path: "/admin/orders" },
  { icon: Percent, label: "Comisiones", path: "/admin/commissions" },
  { icon: UsersRound, label: "Equipo comercial", path: "/admin/equipo-comercial" },
  { icon: Package, label: "Productos", path: "/admin/products" },
  { icon: ShieldCheck, label: "Solicitudes de baja", path: "/admin/solicitudes-baja" },
  { icon: ClipboardList, label: "Reclamos", path: "/admin/reclamos" },
  { icon: CreditCard, label: "Comprobantes", path: "/admin/comprobantes" },
  { icon: AlertTriangle, label: "Incidencias", path: "/admin/incidentes" },
  { icon: Wallet, label: "Liquidaciones", path: "/admin/liquidaciones" },
  { icon: MessageCircle, label: "WhatsApp para códigos", path: "/admin/whatsapp-otp" },
  { icon: Settings, label: "Config", path: "/admin/settings" },
];

const mobilePrimary = navItems.slice(0, 4);
const mobileMore = navItems.slice(4);

export default function AdminLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  useAndroidBackDismiss(moreOpen, () => setMoreOpen(false));
  const onMorePage = mobileMore.some((item) => item.path === location.pathname);

  const handleLogout = async () => {
    await trpcMutate("login.logout", {}).catch(() => {});
    localStorage.removeItem("qs_session");
    navigate("/login");
  };

  return (
    <div className="min-h-[100dvh] h-screen bg-gray-50 flex overflow-hidden">
      {/* Sidebar — desktop */}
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

      {/* Main scroll container — handles mobile bottom nav padding and desktop full height */}
      <main className="flex-1 lg:ml-64 pb-20 sm:pb-24 lg:pb-0 flex flex-col overflow-y-auto">
        {children}
      </main>

      {moreOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex items-end justify-center bg-black/30 p-3 pb-[max(4.8rem,env(safe-area-inset-bottom))]" onClick={() => setMoreOpen(false)}>
          <div
            id="admin-mobile-more"
            className="w-full max-w-md rounded-xl bg-white p-3 shadow-xl"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => { if (event.key === "Escape") setMoreOpen(false); }}
          >
            <div className="flex items-center justify-between px-2 py-1">
              <p className="font-bold text-gray-900">Más del panel</p>
              <button autoFocus type="button" className="min-h-11 px-2 text-sm text-gray-600" onClick={() => setMoreOpen(false)}>Cerrar</button>
            </div>
            {mobileMore.map((item) => (
              <button
                key={item.path}
                type="button"
                aria-current={location.pathname === item.path ? "page" : undefined}
                className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-left text-sm font-semibold text-gray-700 hover:bg-gray-100"
                onClick={() => { setMoreOpen(false); navigate(item.path); }}
              >
                <item.icon className="h-5 w-5 text-[#2E7D32]" />
                {item.label}
              </button>
            ))}
            <button type="button" className="min-h-11 px-2 text-sm font-semibold text-red-600" onClick={handleLogout}>Cerrar sesión</button>
          </div>
        </div>
      )}

      {/* Bottom nav — mobile */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 bg-white/95 backdrop-blur-md border-t border-gray-200 flex items-center justify-around px-1 pt-1 pb-[max(0.35rem,env(safe-area-inset-bottom,6px))] z-30 shadow-lg">
        {mobilePrimary.map((item) => {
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
              <item.icon className={`w-4 h-4 sm:w-5 sm:h-5 transition-transform ${isActive ? "scale-110" : ""}`} />
              <span className="text-[7.5px] sm:text-[9px] leading-tight text-center truncate max-w-full font-medium">
                {item.label}
              </span>
            </button>
          );
        })}
        <button
          type="button"
          aria-expanded={moreOpen}
          aria-controls={moreOpen ? "admin-mobile-more" : undefined}
          className={`flex min-h-[44px] flex-1 max-w-[54px] flex-col items-center justify-center gap-0.5 px-0.5 py-1 ${onMorePage ? "font-bold text-[#2E7D32]" : "text-gray-500"}`}
          onClick={() => setMoreOpen(true)}
        >
          <Ellipsis className="h-5 w-5" />
          <span className="text-[9px]">Más</span>
        </button>
      </nav>
    </div>
  );
}
