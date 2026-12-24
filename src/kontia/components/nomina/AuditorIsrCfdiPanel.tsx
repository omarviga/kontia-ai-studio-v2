import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { Button } from '@/kontia/components/ui/button';
import { auditarRecibo, type AuditoriaRecibo, type EstadoAuditoria } from '@/kontia/services/auditorIsrCfdi';
import type { CanonicalDocument } from '@/kontia/services/nomina/modeloCanonico';

interface Fila extends AuditoriaRecibo { id: string; nombre: string; rfc: string; fecha: string }

const MAXIMO = 1000;
const ESTADOS: Record<EstadoAuditoria, [string, string]> = {
  correcto: ['Correcto', 'bg-success-container text-on-success-container'],
  faltante: ['Retuvo de menos', 'bg-error-container text-on-error-container'],
  exceso: ['Retuvo de más', 'bg-warning-container text-on-warning-container'],
  revisar: ['Revisión manual', 'bg-surface-container-high text-on-surface'],
};
const mxn = (n: number | null) => (n === null ? '—' : n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' }));
const uno = <T,>(v: T | T[] | null | undefined) => (Array.isArray(v) ? v[0] : v);

export function AuditorIsrCfdiPanel() {
  const { activeOrganization, activeLegalEntity } = useAuth();
  const org = activeOrganization?.id;
  const empresa = activeLegalEntity?.id;
  const [filas, setFilas] = useState<Fila[]>([]);
  const [omitidos, setOmitidos] = useState(0);
  const [estado, setEstado] = useState<'cargando' | 'listo' | 'error'>('cargando');
  const [filtro, setFiltro] = useState<EstadoAuditoria | 'todos'>('todos');
  const [abierto, setAbierto] = useState<string | null>(null);
  const turno = useRef(0);

  const cargar = useCallback(async () => {
    const actual = ++turno.current;
    if (!org || !empresa) { setFilas([]); setEstado('listo'); return; }
    const { data, error } = await getSupabase()
      .from('fiscal_documents')
      .select('id, fiscal_document_parties(role, rfc, business_name), document_complements(payload), sat_metadata(cancelled)')
      .eq('tenant_id', org).eq('legal_entity_id', empresa).eq('cfdi_type', 'N').neq('workflow_status', 'REJECTED')
      .order('issue_date', { ascending: false }).limit(MAXIMO);
    if (actual !== turno.current) return; // Llegó tarde: ya cambió la empresa.
    if (error) { setFilas([]); setEstado('error'); return; }
    let sinDetalle = 0;
    const nuevas: Fila[] = [];
    for (const d of (data ?? []) as any[]) {
      if (uno<any>(d.sat_metadata)?.cancelled) continue;
      const nomina = uno<any>(d.document_complements)?.payload?.nomina as CanonicalDocument | undefined;
      if (!nomina?.earnings || !nomina.deductions) { sinDetalle++; continue; }
      const receptor = (d.fiscal_document_parties ?? []).find((p: any) => p.role === 'RECEIVER');
      nuevas.push({
        ...auditarRecibo(nomina), id: d.id,
        nombre: receptor?.business_name ?? nomina.document.nombreReceptor,
        rfc: receptor?.rfc ?? nomina.document.rfcReceptor,
        fecha: (nomina.document.fechaPago ?? nomina.document.fechaEmision ?? '').slice(0, 10),
      });
    }
    setFilas(nuevas); setOmitidos(sinDetalle); setEstado('listo');
  }, [org, empresa]);

  useEffect(() => {
    setFilas([]); setEstado('cargando'); void cargar();
    if (!org) return;
    // Se actualiza al importar recibos (si Realtime está activo en la tabla) y al volver a la pestaña.
    let espera: ReturnType<typeof setTimeout>;
    const refrescar = () => { clearTimeout(espera); espera = setTimeout(() => void cargar(), 800); };
    const sb = getSupabase();
    const canal = sb.channel(`auditor-isr-${org}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fiscal_documents', filter: `tenant_id=eq.${org}` }, refrescar)
      .subscribe();
    window.addEventListener('focus', refrescar);
    return () => { clearTimeout(espera); window.removeEventListener('focus', refrescar); void sb.removeChannel(canal); };
  }, [cargar, org]);

  const visibles = useMemo(() => filas.filter((f) => filtro === 'todos' || f.estado === filtro), [filas, filtro]);
  const neto = filas.reduce((s, f) => s + (f.diferencia ?? 0), 0);

  return (
    <section aria-labelledby="auditor-isr" className="rounded-2xl border border-outline-variant bg-surface p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="auditor-isr" className="text-lg font-semibold text-on-surface">Auditoría de tus CFDI de nómina</h2>
          <p className="text-sm text-on-surface-variant">Anexo 8 RMF (2026–2027) · {filas.length} recibos · diferencia neta {mxn(neto)}</p>
          {filas.some((f) => f.ejercicio === 2027) && (
            <p className="mt-1 text-xs text-warning">
              Incluye recibos de 2027: tarifa Art. 96 sin cambio previsto (Art. 152 LISR); Anexo 8 y decreto de subsidio 2027 pendientes de publicación oficial en DOF.
            </p>
          )}
        </div>
        <Button variant="secondary" onClick={() => void cargar()}>Actualizar</Button>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filtrar por resultado">
        {(['todos', 'faltante', 'exceso', 'revisar', 'correcto'] as const).map((k) => (
          <button key={k} type="button" aria-pressed={filtro === k} onClick={() => setFiltro(k)}
            className={`rounded-lg border px-3 py-2 text-sm ${filtro === k ? 'border-primary font-semibold text-primary' : 'border-outline-variant text-on-surface-variant'}`}>
            {k === 'todos' ? 'Todos' : ESTADOS[k][0]} ({k === 'todos' ? filas.length : filas.filter((f) => f.estado === k).length})
          </button>
        ))}
      </div>

      <div aria-live="polite" className="text-sm text-on-surface-variant">
        {estado === 'cargando' && 'Cargando recibos…'}
        {estado === 'error' && <span className="text-error">No se pudieron cargar los recibos. Usa «Actualizar» para reintentar.</span>}
        {estado === 'listo' && !filas.length && 'No hay CFDI de nómina importados para esta empresa.'}
        {omitidos > 0 && <p>{omitidos} recibo(s) sin complemento legible: vuelve a importar su XML.</p>}
        {filas.length + omitidos >= MAXIMO && <p>Se muestran los {MAXIMO} más recientes.</p>}
      </div>

      {visibles.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead><tr className="text-left text-on-surface-variant">
              {['Trabajador', 'Pago', 'Gravado', 'Retenido', 'Esperado', 'Diferencia', 'Resultado'].map((t) => <th key={t} scope="col" className="p-2 font-medium">{t}</th>)}
            </tr></thead>
            <tbody>
              {visibles.map((f) => (
                <Fragment key={f.id}>
                  <tr className="border-t border-outline-variant">
                    <td className="p-2">
                      <button type="button" aria-expanded={abierto === f.id} onClick={() => setAbierto(abierto === f.id ? null : f.id)} className="text-left font-medium underline-offset-2 hover:underline">{f.nombre}</button>
                      <div className="text-xs text-on-surface-variant">{f.rfc}</div>
                    </td>
                    <td className="p-2">{f.fecha}</td>
                    <td className="p-2">{mxn(f.base)}</td>
                    <td className="p-2">{mxn(f.retenido)}</td>
                    <td className="p-2">{mxn(f.esperado)}</td>
                    <td className="p-2 font-semibold">{mxn(f.diferencia)}</td>
                    <td className="p-2"><span className={`rounded-md px-2 py-1 text-xs font-medium ${ESTADOS[f.estado][1]}`}>{ESTADOS[f.estado][0]}</span></td>
                  </tr>
                  {abierto === f.id && (
                    <tr><td colSpan={7} className="bg-surface-container-low p-3 space-y-1">
                      {f.desglose && (
                        <p>Tarifa {f.desglose.periodicidad}: {mxn(f.desglose.cuotaFija)} + ({mxn(f.base)} − {mxn(f.desglose.limiteInferior)}) × {f.desglose.tasaMarginal}% = {mxn(f.desglose.isrEsperado)}; menos subsidio {mxn(f.subsidio)}.</p>
                      )}
                      {f.notas.map((n) => <p key={n} className="text-on-surface-variant">{n}</p>)}
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-on-surface-variant">Revisión orientativa: no contempla exenciones mal calculadas ni ajustes mensuales o anuales. Confírmala con tu contador.</p>
    </section>
  );
}
