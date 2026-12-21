// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Bandeja unificada de CFDI (Entregable 1B.2-B)
 * ---------------------------------------------------------------------------
 * Herramienta de trabajo del contador: consulta comprobantes, examina conceptos y distingue
 * estado operativo, contable y fiscal. Usa la capa de datos existente, no un motor nuevo.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mesActual } from '@/kontia/lib/periodo';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard } from '@/kontia/components/ui/stats-card';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/kontia/components/ui/table';
import {
  cargarCfdisUnificados,
  cargarMetadataSinXml,
  type ResultadoBandejaCfdi,
  type MetadataSinXml,
} from '@/kontia/services/contabilidad/capaDatosCfdi';
import type { CfdiUnificado } from '@/kontia/services/contabilidad/adaptadorCfdi';
import { DescargaSatPanel } from '@/kontia/components/facturas/DescargaSatPanel';
import { generarPropuestasParaConceptos, listarCuentasCatalogo, persistirClasificacionesAprobadas, type CuentaCatalogo } from '@/kontia/services/contabilidad/clasificacionAsistidaService';
import { guardarReglaClasificacion } from '@/kontia/services/contabilidad/reglasClasificacionService';
import { construirPropuestasCfdiLote, contabilizarPropuestaCfdi } from '@/kontia/services/contabilidad/constructorPolizaCfdi';
import { cuentaEfectivaPropuesta, etiquetaCuentaPropuesta, sinNadaQueAplicarPropuesta, type PropuestaClasificacion, type DecisionConcepto } from '@/kontia/services/contabilidad/clasificacionAsistida';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { ComprobantesTabs } from '@/kontia/components/facturas/ComprobantesTabs';
import { Input, Select } from '@/kontia/components/ui/input';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });

const ETIQUETA_ESTADO: Record<string, string> = {
  no_descargado: 'Sin descargar', descargado: 'Descargado', importado: 'Importado', clasificado: 'Clasificado', conciliado: 'Conciliado',
  sin_poliza: 'Sin póliza', poliza_propuesta: 'Póliza propuesta', contabilizada: 'Contabilizada',
  pendiente_validacion: 'Fiscal pendiente', con_hallazgo: 'Con hallazgo', validado: 'Validado', determinado: 'Determinado',
};

const TONO_ESTADO: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  conciliado: 'success', contabilizada: 'success', validado: 'success', determinado: 'success',
  con_hallazgo: 'danger', sin_poliza: 'warning', pendiente_validacion: 'warning', no_descargado: 'neutral',
};

function finDeMes(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  return new Date(a, m, 0).toISOString().slice(0, 10);
}

const LIMITE_PAGINA = 25;

