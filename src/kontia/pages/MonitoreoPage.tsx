import { useEffect, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { getSupabase } from "../lib/supabase";
import { MonitorCertificadosMultiempresaPanel } from "../components/certificados/MonitorCertificadosMultiempresaPanel";

type ErrorRow = {
  id: string;
  route: string;
  message: string | null;
  status_code: number | null;
  created_at: string;
  context?: Record<string, unknown>;
};
type LatenciaRow = { route: string; muestras: number; p95: number };
type JobRow = {
  job_name: string;
  estado: "ok" | "warn" | "error" | "unknown";
  detalle: string;
  ultima?: { status?: string; started_at?: string; duration_ms?: number } | null;
};
type AlertaRow = {
  id: string;
  kind: string;
  severity: "critical" | "warning" | "info";
  title: string;
  detail: string | null;
  status: string;
  occurrences: number;
  last_seen: string;
};
type Resumen = {
  errores: ErrorRow[];
  latencias: LatenciaRow[];
  jobs: JobRow[];
  alertas: AlertaRow[];
  telemetria?: {
    configured: boolean;
    provider: "sentry" | null;
    rateLimitMode: "in-memory" | "shared";
  };
  generadoEn: string;
};
type Entidad = { id: string; rfc: string; legal_name: string | null };
const INPUT = "rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm";

export function MonitoreoPage() {
  const { activeOrganization } = useAuth();
  const org = activeOrganization?.id ?? "";
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState("");
  const [data, setData] = useState<Resumen | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  useEffect(() => {
    if (!org) return;
    void getSupabase()
      .from("legal_entities")
      .select("id,rfc,legal_name")
      .eq("organization_id", org)
      .order("rfc")
      .then(({ data: d }) => setEntidades((d ?? []) as Entidad[]));
  }, [org]);

  const cargar = async () => {
    if (!org) return;
    setCargando(true);
    setError(null);
    try {
      const { data: session } = await getSupabase().auth.getSession();
      const token = session.session?.access_token;
      if (!token) throw new Error("Sesión expirada.");
      const url =
        "/api/monitoring/summary?organization_id=" +
        encodeURIComponent(org) +
        (entidad ? "&legal_entity_id=" + encodeURIComponent(entidad) : "");
      const r = await fetch(url, { headers: { Authorization: "Bearer " + token } });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? "No se pudo cargar el monitoreo.");
      setData(j as Resumen);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  };
  useEffect(() => {
    void cargar();
  }, [org, entidad]);

  const resolver = async (id: string) => {
    const { data: session } = await getSupabase().auth.getSession();
    const token = session.session?.access_token;
    if (!token) return;
    await fetch("/api/monitoring/alert", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ organization_id: org, alert_id: id }),
    });
    await cargar();
  };

  const errores24h = data?.errores.length ?? 0;
  const alertasAbiertas = data?.alertas.length ?? 0;
  const p95Max = Math.max(0, ...(data?.latencias.map((l) => l.p95) ?? [0]));
  const jobsMal = data?.jobs.filter((j) => j.estado === "error" || j.estado === "warn").length ?? 0;

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Monitoreo interno</h1>
          <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
            Errores, latencia, jobs y alertas. Panel privado; no expone datos de clientes.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs">
            Entidad
            <select
              className={INPUT + " ml-2"}
              value={entidad}
              onChange={(e) => setEntidad(e.target.value)}
            >
              <option value="">Todas</option>
              {entidades.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.legal_name || x.rfc}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className={INPUT} onClick={() => void cargar()} disabled={cargando}>
            {cargando ? "Actualizando…" : "Actualizar"}
          </button>
        </div>
      </header>
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800"
        >
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-on-surface-variant">
        <p>Actualizado: {data ? new Date(data.generadoEn).toLocaleString("es-MX") : "—"}</p>
        {data?.telemetria && (
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={
                data.telemetria.configured
                  ? "rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 font-medium text-emerald-900"
                  : "rounded border border-amber-300 bg-amber-50 px-2 py-0.5 font-medium text-amber-900"
              }
            >
              {data.telemetria.configured
                ? `Alertas externas: ${data.telemetria.provider?.toUpperCase() ?? "ACTIVO"}`
                : "Solo monitoreo interno (SENTRY_DSN no configurado)"}
            </span>
            <span className="rounded border border-outline-variant bg-surface-container-low px-2 py-0.5">
              Límite API:{" "}
              {data.telemetria.rateLimitMode === "shared" ? "compartido" : "en memoria por instancia"}
            </span>
          </div>
        )}
      </div>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <p className="text-xs uppercase text-on-surface-variant">Errores 24 h</p>
          <p className="mt-1 text-2xl font-bold">{errores24h}</p>
        </div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <p className="text-xs uppercase text-on-surface-variant">Alertas abiertas</p>
          <p className="mt-1 text-2xl font-bold">{alertasAbiertas}</p>
        </div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <p className="text-xs uppercase text-on-surface-variant">P95 máx. API</p>
          <p className="mt-1 text-2xl font-bold">{p95Max.toFixed(0)} ms</p>
        </div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <p className="text-xs uppercase text-on-surface-variant">Jobs con problema</p>
          <p className="mt-1 text-2xl font-bold">{jobsMal}</p>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <h2 className="font-semibold">Alertas abiertas</h2>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-outline-variant uppercase tracking-wide text-on-surface-variant">
              <tr>
                <th className="p-2">Severidad</th>
                <th className="p-2">Título</th>
                <th className="p-2">Detalle</th>
                <th className="p-2 text-right">Repeticiones</th>
                <th className="p-2">Última</th>
                <th className="p-2">Acción</th>
              </tr>
            </thead>
            <tbody>
              {(data?.alertas ?? []).map((a) => (
                <tr key={a.id} className="border-b border-outline-variant/60">
                  <td className="p-2">
                    {a.severity === "critical"
                      ? "Crítica"
                      : a.severity === "warning"
                        ? "Advertencia"
                        : "Informativa"}
                  </td>
                  <td className="p-2">{a.title}</td>
                  <td className="p-2 text-on-surface-variant">{a.detail || "—"}</td>
                  <td className="p-2 text-right">{a.occurrences}</td>
                  <td className="p-2">{new Date(a.last_seen).toLocaleString("es-MX")}</td>
                  <td className="p-2">
                    <button
                      type="button"
                      className="rounded border border-outline-variant px-2 py-1"
                      onClick={() => void resolver(a.id)}
                    >
                      Resolver
                    </button>
                  </td>
                </tr>
              ))}
              {alertasAbiertas === 0 && (
                <tr>
                  <td colSpan={6} className="p-2 text-on-surface-variant">
                    Sin alertas abiertas.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <h2 className="font-semibold">Errores recientes</h2>
          <div className="mt-2 max-h-80 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-outline-variant uppercase text-on-surface-variant">
                <tr>
                  <th className="p-2">Fecha</th>
                  <th className="p-2">Ruta</th>
                  <th className="p-2">Mensaje</th>
                  <th className="p-2">HTTP</th>
                </tr>
              </thead>
              <tbody>
                {(data?.errores ?? []).map((e) => (
                  <tr key={e.id} className="border-b border-outline-variant/60">
                    <td className="p-2">{new Date(e.created_at).toLocaleString("es-MX")}</td>
                    <td className="p-2 font-mono">{e.route}</td>
                    <td className="p-2">{e.message || "—"}</td>
                    <td className="p-2">{e.status_code ?? "—"}</td>
                  </tr>
                ))}
                {errores24h === 0 && (
                  <tr>
                    <td colSpan={4} className="p-2 text-on-surface-variant">
                      Sin errores.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
          <h2 className="font-semibold">Latencia p95 por API</h2>
          <div className="mt-2 max-h-80 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-outline-variant uppercase text-on-surface-variant">
                <tr>
                  <th className="p-2">Ruta</th>
                  <th className="p-2 text-right">Muestras</th>
                  <th className="p-2 text-right">P95</th>
                </tr>
              </thead>
              <tbody>
                {(data?.latencias ?? []).map((l) => (
                  <tr key={l.route} className="border-b border-outline-variant/60">
                    <td className="p-2 font-mono">{l.route}</td>
                    <td className="p-2 text-right">{l.muestras}</td>
                    <td className="p-2 text-right">{l.p95.toFixed(0)} ms</td>
                  </tr>
                ))}
                {!data?.latencias.length && (
                  <tr>
                    <td colSpan={3} className="p-2 text-on-surface-variant">
                      Sin muestras.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <h2 className="font-semibold">Jobs</h2>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-outline-variant uppercase text-on-surface-variant">
              <tr>
                <th className="p-2">Job</th>
                <th className="p-2">Estado</th>
                <th className="p-2">Última ejecución</th>
                <th className="p-2 text-right">Duración</th>
                <th className="p-2">Detalle</th>
              </tr>
            </thead>
            <tbody>
              {(data?.jobs ?? []).map((j) => (
                <tr key={j.job_name} className="border-b border-outline-variant/60">
                  <td className="p-2 font-mono">{j.job_name}</td>
                  <td className="p-2">{j.estado}</td>
                  <td className="p-2">
                    {j.ultima?.started_at
                      ? new Date(j.ultima.started_at).toLocaleString("es-MX")
                      : "—"}
                  </td>
                  <td className="p-2 text-right">
                    {j.ultima?.duration_ms ? Math.round(Number(j.ultima.duration_ms)) + " ms" : "—"}
                  </td>
                  <td className="p-2">{j.detalle}</td>
                </tr>
              ))}
              {!data?.jobs.length && (
                <tr>
                  <td colSpan={5} className="p-2 text-on-surface-variant">
                    Sin jobs registrados.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {org && (
        <MonitorCertificadosMultiempresaPanel
          organizationId={org}
          despachoNombre={activeOrganization?.name}
          entidades={entidades.map((e) => ({ id: e.id, rfc: e.rfc, name: e.legal_name || e.rfc }))}
        />
      )}
    </main>
  );
}
