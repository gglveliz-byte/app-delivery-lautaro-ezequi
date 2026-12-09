import { useAndroidBackDismiss } from "@/hooks/useAndroidBack";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router";
import { BriefcaseBusiness, ChevronDown, LogOut, MapPin, Plus, Search } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

import type { Coordinates } from "./CommercialLocationPicker";

const CommercialLocationPicker = lazy(() => import("./CommercialLocationPicker"));

const statusLabels = { active: "Activo", inactive: "Inactivo", pending: "Pendiente", suspended: "Suspendido" };
const date = new Intl.DateTimeFormat("es", { dateStyle: "medium" });

function parseCoordinate(value: string) {
  const normalized = value.trim().replace(",", ".");
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized) ? Number(normalized) : NaN;
}


function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid gap-1.5 text-sm font-medium">{label}{children}</label>;
}
function Failure({ message }: { message?: string }) {
  return message ? <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{message}</p> : null;
}
function Pagination({ page, next, busy, onPage }: { page: number; next: boolean; busy: boolean; onPage: (p: number) => void }) {
  if (page === 1 && !next) return null;
  return <div className="flex items-center justify-end gap-2 pt-3">
    <Button type="button" variant="outline" size="sm" disabled={busy || page === 1} onClick={() => onPage(page - 1)}>Anterior</Button>
    <span className="text-xs text-slate-500">Página {page}</span>
    <Button type="button" variant="outline" size="sm" disabled={busy || !next} onClick={() => onPage(page + 1)}>Siguiente</Button>
  </div>;
}

function useRecheckOnExpired(error: { data?: { code?: string } | null } | null) {
  const utils = trpc.useUtils();
  const isExpired = error?.data?.code === "UNAUTHORIZED";
  useEffect(() => {
    if (isExpired) void utils.commercial.session.invalidate();
  }, [isExpired, utils]);
}

function SignIn() {
  const utils = trpc.useUtils();
  const signIn = trpc.commercial.signIn.useMutation({
    onSuccess: ({ user }) => {
      localStorage.removeItem("qs_session");
      localStorage.removeItem("merchant_user");
      localStorage.removeItem("driver_user");
      utils.commercial.session.setData(undefined, { user });
    },
  });
  function handle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = new FormData(e.currentTarget);
    signIn.mutate({ email: String(input.get("email")), password: String(input.get("password")) });
  }
  return <main className="min-h-screen bg-[#f2f7f3] px-4 py-16 sm:py-24">
    <Card className="mx-auto max-w-md">
      <CardHeader>
        <BriefcaseBusiness aria-hidden className="mb-2 size-8 text-green-700" />
        <p className="text-xs font-semibold tracking-widest text-green-800">YA LLEGA</p>
        <CardTitle className="text-2xl">Área comercial</CardTitle>
        <p className="text-sm text-slate-600">Accede con tu cuenta personal del equipo.</p>
      </CardHeader>
      <CardContent>
        <form className="space-y-4" onSubmit={handle}>
          <Field label="Correo electrónico"><Input name="email" type="email" required maxLength={320} autoComplete="username" /></Field>
          <Field label="Contraseña"><Input name="password" type="password" required maxLength={72} autoComplete="current-password" /></Field>
          <Failure message={signIn.error?.message} />
          <Button className="w-full bg-green-700 hover:bg-green-800" type="submit" disabled={signIn.isPending}>
            {signIn.isPending ? "Ingresando…" : "Iniciar sesión"}
          </Button>
        </form>
        <Link to="/login" className="mt-4 inline-block text-sm text-green-800 underline">Otros accesos a Ya Llega</Link>
      </CardContent>
    </Card>
  </main>;
}

