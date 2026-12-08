import type { FormEvent } from "react";
import { UsersRound } from "lucide-react";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import AdminLayout from "@/components/AdminLayout";
import { Input } from "@/components/ui/input";

export default function AdminCommercialTeam() {
  const utils = trpc.useUtils();
  const team = trpc.commercial.team.useQuery();
  const create = trpc.commercial.createTeamMember.useMutation({
    onSuccess: () => utils.commercial.team.invalidate(),
  });
  const change = trpc.commercial.setTeamMemberActive.useMutation({
    onSuccess: () => utils.commercial.team.invalidate(),
  });
  function register(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    create.mutate({ name: String(f.get("name")), email: String(f.get("email")), password: String(f.get("password")) }, {
      onSuccess: () => form.reset(),
    });
  }
  return <AdminLayout><div className="mx-auto w-full max-w-5xl space-y-4 p-4 sm:p-6">
    <header className="flex items-center gap-3">
      <UsersRound aria-hidden className="size-7 text-green-700" />
      <div><h1 className="text-xl font-bold">Equipo comercial</h1>
        <p className="text-sm text-slate-600">Cada integrante tiene su propio acceso, sin permisos financieros ni administrativos.</p></div>
    </header>
    <Card>
      <CardHeader><CardTitle>Dar acceso a un integrante</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={register} className="grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-sm font-medium">Nombre<Input name="name" required minLength={2} maxLength={150} /></label>
          <label className="grid gap-1 text-sm font-medium">Correo<Input name="email" required type="email" maxLength={320} autoComplete="off" /></label>
          <label className="grid gap-1 text-sm font-medium">Contraseña inicial<Input name="password" required type="password" minLength={10} maxLength={72} autoComplete="new-password" /></label>
          <div className="sm:col-span-3">
            {create.error && <p role="alert" className="mb-2 text-sm text-red-800">{create.error.message}</p>}
            {create.isSuccess && <p role="status" className="mb-2 text-sm text-green-800">La cuenta ya puede ingresar al área comercial.</p>}
            <Button type="submit" className="bg-green-700 hover:bg-green-800" disabled={create.isPending}>
              {create.isPending ? "Creando…" : "Crear cuenta comercial"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
    <Card>
      <CardHeader><CardTitle>Integrantes</CardTitle></CardHeader>
      <CardContent>
        {team.isLoading && <p role="status" className="text-sm text-slate-600">Cargando equipo…</p>}
        {team.error && <p role="alert" className="text-sm text-red-800">No pude cargar el equipo comercial.</p>}
        {change.error && <p role="alert" className="mb-2 text-sm text-red-800">{change.error.message}</p>}
        {team.data?.length === 0 && <p className="text-sm text-slate-600">Todavía no hay cuentas comerciales.</p>}
        <ul className="divide-y">
          {team.data?.map((member) => <li key={member.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 font-medium">{member.name}
                <span className={member.active ? "rounded bg-green-100 px-2 py-1 text-xs text-green-900" : "rounded bg-slate-100 px-2 py-1 text-xs text-slate-700"}>
                  {member.active ? "Activo" : "Desactivado"}
                </span>
              </p>
              <p className="break-all text-sm text-slate-600">{member.email}</p>
            </div>
            <Button variant="outline" size="sm" disabled={change.isPending} onClick={() => change.mutate({ id: member.id, active: !member.active })}>
              {member.active ? "Quitar acceso" : "Reactivar acceso"}
            </Button>
          </li>)}
        </ul>
      </CardContent>
    </Card>
  </div></AdminLayout>;
}
