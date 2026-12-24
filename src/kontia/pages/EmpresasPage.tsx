// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * Empresas y RFC — el directorio de entidades legales del despacho.
 *
 * POR QUÉ EXISTE
 * ---------------------------------------------------------------------------
 * El alta de una empresa vivía escondida dentro de «Clientes y cartera»: para
 * cargar un RFC nuevo había que adivinar que el botón «+ Alta de cliente» era el
 * camino. Esta pantalla le da un lugar propio en Configuración y lista todas las
 * empresas de la organización activa, incluidas las que ya tienen perfil.
 *
 * No crea ni edita por sí misma: el alta sigue usando `/clientes/nuevo` (RPC
 * `create_onboarding_entity`) y la edición fiscal vive en
 * `/clientes/:id/configuracion` (RPC `save_client_profile`). Así hay una sola
 * fuente de verdad para las reglas de RFC, régimen y permisos.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Building2, Plus, Search } from "lucide-react";
import { useAuth } from "@/kontia/contexts/AuthContext";
import { getSupabase } from "@/kontia/lib/supabase";
import { evaluarCapacidadPlan } from "@/kontia/lib/subscriptionPolicy";
import { loadSatSetup } from "@/kontia/services/satOnboarding";
import { Button } from "@/kontia/components/ui/button";
import { Page, PageHeader } from "@/kontia/components/ui/page";
import { Panel, PanelBody } from "@/kontia/components/ui/panel";
import { CsfImporterPanel } from "@/kontia/components/csf/CsfImporterPanel";

type Empresa = {
  id: string;
  rfc: string;
  legal_name: string;
  tax_regime: string;
  fiscal_year: number;
  created_at: string;
};

const REGIMENES: Record<string, string> = {
  "601": "General de Ley Personas Morales",
  "603": "Personas Morales con Fines no Lucrativos",
  "605": "Sueldos y Salarios",
  "606": "Arrendamiento",
  "608": "Demás ingresos",
  "612": "Personas Físicas con Actividades Empresariales",
  "620": "Sociedades Cooperativas",
  "621": "Incorporación Fiscal",
  "626": "RESICO",
};

const INPUT =
  "h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary";

function regimen(code: string): string {
  const limpio = String(code ?? "").split(" - ")[0];
  return REGIMENES[limpio] ? limpio + " · " + REGIMENES[limpio] : code || "—";
}

function fecha(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("es-MX", { day: "2-digit", month: "short", year: "numeric" });
}

