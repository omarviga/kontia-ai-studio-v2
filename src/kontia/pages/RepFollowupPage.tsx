import { useState } from "react";
import { CobranzaTabs } from "../components/cobranza/CobranzaTabs";
import { ConfirmacionMasivaCobrosPpdPanel } from "../components/cobranza/ConfirmacionMasivaCobrosPpdPanel";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "../contexts/AuthContext";
import { getSupabase } from "../lib/supabase";
import { cargarEmpresasYActiva } from "@/kontia/hooks/useActiveEntity";
import { useRepRealtimeSync } from "@/kontia/hooks/useRepRealtimeSync";
import {
  REP_QUEUE_LABELS,
  formatRepCents,
  repQueueReason,
  validateRepQueue,
  type RepQueue,
} from "../services/repFollowup";
import { EstadoBadge, etiquetaEstado } from "../components/ui/estado-badge";
const input = "border border-outline-variant rounded-lg p-2 bg-surface-container-lowest";
export default function RepFollowupPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const entities = useQuery({
    queryKey: ["rep-followup-entities", activeOrganization?.id],
    enabled: !!activeOrganization,
    queryFn: async () => {
      const { entities: all, activa } = await cargarEmpresasYActiva(activeOrganization!.id);
      return { lista: all, activa };
    },
  });
  const lista = entities.data?.lista ?? [];
  const activa = entities.data?.activa ?? null;
  const entity =
    activeLegalEntityId && lista.some((e) => e.id === activeLegalEntityId)
      ? activeLegalEntityId
      : (lista.find((e) => e.id === activa)?.id ?? "");
  const entidadActual = lista.find((e) => e.id === entity);
  return (
    <main className={embedded ? "space-y-4" : "mx-auto max-w-7xl space-y-4 p-6"}>
      {!embedded && (
        <>
          <CobranzaTabs />
          <h1 className="text-2xl font-bold">Complementos REP 2.0</h1>
          <p>
            Bandeja de complementos de pago (REP 2.0). Importar evidencia fiscal no vuelve a
            descontar saldos: separa el pago confirmado, la referencia provisional y el XML validado
            con SelloSAT.
          </p>
          <div className="flex flex-wrap gap-4">
            <Link to="/cobranza/ppd" className="underline">
              Registrar cobro PPD
            </Link>
            <Link to="/cobranza/ppd?tab=monitor" className="underline">
              Facturas sin REP
            </Link>
          </div>
        </>
      )}
      {embedded && (
        <p className="font-body-sm text-on-surface-variant">
          Importar evidencia fiscal no vuelve a descontar saldos: separa el pago confirmado, la
          referencia provisional y el XML validado con SelloSAT.
        </p>
      )}
      {entities.error && <p role="alert">{entities.error.message}</p>}
      {entities.isLoading && <p>Cargando entidades…</p>}
      {!entities.isLoading && lista.length === 0 && (
        <p>No hay empresas disponibles. Configúrala en el selector superior o en Empresas y RFC.</p>
      )}
      {entity && activeOrganization && (
        <RepFollowupWorkspace
          key={`${activeOrganization.id}:${entity}`}
          org={activeOrganization.id}
          entity={entity}
          empresaNombre={entidadActual?.legal_name ?? undefined}
          empresaRfc={entidadActual?.rfc}
        />
      )}
    </main>
  );
}
export function RepFollowupWorkspace({
  org,
  entity,
  empresaNombre,
  empresaRfc,
}: {
  org: string;
  entity: string;
  empresaNombre?: string | undefined;
  empresaRfc?: string | undefined;
}) {
  const [state, setState] = useState("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const query = useQuery({
    queryKey: ["rep-followup", org, entity, state, from, to, search, offset],
    staleTime: 0,
    enabled: !from || !to || from <= to,
    queryFn: async () => {
      const { data, error } = await getSupabase().rpc("rep_followup", {
        p_entity: entity,
        p_from: from || null,
        p_to: to || null,
        p_state: state,
        p_search: search,
        p_offset: offset,
        p_limit: 40,
      });
      if (error) throw new Error(error.message);
      return validateRepQueue(data as RepQueue, entity);
    },
  });
  const standaloneRepQuery = useQuery({
    queryKey: ["rep-standalone-count", org, entity],
    staleTime: 30_000,
    queryFn: async () => {
      const { count, error } = await getSupabase()
        .from("payment_complements")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", org)
        .eq("legal_entity_id", entity)
        .is("payment_collection_id", null)
        .neq("is_current", false)
        .not("status", "in", "(superseded,rejected)");
      if (error) return 0;
      return count ?? 0;
    },
  });
  useRepRealtimeSync({
    organizationId: org,
    legalEntityId: entity,
    onUpdate: () => {
      void query.refetch();
      void standaloneRepQuery.refetch();
    },
  });
  const data = query.data;
  const standaloneCount = standaloneRepQuery.data ?? 0;
  return (
    <section className="space-y-4">
      {standaloneCount > 0 && (
        <div
          role="note"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
        >
          Hay <strong className="tabular-nums">{standaloneCount}</strong> complemento(s) REP 2.0
          importado(s) sin cobro asociado en <code>payment_collections</code>. Por eso esta cola de
          seguimiento muestra menos registros que el Monitor; consúltalos en la pestaña{' '}
          <a href="/rep?tab=monitor" className="font-semibold underline">
            Facturas sin REP (Monitor)
          </a>
          .
        </div>
      )}
      <form
        className="flex flex-wrap gap-3 items-end"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setState(String(f.get("state")));
          setFrom(String(f.get("from")));
          setTo(String(f.get("to")));
          setSearch(String(f.get("search")).trim());
          setOffset(0);
        }}
      >
        <label>
          Estado
          <select name="state" className={input} defaultValue="all">
            <option value="attention">Pendientes y discrepancias</option>
            <option value="all">Todos</option>
            {Object.entries(REP_QUEUE_LABELS).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Desde
          <input className={input} name="from" type="date" />
        </label>
        <label>
          Hasta
          <input className={input} name="to" type="date" />
        </label>
        <label>
          Cliente, RFC, folio o referencia
          <input name="search" maxLength={100} className={input} />
        </label>
        <button className={input}>Aplicar filtros</button>
        <button
          type="button"
          className={input}
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          Actualizar
        </button>
      </form>
      {from && to && from > to && <p role="alert">El rango de fechas está invertido.</p>}
      {query.isFetching && <p role="status">Consultando seguimiento…</p>}
      {query.error && (
        <p role="alert">
          No se pudo comprobar el seguimiento: {query.error.message}. Contacta a soporte con el
          código K-0095. No equivale a ausencia de pendientes.
        </p>
      )}
      {data && !query.error && (
        <>
          <div className="grid md:grid-cols-4 gap-3">
            {Object.entries(data.summary).map(([key, count]) => (
              <div className="border rounded-lg p-3" key={key}>
                <p>{REP_QUEUE_LABELS[key as keyof typeof REP_QUEUE_LABELS]}</p>
                <strong className="text-2xl">{count}</strong>
              </div>
            ))}
          </div>
          <p>
            Resumen de la entidad y filtros de fecha/búsqueda, antes del filtro de estado. Consulta{" "}
            {data.checked_at}
            {query.isFetching ? " · Mostrando consulta anterior mientras se actualiza." : ""}
          </p>
          <p>
            {data.total === 1 ? "1 pago coincide" : `${data.total} pagos coinciden`} con el estado
            seleccionado. Las fechas corresponden al pago; no se infieren plazos fiscales.
          </p>
          {data.rows.length === 0 ? (
            <p>
              {data.total === 0
                ? "No hay pagos en este filtro. Esto no demuestra que todas las operaciones de la empresa estén registradas."
                : "Esta página quedó vacía; vuelve a la anterior o actualiza los filtros."}
            </p>
          ) : (
            <div className="overflow-auto">
              <table className="w-full text-left">
                <thead>
                  <tr>
                    <th>Pago / cliente</th>
                    <th>Fecha e importe</th>
                    <th>Seguimiento fiscal</th>
                    <th>Motivo y acción</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr className="border-t" key={r.id}>
                      <td className="p-3">
                        <strong>{r.collection_number}</strong>
                        <p>{r.customer_name}</p>
                        <p>{r.customer_rfc}</p>
                        <small>{r.application_count} facturas aplicadas</small>
                      </td>
                      <td>
                        {r.collection_date}
                        <p>
                          {formatRepCents(r.amount_cents)} {r.currency}
                        </p>
                        <small>
                          Aplicación: {etiquetaEstado(r.application_status)} · Conciliación:{" "}
                          {etiquetaEstado(r.conciliation_status)}
                        </small>
                      </td>
                      <td>
                        <EstadoBadge estado={r.queue_state} />
                        <details className="text-xs">
                          <summary>Referencia fiscal del REP</summary>
                          <code>{r.validated_uuid ?? r.reference_uuid ?? "Sin UUID asociado"}</code>
                        </details>
                        <small>{r.open_exceptions} incidencias abiertas</small>
                      </td>
                      <td className="p-3">
                        <p>{repQueueReason(r)}</p>
                        {r.attempted_at && <small>Último intento: {r.attempted_at}</small>}
                        <p>
                          <Link className="underline" to={`/cobranza/ppd/${r.id}`}>
                            {r.application_status === "confirmed"
                              ? "Abrir evidencia e importar complemento"
                              : "Ver detalle del cobro"}
                          </Link>
                        </p>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex gap-3 items-center">
            <button
              disabled={offset === 0 || query.isFetching}
              className={input}
              onClick={() => setOffset((n) => Math.max(0, n - 40))}
            >
              Anterior
            </button>
            <span>
              {data.rows.length ? offset + 1 : 0}–{data.rows.length ? offset + data.rows.length : 0}{" "}
              de {data.total}
            </span>
            <button
              disabled={offset + 40 >= data.total || query.isFetching}
              className={input}
              onClick={() => setOffset((n) => n + 40)}
            >
              Siguiente
            </button>
          </div>
          <p>
            Un UUID provisional no valida el XML. El historial conserva intentos e incidencias;
            marcar una incidencia atendida no certifica autenticidad fiscal ni altera aplicaciones.
          </p>
        </>
      )}
      <ConfirmacionMasivaCobrosPpdPanel
        organizationId={org}
        legalEntityId={entity}
        empresaNombre={empresaNombre}
        empresaRfc={empresaRfc}
        onConfirmed={async () => {
          await query.refetch();
        }}
      />
    </section>
  );
}
