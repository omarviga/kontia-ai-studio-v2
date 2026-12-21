import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
/**
 * KONTIA — Pantalla de revisión fiscal (Fase 4, agrupada)
 * ---------------------------------------------------------------------------
 * Revisa GRUPOS de conceptos, no filas sueltas.
 *
 * POR QUÉ AGRUPADO
 *
 * Medido sobre los datos reales: 277 conceptos pendientes = 128 pares (clave,
 * descripción) = 67 claves. «50202302 / BOLSA DE 5KG» aparece 64 veces. Revisar fila
 * por fila obliga al contador a tomar la misma decisión 64 veces; con grupos, una
 * revisión cierra las 64 y deja una fila de historial POR CONCEPTO (trazabilidad
 * individual, append-only).
 *
 * SIMILITUD: MÉTRICA, NO VEREDICTO
 *
 * El catálogo describe categorías («Hielo») y el CFDI artículos concretos («BOLSA DE
 * 5KG»): la similitud baja es lo NORMAL (93.5 % de los conceptos reales dan 0.00).
 * Por eso se muestra como número en gris y sólo se pinta en ámbar cuando el grupo ya
 * tiene conceptos revisados y la similitud sigue en 0.00 — ahí sí significa algo.
 *
 * Esta pantalla NO cancela comprobantes ni modifica el XML.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { ExpedienteEvidencia } from '@/kontia/components/ExpedienteEvidencia';
import { estadoPagoPpd, type EstadoPagoPpd } from '@/kontia/services/pagosPpd';
import {
  esImporteAlto,
  listarDetalleGrupo,
  listarGruposPendientes,
  registrarRevisionGrupo,
  similitudEnAmbar,
  UMBRAL_IMPORTE_ALTO,
  type GrupoPendiente,
} from '@/kontia/services/revisionConcepto';
import {
  detectarRelacionados,
  listarEvaluacionesAgrupadas,
  registrarEvaluacionCorreccionGrupo,
  type GrupoEvaluacion,
  type HechosCorreccion,
  type RelacionadoDetectado,
} from '@/kontia/services/correccionDocumental';

interface HallazgoAgregado {
  regla_codigo: string;
  estados: Record<string, number>;
  observado: number;
  exigible: number;
  cuantos: number;
  fundamento: string;
  motivo: string;
}

interface RevisionGrupo {
  id: string;
  naturaleza_anterior: string | null;
  naturaleza_nueva: string;
  clave_sugerida: string | null;
  justificacion: string;
  importe_exigible_iva: number | null;
  importe_exigible_isr: number | null;
  revisado_en: string;
}

interface FacturaGrupo {
  cfdi_document_id: string;
  uuid: string;
  fecha: string;
  emisor_nombre: string;
  emisor_rfc: string;
  importe: number;
  concepto_id: string;
  naturaleza_confirmada: string | null;
}

const dinero = (n: number | null) =>
  n === null || n === undefined
    ? '—'
    : n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const similitudTexto = (v: number | null) => (v === null ? '—' : v.toFixed(2));

export function RevisionConceptosPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [grupos, setGrupos] = useState<GrupoPendiente[]>([]);
  const [seleccionado, setSeleccionado] = useState<GrupoPendiente | null>(null);
  const [facturas, setFacturas] = useState<FacturaGrupo[]>([]);
  // Estado de pago PPD (parcialidades) por cfdi_document_id. Sin esto, una factura
  // pagada en tres exhibiciones se ve igual que una impaga.
  const [pagos, setPagos] = useState<Map<string, EstadoPagoPpd>>(new Map());
  const [hallazgos, setHallazgos] = useState<HallazgoAgregado[]>([]);
  const [historial, setHistorial] = useState<RevisionGrupo[]>([]);
  const [evaluaciones, setEvaluaciones] = useState<GrupoEvaluacion[]>([]);
  const [relacionados, setRelacionados] = useState<RelacionadoDetectado[]>([]);
  /** ids de relacionados marcados para incluir en la MISMA corrección. */
  const [incluirRelacionados, setIncluirRelacionados] = useState<Set<string>>(new Set());
  const [entidadId, setEntidadId] = useState('');
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  // Filtros
  const [busqueda, setBusqueda] = useState('');
  const [importeMinimo, setImporteMinimo] = useState('');
  const [incluirRevisados, setIncluirRevisados] = useState(false);

  // Formulario de revisión del grupo
  const [naturaleza, setNaturaleza] = useState<'servicio' | 'bien' | 'indeterminado'>('bien');
  const [claveSugerida, setClaveSugerida] = useState('');
  const [justificacion, setJustificacion] = useState('');
  const [guardando, setGuardando] = useState(false);

  // Formulario de corrección documental (sólo grupos de 1 factura)
  const [estadoSat, setEstadoSat] = useState<'vigente' | 'cancelado' | 'desconocido'>('vigente');
  const [declaracionPresentada, setDeclaracionPresentada] = useState(false);
  const [plazoCancelacion, setPlazoCancelacion] = useState('');
  const [justificacionCorreccion, setJustificacionCorreccion] = useState('');
  const [guardandoCorreccion, setGuardandoCorreccion] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    // La empresa ACTIVA manda. Antes esta pantalla tomaba `memberships[0]`: con dos empresas
    // (real + demo) mostraba la primera del listado, no la seleccionada en el selector.
    if (!orgId) {
      setGrupos([]);
      setEntidadId('');
      setCargando(false);
      return;
    }
    try {
      const { activa } = await cargarEmpresasYActiva(orgId);
      const ent = activa ?? '';
      setEntidadId(ent);
      if (!ent) {
        setGrupos([]);
        return;
      }
      setGrupos(
        await listarGruposPendientes({
          legalEntityId: ent,
          incluirRevisados,
          limite: 500,
        })
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [incluirRevisados]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  // Detalle del grupo seleccionado.
  const cargarDetalle = useCallback(async (grupo: GrupoPendiente) => {
    const sb = getSupabase();
    const [det, h, hCfdi, r] = await Promise.all([
      listarDetalleGrupo(grupo.cfdi_ids),
      sb
        .from('cfdi_hallazgos')
        .select('regla_codigo, estado_retencion, importe_observado, importe_exigible, fundamento, motivo')
        .in('concepto_id', grupo.concepto_ids)
        .eq('estado', 'abierto'),
      // Los hallazgos de MATERIALIDAD (MAT-*) llevan `concepto_id` NULL porque no
      // dependen de un concepto sino del expediente completo del CFDI. Sin esta
      // consulta aparte no aparecían nunca en la pantalla, aunque el motor los emitía.
      sb
        .from('cfdi_hallazgos')
        .select('regla_codigo, estado_retencion, importe_observado, importe_exigible, fundamento, motivo')
        .in('cfdi_document_id', grupo.cfdi_ids)
        .is('concepto_id', null)
        .eq('estado', 'abierto'),
      sb
        .from('cfdi_concepto_revisiones')
        .select('id, naturaleza_anterior, naturaleza_nueva, clave_sugerida, justificacion, importe_exigible_iva, importe_exigible_isr, revisado_en')
        .in('concepto_id', grupo.concepto_ids)
        // Los tests marcan sus filas con [TEST]: nunca deben verse en la pantalla.
        .not('justificacion', 'like', '[TEST]%')
        .order('revisado_en', { ascending: false })
        .limit(20),
    ]);

    setFacturas(det);
    setPagos(await estadoPagoPpd(det.map((f) => f.cfdi_document_id)));

    // Hallazgos agregados por regla: 64 conceptos no deben pintar 64 tarjetas iguales.
    const mapa = new Map<string, HallazgoAgregado>();
    for (const fila of [...(h.data ?? []), ...(hCfdi.data ?? [])]) {
      const regla = String(fila.regla_codigo);
      const actual =
        mapa.get(regla) ??
        ({
          regla_codigo: regla,
          estados: {},
          observado: 0,
          exigible: 0,
          cuantos: 0,
          fundamento: String(fila.fundamento ?? ''),
          motivo: String(fila.motivo ?? ''),
        } as HallazgoAgregado);
      const estado = String(fila.estado_retencion);
      actual.estados[estado] = (actual.estados[estado] ?? 0) + 1;
      actual.observado += Number(fila.importe_observado ?? 0);
      actual.exigible += Number(fila.importe_exigible ?? 0);
      actual.cuantos += 1;
      mapa.set(regla, actual);
    }
    setHallazgos([...mapa.values()].sort((a, b) => b.exigible - a.exigible));
    setHistorial((r.data ?? []) as RevisionGrupo[]);

    // Corrección documental. Abarca TODOS los comprobantes del grupo: el par
    // `I Anticipo` + `E Aplicación` se corrige junto, porque corregir sólo el ingreso
    // deja el egreso apuntando a otra clave.
    setEvaluaciones(await listarEvaluacionesAgrupadas(grupo.cfdi_ids));

    // Relacionados: SUGERENCIA (mismo emisor, día e importe). Se marcan por defecto,
    // pero el usuario decide; agrupar por importe también juntaría dos compras
    // distintas del mismo proveedor por el mismo monto.
    try {
      const detectados = await detectarRelacionados(grupo.cfdi_ids);
      setRelacionados(detectados);
      setIncluirRelacionados(new Set(detectados.map((r) => r.cfdi_document_id)));
    } catch {
      setRelacionados([]);
      setIncluirRelacionados(new Set());
    }
  }, []);

  const seleccionar = (grupo: GrupoPendiente) => {
    setSeleccionado(grupo);
    setFacturas([]);
    setHallazgos([]);
    setHistorial([]);
    setEvaluaciones([]);
    setClaveSugerida('');
    setJustificacion('');
    setAviso(null);
    void cargarDetalle(grupo);
  };

  const filtrados = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    const min = Number(importeMinimo) || 0;
    return grupos.filter((g) => {
      if (min > 0 && g.total < min) return false;
      if (!q) return true;
      return (
        g.clave_prodserv.includes(q) ||
        g.descripcion_cfdi.toLowerCase().includes(q) ||
        (g.descripcion_catalogo ?? '').toLowerCase().includes(q)
      );
    });
  }, [grupos, busqueda, importeMinimo]);

  const guardarGrupo = async () => {
    if (!seleccionado) return;
    const ids = seleccionado.concepto_ids_pendientes;
    if (ids.length === 0) {
      setError('Este grupo no tiene conceptos pendientes.');
      return;
    }
    setGuardando(true);
    setError(null);
    setAviso(null);
    try {
      const res = await registrarRevisionGrupo({
        conceptoIds: ids,
        naturaleza,
        claveSugerida: claveSugerida.trim() || null,
        justificacion,
      });
      setAviso(
        `Grupo revisado: ${res.conceptos_revisados} concepto(s) en ${res.facturas_afectadas} ` +
          `factura(s). Hallazgos: ${res.hallazgos_generados} nuevos, ` +
          `${res.hallazgos_actualizados} actualizados, ${res.hallazgos_cerrados} cerrados.` +
          (res.importe_exigible_iva_total > 0
            ? ` IVA exigible: ${dinero(res.importe_exigible_iva_total)}.`
            : '')
      );
      setJustificacion('');
      await cargar();
      setSeleccionado(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  };

  const guardarCorreccion = async () => {
    if (!seleccionado) return;
    setGuardandoCorreccion(true);
    setError(null);
    setAviso(null);
    try {
      const hechos: Omit<HechosCorreccion, 'fecha_cfdi' | 'total_cfdi'> = {
        estado_sat: estadoSat,
        declaracion_presentada: declaracionPresentada,
        plazo_cancelacion_sat: plazoCancelacion.trim() || null,
      };
      // El grupo de corrección = comprobantes del grupo + relacionados marcados.
      const cfdiIds = [
        ...new Set([...seleccionado.cfdi_ids, ...incluirRelacionados]),
      ];
      const res = await registrarEvaluacionCorreccionGrupo({
        cfdiIds,
        hechos,
        justificacion: justificacionCorreccion,
        relacionados: cfdiIds,
      });
      setAviso(
        `Evaluación registrada en ${res.comprobantes} comprobante(s) con un solo ` +
          `dictamen: ${res.accion_sugerida} · viabilidad ${res.viabilidad_correccion}.`
      );
      setJustificacionCorreccion('');
      await cargarDetalle(seleccionado);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardandoCorreccion(false);
    }
  };
  // Una sola fuente de verdad para la señal ámbar (ver `similitudEnAmbar`).
  const similitudAmbar = seleccionado !== null && similitudEnAmbar(seleccionado);

  return (
    <InvoiceSummaryScope entity={entidadId} ids={[...facturas.map(f=>f.cfdi_document_id),...evaluaciones.flatMap(g=>g.comprobantes_detalle.map(d=>d.cfdi_document_id))]}><div className="max-w-6xl">
      <h1 className="font-headline-lg font-bold tracking-tight">Revisión fiscal de conceptos</h1>
      <p className="font-body-sm text-on-surface-variant mt-1">
        Grupos por clave y descripción. Revisar no cancela comprobantes ni modifica el
        XML: registra una decisión auditable.
      </p>

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/40 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}
      {aviso && (
        <div className="mt-4 p-space-sm rounded-lg bg-emerald-950/40 border border-emerald-800">
          <p className="font-body-sm text-emerald-800">{aviso}</p>
        </div>
      )}

      {/* Filtros */}
      <div className="mt-6 flex flex-wrap items-end gap-space-sm">
        <label className="flex flex-col gap-1">
          <span className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Buscar clave o descripción
          </span>
          <input
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            placeholder="26131507, BOLSA, filtro…"
            className="w-72 px-space-sm py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-body-sm"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Importe mínimo
          </span>
          <input
            value={importeMinimo}
            onChange={(e) => setImporteMinimo(e.target.value)}
            inputMode="decimal"
            placeholder="0"
            className="w-32 px-space-sm py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-body-sm"
          />
        </label>
        <label className="flex items-center gap-2 pb-2">
          <input
            type="checkbox"
            checked={incluirRevisados}
            onChange={(e) => setIncluirRevisados(e.target.checked)}
          />
          <span className="font-body-sm text-on-surface-variant">Incluir ya revisados</span>
        </label>
        <span className="ml-auto font-label-xs text-on-surface-variant pb-2">
          {filtrados.length} grupo(s) ·{' '}
          {filtrados.reduce((a, g) => a + g.pendientes, 0)} concepto(s) pendiente(s)
        </span>
      </div>

      <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-space-md">
        {/* Lista de grupos */}
        <div className="rounded-xl border border-outline-variant overflow-hidden">
          <div className="px-space-sm py-2 bg-surface-container-high font-label-xs uppercase tracking-wider text-on-surface-variant">
            Grupos · similitud ascendente
          </div>
          <div className="divide-y divide-outline-variant">
            {cargando && (
              <p className="p-space-sm font-body-sm text-on-surface-variant">Cargando…</p>
            )}
            {!cargando && filtrados.length === 0 && (
              <p className="p-space-sm font-body-sm text-on-surface-variant">
                Sin grupos pendientes con estos filtros.
              </p>
            )}
            {filtrados.map((g) => {
              const activo =
                seleccionado?.clave_prodserv === g.clave_prodserv &&
                seleccionado?.descripcion_cfdi === g.descripcion_cfdi;
              const ambar = similitudEnAmbar(g);
              const alto = esImporteAlto(g);
              return (
                <button
                  key={`${g.clave_prodserv}|${g.descripcion_cfdi}`}
                  onClick={() => seleccionar(g)}
                  className={`w-full text-left p-space-sm transition-colors ${
                    activo ? 'bg-primary-container/20' : 'hover:bg-surface-container-high/40'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-body-sm">{g.clave_prodserv}</span>
                    <span
                      className={`font-label-xs tabular-nums ${
                        ambar ? 'text-amber-800 font-semibold' : 'text-on-surface-variant'
                      }`}
                    >
                      sim {similitudTexto(g.similitud)}
                    </span>
                    {alto && (
                      <span className="font-label-xs px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-800">
                        importe alto
                      </span>
                    )}
                    <span className="ml-auto font-body-sm tabular-nums">{dinero(g.total)}</span>
                  </div>
                  <div className="flex items-center gap-2 mt-1">
                    <p className="font-body-sm text-on-surface-variant truncate">
                      {g.descripcion_cfdi || '(sin descripción)'}
                    </p>
                    <span className="ml-auto shrink-0 font-label-xs text-on-surface-variant">
                      {/* Se muestra PENDIENTES, no el total: un grupo con 2 facturas y
                          1 revisada dice «1 de 2 pendiente(s)». Antes decía «1
                          factura(s)» y contradecía el importe del grupo. */}
                      {g.pendientes === g.facturas
                        ? `${g.facturas} factura(s)`
                        : `${g.pendientes} de ${g.facturas} pendiente(s)`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Detalle del grupo */}
        <div className="rounded-xl border border-outline-variant p-space-md">
          {!seleccionado && (
            <p className="font-body-sm text-on-surface-variant">
              Selecciona un grupo para ver las facturas, el catálogo y el historial.
            </p>
          )}
          {seleccionado && (
            <div className="space-y-space-md">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-body-sm">{seleccionado.clave_prodserv}</span>
                  <span
                    className={`font-label-xs tabular-nums ${
                      similitudAmbar ? 'text-amber-800 font-semibold' : 'text-on-surface-variant'
                    }`}
                  >
                    similitud {similitudTexto(seleccionado.similitud)}
                  </span>
                  {similitudAmbar && (
                    <span className="font-label-xs px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-800">
                      baja coincidencia tras revisión
                    </span>
                  )}
                  {esImporteAlto(seleccionado) && (
                    <span className="font-label-xs px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-800">
                      importe alto (&gt; {dinero(UMBRAL_IMPORTE_ALTO)})
                    </span>
                  )}
                </div>
                <p className="font-label-xs text-on-surface-variant mt-1">
                  {seleccionado.facturas} factura(s) · {seleccionado.pendientes} pendiente(s) ·{' '}
                  {dinero(seleccionado.total)}
                  {seleccionado.catalogo_version
                    ? ` · catálogo ${seleccionado.catalogo_version.slice(0, 12)}…`
                    : ''}
                </p>
              </div>

              {/* Comparación lado a lado */}
              <div className="grid grid-cols-2 gap-space-sm">
                <div className="p-space-sm rounded-lg bg-surface-container-high/40">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Descripción del CFDI
                  </p>
                  <p className="font-body-sm mt-1">{seleccionado.descripcion_cfdi || '—'}</p>
                </div>
                <div className="p-space-sm rounded-lg bg-surface-container-high/40">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Catálogo SAT
                  </p>
                  <p className="font-body-sm mt-1">{seleccionado.descripcion_catalogo ?? '—'}</p>
                </div>
              </div>

              {/* Hallazgos agregados */}
              {hallazgos.length > 0 && (
                <div>
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant mb-1">
                    Hallazgos del grupo
                  </p>
                  <ul className="space-y-2">
                    {hallazgos.map((h) => (
                      <li
                        key={h.regla_codigo}
                        className="p-space-sm rounded-lg bg-surface-container-high/40 font-body-sm"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-label-xs">{h.regla_codigo}</span>
                          <span className="font-label-xs text-on-surface-variant">
                            {Object.entries(h.estados)
                              .map(([e, n]) => `${n} ${e}`)
                              .join(' · ')}
                          </span>
                          <span className="ml-auto tabular-nums">
                            exigible {dinero(h.exigible)}
                          </span>
                        </div>
                        <p className="font-label-xs text-on-surface-variant/80 mt-1">
                          {h.fundamento}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Facturas del grupo */}
              <div>
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant mb-1">
                  Facturas ({facturas.length})
                </p>
                <div className="max-h-56 overflow-y-auto rounded-lg border border-outline-variant divide-y divide-outline-variant">
                  {facturas.map((f) => (
                    <div key={f.concepto_id} className="px-space-sm py-2 font-body-sm">
                      <div className="flex items-center gap-2">
                        <InvoiceIdentity id={f.cfdi_document_id} uuid={f.uuid} date={f.fecha} showDate={false}/>
                        <span className="font-label-xs text-on-surface-variant">{f.fecha}</span>
                        <span className="ml-auto tabular-nums shrink-0">{dinero(f.importe)}</span>
                      </div>
                      <p className="font-label-xs text-on-surface-variant truncate">
                        {f.emisor_rfc} · {f.emisor_nombre}
                        {f.naturaleza_confirmada ? ` · revisado: ${f.naturaleza_confirmada}` : ''}
                      </p>
                      {/* Parcialidades PPD: sin esto, una factura cobrada en tres
                          exhibiciones se ve igual que una impaga. */}
                      {(() => {
                        const p = pagos.get(f.cfdi_document_id);
                        if (!p) return null;
                        return (
                          <p className="font-label-xs mt-0.5">
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-800">
                              PPD {p.parcialidades} parcialidad(es)
                            </span>{' '}
                            <span className="text-on-surface-variant tabular-nums">
                              pagado {dinero(p.pagado)} · saldo {dinero(p.saldo_insoluto)}
                              {p.liquidada ? ' · liquidada' : ''}
                            </span>
                          </p>
                        );
                      })()}
                    </div>
                  ))}
                </div>
              </div>

              {/* Expediente de materialidad (6b): evidencia por CFDI */}
              <ExpedienteEvidencia
                cfdis={facturas.map((f) => ({
                  id: f.cfdi_document_id,
                  uuid: f.uuid,
                  emisor: f.emisor_nombre,
                }))}
                onCambio={() => void cargarDetalle(seleccionado)}
              />

              {/* Revisar grupo */}
              <div className="pt-space-sm border-t border-outline-variant space-y-space-sm">
                <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                  Revisar grupo ({seleccionado.concepto_ids_pendientes.length} concepto(s))
                </p>
                <div className="grid grid-cols-2 gap-space-sm">
                  <label className="flex flex-col gap-1">
                    <span className="font-label-xs text-on-surface-variant">Naturaleza</span>
                    <select
                      value={naturaleza}
                      onChange={(e) =>
                        setNaturaleza(e.target.value as 'servicio' | 'bien' | 'indeterminado')
                      }
                      className="px-space-sm py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-body-sm"
                    >
                      <option value="bien">bien</option>
                      <option value="servicio">servicio</option>
                      <option value="indeterminado">indeterminado</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-label-xs text-on-surface-variant">
                      Clave sugerida (opcional)
                    </span>
                    <input
                      value={claveSugerida}
                      onChange={(e) => setClaveSugerida(e.target.value)}
                      placeholder={seleccionado.clave_prodserv}
                      className="px-space-sm py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-body-sm"
                    />
                  </label>
                </div>
                <label className="flex flex-col gap-1">
                  <span className="font-label-xs text-on-surface-variant">
                    Justificación (obligatoria)
                  </span>
                  <textarea
                    value={justificacion}
                    onChange={(e) => setJustificacion(e.target.value)}
                    rows={3}
                    placeholder="Qué es realmente esta operación y cómo se verificó…"
                    className="px-space-sm py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-body-sm"
                  />
                </label>
                <button
                  onClick={() => void guardarGrupo()}
                  disabled={
                    guardando ||
                    justificacion.trim().length === 0 ||
                    seleccionado.concepto_ids_pendientes.length === 0
                  }
                  className="px-space-md py-2 rounded-lg bg-primary-container text-on-primary font-bold disabled:opacity-40"
                >
                  {guardando
                    ? 'Registrando…'
                    : `Revisar ${seleccionado.concepto_ids_pendientes.length} concepto(s)`}
                </button>
                <p className="font-label-xs text-on-surface-variant">
                  Escribe una fila de historial por concepto y ejecuta el motor una sola
                  vez para todas las facturas del grupo.
                </p>
              </div>

              {/* Corrección documental: abarca TODOS los comprobantes del grupo más
                  los relacionados marcados (par anticipo + aplicación). */}
              <div className="pt-space-sm border-t border-outline-variant space-y-space-sm">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
                    Acción correctiva (
                    {seleccionado.cfdi_ids.length + incluirRelacionados.size} comprobante(s))
                  </p>

                  {relacionados.length > 0 && (
                    <div className="p-space-sm rounded-lg bg-sky-500/10 border border-sky-800/60">
                      <p className="font-label-xs uppercase tracking-wider text-sky-800">
                        Relacionados detectados
                      </p>
                      <p className="font-label-xs text-on-surface-variant mt-1">
                        Mismo emisor, día e importe. Incluirlos evita dejar el par
                        anticipo/aplicación descuadrado.
                      </p>
                      <ul className="mt-2 space-y-1">
                        {relacionados.map((r) => (
                          <li key={r.cfdi_document_id} className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              className="mt-1"
                              checked={incluirRelacionados.has(r.cfdi_document_id)}
                              onChange={(e) => {
                                const nuevo = new Set(incluirRelacionados);
                                if (e.target.checked) nuevo.add(r.cfdi_document_id);
                                else nuevo.delete(r.cfdi_document_id);
                                setIncluirRelacionados(nuevo);
                              }}
                            />
                            <span className="font-label-xs">
                              <span className="font-mono">{r.cfdi_type}</span>{' '}
                              <span className="text-on-surface-variant">{r.fecha}</span>
                              {r.clave_prodserv ? ` · ${r.clave_prodserv}` : ''}
                              {r.descripcion_cfdi
                                ? ` «${r.descripcion_cfdi.slice(0, 30)}»`
                                : ''}{' '}
                              <strong className="tabular-nums">{dinero(r.total)}</strong>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {evaluaciones.length === 0 && (
                    <p className="font-body-sm text-on-surface-variant">
                      Sin evaluación. La viabilidad no se deduce del ejercicio fiscal:
                      depende de los hechos que se capturen abajo.
                    </p>
                  )}
                  {/* Historial AGRUPADO por decisión: el par anticipo/aplicación es UNA
                      entrada con 2 comprobantes, no dos filas sueltas. */}
                  <ul className="space-y-2">
                    {evaluaciones.map((g, i) => {
                      const vigente = i === 0;
                      return (
                        <li
                          key={g.grupo_correccion_id}
                          className={`p-space-sm rounded-lg font-body-sm ${
                            vigente
                              ? 'bg-surface-container-high/50 border border-outline-variant'
                              : 'bg-surface-container-high/15 opacity-70'
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-label-xs">
                              Grupo {g.grupo_correccion_id.replace('individual:', '').slice(0, 8)}
                            </span>
                            <span className="font-mono font-label-xs text-on-surface-variant">
                              {g.accion_sugerida}
                            </span>
                            <span
                              className={`font-label-xs px-2 py-0.5 rounded-full ${
                                g.viabilidad_correccion === 'viable' ||
                                g.viabilidad_correccion === 'documentada'
                                  ? 'bg-emerald-500/15 text-emerald-800'
                                  : g.viabilidad_correccion === 'no_procede'
                                    ? 'bg-surface-container-high text-on-surface-variant'
                                    : 'bg-amber-500/15 text-amber-800'
                              }`}
                            >
                              {g.viabilidad_correccion}
                            </span>
                            {vigente ? (
                              <span className="font-label-xs text-on-surface-variant">vigente</span>
                            ) : g.accion_sugerida === 'sin_accion' ? (
                              // Sólo el intento ANTERIOR A LA REVISIÓN es eso: se hizo
                              // cuando la clasificación no estaba resuelta y el motor
                              // concluyó que no había nada que corregir.
                              <span className="font-label-xs text-on-surface-variant">
                                intento previo a revisión
                              </span>
                            ) : (
                              // Reevaluaciones posteriores: misma decisión, registrada
                              // otra vez. No son «previas», son anteriores.
                              <span className="font-label-xs text-on-surface-variant">
                                evaluación anterior
                              </span>
                            )}
                            <span className="ml-auto font-label-xs text-on-surface-variant">
                              {new Date(g.evaluado_en).toLocaleString('es-MX')}
                            </span>
                          </div>

                          <p className="font-label-xs text-on-surface-variant mt-1">
                            {g.comprobantes} comprobante(s) ·{' '}
                            <span className="tabular-nums">{dinero(g.total)}</span>
                          </p>

                          {/* La justificación se muestra UNA vez, no una por fila. */}
                          <p className="text-on-surface-variant mt-1">{g.justificacion}</p>

                          {/* Comprobantes cubiertos por esta misma decisión. */}
                          <details className="mt-1">
                            <summary className="font-label-xs text-on-surface-variant cursor-pointer">
                              Ver {g.comprobantes} comprobante(s)
                            </summary>
                            <ul className="mt-1 space-y-0.5">
                              {g.comprobantes_detalle.map((d) => (
                                <li
                                  key={d.cfdi_document_id}
                                  className="font-label-xs text-on-surface-variant"
                                >
                                  <span className="font-mono">{d.cfdi_type ?? '—'}</span>{' '}
                                  <InvoiceIdentity id={d.cfdi_document_id} uuid={d.uuid} date={d.fecha}/>{' '}
                                  {d.fecha ?? ''}{' '}
                                  <span className="tabular-nums">{dinero(d.total)}</span>
                                </li>
                              ))}
                            </ul>
                          </details>

                          <p className="font-label-xs text-on-surface-variant/80 mt-1">
                            SAT: {g.estado_sat ?? '—'} · declaración:{' '}
                            {g.declaracion_presentada === null
                              ? '—'
                              : g.declaracion_presentada
                                ? 'presentada'
                                : 'sin presentar'}{' '}
                            · plazo: {g.plazo_cancelacion_sat ?? '—'}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="grid grid-cols-2 gap-space-sm">
                    <label className="flex flex-col gap-1">
                      <span className="font-label-xs text-on-surface-variant">
                        Estado en el SAT
                      </span>
                      <select
                        value={estadoSat}
                        onChange={(e) =>
                          setEstadoSat(e.target.value as 'vigente' | 'cancelado' | 'desconocido')
                        }
                        className="px-space-sm py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-body-sm"
                      >
                        <option value="vigente">vigente</option>
                        <option value="cancelado">cancelado</option>
                        <option value="desconocido">desconocido</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="font-label-xs text-on-surface-variant">
                        Plazo de cancelación
                      </span>
                      <input
                        type="date"
                        value={plazoCancelacion}
                        onChange={(e) => setPlazoCancelacion(e.target.value)}
                        className="px-space-sm py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-body-sm"
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={declaracionPresentada}
                      onChange={(e) => setDeclaracionPresentada(e.target.checked)}
                    />
                    <span className="font-body-sm text-on-surface-variant">
                      La declaración del ejercicio ya se presentó
                    </span>
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="font-label-xs text-on-surface-variant">
                      Justificación (obligatoria)
                    </span>
                    <textarea
                      value={justificacionCorreccion}
                      onChange={(e) => setJustificacionCorreccion(e.target.value)}
                      rows={3}
                      placeholder="Con qué hechos se concluye, y qué se hará: reemitir o regularizar…"
                      className="px-space-sm py-2 rounded-lg bg-surface-container-lowest border border-outline-variant font-body-sm"
                    />
                  </label>
                  <button
                    onClick={() => void guardarCorreccion()}
                    disabled={
                      guardandoCorreccion || justificacionCorreccion.trim().length === 0
                    }
                    className="px-space-md py-2 rounded-lg bg-primary-container text-on-primary font-bold disabled:opacity-40"
                  >
                    {guardandoCorreccion ? 'Evaluando…' : 'Registrar evaluación'}
                  </button>
                  <p className="font-label-xs text-on-surface-variant">
                    No se cancela ningún comprobante desde aquí.
                  </p>
              </div>

              {/* Historial del grupo */}
              {historial.length > 0 && (
                <div className="pt-space-sm border-t border-outline-variant">
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant mb-1">
                    Historial ({historial.length} registro(s))
                  </p>
                  <ul className="space-y-2">
                    {historial.slice(0, 5).map((r) => (
                      <li
                        key={r.id}
                        className="p-space-sm rounded-lg bg-surface-container-high/30 font-body-sm"
                      >
                        <p>
                          <span className="font-label-xs text-on-surface-variant">
                            {new Date(r.revisado_en).toLocaleString('es-MX')} ·{' '}
                          </span>
                          {r.naturaleza_anterior ?? 'sin revisar'} →{' '}
                          <strong>{r.naturaleza_nueva}</strong>
                          {r.clave_sugerida ? ` · clave ${r.clave_sugerida}` : ''}
                        </p>
                        <p className="text-on-surface-variant mt-1">{r.justificacion}</p>
                        <p className="font-label-xs text-on-surface-variant/80 mt-1">
                          IVA exigible {dinero(r.importe_exigible_iva)} · ISR exigible{' '}
                          {dinero(r.importe_exigible_isr)}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div></InvoiceSummaryScope>
  );
}
