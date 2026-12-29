import { ShoppingBag, DollarSign, TrendingUp, BarChart3, Package } from "lucide-react";
import { useCommerceStats, useMerchantCommerceId } from "@/hooks/useDeliveryData";
import CommerceLayout, { CommerceHeading, commercePageClass } from "@/components/CommerceLayout";

const formatMoney = (amount: unknown) => `$${Number(amount || 0).toFixed(2)}`;

export default function CommerceStats() {
  const { commerceId } = useMerchantCommerceId();
  const { data: stats, loading } = useCommerceStats(commerceId || 0);
  const dailySales = (stats?.dailySales || []) as { day: string; sales: number }[];
  const topProducts = (stats?.topProducts || []) as { name: string; sales: number; revenue: string | number }[];
  const maxSales = Math.max(...dailySales.map(({ sales }) => sales), 1);
  const totalTopRevenue = topProducts.reduce((sum, { revenue }) => sum + (Number(revenue) || 0), 0);

  return (
    <CommerceLayout>
      <div className={commercePageClass}>
        <CommerceHeading title="Resumen de ventas" />

        {loading ? (
          <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">Cargando estadísticas…</p>
        ) : !stats ? (
          <p role="alert" className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
            No se pudieron cargar las estadísticas del comercio.
          </p>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <div className="col-span-2 flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl bg-emerald-950 px-3 py-2.5 text-white sm:col-span-1 sm:block">
                <dt className="flex items-center gap-1.5 text-xs font-semibold text-emerald-100">
                  <DollarSign className="size-4 shrink-0" aria-hidden="true" /> Ventas brutas
                </dt>
                <dd className="min-w-0 break-words text-xl font-extrabold tabular-nums sm:mt-1">
                  {formatMoney(stats.totalSales)}
                </dd>
              </div>
              {[
                { title: "Entregados", value: stats.totalOrders || 0, Icon: ShoppingBag },
                { title: "Ticket medio", value: formatMoney(stats.avgTicket), Icon: TrendingUp },
              ].map(({ title, value, Icon }) => (
                <div key={title} className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                  <dt className="flex items-center gap-1.5 text-xs text-slate-600">
                    <Icon className="size-4 shrink-0 text-emerald-700" aria-hidden="true" /> {title}
                  </dt>
                  <dd className="mt-1 break-words text-xl font-extrabold tabular-nums text-slate-900">{value}</dd>
                </div>
              ))}
            </dl>

            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                { title: "Comisión histórica", value: formatMoney(stats.totalCommission) },
                { title: "Neto a recibir", value: formatMoney(stats.netSales) },
                { title: "Pendiente de liquidar", value: formatMoney(stats.pendingSettlement) },
                { title: "Ya liquidado", value: formatMoney(stats.settledSettlement) },
              ].map((item) => (
                <div key={item.title} className="min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2.5">
                  <dt className="text-[11px] font-medium text-slate-600">{item.title}</dt>
                  <dd className="mt-1 break-words text-base font-extrabold tabular-nums text-slate-900">{item.value}</dd>
                </div>
              ))}
            </dl>

            <div className="grid min-w-0 items-start gap-3 lg:grid-cols-2">
              <section aria-labelledby="merchant-sales-days" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
                <header className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-slate-100 px-3 py-2.5">
                  <h2 id="merchant-sales-days" className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                    <BarChart3 className="size-4 text-emerald-700" aria-hidden="true" /> Ventas por día
                  </h2>
                  <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-slate-600">Histórico</span>
                </header>
                {dailySales.length ? (
                  <ul aria-label="Ventas históricas de pedidos entregados por día de la semana" className="space-y-1 px-3 py-2.5">
                    {dailySales.map(({ day, sales }) => (
                      <li key={day} className="grid min-w-0 grid-cols-[minmax(2.5rem,auto)_minmax(0,1fr)_minmax(3.75rem,auto)] items-center gap-2 py-0.5 text-xs">
                        <span className="font-semibold text-slate-700">{day}</span>
                        <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                          <span className="block h-full rounded-full bg-emerald-600" style={{ width: `${Math.max(0, sales / maxSales) * 100}%` }} />
                        </span>
                        <span className="justify-self-end break-all font-semibold tabular-nums text-slate-900">
                          {sales > 0 ? `$${sales}` : "—"}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="p-3 text-sm text-slate-600">Todavía no hay ventas registradas.</p>}
              </section>

              <section aria-labelledby="merchant-best-products" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
                <header className="border-b border-slate-100 px-3 py-2.5">
                  <h2 id="merchant-best-products" className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                    <Package className="size-4 text-emerald-700" aria-hidden="true" /> Productos más vendidos
                  </h2>
                </header>
                {topProducts.length ? (
                  <ol className="divide-y divide-slate-100 px-3">
                    {topProducts.map((product, index) => {
                      const revenue = Number(product.revenue) || 0;
                      const percentage = totalTopRevenue > 0 ? Math.min(100, (revenue / totalTopRevenue) * 100) : 0;
                      return (
                        <li key={product.name} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 py-2">
                          <span aria-hidden="true" className={`grid size-6 place-items-center rounded-md text-xs font-bold ${index === 0 ? "bg-emerald-50 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>{index + 1}</span>
                          <div className="min-w-0">
                            <p className="break-words text-xs font-bold text-slate-900">{product.name}</p>
                            <p className="text-xs text-slate-600">{product.sales} unidades vendidas</p>
                          </div>
                          <span className="max-w-28 break-all text-right text-xs font-bold tabular-nums text-emerald-800">{formatMoney(revenue)}</span>
                          <span aria-hidden="true" className="col-start-2 col-end-4 mt-1.5 h-1 overflow-hidden rounded-full bg-slate-100">
                            <span className="block h-full rounded-full bg-emerald-600" style={{ width: `${Math.max(0, percentage)}%` }} />
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                ) : <p className="p-3 text-sm text-slate-600">Aún no registras ventas entregadas para generar el ranking.</p>}
              </section>
            </div>
          </>
        )}
      </div>
    </CommerceLayout>
  );
}
