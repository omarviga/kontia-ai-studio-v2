// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
/**
 * KONTIA — Clasificación fiscal (Hito 3)
 * Cola de revisión de las 10 reglas. La aprobación es por CFDI y nunca automática.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard } from '@/kontia/components/ui/stats-card';
import {
  cargarClasificaciones,
  ejecutarClasificacion,
  revisarClasificacionCfdi,
  type FilaClasificacion,
} from '@/kontia/services/fiscal/clasificacionFiscalService';

const dinero = (n: number) => Number(n || 0).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const colorResultado = (r: string) =>
  r === 'no_deducible' || r === 'iva_no_acreditable' ? 'danger' : r === 'revision' ? 'warning' : 'success';
const labelResultado: Record<string, string> = {
  no_deducible: 'no deducible',
  iva_no_acreditable: 'IVA no acreditable',
  revision: 'revisión',
  ok: 'ok',
};

export default function ClasificacionPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entityId, setEntityId] = useState<string | null>(null);
  const [filas, setFilas] = useState<FilaClasificacion[]>([]);
  const [corriendo, setCorriendo] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filtro, setFiltro] = useState<'todas' | 'provisional' | 'approved' | 'rejected'>('provisional');

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    try {
      const { activa: id } = await cargarEmpresasYActiva(orgId);
      setEntityId(id);
      if (id) setFilas(await cargarClasificaciones(orgId, id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const ejecutar = async () => {
    if (!orgId || !entityId) return;
    setCorriendo(true);
    setError(null);
    setMensaje(null);
    try {
      const r = await ejecutarClasificacion(orgId, entityId);
      setMensaje(`Clasificados ${r.cfdis} CFDI, ${r.reglas} hallazgos de regla; ${r.guardadas} nuevos/provisionales.`);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCorriendo(false);
    }
  };

  const revisar = async (cfdiId: string, decision: 'approved' | 'rejected') => {
    if (!orgId || !entityId) return;
    const reason = decision === 'rejected' ? window.prompt('Motivo del rechazo (obligatorio):') ?? '' : window.prompt('Nota de aprobación (opcional):') ?? '';
    if (decision === 'rejected' && !reason.trim()) return;
    const res = await revisarClasificacionCfdi({ organizationId: orgId, legalEntityId: entityId, cfdiId, decision, reason });
    if (!res.ok) {
      setError(res.error ?? 'No se pudo revisar.');
      return;
    }
    setMensaje(`CFDI ${decision === 'approved' ? 'aprobado' : 'rechazado'}; ${res.updated ?? 0} clasificación(es) actualizadas.`);
    await cargar();
  };

  const grupos = useMemo(() => {
    const mapa = new Map<string, FilaClasificacion[]>();
    for (const f of filas) {
      if (filtro !== 'todas' && f.status !== filtro) continue;
      const lista = mapa.get(f.cfdiId) ?? [];
      lista.push(f);
      mapa.set(f.cfdiId, lista);
    }
    return [...mapa.entries()];
  }, [filas, filtro]);

  const stats = useMemo(() => {
    const cfdis = new Set(filas.map((f) => f.cfdiId)).size;
    return {
      cfdis,
      provisionales: new Set(filas.filter((f) => f.status === 'provisional').map((f) => f.cfdiId)).size,
      aprobados: new Set(filas.filter((f) => f.status === 'approved').map((f) => f.cfdiId)).size,
      noDeducibles: filas.filter((f) => f.result === 'no_deducible').length,
      revision: filas.filter((f) => f.result === 'revision').length,
    };
  }, [filas]);

  if (cargando) return <p className="p-space-md font-body-sm">Cargando clasificación fiscal…</p>;

  return (
    <InvoiceSummaryScope ids={grupos.map(([id])=>id)}><div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-headline-lg font-bold tracking-tight">Clasificación fiscal</h1>
          <p className="font-body-sm text-on-surface-variant">
            10 reglas deterministas · versión 2026.1 · aprobación por CFDI, sin autoaprobación
          </p>
        </div>
        <button
          type="button"
          disabled={corriendo || !entityId}
          onClick={() => void ejecutar()}
          className="rounded-lg bg-primary px-3 py-1.5 font-label-sm font-semibold text-on-primary disabled:opacity-50"
        >
          {corriendo ? 'Clasificando…' : 'Ejecutar clasificación'}
        </button>
      </header>

      {error && <p className="mt-3 rounded-lg border border-rose-300 bg-rose-50 p-2 font-body-sm text-rose-900">{error}</p>}
      {mensaje && <p className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 p-2 font-body-sm text-emerald-900">{mensaje}</p>}

      <section className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard titulo="CFDI con hallazgos" valor={String(stats.cfdis)} detalle="Con al menos una regla" tono="neutral" icono="fact_check" />
        <StatsCard titulo="Pendientes de revisión" valor={String(stats.provisionales)} detalle="Requieren decisión humana" tono="warning" icono="pending_actions" />
        <StatsCard titulo="No deducibles" valor={String(stats.noDeducibles)} detalle="Hallazgos de regla" tono="negative" icono="block" />
        <StatsCard titulo="Aprobados" valor={String(stats.aprobados)} detalle="Decisión guardada por CFDI" tono="positive" icono="verified" />
      </section>

      <div className="mt-4 flex flex-wrap gap-2">
        {(['provisional', 'approved', 'rejected', 'todas'] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFiltro(f)}
            className={`rounded-full border px-3 py-1 font-label-sm ${filtro === f ? 'border-primary bg-primary text-on-primary' : 'border-outline-variant text-on-surface-variant'}`}
          >
            {f}
          </button>
        ))}
      </div>

      <section className="mt-3 space-y-3">
        {grupos.map(([cfdiId, reglas]) => {
          const primera = reglas[0];
          return (
            <article key={cfdiId} className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-space-md">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="font-label-sm font-semibold">{primera.issuerName}</p><InvoiceIdentity id={cfdiId} uuid={primera.uuid}/>
                  <p className="font-mono text-[11px] text-on-surface-variant">
                    {primera.issuerRfc} · {dinero(primera.total)}
                  </p>
                </div>
                <Badge variant={primera.status === 'approved' ? 'success' : primera.status === 'rejected' ? 'danger' : 'warning'} size="sm">
                  {primera.status}
                </Badge>
              </div>

              <ul className="mt-2 space-y-1">
                {reglas.map((r) => (
                  <li key={r.id} className="rounded-lg border border-outline-variant/70 p-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={colorResultado(r.result)} size="sm">{labelResultado[r.result] ?? r.result}</Badge>
                      <span className="font-label-sm font-semibold">{r.ruleName}</span>
                      <span className="font-label-xs text-on-surface-variant">{r.ruleCode}</span>
                    </div>
                    <p className="mt-1 font-body-sm text-on-surface">{r.reason}</p>
                    <p className="mt-1 font-label-xs text-on-surface-variant">{r.legalBasis}</p>
                  </li>
                ))}
              </ul>

              {primera.status === 'provisional' && (
                <div className="mt-2 flex gap-2">
                  <button type="button" className="rounded-lg bg-emerald-700 px-3 py-1.5 font-label-sm font-semibold text-white" onClick={() => void revisar(cfdiId, 'approved')}>
                    Aprobar CFDI
                  </button>
                  <button type="button" className="rounded-lg border border-rose-300 px-3 py-1.5 font-label-sm font-semibold text-rose-800" onClick={() => void revisar(cfdiId, 'rejected')}>
                    Rechazar
                  </button>
                </div>
              )}
            </article>
          );
        })}
        {grupos.length === 0 && (
          <p className="rounded-2xl border border-outline-variant p-space-md font-body-sm text-on-surface-variant">
            No hay clasificaciones {filtro === 'todas' ? '' : filtro + 's'}. Ejecuta la clasificación o cambia el filtro.
          </p>
        )}
      </section>

      <p className="mt-3 font-label-xs text-on-surface-variant">
        Las reglas son heurísticas explicables; el contador decide. Aprobar un CFDI no aprueba otros CFDI
        con la misma regla. Nada se contabiliza ni se presenta automáticamente.
      </p>
    </div></InvoiceSummaryScope>
  );
}
