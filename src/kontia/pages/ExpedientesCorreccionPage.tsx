import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, Filter, FolderOpen, History, Info, RefreshCw } from 'lucide-react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import {
  agruparExpedientesPorEntidad,
  estadoPlazo,
  listarExpedientesAbiertos,
  listarExpedientesCerrados,
  listarResponsablesExpedientes,
  resumirExpedientes,
  type ExpedienteResumen,
} from '@/kontia/services/cfdiExpediente';
import { Page, PageHeader } from '@/kontia/components/ui/page';
import { Panel, PanelHeader } from '@/kontia/components/ui/panel';
import { Alert } from '@/kontia/components/ui/alert';
import { EmptyState } from '@/kontia/components/ui/empty-state';
import { LoadingState } from '@/kontia/components/ui/loading';
import { ReporteExport } from '@/kontia/components/reportes/ReporteExport';
import { generarPdfCarteraExpedientes } from '@/kontia/services/pdfCartera';

const input = 'mt-1 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 text-xs';
const field = 'rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 text-xs';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });
const money = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const estadoLabel = (e: string) => e === 'abierto' ? 'Abierto' : e === 'en_proceso' ? 'En proceso' : e === 'corregido' ? 'Corregido' : 'Descartado';

type Vista = 'abiertos' | 'historico';

