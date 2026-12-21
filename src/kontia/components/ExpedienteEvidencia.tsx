// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from './facturas/InvoiceIdentity';
/**
 * KONTIA — Expediente de evidencia por CFDI (materialidad, 6b)
 * ---------------------------------------------------------------------------
 * El CFDI prueba que la factura se EMITIÓ; no que el servicio se PRESTÓ. Sin contrato,
 * orden de servicio, reporte o entregable, la deducción es vulnerable (Art. 27 LISR).
 *
 * Antes de este componente, `cfdi_evidence` tenía RLS completa y CERO filas: no había
 * forma de capturar evidencia desde la aplicación, así que `validarMaterialidad()`
 * siempre encontraba cero piezas y MAT-01 se emitía para todo servicio — o no se emitía.
 *
 * ESTADO `foto`
 *
 * Una fotografía suelta es indicio, no prueba. La UI la marca como evidencia parcial en
 * lugar de dar el expediente por suficiente, igual que hace el motor (MAT-02).
 */
import { useCallback, useEffect, useState } from 'react';
import { getSupabase } from '@/kontia/lib/supabase';
import {
  TIPOS_EVIDENCIA,
  eliminarEvidencia,
  estadoExpedientes,
  listarEvidencia,
  registrarEvidencia,
  type Evidencia,
  type TipoEvidencia,
} from '@/kontia/services/evidencia';

interface CfdiDelGrupo {
  id: string;
  uuid: string;
  emisor?: string;
}

const ETIQUETA_TIPO: Record<TipoEvidencia, string> = {
  contrato: 'Contrato',
  orden_servicio: 'Orden de servicio',
  reporte: 'Reporte',
  entregable: 'Entregable',
  foto: 'Fotografía (indicio)',
  correo: 'Correo',
  acuse: 'Acuse',
  otro: 'Otro',
};