function CreateShop({ onCreated, onClose }: { onCreated: (id: number) => void; onClose: () => void }) {
  const rubros = trpc.commercial.categories.useQuery();
  const [mapOpen, setMapOpen] = useState(false);
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [coordinateError, setCoordinateError] = useState("");
  const position = useMemo(() => {
    const lat = parseCoordinate(latitude);
    const lng = parseCoordinate(longitude);
    return latitude.trim() && longitude.trim() && Number.isFinite(lat) && Number.isFinite(lng) &&
      lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 ? { lat, lng } : null;
  }, [latitude, longitude]);
  const selectPosition = useCallback(({ lat, lng }: Coordinates) => {
    setLatitude(lat.toFixed(6));
    setLongitude(lng.toFixed(6));
    setCoordinateError("");
  }, []);
  const create = trpc.commercial.createShop.useMutation({ onSuccess: ({ id }) => onCreated(id) });
  useRecheckOnExpired(create.error || rubros.error);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if ((latitude || longitude) && !position) {
      setCoordinateError("Ingresa latitud y longitud válidas, elige un punto en el mapa o borra la ubicación.");
      return;
    }
    setCoordinateError("");
    const f = new FormData(e.currentTarget);
    const field = (key: string) => String(f.get(key) ?? "").trim();
    create.mutate({
      name: field("name"), ownerName: field("owner"), email: field("email"), password: String(f.get("password") ?? ""),
      address: field("address"), phone: field("phone"), whatsapp: field("whatsapp") || undefined,
      categoryId: Number(field("category")), description: field("description") || undefined,
      lat: position?.lat, lng: position?.lng,
    });
  }
  return <Card className="gap-4">
    <CardHeader className="px-4 pt-5 sm:px-6">
      <CardTitle>Registrar un comercio</CardTitle>
      <p className="text-sm text-slate-600">Se crea el acceso. Administración activa el comercio.</p>
    </CardHeader>
    <CardContent className="px-4 sm:px-6">
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Field label="Nombre del negocio"><Input className="min-h-11" name="name" required minLength={2} maxLength={200} /></Field>
        <Field label="Nombre del propietario o responsable"><Input className="min-h-11" name="owner" required minLength={2} maxLength={255} /></Field>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 sm:col-span-2 sm:gap-3">
          <Field label="Teléfono"><Input className="min-h-11" type="tel" name="phone" required minLength={6} maxLength={20} /></Field>
          <Field label="Rubro">
            <select name="category" required defaultValue="" className="h-11 min-w-0 rounded-md border bg-white px-2" disabled={!rubros.data?.length}>
              <option value="" disabled>{rubros.isLoading ? "Cargando…" : "Selecciona"}</option>
              {rubros.data?.map((r) => <option value={r.id} key={r.id}>{r.name}</option>)}
            </select>
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Dirección"><Input className="min-h-11" name="address" required minLength={3} maxLength={500} /></Field>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" className="min-h-10" aria-expanded={mapOpen} aria-controls="commercial-location-map" onClick={() => setMapOpen(!mapOpen)}>
              <MapPin aria-hidden className="size-4" />
              {mapOpen ? "Ocultar mapa" : position ? "Cambiar ubicación" : "Ubicar en el mapa"}
            </Button>
            {position && <span role="status" className="text-xs text-green-800">Ubicación seleccionada</span>}
            {(latitude || longitude) && <Button type="button" variant="ghost" size="sm" className="min-h-10" onClick={() => {
              setLatitude(""); setLongitude(""); setCoordinateError("");
            }}>Borrar ubicación</Button>}
          </div>
          <div id="commercial-location-map" className={mapOpen ? "mt-2" : ""}>
            {mapOpen && <Suspense fallback={<p role="status" className="text-sm text-slate-600">Abriendo mapa…</p>}>
              <CommercialLocationPicker position={position} onSelect={selectPosition} />
            </Suspense>}
          </div>
        </div>
        <Field label="Correo electrónico de acceso"><Input className="min-h-11" type="email" name="email" required maxLength={200} autoComplete="off" /></Field>
        <Field label="Contraseña inicial (mín. 10 caracteres)"><Input className="min-h-11" type="password" name="password" required minLength={10} maxLength={72} autoComplete="new-password" /></Field>

        <details className="group rounded-lg border sm:col-span-2">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
            Datos opcionales <ChevronDown aria-hidden className="size-4 group-open:rotate-180" />
          </summary>
          <div className="grid gap-3 border-t p-3">
            <Field label="WhatsApp (opcional)"><Input type="tel" name="whatsapp" maxLength={20} /></Field>
            <Field label="Descripción (opcional)">
              <textarea name="description" rows={2} maxLength={1500} className="rounded-md border p-2" />
            </Field>
            <details className="rounded-md bg-slate-50 px-2">
              <summary className="flex min-h-10 cursor-pointer items-center text-sm font-medium">Coordenadas manuales</summary>
              <div className="grid gap-2 pb-2 sm:grid-cols-2">
                <Field label="Latitud (opcional)"><Input type="text" inputMode="decimal" name="lat" value={latitude} onChange={(e) => setLatitude(e.target.value)} /></Field>
                <Field label="Longitud (opcional)"><Input type="text" inputMode="decimal" name="lng" value={longitude} onChange={(e) => setLongitude(e.target.value)} /></Field>
              </div>
            </details>
          </div>
        </details>

        <div className="sm:col-span-2">
          <Failure message={coordinateError || create.error?.message || (rubros.isError ? "No pude cargar los rubros." : undefined)} />
          {!rubros.isLoading && !rubros.isError && !rubros.data?.length && <Failure message="Administración debe crear un rubro antes del alta." />}
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Cancelar</Button>
            <Button type="submit" className="min-h-11 flex-1 bg-green-700 hover:bg-green-800 sm:flex-none" disabled={create.isPending || !rubros.data?.length}>
              {create.isPending ? "Registrando…" : "Crear comercio y acceso"}
            </Button>
          </div>
        </div>
      </form>
    </CardContent>
  </Card>;
}

