import { type ReactNode } from "react";
import { NavLink, useNavigate } from "react-router";
import { LayoutDashboard, ShoppingBag, Package, BarChart3, LogOut, User, Store } from "lucide-react";
import { trpcMutate, useMerchantCommerceId, useCommerce } from "@/hooks/useDeliveryData";
import { trpc } from "@/providers/trpc";
import { useCommerceEvents } from "@/hooks/useOrderEvents";
import { commerceOrderStatus } from "@/lib/commerceOrderStatus";

const navItems = [
  { icon: LayoutDashboard, label: "Inicio", path: "/commerce" },
  { icon: ShoppingBag, label: "Pedidos", path: "/commerce/orders" },
  { icon: Package, label: "Productos", path: "/commerce/products" },
  { icon: BarChart3, label: "Resumen", path: "/commerce/stats" },
  { icon: User, label: "Perfil", path: "/commerce/profile" },
];

export function CommerceHeading({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="flex min-h-11 items-center justify-between gap-2">
    <h1 className="min-w-0 text-lg font-extrabold leading-tight text-slate-900 sm:text-xl">{title}</h1>
    {children}
  </div>;
}

export const commercePageClass = "mx-auto w-full max-w-6xl space-y-3 px-3 py-3 sm:px-5 sm:py-5";

export function useMerchantOrders(commerceId: number | null | undefined) {
  return trpc.order.getCommerceOrders.useQuery({ commerceId: commerceId || 0 }, { enabled: Boolean(commerceId), refetchInterval: 5000 });
}

export default function CommerceLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { commerceId } = useMerchantCommerceId();
  const { data: commerce } = useCommerce(commerceId || 0);
  const utils = trpc.useUtils();
  useCommerceEvents(commerceId ?? undefined, utils);
  const { data: orders = [] } = useMerchantOrders(commerceId);
  const pending = orders.filter((order) =>
    ["received", "preparing"].includes(commerceOrderStatus(order.status, order.myCommerceStatus)),
  ).length;
  const storeName = commerce?.name || "Mi comercio";

  async function handleLogout() {
    try { await trpcMutate("login.logout", {}); } catch { /* clear local session regardless */ }
    localStorage.removeItem("merchant_user");
    localStorage.removeItem("qs_session");
    navigate("/login");
  }

  const identity = <div className="flex min-w-0 items-center gap-2">
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-emerald-700 text-white">
      <Store className="size-4" aria-hidden="true" />
    </span>
    <span className="truncate text-sm font-bold text-slate-900">{storeName}</span>
  </div>;

  const logout = <button type="button" onClick={handleLogout} className="flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-slate-600 hover:bg-red-50 hover:text-red-700">
    <LogOut className="size-4" aria-hidden="true" /> Salir
  </button>;

  function navigation(mobile: boolean) {
    return navItems.map(({ icon: Icon, path, label }) => (
      <NavLink
        to={path} end key={path}
        className={({ isActive }) => {
          const color = isActive ? "bg-emerald-50 font-bold text-emerald-800" : "font-medium text-slate-600 hover:bg-slate-100";
          return mobile
            ? `relative flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] ${color}`
            : `flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-sm ${color}`;
        }}
      >
        <Icon className="size-[18px] shrink-0" aria-hidden="true" />
        <span>{label}</span>
        {path === "/commerce/orders" && pending > 0 && (
          <span aria-label={`${pending} pedidos por atender`} className={mobile ? "absolute top-0.5 right-[12%] rounded-full bg-emerald-700 px-1 text-[10px] text-white" : "ml-auto rounded-full bg-emerald-700 px-1.5 text-xs text-white"}>
            {pending > 99 ? "99+" : pending}
          </span>
        )}
      </NavLink>
    ));
  }

  return <div className="min-h-dvh bg-slate-50 text-slate-800 antialiased">
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-52 flex-col gap-4 border-r border-slate-200 bg-white p-3 md:flex">
      {identity}
      <nav aria-label="Navegación del negocio" className="flex-1 space-y-1">{navigation(false)}</nav>
      {logout}
    </aside>
    <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 pt-[env(safe-area-inset-top)] md:hidden">
      {identity}
      {logout}
    </header>
    <main className="min-w-0 pb-[calc(3.75rem+env(safe-area-inset-bottom,0px))] md:ml-52 md:pb-6">{children}</main>
    <nav aria-label="Navegación principal móvil" className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white px-1 pt-1 pb-[max(0.25rem,env(safe-area-inset-bottom,0px))] md:hidden">
      <div className="mx-auto grid max-w-lg grid-cols-5 gap-0.5">{navigation(true)}</div>
    </nav>
  </div>;
}