export default function EmpresasPage() {
  const { activeOrganization, activeLegalEntity, activeRole } = useAuth();
  const navigate = useNavigate();
  const org = activeOrganization?.id ?? null;
  const puedeCrear = ["owner", "admin"].includes(activeRole ?? "");
  const [busqueda, setBusqueda] = useState("");

  const empresas = useQuery({
    queryKey: ["empresas", org],
    enabled: Boolean(org),
    queryFn: async () => {
      const { data, error } = await getSupabase()
        .from("legal_entities")
        .select("id,rfc,legal_name,tax_regime,fiscal_year,created_at")
        .eq("organization_id", org!)
        .order("legal_name");
      if (error) throw new Error(error.message);
      return (data ?? []) as Empresa[];
    },
  });

  const satSetup = useQuery({
    queryKey: ["sat-onboarding", org],
    enabled: Boolean(org),
    queryFn: ({ signal }) => loadSatSetup(org!, signal),
    retry: false,
    staleTime: 60000,
  });

  const capacidadPlan = useMemo(() => {
    const win = satSetup.data?.window;
    if (!win?.configured && !win?.subscription_status) return null;
    return evaluarCapacidadPlan({
      planCode: win?.plan_code,
      rfcLimitOverride: win?.rfc_limit,
      userLimitOverride: win?.user_limit,
      bankLimitOverride: win?.bank_limit,
      subscriptionStatus: win?.subscription_status,
      enabled: win?.configured,
      rfcsUsados: empresas.data?.length ?? 0,
    });
  }, [satSetup.data, empresas.data]);

  const filtradas = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    if (!q) return empresas.data ?? [];
    return (empresas.data ?? []).filter((e) =>
      (e.legal_name + " " + e.rfc).toLowerCase().includes(q),
    );
  }, [empresas.data, busqueda]);

  if (!org) {
    return (
      <Page>
        <PageHeader title="Empresas y RFC" description="Selecciona una organización." />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        eyebrow="Configuración del despacho"
        title="Empresas y RFC"
        description="Cada RFC es una empresa dentro de tu despacho. Aquí se dan de alta y se abre su configuración fiscal, banco y PAC."
        meta={
          <span>
            {empresas.data?.length ?? 0} empresa{empresas.data?.length === 1 ? "" : "s"} registrada
            {empresas.data?.length === 1 ? "" : "s"}
            {capacidadPlan
              ? ` · Cupo ${capacidadPlan.rfcs.usados}/${capacidadPlan.rfcs.limite} RFC (${capacidadPlan.planName})`
              : ""}
          </span>
        }
        actions={
          puedeCrear ? (
            <Button
              variant="primary"
              size="sm"
              disabled={Boolean(capacidadPlan && !capacidadPlan.puedeCrearRfc)}
              onClick={() => navigate("/clientes/nuevo")}
            >
              <Plus size={14} /> Dar de alta empresa
            </Button>
          ) : (
            <span className="font-label-xs text-on-surface-variant">
              Solo owner o admin pueden dar de alta empresas.
            </span>
          )
        }
      />

      {capacidadPlan?.motivoBloqueoRfc && (
        <div
          role="status"
          className="mb-space-sm flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 font-body-sm text-amber-900"
        >
          <span>{capacidadPlan.motivoBloqueoRfc}</span>
          <Link to="/configuracion/plan" className="font-semibold underline whitespace-nowrap">
            Ver planes y RFC adicionales
          </Link>
        </div>
      )}

      <CsfImporterPanel
        organizationId={org}
        legalEntityId={activeLegalEntity?.id ?? null}
        destinoInicial="empresa"
        titulo="Importar y sincronizar Constancias de Situación Fiscal (CSF)"
        onSynced={() => void empresas.refetch()}
      />

      <Panel>
        <PanelBody className="space-y-space-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="relative block w-full max-w-sm">
              <Search
                size={16}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant"
              />
              <input
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                className={INPUT + " pl-9"}
                placeholder="Buscar por RFC o razón social"
                aria-label="Buscar empresa por RFC o razón social"
              />
            </label>
            <p className="font-label-xs text-on-surface-variant">
              El RFC se valida con el formato del SAT antes de crear la empresa.
            </p>
          </div>

          {empresas.isLoading && (
            <p className="py-6 text-center font-body-sm text-on-surface-variant">
              Cargando empresas…
            </p>
          )}
          {empresas.error && (
            <p role="alert" className="rounded-lg bg-rose-50 p-3 font-body-sm text-rose-800">
              No se pudieron cargar las empresas: {empresas.error.message}
            </p>
          )}

          {!empresas.isLoading && !empresas.error && filtradas.length === 0 && (
            <div className="rounded-xl border border-dashed border-outline-variant p-8 text-center">
              <span className="mx-auto grid size-11 place-items-center rounded-full bg-primary/10 text-primary">
                <Building2 size={22} />
              </span>
              <p className="mt-3 font-label-md font-semibold">
                {busqueda ? "Ninguna empresa coincide" : "Todavía no hay empresas"}
              </p>
              <p className="mt-1 font-body-sm text-on-surface-variant">
                {busqueda
                  ? "Prueba con otro RFC o razón social."
                  : "Da de alta el primer RFC para empezar a operar contabilidad, nómina y obligaciones."}
              </p>
              {puedeCrear && !busqueda && (!capacidadPlan || capacidadPlan.puedeCrearRfc) && (
                <Link
                  to="/clientes/nuevo"
                  className="mt-4 inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 font-label-sm font-semibold text-white"
                >
                  <Plus size={14} /> Dar de alta empresa
                </Link>
              )}
            </div>
          )}

          {filtradas.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left">
                <thead>
                  <tr className="border-b border-outline-variant font-label-xs uppercase tracking-wider text-on-surface-variant">
                    <th className="px-2 py-2">RFC</th>
                    <th className="px-2 py-2">Razón social</th>
                    <th className="px-2 py-2">Régimen fiscal</th>
                    <th className="px-2 py-2">Alta</th>
                    <th className="px-2 py-2 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {filtradas.map((e) => (
                    <tr key={e.id} className="border-b border-outline-variant/60 last:border-0">
                      <td className="px-2 py-3 font-mono-data text-[13px] text-on-surface">
                        {e.rfc}
                      </td>
                      <td className="px-2 py-3">
                        <p className="font-label-sm font-semibold text-on-surface">
                          {e.legal_name}
                        </p>
                        <p className="font-label-xs text-on-surface-variant">
                          Ejercicio {e.fiscal_year}
                        </p>
                      </td>
                      <td className="px-2 py-3 font-body-sm text-on-surface-variant">
                        {regimen(e.tax_regime)}
                      </td>
                      <td className="px-2 py-3 font-body-sm text-on-surface-variant">
                        {fecha(e.created_at)}
                      </td>
                      <td className="px-2 py-3">
                        <div className="flex flex-wrap justify-end gap-2">
                          <Link
                            to={"/clientes/" + e.id + "/configuracion?tab=deducibilidad"}
                            className="whitespace-nowrap rounded-lg border border-outline-variant px-3 py-1.5 font-label-xs font-semibold text-primary hover:bg-surface-container-low"
                          >
                            Reglas fiscales
                          </Link>
                          <Link
                            to={"/clientes/" + e.id + "/configuracion"}
                            className="whitespace-nowrap rounded-lg border border-outline-variant px-3 py-1.5 font-label-xs font-semibold text-on-surface hover:bg-surface-container-low"
                          >
                            Configurar
                          </Link>
                          <Link
                            to={"/personal?entity=" + e.id}
                            className="whitespace-nowrap rounded-lg border border-outline-variant px-3 py-1.5 font-label-xs text-on-surface-variant hover:bg-surface-container-low"
                          >
                            Personal
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </PanelBody>
      </Panel>

      <p className="font-label-xs text-on-surface-variant">
        ¿Solo quieres registrar un cliente de cartera? Eso se hace dentro de una empresa existente,
        en{" "}
        <Link to="/ventas/clientes" className="text-primary underline">
          Clientes y cartera
        </Link>
        .
      </p>
    </Page>
  );
}