export function ExpedienteEvidencia({
  cfdis,
  legalEntityId,
  onCambio,
}: {
  cfdis: CfdiDelGrupo[];
  legalEntityId?: string;
  onCambio?: () => void;
}) {
  const [porCfdi, setPorCfdi] = useState<Map<string, Evidencia[]>>(new Map());
  const [estado, setEstado] = useState<Map<string, { piezas: number; tipos: string[]; suficiente: boolean }>>(
    new Map()
  );
  const [cfdiAbierto, setCfdiAbierto] = useState<string | null>(null);
  const [tipo, setTipo] = useState<TipoEvidencia>('contrato');
  const [descripcion, setDescripcion] = useState('');
  const [fecha, setFecha] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // La lista de CFDI llega como un arreglo NUEVO en cada render del padre. Si se usa
  // como dependencia de `useCallback`, éste cambia de identidad en cada render →
  // `useEffect` vuelve a correr → setState → render → … bucle infinito que congela la
  // pestaña. Se depende de una CLAVE estable (los ids), no de la identidad del arreglo.
  // Medido: la página /revision quedaba en blanco y `Page.captureScreenshot` expiraba.
  const cfdiKey = cfdis.map((c) => c.id).join(',');

  const cargar = useCallback(async () => {
    setError(null);
    try {
      const mapa = new Map<string, Evidencia[]>();
      for (const c of cfdis) {
        mapa.set(c.id, await listarEvidencia(c.id));
      }
      setPorCfdi(mapa);

      // La entidad legal se resuelve del propio CFDI cuando el llamador no la pasa: el
      // grupo de revisión agrupa por clave, no por entidad, y no la trae.
      let entidad = legalEntityId;
      if (!entidad && cfdis.length > 0) {
        const { data } = await getSupabase()
          .from('cfdi_documents')
          .select('legal_entity_id')
          .eq('id', cfdis[0].id)
          .single();
        entidad = data?.legal_entity_id ? String(data.legal_entity_id) : undefined;
      }
      if (entidad) setEstado(await estadoExpedientes(entidad));
    } catch (e) {
      setError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfdiKey, legalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  if (cfdis.length === 0) return null;

  const registrar = async (cfdiId: string) => {
    if (!descripcion.trim()) {
      setError('Escribe qué acredita la evidencia: es lo que la sostiene en una revisión.');
      return;
    }
    setGuardando(true);
    setError(null);
    try {
      await registrarEvidencia({
        cfdiDocumentId: cfdiId,
        tipo,
        descripcion,
        fecha: fecha || null,
      });
      setDescripcion('');
      setFecha('');
      await cargar();
      onCambio?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };

  const borrar = async (id: string) => {
    setGuardando(true);
    setError(null);
    try {
      await eliminarEvidencia(id);
      await cargar();
      onCambio?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };

  return (
    <InvoiceSummaryScope entity={legalEntityId} ids={cfdis.map(c=>c.id)}><div className="pt-space-sm border-t border-outline-variant space-y-space-sm">
      <div>
        <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
          Expediente de materialidad
        </p>
        <p className="font-label-xs text-on-surface-variant/80 mt-1">
          El CFDI prueba que se emitió, no que el servicio se prestó. La evidencia acredita
          la operación (Art. 27 LISR).
        </p>
      </div>

      {error && (
        <p className="font-label-xs text-error px-space-sm py-1 rounded bg-error-container/30">
          {error}
        </p>
      )}

      <div className="space-y-2">
        {cfdis.map((c) => {
          const piezas = porCfdi.get(c.id) ?? [];
          const est = estado.get(c.id);
          const suficiente = est?.suficiente ?? piezas.length > 0;
          const soloFoto = piezas.length === 1 && piezas[0]?.evidence_type === 'foto';
          const abierto = cfdiAbierto === c.id;

          return (
            <div key={c.id} className="p-space-sm rounded-lg bg-surface-container-high/40">
              <div className="flex flex-wrap items-center gap-2">
                <InvoiceIdentity id={c.id} uuid={c.uuid}/>
                {c.emisor && (
                  <span className="font-label-xs text-on-surface-variant truncate">{c.emisor}</span>
                )}
                <span
                  className={`ml-auto font-label-xs px-2 py-0.5 rounded-full ${
                    piezas.length === 0
                      ? 'bg-red-500/15 text-red-300'
                      : suficiente
                        ? 'bg-emerald-500/15 text-emerald-800'
                        : 'bg-amber-500/15 text-amber-800'
                  }`}
                >
                  {piezas.length === 0
                    ? 'sin evidencia'
                    : suficiente
                      ? `${piezas.length} pieza(s) · suficiente`
                      : soloFoto
                        ? 'sólo fotografía · parcial'
                        : `${piezas.length} pieza(s) · parcial`}
                </span>
                <button
                  type="button"
                  onClick={() => setCfdiAbierto(abierto ? null : c.id)}
                  className="font-label-xs px-2 py-0.5 rounded-full bg-primary/15 text-primary"
                >
                  {abierto ? 'cerrar' : 'capturar'}
                </button>
              </div>

              {piezas.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {piezas.map((p) => (
                    <li
                      key={p.id}
                      className="flex items-start gap-2 font-label-xs text-on-surface-variant"
                    >
                      <span className="px-1.5 py-0.5 rounded bg-surface-container-high shrink-0">
                        {ETIQUETA_TIPO[p.evidence_type] ?? p.evidence_type}
                      </span>
                      <span className="flex-1">{p.description}</span>
                      {p.evidence_date && (
                        <span className="shrink-0 tabular-nums">{p.evidence_date}</span>
                      )}
                      <button
                        type="button"
                        onClick={() => void borrar(p.id)}
                        disabled={guardando}
                        className="shrink-0 text-error/80 hover:text-error disabled:opacity-40"
                        title="Eliminar (queda auditado)"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {abierto && (
                <div className="mt-2 grid grid-cols-1 md:grid-cols-[minmax(0,180px)_1fr_120px_auto] gap-2 items-end">
                  <label className="flex flex-col gap-1">
                    <span className="font-label-xs text-on-surface-variant">Tipo</span>
                    <select
                      value={tipo}
                      onChange={(e) => setTipo(e.target.value as TipoEvidencia)}
                      className="px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant font-label-xs"
                    >
                      {TIPOS_EVIDENCIA.map((t) => (
                        <option key={t} value={t}>
                          {ETIQUETA_TIPO[t]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-label-xs text-on-surface-variant">
                      Qué acredita
                    </span>
                    <input
                      value={descripcion}
                      onChange={(e) => setDescripcion(e.target.value)}
                      placeholder="Ej. Contrato de mantenimiento firmado 2024-04-10"
                      className="px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant font-label-xs"
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-label-xs text-on-surface-variant">Fecha</span>
                    <input
                      type="date"
                      value={fecha}
                      onChange={(e) => setFecha(e.target.value)}
                      className="px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant font-label-xs"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void registrar(c.id)}
                    disabled={guardando || !descripcion.trim()}
                    className="px-3 py-1.5 rounded-lg bg-primary text-on-primary font-label-xs font-semibold disabled:opacity-40"
                  >
                    {guardando ? 'Guardando…' : 'Registrar'}
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <p className="font-label-xs text-on-surface-variant/70">
        Capturar evidencia no cierra los hallazgos por sí solo: hay que volver a ejecutar el
        motor para que MAT-01/02/03 se recalculen. Toda pieza queda auditada.
      </p>
    </div></InvoiceSummaryScope>
  );
}