export default function BandejaCfdiPage() {
  const { activeOrganization, activeLegalEntityId, legalEntities } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [searchParams] = useSearchParams();
  const entidadParam = searchParams.get('entidad');
  const [entityId, setEntityId] = useState<string | null>(activeLegalEntityId ?? null);
  const [mes, setMes] = useState(mesActual());
  const [direccion, setDireccion] = useState<'emitida' | 'recibida' | ''>('recibida');
  const [uuid, setUuid] = useState('');
  const [resultado, setResultado] = useState<ResultadoBandejaCfdi | null>(null);
  const [metadata, setMetadata] = useState<MetadataSinXml[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [seleccionado, setSeleccionado] = useState<CfdiUnificado | null>(null);
  const [propuestas, setPropuestas] = useState<PropuestaClasificacion[]>([]);
  const [decisiones, setDecisiones] = useState<Map<string, DecisionConcepto>>(new Map());
  const [clasificando, setClasificando] = useState(false);
  const [mensajeClasificacion, setMensajeClasificacion] = useState<string | null>(null);
  // Catálogo de cuentas de la entidad (para mostrar la sugerencia completa y elegir cuenta).
  const [cuentasCatalogo, setCuentasCatalogo] = useState<CuentaCatalogo[]>([]);
  // Cuenta elegida por el usuario por propuesta (clave `${uuid}:${numero}` → cuenta id).
  // Si no hay elección, se usa la sugerencia de la propuesta. `null` es quitar la cuenta.
  const [cuentasElegidas, setCuentasElegidas] = useState<Map<string, string | null>>(new Map());
  // Propuestas cuya corrección se guardará como regla fija (contraparte + clave → cuenta).
  const [reglasAGuardar, setReglasAGuardar] = useState<Set<string>>(new Set());
  // Resuelve un id de cuenta a su código + nombre (para mostrar la sugerencia completa).
  const cuentaPorId = useMemo(
    () => new Map(cuentasCatalogo.map((c) => [c.id, c])),
    [cuentasCatalogo],
  );
  const [pagina, setPagina] = useState(0);
  // Ignora respuestas obsoletas: cambiar filtro o página mientras una consulta
  // está en vuelo no debe reemplazar el resultado correcto por uno viejo/vacío.
  const cargaActual = useRef(0);
  // Referencia a la sección del detalle: al abrirlo se desplaza la vista
  // hasta ella (se renderiza al final de la página).
  const detalleRef = useRef<HTMLElement>(null);
  // Selección múltiple para el lote (punto 3 del encargo).
  const [seleccionados, setSeleccionados] = useState<Set<string>>(new Set());

  // Al abrir el detalle de un CFDI, desplazar la vista hasta él. La sección se
  // renderiza al final de la página (debajo de la tabla y de «Descargar del
  // SAT»); sin este desplazamiento, tras pulsar «Ver detalle» la ventana se
  // queda arriba y parece que el botón no hace nada.
  useEffect(() => {
    if (!seleccionado) return;
    detalleRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [seleccionado]);

  const cargar = useCallback(async () => {
    if (!orgId || !entityId) return;
    const carga = ++cargaActual.current;
    setCargando(true);
    setError(null);
    try {
      const desde = mes ? `${mes}-01` : undefined;
      const hasta = mes ? finDeMes(mes) : undefined;
      const [res, meta] = await Promise.all([
        cargarCfdisUnificados({
          organizationId: orgId, legalEntityId: entityId, desde, hasta,
          cfdiType: undefined, direccion: direccion || undefined, uuid: uuid || undefined,
          limite: LIMITE_PAGINA, offset: pagina * LIMITE_PAGINA,
        }),
        cargarMetadataSinXml({ organizationId: orgId, legalEntityId: entityId, desde, hasta, limite: 200 }),
      ]);
      if (carga !== cargaActual.current) return;
      setResultado(res);
      setMetadata(meta.items);
    } catch (e) {
      if (carga === cargaActual.current) setError((e as Error).message);
    } finally {
      if (carga === cargaActual.current) setCargando(false);
    }
  }, [orgId, entityId, mes, direccion, uuid, pagina]);

  // Cambiar de período, dirección o UUID vuelve a la primera página.
  useEffect(() => { setPagina(0); setSeleccionados(new Set()); }, [entityId, mes, direccion, uuid]);
  // La selección vive por página: al pasar de página no se arrastran comprobantes que ya no se ven.
  useEffect(() => { setSeleccionados(new Set()); }, [pagina]);

  useEffect(() => {
    if (entidadParam && legalEntities.some((e) => e.id === entidadParam)) {
      setEntityId(entidadParam);
      return;
    }
    if (activeLegalEntityId) {
      setEntityId(activeLegalEntityId);
      return;
    }
    if (!orgId) return;
    let vivo = true;
    void (async () => {
      const { entities, activa, error: errorEmpresas } = await cargarEmpresasYActiva(orgId);
      if (!vivo) return;
      if (errorEmpresas) { setError(`No se pudieron cargar las empresas: ${errorEmpresas}. Reintenta; no significa que no tengas empresa registrada.`); setCargando(false); return; }
      const lista = entities.map((e) => e.id);
      const preferida = entidadParam && lista.includes(entidadParam) ? entidadParam : activa;
      if (preferida) setEntityId(preferida);
    })();
    return () => { vivo = false; };
  }, [orgId, activeLegalEntityId, entidadParam, legalEntities]);

  useEffect(() => { void cargar(); }, [cargar]);

  // Catálogo de cuentas de la entidad: se carga al tener entidad, para resolver la
  // cuenta sugerida (código + nombre) y poblar el selector de cuenta de cada propuesta.
  useEffect(() => {
    if (!orgId || !entityId) { setCuentasCatalogo([]); return; }
    let vivo = true;
    void (async () => {
      try {
        const lista = await listarCuentasCatalogo(orgId, entityId);
        if (vivo) setCuentasCatalogo(lista);
      } catch {
        if (vivo) setCuentasCatalogo([]);
      }
    })();
    return () => { vivo = false; };
  }, [orgId, entityId]);

  const indicadores = useMemo(() => {
    const items = resultado?.items ?? [];
    return {
      total: resultado?.total ?? 0,
      sinXml: metadata.length,
      sinContable: items.filter((c) => c.conceptos.some((x) => x.contable.cuentaId === null)).length,
      hallazgoFiscal: items.filter((c) => c.estadoCierre.fiscal === 'con_hallazgo').length,
      pendienteContabilizar: items.filter((c) => c.estadoCierre.contable !== 'contabilizada').length,
    };
  }, [resultado, metadata]);

  const totalPaginas = Math.max(1, Math.ceil((resultado?.total ?? 0) / LIMITE_PAGINA));

  const estadoBadge = (estado: string) => (
    <Badge variant={TONO_ESTADO[estado] ?? 'neutral'} size="sm">{ETIQUETA_ESTADO[estado] ?? estado}</Badge>
  );

  // Inicializa la cuenta elegida de cada propuesta con su sugerencia (si la tiene).
  // Sin sugerencia, la propuesta queda sin cuenta hasta que el usuario elija una.
  const inicializarCuentasElegidas = (props: PropuestaClasificacion[]) => {
    const elegidas = new Map<string, string | null>();
    for (const x of props) if (x.cuentaSugerida) elegidas.set(x.clave, x.cuentaSugerida);
    setCuentasElegidas(elegidas);
  };

  const generarPropuestas = async () => {
    if (!orgId || !entityId || !seleccionado) return;
    setClasificando(true);
    setMensajeClasificacion(null);
    try {
      const conceptos = seleccionado.conceptos.map((c) => ({
        cfdiUuid: seleccionado.uuid,
        numero: c.numero,
        claveProdServ: c.claveProdServ,
        descripcion: c.descripcion,
      }));
      const props = await generarPropuestasParaConceptos(orgId, entityId, conceptos);
      setPropuestas(props);
      setDecisiones(new Map());
      setReglasAGuardar(new Set());
      inicializarCuentasElegidas(props);
    } catch (e) {
      setMensajeClasificacion((e as Error).message);
    } finally {
      setClasificando(false);
    }
  };

  const generarPropuestasLote = async () => {
    if (!orgId || !entityId || seleccionados.size === 0) return;
    setClasificando(true);
    setMensajeClasificacion(null);
    try {
      const items = (resultado?.items ?? []).filter((c) => seleccionados.has(c.uuid));
      const conceptos = items.flatMap((c) =>
        c.conceptos.map((x) => ({ cfdiUuid: c.uuid, numero: x.numero, claveProdServ: x.claveProdServ, descripcion: x.descripcion }))
      );
      if (conceptos.length === 0) {
        setMensajeClasificacion('Los comprobantes seleccionados no tienen conceptos persistidos; no hay nada que clasificar.');
        return;
      }
      const props = await generarPropuestasParaConceptos(orgId, entityId, conceptos);
      setPropuestas(props);
      setDecisiones(new Map());
      setReglasAGuardar(new Set());
      inicializarCuentasElegidas(props);
      setMensajeClasificacion(
        `Se generaron ${props.length} propuesta(s) para ${items.length} comprobante(s). Revísalas y aplica las aprobadas.`
      );
    } catch (e) {
      setMensajeClasificacion((e as Error).message);
    } finally {
      setClasificando(false);
    }
  };

  const construirLote = async () => {
    if (!orgId || !entityId || seleccionados.size === 0) return;
    setClasificando(true);
    setMensajeClasificacion(null);
    try {
      const res = await construirPropuestasCfdiLote({
        organizationId: orgId,
        legalEntityId: entityId,
        cfdiUuids: [...seleccionados],
      });
      const detalle = res.errores.length
        ? ` ${res.errores.length} con error: ${res.errores.slice(0, 3).map((e) => e.mensaje).join(' · ')}`
        : '';
      setMensajeClasificacion(`Se construyeron ${res.construidas} propuesta(s).${detalle}`);
    } catch (e) {
      setMensajeClasificacion((e as Error).message);
    } finally {
      setClasificando(false);
    }
  };

  const contabilizarLote = async () => {
    if (!entityId || seleccionados.size === 0) return;
    setClasificando(true);
    setMensajeClasificacion(null);
    let ok = 0;
    const errores: string[] = [];
    for (const uuid of seleccionados) {
      try {
        await contabilizarPropuestaCfdi({ legalEntityId: entityId, cfdiUuid: uuid });
        ok++;
      } catch (e) {
        errores.push((e as Error).message);
      }
    }
    setMensajeClasificacion(
      `Se contabilizaron ${ok} propuesta(s).${errores.length ? ' Errores: ' + errores.slice(0, 2).join(' · ') : ''}`
    );
    setClasificando(false);
    void cargar();
  };

  const aplicarAprobadas = async () => {
    if (!orgId || !entityId) return;
    // La cuenta que se guarda es la elegida por el usuario en el selector;
    // si no cambió nada, es la sugerencia de la propuesta.
    const aprobadas = propuestas
      .filter((p) => decisiones.get(p.clave) === 'aprobar')
      .map((p) => ({
        propuesta: p,
        cuentaId: cuentaEfectivaPropuesta(cuentasElegidas.get(p.clave), p.cuentaSugerida),
      }));
    if (aprobadas.length === 0) { setMensajeClasificacion('Aprueba al menos una propuesta antes de aplicar.'); return; }
    setClasificando(true);
    setMensajeClasificacion(null);
    try {
      const r = await persistirClasificacionesAprobadas({
        organizationId: orgId,
        legalEntityId: entityId,
        aprobadas: aprobadas.map((x) => ({
          cfdiUuid: x.propuesta.cfdiUuid,
          numero: x.propuesta.numero,
          cuentaId: x.cuentaId,
          naturaleza: x.propuesta.naturalezaSugerida,
        })),
      });

      // Memoria contable: las correcciones marcadas se guardan como regla fija
      // (contraparte + clave → cuenta) para los próximos CFDI.
      const paraRegla = aprobadas.filter((x) =>
        reglasAGuardar.has(x.propuesta.clave) && x.cuentaId && x.propuesta.contraparteRfc
      );
      const resultadosReglas = await Promise.allSettled(paraRegla.map((x) =>
        guardarReglaClasificacion({
          organizationId: orgId,
          legalEntityId: entityId,
          contraparteRfc: x.propuesta.contraparteRfc as string,
          claveProdserv: x.propuesta.claveProdServ,
          cuentaId: x.cuentaId as string,
        })
      ));
      const reglasOk = resultadosReglas.filter((x) => x.status === 'fulfilled').length;
      const reglasError = resultadosReglas.length - reglasOk;

      setMensajeClasificacion(
        `Aplicadas ${r.actualizados} clasificación(es), ${r.auditados} auditoría(s).` +
        (paraRegla.length > 0 ? ` Reglas guardadas: ${reglasOk}${reglasError > 0 ? ` (${reglasError} con error)` : ''}.` : '') +
        (r.errores.length > 0 ? ` ${r.errores.length} error(es).` : '')
      );
      if (r.errores.length === 0 && reglasError === 0) {
        setPropuestas([]);
        setDecisiones(new Map());
        setCuentasElegidas(new Map());
        setReglasAGuardar(new Set());
        void cargar();
      }
    } catch (e) {
      setMensajeClasificacion((e as Error).message);
    } finally {
      setClasificando(false);
    }
  };

  return (
    <div className="space-y-5">
      <ComprobantesTabs />
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline-sm font-semibold">Facturas</h1>
          <p className="font-body-sm text-on-surface-variant">
            Consulta comprobantes, conceptos y pendientes (operativo · contable · fiscal).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="font-label-xs text-on-surface-variant" htmlFor="mes">Período</label>
          <Input id="mes" type="month" value={mes} onChange={(e) => setMes(e.target.value)} />
          <label className="font-label-xs text-on-surface-variant" htmlFor="tipo-cfdi">Dirección</label>
          <Select id="tipo-cfdi" aria-label="Dirección del comprobante" value={direccion} onChange={(e) => setDireccion(e.target.value as 'emitida' | 'recibida' | '')}>
            <option value="recibida">Recibidas</option>
            <option value="emitida">Emitidas</option>
            <option value="">Todas</option>
          </Select>
          <label className="font-label-xs text-on-surface-variant" htmlFor="uuid-cfdi">UUID</label>
          <Input id="uuid-cfdi" aria-label="Buscar por UUID" placeholder="UUID" value={uuid} onChange={(e) => setUuid(e.target.value)} />
          <button type="button" className="rounded-lg border border-outline-variant px-3 py-1.5 font-label-sm font-semibold" onClick={() => void cargar()}>Aplicar</button>
              <button type="button" className="rounded-lg border border-primary px-3 py-1.5 font-label-sm font-semibold text-primary disabled:opacity-40" disabled={seleccionados.size === 0 || clasificando} onClick={() => void generarPropuestasLote()}>Generar propuestas ({seleccionados.size} de la página)</button>
              <button type="button" className="rounded-lg border border-emerald-600 px-3 py-1.5 font-label-sm font-semibold text-emerald-700 disabled:opacity-40" disabled={seleccionados.size === 0 || clasificando} onClick={() => void construirLote()}>Construir propuestas ({seleccionados.size} de la página)</button>
              <button type="button" className="rounded-lg bg-emerald-700 px-3 py-1.5 font-label-sm font-semibold text-white disabled:opacity-40" disabled={seleccionados.size === 0 || clasificando} onClick={() => void contabilizarLote()}>Contabilizar ({seleccionados.size})</button>
        </div>
      </header>

      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}
      {cargando && <p role="status" aria-live="polite" className="font-body-sm text-on-surface-variant">Cargando bandeja…</p>}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <StatsCard titulo="Comprobantes" valor={String(indicadores.total)} detalle="del período" tono="neutral" icono="receipt_long" />
        <StatsCard titulo="Sin XML" valor={String(indicadores.sinXml)} detalle="metadata sin comprobante" tono="warning" icono="cloud_off" />
        <StatsCard titulo="Sin cuenta contable" valor={String(indicadores.sinContable)} detalle="de la página actual" tono="warning" icono="account_tree" />
        <StatsCard titulo="Con hallazgo fiscal" valor={String(indicadores.hallazgoFiscal)} detalle="de la página actual" tono="negative" icono="gavel" />
        <StatsCard titulo="Pendientes de contabilizar" valor={String(indicadores.pendienteContabilizar)} detalle="de la página actual" tono="neutral" icono="edit_note" />
      </section>

      {orgId && entityId && (
        <DescargaSatPanel
          organizationId={orgId}
          legalEntityId={entityId}
          onCompleted={() => void cargar()}
        />
      )}

      <section className="rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-sm">Comprobantes</p>
        {resultado && resultado.total > 0 && (
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="font-body-sm text-on-surface-variant">
              Mostrando {resultado.items.length} de {resultado.total} comprobantes
              {totalPaginas > 1 ? ` · página ${pagina + 1} de ${totalPaginas}` : ''}
              {direccion ? ` · ${direccion === 'emitida' ? 'emitidas' : 'recibidas'}` : ''}
              {mes ? ` · ${mes}` : ''}.
            </p>
            {totalPaginas > 1 && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="rounded-lg border border-outline-variant px-3 py-1 font-label-sm font-semibold disabled:opacity-40"
                  disabled={pagina === 0 || cargando}
                  onClick={() => setPagina((p) => Math.max(0, p - 1))}
                >
                  ← Anterior
                </button>
                <button
                  type="button"
                  className="rounded-lg border border-outline-variant px-3 py-1 font-label-sm font-semibold disabled:opacity-40"
                  disabled={pagina + 1 >= totalPaginas || cargando}
                  onClick={() => setPagina((p) => Math.min(totalPaginas - 1, p + 1))}
                >
                  Siguiente →
                </button>
              </div>
            )}
          </div>
        )}
        <div className="mt-2 overflow-x-auto">
          <Table>
            <TableHeader><TableRow>
              <TableHead className="w-8"><input type="checkbox" aria-label="Seleccionar los comprobantes de la página" checked={(resultado?.items?.length ?? 0) > 0 && (resultado?.items ?? []).every((c) => seleccionados.has(c.uuid))} onChange={(e) => setSeleccionados(e.target.checked ? new Set((resultado?.items ?? []).map((c) => c.uuid)) : new Set())} /></TableHead><TableHead>Fecha</TableHead><TableHead>UUID</TableHead><TableHead>Emisor/Receptor</TableHead>
              <TableHead>Total</TableHead><TableHead>XML</TableHead><TableHead>Operativo</TableHead>
              <TableHead>Contable</TableHead><TableHead>Fiscal</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {(resultado?.items ?? []).map((c) => (
                <TableRow key={c.uuid} className="cursor-pointer" onClick={() => setSeleccionado(c)}>
                  <TableCell onClick={(e) => e.stopPropagation()}><input type="checkbox" aria-label={`Seleccionar ${c.uuid}`} checked={seleccionados.has(c.uuid)} onChange={(e) => setSeleccionados((prev) => { const s = new Set(prev); if (e.target.checked) s.add(c.uuid); else s.delete(c.uuid); return s; })} /></TableCell>
                  <TableCell className="font-mono">{c.fecha ?? '—'}</TableCell>
                  <TableCell className="font-mono text-xs">{c.uuid.slice(0, 13)}… <button type="button" className="font-label-xs text-primary underline" aria-label={`Ver detalle del CFDI ${c.uuid}`} onClick={(e) => { e.stopPropagation(); setSeleccionado(c); }}>Ver detalle</button></TableCell>
                  <TableCell className="max-w-[220px] truncate" title={direccion === 'emitida' ? (c.receptor.nombre ?? c.receptor.rfc) : (c.emisor.nombre ?? c.emisor.rfc)}>{direccion === 'emitida' ? c.receptor.nombre ?? c.receptor.rfc : c.emisor.nombre ?? c.emisor.rfc}</TableCell>
                  <TableCell className="text-right tabular-nums">{dinero(c.total)}</TableCell>
                  <TableCell>{c.tieneXml ? '✓ con XML' : '— sin XML'}{c.cancelado && ' · cancelado'}{c.sustituidoPor && ' · sust.'}</TableCell>
                  <TableCell>{estadoBadge(c.estadoCierre.operativo)}</TableCell>
                  <TableCell>{estadoBadge(c.estadoCierre.contable)}</TableCell>
                  <TableCell>{estadoBadge(c.estadoCierre.fiscal)}</TableCell>
                </TableRow>
              ))}
              {(resultado?.items ?? []).length === 0 && !cargando && (
                <TableRow><TableCell colSpan={9} className="text-center text-on-surface-variant">Sin comprobantes en el período.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </section>

      {seleccionado && (
        <section ref={detalleRef} className="rounded-xl border border-outline-variant p-space-md">
          <div className="flex items-center justify-between">
            <p className="font-label-sm">Detalle · {seleccionado.uuid}</p>
            <button className="font-label-xs text-primary underline" onClick={() => setSeleccionado(null)}>Cerrar</button>
          </div>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            {seleccionado.emisor.nombre ?? seleccionado.emisor.rfc} → {seleccionado.receptor.nombre ?? seleccionado.receptor.rfc} · {seleccionado.moneda}
            {' · '}Subtotal {dinero(seleccionado.subtotal)} · Total {dinero(seleccionado.total)}
          </p>
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>#</TableHead><TableHead>Clave</TableHead><TableHead>Descripción</TableHead>
                <TableHead className="text-right">Importe</TableHead><TableHead className="text-right">IVA</TableHead>
                <TableHead>Contable</TableHead><TableHead>Fiscal</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {seleccionado.conceptos.map((x) => (
                  <TableRow key={x.numero}>
                    <TableCell>{x.numero}</TableCell>
                    <TableCell className="font-mono text-xs">{x.claveProdServ}</TableCell>
                    <TableCell>{x.descripcion}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(x.importe)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(x.iva)}</TableCell>
                    <TableCell>
                      {x.contable.cuentaId ? (
                        <span className="font-label-xs">cuenta {x.contable.cuentaId.slice(0, 8)} · {x.contable.deducible === false ? 'no deducible' : 'deducible'} · {x.contable.contabilizado ? 'contabilizada' : 'sin póliza'}</span>
                      ) : <span className="text-on-surface-variant font-label-xs">sin cuenta</span>}
                    </TableCell>
                    <TableCell>
                      {x.fiscal.naturaleza ? <span className="font-label-xs">{x.fiscal.naturaleza}{x.fiscal.conHallazgo ? ' · hallazgo' : ''}</span> : <span className="text-on-surface-variant font-label-xs">pendiente</span>}
                    </TableCell>
                  </TableRow>
                ))}
                {seleccionado.conceptos.length === 0 && (
                  <TableRow><TableCell colSpan={7} className="text-center text-on-surface-variant">Sin conceptos recuperados.</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>

          <div className="mt-3 border-t border-outline-variant pt-3">
            <div className="flex items-center justify-between">
              <p className="font-label-sm">Clasificación asistida</p>
              <button className="rounded-lg border border-outline-variant px-3 py-1.5 font-label-sm font-semibold disabled:opacity-50" disabled={clasificando} onClick={() => void generarPropuestas()}>
                {clasificando ? 'Generando…' : 'Generar propuestas'}
              </button>
            </div>
            {mensajeClasificacion && <p role="status" className="mt-2 font-body-sm text-on-surface-variant">{mensajeClasificacion}</p>}
            {propuestas.length > 0 && (
              <div className="mt-2 space-y-2">
                {(() => {
                  const conCuenta = propuestas.filter((p) => p.cuentaSugerida !== null).length;
                  const porMemoria = propuestas.filter((p) =>
                    p.contableOrigen === 'regla' || p.contableOrigen === 'historial' || p.contableOrigen === 'confirmada'
                  ).length;
                  const pct = Math.round((conCuenta / propuestas.length) * 100);
                  return (
                    <p className="font-label-xs text-on-surface-variant">
                      {conCuenta} de {propuestas.length} concepto(s) llegaron con cuenta sugerida ({pct} %) ·
                      {' '}{porMemoria} por memoria contable.
                    </p>
                  );
                })()}
                {cuentasCatalogo.length === 0 && (
                  <p role="status" className="font-body-sm text-amber-700">No se pudo cargar el catálogo de cuentas de la entidad; no se puede elegir cuenta. Recarga la bandeja e inténtalo de nuevo.</p>
                )}
                {propuestas.map((p) => {
                  const decision = decisiones.get(p.clave);
                  // Cuenta efectiva: la elegida por el usuario, o la sugerencia si no cambió nada.
                  const cuentaId = cuentaEfectivaPropuesta(cuentasElegidas.get(p.clave), p.cuentaSugerida);
                  const cuenta = cuentaId ? cuentaPorId.get(cuentaId) : undefined;
                  const etiquetaCuenta = etiquetaCuentaPropuesta(cuenta, cuentaId);
                  const origenContable = p.contableOrigen === 'regla' ? 'regla fija'
                    : p.contableOrigen === 'regla_contable' ? 'gasto vs activo'
                    : p.contableOrigen === 'historial' ? 'historial'
                    : p.contableOrigen === 'confirmada' ? 'confirmada' : null;
                  // Destino gasto/activo: aviso para el contador (no impone cuenta por sí solo).
                  const destino = p.gastoActivo && p.gastoActivo.destino !== 'gasto' ? p.gastoActivo : null;
                  // Sin cuenta y sin naturaleza no hay nada que aplicar: aprobar no haría nada.
                  const sinNadaQueAplicar = sinNadaQueAplicarPropuesta(cuentaId, p.naturalezaSugerida);
                  return (
                    <div key={p.clave} className="flex flex-wrap items-center gap-2 rounded-lg border border-outline-variant p-2">
                      <span className="font-mono text-xs text-on-surface-variant">#{p.numero}</span>
                      <span className="flex-1 font-body-sm">
                        Cuenta: <b>{etiquetaCuenta}</b>
                        {origenContable && <span className="text-on-surface-variant"> · {origenContable}</span>}
                        {' · '}Fiscal: <b>{p.naturalezaSugerida ?? 'pendiente'}</b>
                        {p.requiereRevision && <span className="ml-1 text-amber-700">· revisar</span>}
                        {destino && (
                          <span className={`ml-1 ${destino.destino === 'activo' ? 'text-sky-700' : 'text-amber-700'}`}>
                            · {destino.destino === 'activo' ? 'activo' : 'revisar activo'}: {destino.motivo}
                          </span>
                        )}
                      </span>
                      <label className="font-label-xs text-on-surface-variant">Cuenta contable
                        <Select
                          aria-label={`Cuenta contable para el concepto ${p.numero} del CFDI ${p.cfdiUuid.slice(0, 13)}`}
                          value={cuentaId ?? ''}
                          disabled={clasificando || cuentasCatalogo.length === 0}
                          onChange={(e) => {
                            const v = e.target.value;
                            setCuentasElegidas((prev) => {
                              const next = new Map(prev);
                              next.set(p.clave, v || null);
                              return next;
                            });
                          }}
                        >
                          <option value="">— Elegir cuenta —</option>
                          {cuentasCatalogo.map((c) => (
                            <option key={c.id} value={c.id}>{c.code} · {c.name}</option>
                          ))}
                        </Select>
                      </label>
                      {p.contraparteRfc && (
                        <label
                          className="flex items-center gap-1 font-label-xs text-on-surface-variant"
                          title={`Guardar regla: ${p.contraparteRfc} + ${p.claveProdServ} → la cuenta elegida`}
                        >
                          <input
                            type="checkbox"
                            checked={reglasAGuardar.has(p.clave)}
                            disabled={clasificando || !cuentaId}
                            onChange={(e) => setReglasAGuardar((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(p.clave);
                              else next.delete(p.clave);
                              return next;
                            })}
                          />
                          Regla {p.contraparteRfc} + {p.claveProdServ}
                        </label>
                      )}
                      <button className={`rounded px-2 py-1 font-label-xs disabled:opacity-40 ${decision === 'aprobar' ? 'bg-emerald-100 text-emerald-800' : 'border'}`} disabled={clasificando || sinNadaQueAplicar} onClick={() => setDecisiones(new Map(decisiones).set(p.clave, 'aprobar'))}>Aprobar</button>
                      <button className={`rounded px-2 py-1 font-label-xs ${decision === 'rechazar' ? 'bg-rose-100 text-rose-800' : 'border'}`} onClick={() => setDecisiones(new Map(decisiones).set(p.clave, 'rechazar'))}>Rechazar</button>
                    </div>
                  );
                })}
                <button className="rounded-lg border border-outline-variant px-3 py-1.5 font-label-sm font-semibold disabled:opacity-50" disabled={clasificando} onClick={() => void aplicarAprobadas()}>
                  Aplicar aprobadas ({[...decisiones.values()].filter((d) => d === 'aprobar').length})
                </button>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