function ShopDetail({ id, onBack }: { id: number; onBack: () => void }) {
  const [page, setPage] = useState(1);
  const detail = trpc.commercial.shop.useQuery({ id, page });
  useRecheckOnExpired(detail.error);
  const shop = detail.data?.shop;
  const products = detail.data?.products ?? [];
  return <Card>
    <CardHeader>
      <Button variant="outline" size="sm" className="mb-2 w-fit" onClick={onBack}>Volver a comercios</Button>
      <CardTitle>{shop?.name || "Ficha del comercio"}</CardTitle>
    </CardHeader>
    <CardContent className="space-y-4">
      <Failure message={detail.error?.message} />
      {detail.isLoading && <p role="status" className="text-sm text-slate-600">Cargando ficha…</p>}
      {shop && <>
        <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-2">
          {([
            ["Responsable", shop.ownerName], ["Rubro", shop.categoryName],
            ["Estado", statusLabels[shop.status]], ["Atención", shop.isOpen === "open" ? "Abierto" : "Cerrado"],
            ["Teléfono", shop.phone], ["WhatsApp", shop.whatsapp],
            ["Correo", shop.email], ["Dirección", shop.address],
            ["Ubicación", shop.lat && shop.lng ? `${shop.lat}, ${shop.lng}` : null],
            ["Fecha de alta", date.format(new Date(shop.createdAt))],
          ]).map(([label, value]) => <div key={label}><dt className="font-semibold">{label}</dt><dd className="break-words text-slate-600">{value || "Sin registrar"}</dd></div>)}
        </dl>
        {shop.description && <p className="whitespace-pre-wrap text-sm text-slate-600">{shop.description}</p>}
        <h2 className="border-t pt-3 font-semibold">Catálogo</h2>
        {products.length ? <ul className="divide-y rounded-lg border">
          {products.map((p) => <li key={p.id} className="flex items-center justify-between gap-2 p-3">
            <div><p className="text-sm font-semibold">{p.name}</p><p className="text-xs text-slate-600">{p.category || "Sin categoría"}</p></div>
            <span className={p.isAvailable === "yes" ? "rounded bg-green-100 px-2 py-1 text-xs text-green-900" : "rounded bg-slate-100 px-2 py-1 text-xs text-slate-700"}>
              {p.isAvailable === "yes" ? "Activo" : "Inactivo"}
            </span>
          </li>)}
        </ul> : <p className="text-sm text-slate-600">No hay productos cargados.</p>}
        <Pagination page={page} next={!!detail.data?.hasMore} busy={detail.isFetching} onPage={setPage} />
      </>}
    </CardContent>
  </Card>;
}