export default function ExpedientesCorreccionPage() {
  const { activeOrganization, legalEntities } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [vista, setVista] = useState<Vista>('abiertos');
  const [entidad, setEntidad] = useState('');
  const [busqueda, setBusqueda] = useState('');
  const [estado, setEstado] = useState('todos');
  const [soloVencidos, setSoloVencidos] = useState(false);
  const [responsable, setResponsable] = useState('');

  const query = useQuery({
    queryKey: ['cfdi-expedientes-bandeja', orgId, entidad, vista],
    enabled: Boolean(orgId),
    retry: false,
    queryFn: () => vista === 'abiertos'
      ? listarExpedientesAbiertos(orgId!, entidad || null)
      : listarExpedientesCerrados(orgId!, entidad || null),
  });

  const responsablesQuery = useQuery({ queryKey: ['cfdi-expedientes-responsables', orgId], enabled: Boolean(orgId), retry: false, queryFn: () => listarResponsablesExpedientes(orgId!) });
  const responsables = responsablesQuery.data ?? [];

  const filas = useMemo(() => {
    const q = busqueda.trim().toUpperCase();
    return (query.data ?? []).filter((r) => {
      const plazo = estadoPlazo(r.fechaCompromiso, today());
      if (estado !== 'todos' && r.estado !== estado) return false;
      if (responsable && r.responsableUserId !== responsable) return false;
      if (vista === 'abiertos' && soloVencidos && plazo !== 'vencido') return false;
      if (!q) return true;
      return [r.uuid, r.entidadRfc, r.entidadNombre, r.receptor ?? '', r.responsableUserId ?? ''].join(' ').toUpperCase().includes(q);
    });
  }, [query.data, busqueda, estado, soloVencidos, vista, responsable]);

  const resumen = resumirExpedientes(query.data ?? [], today());
  const cartera = useMemo(() => agruparExpedientesPorEntidad(query.data ?? [], today()).slice(0, 8), [query.data]);
  const filasExport: Array<Array<string | number>> = [['Cliente', 'RFC', 'UUID', 'Fecha CFDI', 'Importe', 'Método', 'Forma', 'Prioridad', 'Responsable', 'Plazo/Cierre', 'Estado'], ...filas.map((r) => [r.entidadNombre || r.receptor || '', r.entidadRfc, r.uuid, r.fechaCfdi, r.total, r.metodoPago ?? '', r.formaPago ?? '', r.prioridad, r.responsableNombre ?? r.responsableUserId ?? 'Sin asignar', vista === 'abiertos' ? (r.fechaCompromiso ?? 'Sin plazo') : (r.cerradoEn ?? r.actualizadoEn ?? '').slice(0, 10), estadoLabel(r.estado)])];
  const carteraExport: Array<Array<string | number>> = [['Cliente', 'RFC', 'Expedientes', 'Vencidos', 'Corregidos', 'Importe observado'], ...cartera.map((g) => [g.nombre || g.rfc, g.rfc, g.total, g.vencidos, g.corregidos, g.monto])];
  const corregidos = (query.data ?? []).filter((r) => r.estado === 'corregido').length;
  const descartados = (query.data ?? []).filter((r) => r.estado === 'descartado').length;

  if (!orgId) return <Page><PageHeader title="Expedientes fiscales" description="Correcciones documentales." /><Alert tone="warning" title="Sin organización">Selecciona una organización para consultar sus expedientes.</Alert></Page>;

  return (
    <Page>
      <PageHeader
        title="Expedientes fiscales"
        description={vista === 'abiertos' ? 'Comprobantes con corrección pendiente, responsables y plazos internos.' : 'Histórico de expedientes corregidos y descartados, con evidencia y bitácora.'}
        actions={<button className={field} disabled={query.isFetching} onClick={() => void query.refetch()}><RefreshCw size={14} className={query.isFetching ? 'mr-1 inline animate-spin' : 'mr-1 inline'} />Actualizar</button>}
      />

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Vista de expedientes">
        <button role="tab" aria-selected={vista === 'abiertos'} className={field + (vista === 'abiertos' ? ' bg-primary text-on-primary' : '')} onClick={() => { setVista('abiertos'); setEstado('todos'); setSoloVencidos(false); }}><FolderOpen size={14} className="mr-1 inline" />Abiertos</button>
        <button role="tab" aria-selected={vista === 'historico'} className={field + (vista === 'historico' ? ' bg-primary text-on-primary' : '')} onClick={() => { setVista('historico'); setEstado('todos'); setSoloVencidos(false); }}><History size={14} className="mr-1 inline" />Histórico</button>
      </div>

      {query.error && <Alert tone="danger" title="No se pudo cargar la bandeja">{query.error.message}. No se interpreta como ausencia de expedientes.</Alert>}

      {vista === 'abiertos' ? (
        <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Indicadores de expedientes abiertos">
          <Metric title="Expedientes abiertos" value={String(query.data?.length ?? 0)} icon={<FolderOpen size={16} />} detail="En proceso o abiertos" />
          <Metric title="Plazos vencidos" value={String(resumen.vencidos)} icon={<AlertTriangle size={16} />} detail="Fecha compromiso anterior a hoy" tone="danger" />
          <Metric title="Hoy / próximos 7 días" value={String(resumen.proximos)} icon={<CalendarClock size={16} />} detail="Requieren atención" tone="warning" />
          <Metric title="Importe observado" value={money(resumen.monto)} icon={<Filter size={16} />} detail="No es una deuda determinada" />
        </section>
      ) : (
        <section className="grid gap-3 sm:grid-cols-3" aria-label="Indicadores del histórico">
          <Metric title="Expedientes históricos" value={String(query.data?.length ?? 0)} icon={<History size={16} />} detail="Cerrados y descartados" />
          <Metric title="Corregidos" value={String(corregidos)} icon={<CheckCircle2 size={16} />} detail="Con corrección registrada" tone="success" />
          <Metric title="Importe involucrado" value={money(resumen.monto)} icon={<Filter size={16} />} detail="No es una deuda determinada" />
        </section>
      )}

      <Panel>
        <div className="flex flex-wrap items-end gap-2 p-3">
          <label className="text-xs font-medium text-slate-600">Entidad<select className={input} value={entidad} onChange={(e) => setEntidad(e.target.value)}><option value="">Todas las entidades</option>{legalEntities.map((e) => <option key={e.id} value={e.id}>{e.rfc} · {e.legal_name}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Estado<select className={field} value={estado} onChange={(e) => setEstado(e.target.value)}><option value="todos">Todos</option>{vista === 'abiertos' ? <><option value="abierto">Abierto</option><option value="en_proceso">En proceso</option></> : <><option value="corregido">Corregido</option><option value="descartado">Descartado</option></>}</select></label>
          <label className="text-xs font-medium text-slate-600">Responsable<select className={field} value={responsable} onChange={(e) => setResponsable(e.target.value)}><option value="">Todos</option>{responsables.map((m) => <option key={m.userId} value={m.userId}>{m.fullName}</option>)}</select></label>
          <label className="text-xs font-medium text-slate-600">Buscar<input className={field} value={busqueda} onChange={(e) => setBusqueda(e.target.value)} placeholder="RFC, cliente, UUID…" /></label>
          {vista === 'abiertos' && <label className="flex items-center gap-2 text-xs font-medium text-slate-600"><input type="checkbox" checked={soloVencidos} onChange={(e) => setSoloVencidos(e.target.checked)} />Sólo vencidos</label>}
          <span className="ml-auto text-xs text-slate-500">{vista === 'abiertos' ? resumen.alta + ' de prioridad alta' : descartados + ' descartados'}</span>
        </div>
      </Panel>

      {query.isLoading ? <LoadingState label="Cargando expedientes…" /> : (
        <Panel>
          <PanelHeader title={vista === 'abiertos' ? 'Expedientes en curso' : 'Expedientes cerrados'} description={filas.length + ' de ' + (query.data?.length ?? 0) + ' expediente(s).'} actions={<ReporteExport filas={filasExport} nombre={'expedientes-' + vista + '-' + today()} hoja="Expedientes" disabled={!filas.length} />} />
          {filas.length === 0 ? <EmptyState title="Sin expedientes para estos filtros" description={vista === 'abiertos' ? 'Crea un expediente desde la revisión fiscal de un CFDI con observaciones.' : 'Aún no hay expedientes corregidos o descartados en esta selección.'} /> : (
            <div className="overflow-auto">
              <table className="portfolio-table">
                <thead><tr><th>Cliente / CFDI</th><th>Importe</th><th>Método</th><th>Prioridad</th><th>Responsable</th><th>{vista === 'abiertos' ? 'Plazo' : 'Cierre'}</th><th>Estado</th><th></th></tr></thead>
                <tbody>{filas.map((r) => <FilaExpediente key={r.id} r={r} historico={vista === 'historico'} />)}</tbody>
              </table>
            </div>
          )}
        </Panel>
      )}

      {cartera.length > 0 && (
        <Panel>
          <PanelHeader title="Cartera por cliente" description="Concentración de expedientes en la vista actual; ordenada por vencidos y monto." actions={<ReporteExport filas={carteraExport} nombre={'cartera-expedientes-' + today()} hoja="Cartera" disabled={!cartera.length} pdf={async () => { const bytes = generarPdfCarteraExpedientes({ organizacion: activeOrganization?.name ?? '', entidad: entidad ? (legalEntities.find((e) => e.id === entidad)?.rfc ?? 'Entidad') : 'Todas las entidades', vista: vista === 'abiertos' ? 'Expedientes abiertos' : 'Histórico', generadoEn: today() }, resumen, cartera.map((g) => ({ cliente: g.nombre, rfc: g.rfc, total: g.total, vencidos: g.vencidos, corregidos: g.corregidos, monto: g.monto })), filas.map((r) => ({ cliente: r.entidadNombre || r.receptor || 'Sin nombre', rfc: r.entidadRfc, importe: r.total, metodo: r.metodoPago ?? '', forma: r.formaPago ?? '', prioridad: r.prioridad, responsable: r.responsableNombre ?? r.responsableUserId ?? 'Sin asignar', plazo: vista === 'abiertos' ? (r.fechaCompromiso ?? 'Sin plazo') : (r.cerradoEn ?? r.actualizadoEn ?? '').slice(0, 10), estado: estadoLabel(r.estado) }))); return new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' }); }} />} />
          <div className="overflow-auto">
            <table className="portfolio-table">
              <thead><tr><th>Cliente</th><th>Expedientes</th><th>Vencidos</th><th>Corregidos</th><th>Importe observado</th></tr></thead>
              <tbody>{cartera.map((g) => <tr key={g.rfc || g.nombre}><td><strong>{g.nombre || g.rfc}</strong><small>{g.rfc}</small></td><td>{g.total}</td><td className={g.vencidos ? 'text-error' : ''}>{g.vencidos}</td><td>{g.corregidos}</td><td>{money(g.monto)}</td></tr>)}</tbody>
            </table>
          </div>
        </Panel>
      )}

      <aside className="report-notice"><InfoIcon /><div><strong>Bandeja interna</strong><p>Los plazos son compromisos del despacho, no vencimientos legales automáticos. Los importes observados no son una deuda determinada. Abre el CFDI para ver el riesgo y la evidencia.</p></div></aside>
    </Page>
  );
}

function Metric({ title, value, icon, detail, tone }: { title: string; value: string; icon: ReactNode; detail: string; tone?: 'danger' | 'warning' | 'success' }) {
  const color = tone === 'danger' ? 'text-error' : tone === 'warning' ? 'text-warning' : tone === 'success' ? 'text-success' : '';
  return <article className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><div className="flex items-center justify-between text-xs text-on-surface-variant"><span>{title}</span>{icon}</div><strong className={'mt-1 block text-2xl ' + color}>{value}</strong><small className="text-xs text-on-surface-variant">{detail}</small></article>;
}

function InfoIcon() {
  return <Info size={18} className="text-on-surface-variant" aria-hidden="true" />;
}

function FilaExpediente({ r, historico }: { r: ExpedienteResumen; historico: boolean }) {
  const plazo = estadoPlazo(r.fechaCompromiso, today());
  return (
    <tr>
      <td><strong>{r.entidadNombre || r.receptor || 'Sin nombre'}</strong><small>{r.entidadRfc} · {r.uuid.slice(0, 8)}… · {r.fechaCfdi}</small></td>
      <td>{money(r.total)}</td>
      <td>{r.metodoPago ?? '—'} / {r.formaPago ?? '—'}</td>
      <td><span className={'portfolio-pill ' + (r.prioridad === 'alta' ? 'overdue' : r.prioridad === 'media' ? 'review' : 'settled')}>{r.prioridad}</span></td>
      <td className="text-xs">{r.responsableNombre ?? (r.responsableUserId ? r.responsableUserId.slice(0, 8) + '…' : 'Sin asignar')}</td>
      <td className={!historico && plazo === 'vencido' ? 'text-error' : plazo === 'hoy' || plazo === 'proximo' ? 'text-warning' : ''}><span className="text-xs">{historico ? (r.cerradoEn ?? r.actualizadoEn ?? 'Sin fecha').slice(0, 10) : (r.fechaCompromiso ?? 'Sin plazo')}</span><small>{!historico && (plazo === 'vencido' ? 'Vencido' : plazo === 'hoy' ? 'Hoy' : plazo === 'proximo' ? 'Próximo' : '')}</small></td>
      <td><span className={'portfolio-pill ' + (r.estado === 'corregido' ? 'settled' : 'review')}>{estadoLabel(r.estado)}</span></td>
      <td><Link className="portfolio-link" to={'/reportes/cfdi-emitidos?cfdi=' + encodeURIComponent(r.uuid)}>Abrir CFDI</Link></td>
    </tr>
  );
}