function Workspace({ name }: { name: string }) {
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [opened, setOpened] = useState<number>();
  const [created, setCreated] = useState(false);
  useAndroidBackDismiss(creating || opened !== undefined, () => {
    if (creating) setCreating(false);
    else { setOpened(undefined); setCreated(false); }
  });
  const utils = trpc.useUtils();
  const shops = trpc.commercial.shops.useQuery({ search, page }, { enabled: !creating && !opened });
  useRecheckOnExpired(shops.error);
  const logout = trpc.commercial.signOut.useMutation({
    onSuccess: () => {
      utils.commercial.session.setData(undefined, { user: null });
      void utils.commercial.invalidate();
    },
  });
  return <main className="min-h-screen bg-[#f2f7f3]">
    <header className="border-b bg-white px-4 py-3">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-2">
        <div><p className="text-xs font-semibold tracking-widest text-green-800">YA LLEGA</p><h1 className="text-xl font-bold">Área comercial</h1></div>
        <Button variant="outline" size="sm" disabled={logout.isPending} onClick={() => logout.mutate()}>
          <LogOut aria-hidden className="size-4" /> Salir
        </Button>
      </div>
    </header>
    <div className="mx-auto max-w-5xl space-y-4 px-4 py-6">
      <Failure message={logout.error?.message} />
      {created && <p role="status" className="rounded-lg bg-green-100 p-3 text-sm text-green-900">Comercio registrado. Puede ingresar con el correo y la contraseña inicial. La activación queda pendiente de administración.</p>}
      {creating ? <CreateShop onClose={() => setCreating(false)} onCreated={(id) => {
        void utils.commercial.shops.invalidate(); setCreating(false); setOpened(id); setCreated(true);
      }} /> : opened ? <ShopDetail id={opened} onBack={() => { setOpened(undefined); setCreated(false); }} /> : <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><CardTitle>Comercios</CardTitle><p className="mt-1 text-sm text-slate-600">Hola, {name}. Consulta el estado y catálogo de cada comercio.</p></div>
            <Button className="bg-green-700 hover:bg-green-800" onClick={() => { setCreating(true); setCreated(false); }}><Plus aria-hidden className="size-4" /> Nuevo comercio</Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="relative block">
            <Search aria-hidden className="absolute left-3 top-2.5 size-4 text-slate-500" />
            <Input aria-label="Buscar comercio o responsable" className="pl-9" value={search} maxLength={100} placeholder="Buscar comercio o responsable" onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </label>
          <Failure message={shops.error?.message} />
          {shops.isLoading ? <p role="status" className="text-sm text-slate-600">Cargando comercios…</p> :
            shops.data?.items.length ? <ul className="divide-y rounded-lg border">
              {shops.data.items.map((s) => <li key={s.id}>
                <button className="flex min-h-14 w-full items-center justify-between gap-3 p-3 text-left hover:bg-slate-50" onClick={() => setOpened(s.id)}>
                  <span><strong className="block text-sm">{s.name}</strong><span className="text-xs text-slate-600">{[s.categoryName, s.address].filter(Boolean).join(" · ")}</span></span>
                  <span className="rounded-md bg-slate-100 px-2 py-1 text-xs">{statusLabels[s.status]}</span>
                </button>
              </li>)}
            </ul> : !shops.isError && <p className="text-sm text-slate-600">No encontré comercios con esta búsqueda.</p>}
          <Pagination page={page} next={!!shops.data?.hasMore} busy={shops.isFetching} onPage={setPage} />
        </CardContent>
      </Card>}
    </div>
  </main>;
}

export default function CommercialPanel() {
  const session = trpc.commercial.session.useQuery(undefined, { refetchInterval: 30_000, staleTime: 0 });
  if (session.isPending) return <main className="p-6" role="status">Comprobando acceso…</main>;
  if (session.isError) return <main className="space-y-2 p-6">
    <Failure message="No pude comprobar el acceso al área comercial." />
    <Button variant="outline" onClick={() => void session.refetch()}>Reintentar</Button>
  </main>;
  return session.data?.user ? <Workspace name={session.data.user.name} /> : <SignIn />;
}
