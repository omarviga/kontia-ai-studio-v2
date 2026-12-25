// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Pulso de negocio (Inicio)
 * ---------------------------------------------------------------------------
 * Una sola llamada a la RPC `dashboard_pulse` alimenta:
 *   A. Posición financiera: bancos, CxC, CxP, resultado del mes.
 *   B. Requiere tu atención: alertas priorizadas con acción directa.
 *   C. Actividad reciente: eventos de auditoría traducidos a lenguaje humano.
 *
 * Si una KPI viene en cero, muestra $0.00 con el botón de importación correspondiente.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, ChevronRight, Circle, CircleDollarSign, RefreshCw, ShieldCheck } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { ESTADOS, PendingFollowup } from '@/kontia/components/PendingFollowup';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import { Alert } from '@/kontia/components/ui/alert';
import { EmptyState } from '@/kontia/components/ui/empty-state';
import { LoadingState } from '@/kontia/components/ui/loading';
import { Page, PageHeader } from '@/kontia/components/ui/page';
import { Panel, PanelBody, PanelHeader } from '@/kontia/components/ui/panel';
import AdvancedStats from '@/kontia/components/ui/advanced-stats';
import { RecentActivity, type ItemActividad } from '@/kontia/components/ui/recent-activity';
import {
  cargarPulso,
  construirBandejaPendientes,
  formatearHace,
  traducirEvento,
  etiquetaPeriodo,
  textoComparativo,
  type PulsoNegocio,
  type SeveridadAlerta,
} from '@/kontia/services/dashboardPulseService';
import { cargarVencimientos, fechaVencimientos } from '@/kontia/services/cargarVencimientos';

const dinero = (n: number) =>
  Number(n || 0).toLocaleString('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const SEVERIDAD: Record<
  SeveridadAlerta,
  { barra: string; fondo: string; borde: string; etiqueta: string }
> = {
  error: {
    barra: 'bg-error',
    fondo: 'bg-error-container/30',
    borde: 'border-error/20',
    etiqueta: 'Urgente',
  },
  warning: {
    barra: 'bg-warning',
    fondo: 'bg-warning-container/40',
    borde: 'border-warning/20',
    etiqueta: 'Revisar',
  },
  info: {
    barra: 'bg-info',
    fondo: 'bg-info-container/40',
    borde: 'border-info/20',
    etiqueta: 'Pendiente',
  },
};

const ICONO_EVENTO: Record<string, { icono: string; tono: ItemActividad['tono'] }> = {
  match_approved: { icono: 'sync_alt', tono: 'success' },
  match_rejected: { icono: 'sync_disabled', tono: 'warning' },
  bank_sync_completed: { icono: 'account_balance', tono: 'info' },
  bank_connection_created: { icono: 'link', tono: 'info' },
  bank_connection_revoked: { icono: 'link_off', tono: 'warning' },
  cfdi_imported: { icono: 'receipt_long', tono: 'info' },
  journal_posted: { icono: 'menu_book', tono: 'success' },
  journal_imported: { icono: 'menu_book', tono: 'info' },
  journal_reversed: { icono: 'undo', tono: 'warning' },
  period_closed: { icono: 'lock_clock', tono: 'success' },
  period_reopened: { icono: 'lock_open', tono: 'warning' },
  payroll_disbursement_reconciled: { icono: 'groups', tono: 'success' },
  tax_calculation_registered: { icono: 'calculate', tono: 'info' },
  tax_calculation_recalculated: { icono: 'calculate', tono: 'info' },
  diot_generated: { icono: 'description', tono: 'success' },
};

export function DashboardPage() {
  const { activeOrganization, activeRole, user, canView, canAccessEntity } = useAuth();
  const [pulso, setPulso] = useState<PulsoNegocio | null>(null);
  const [searchParams] = useSearchParams();
  const entidadSolicitada = searchParams.get('entidad');
  const periodoInicial = searchParams.get('periodo');
  const cargaActual = useRef(0);
  const [entidadId, setEntidadId] = useState<string | null>(null);
  const [entidadNombre, setEntidadNombre] = useState('');
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [periodo, setPeriodo] = useState<string | null>(null);
  const [actualizando, setActualizando] = useState(false);
  const orgId = activeOrganization?.id;
  const [soloMios, setSoloMios] = useState(false);
  const puedeConsultarSeguimiento = Boolean(user && entidadId && canAccessEntity(entidadId));
  const puedeEditarSeguimiento = Boolean(entidadId && canAccessEntity(entidadId, true) && ['owner', 'admin'].includes(activeRole ?? ''));
  const asignados = useQuery({
    queryKey: ['pending-followup-assigned', user?.id, entidadId],
    enabled: puedeConsultarSeguimiento,
    retry: false,
    queryFn: async () => {
      const { data, error } = await getSupabase().from('dashboard_pending_followups')
        .select('pending_key,assignee_user_id,progress,commitment_date')
        .eq('legal_entity_id', entidadId!)
        .order('pending_key');
      if (error) throw error;
      return data;
    },
  });
  const responsables = useQuery({
    queryKey: ['pending-followup-members', user?.id, orgId, entidadId],
    enabled: puedeConsultarSeguimiento && puedeEditarSeguimiento,
    retry: false,
    queryFn: async () => {
      const { data, error } = await getSupabase().rpc('dashboard_followup_members', { p_entity: entidadId });
      if (error) throw error;
      return data as { user_id: string; full_name: string }[];
    },
  });
  const hoy = fechaVencimientos();
  const consultarFiscal = Boolean(orgId && entidadId && canView('fiscal') && canAccessEntity(entidadId));
  const vencimientos = useQuery({
    queryKey: ['vencimientos-entidad', orgId, entidadId, hoy],
    enabled: consultarFiscal,
    queryFn: () => cargarVencimientos(orgId!, entidadId!, hoy),
    staleTime: 60_000,
  });

  const cargar = useCallback(async (periodoSolicitado?: string | null, silencioso = false) => {
    const carga = ++cargaActual.current;
    if (!activeOrganization?.id) {
      setCargando(false);
      return;
    }
    if (silencioso) setActualizando(true);
    else setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(activeOrganization.id);
      if (carga !== cargaActual.current) return;
      const entidad = entities.find((e) => e.id === (entidadSolicitada ?? activa)) ?? null;
      if (entidadSolicitada && (!entidad || !canAccessEntity(entidad.id))) {
        throw new Error('La empresa solicitada no está disponible en esta organización.');
      }
      if (!entidad) {
        setPulso(null);
        setEntidadId(null);
        setEntidadNombre('');
        return;
      }
      setEntidadNombre(
        `${entidad.legal_name ?? ''}${entidad.rfc ? ` · ${entidad.rfc}` : ''}`
      );
      const datos = await cargarPulso(sb as never, String(activeOrganization.id), String(entidad.id), periodoSolicitado ?? null);
      if (carga !== cargaActual.current) return;
      setPulso(datos);
      setEntidadId(String(entidad.id));
      setPeriodo(datos.resultado.periodo ?? null);
    } catch (e) {
      if (carga === cargaActual.current) setError((e as Error).message);
    } finally {
      if (carga === cargaActual.current) {
        setActualizando(false);
        setCargando(false);
      }
    }
  }, [activeOrganization?.id, entidadSolicitada, canAccessEntity]);

  useEffect(() => {
    void cargar(periodoInicial);
  }, [cargar, periodoInicial]);

  const periodos = useMemo(() => {
    if (!pulso) return [] as string[];
    const meses = new Set<string>();
    for (const punto of pulso.serie ?? []) meses.add(String(punto.mes));
    if (pulso.resultado.periodo) meses.add(pulso.resultado.periodo);
    if (pulso.resultado.anterior?.periodo) meses.add(pulso.resultado.anterior.periodo);
    return [...meses].sort().reverse();
  }, [pulso]);

  if (cargando) return <LoadingState label="Cargando pulso de negocio…" />;

  if (error) {
    return (
      <Page>
        <PageHeader title="Inicio" description="Pulso del negocio y pendientes del período." />
        <Alert tone="danger" title="No se pudo cargar el pulso">
          {error}
        </Alert>
      </Page>
    );
  }

  if (!pulso) {
    return (
      <Page>
        <PageHeader title="Inicio" description="Pulso del negocio y pendientes del período." />
        <Panel>
          <EmptyState
            title="Esta organización todavía no tiene una entidad legal"
            description="Crea una entidad legal para ver el pulso del negocio, las cuentas por cobrar y la conciliación."
          />
        </Panel>
      </Page>
    );
  }

  const ahora = new Date().toISOString();
  const modulosPendientes: Record<string, string> = {
    '/obligaciones': 'fiscal',
    '/rep': 'fiscal',
    '/cobranza': 'cobranza',
    '/conciliacion': 'tesoreria',
  };
  const todosPendientes = construirBandejaPendientes(
    pulso.alertas.filter((alerta) => canView(modulosPendientes[alerta.ruta] ?? 'general')),
    consultarFiscal ? vencimientos.data : undefined
  );
  const misClaves = new Set(asignados.data?.filter((row) => row.assignee_user_id === user?.id).map((row) => row.pending_key));
  const seguimientoPorClave = new Map(asignados.data?.map((row) => [row.pending_key, row]));
  const nombrePorId = new Map(responsables.data?.map((row) => [row.user_id, row.full_name]));
  const misPendientes = todosPendientes.filter((pendiente) => misClaves.has(pendiente.id));
  const pendientes = soloMios && puedeConsultarSeguimiento ? misPendientes : todosPendientes;
  const cargandoAsignados = soloMios && puedeConsultarSeguimiento && asignados.isPending;
  const errorAsignados = soloMios && puedeConsultarSeguimiento && asignados.isError;
  const fiscalPendiente = consultarFiscal && vencimientos.isPending;
  const errorFiscal = consultarFiscal && vencimientos.isError;
  const anterior = pulso.resultado.anterior;
  const comparativo = textoComparativo(pulso.resultado.resultado, anterior?.resultado, anterior?.periodo);
  const kpisPulso = [
    {
      label: 'Saldo en bancos (bruto)',
      value: dinero(pulso.bancos.saldo),
      contexto:
        pulso.bancos.saldo_fuente === 'balance_after'
          ? `${pulso.bancos.cuentas} cuenta(s) · según último balance_after del extracto`
          : pulso.bancos.saldo_fuente === 'flujo_movs'
            ? `${pulso.bancos.cuentas} cuenta(s) · flujo neto de movimientos`
            : `${pulso.bancos.cuentas} cuenta(s) · suma bruta, sin conciliar por moneda/correspondencia`,
      status: pulso.bancos.saldo > 0 ? ('up' as const) : ('neutral' as const),
    },
    {
      label: 'Por cobrar (CxC)',
      value: dinero(pulso.cxc.total),
      contexto: `${pulso.cxc.facturas} factura(s) · ${pulso.cxc.vencidas} vencida(s)`,
      status: pulso.cxc.vencidas > 0 ? ('down' as const) : ('up' as const),
    },
    {
      label: 'Por pagar (CxP)',
      value: dinero(pulso.cxp.total),
      contexto: `${pulso.cxp.facturas} factura(s) por pagar`,
      status: 'neutral' as const,
    },
    {
      label: 'Resultado del período',
      value: dinero(pulso.resultado.resultado),
      contexto: pulso.resultado.periodo
        ? `${etiquetaPeriodo(pulso.resultado.periodo)} · ventas ${dinero(pulso.resultado.ventas)} − compras ${dinero(pulso.resultado.compras)} · ${comparativo}`
        : 'Sin CFDI del período',
      status: pulso.resultado.resultado >= 0 ? ('up' as const) : ('down' as const),
    },
  ];

  const actividad: ItemActividad[] = pulso.eventos.map((e, i) => {
    const estilo = ICONO_EVENTO[e.event_type];
    return {
      id: `${e.event_type}-${e.created_at}-${i}`,
      titulo: traducirEvento(e),
      tiempo: formatearHace(e.created_at, ahora),
      icono: estilo?.icono,
      tono: estilo?.tono ?? 'neutral',
    };
  });

  return (
    <Page>
      <PageHeader
        eyebrow="Pulso de negocio"
        title="Inicio"
        description={
          (entidadNombre
            ? `Posición financiera de ${entidadNombre}${entidadId ? ` (${entidadId.slice(0, 8)}…)` : ''}.`
            : 'Posición financiera, pendientes y actividad del período.') +
          (pulso.generado_at
            ? ` Datos al ${new Date(pulso.generado_at).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}.`
            : '')
        }
        meta={
          <Link
            to="/inicio/operacion"
            className="inline-flex items-center gap-1 font-label-xs font-semibold text-secondary hover:underline"
          >
            Abrir guía: de la factura al reporte
            <ArrowRight size={12} aria-hidden="true" />
          </Link>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 font-label-xs text-on-surface-variant">
              Período
              <select
                aria-label="Período del pulso"
                value={periodo ?? ''}
                disabled={actualizando}
                onChange={(e) => { const p = e.target.value; setPeriodo(p); void cargar(p, true); }}
                className="h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-label-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
              >
                {periodos.map((p) => <option key={p} value={p}>{etiquetaPeriodo(p)}</option>)}
              </select>
            </label>
            <Button variant="secondary" size="sm" onClick={() => {
              void cargar(periodo, true);
              if (consultarFiscal) void vencimientos.refetch();
            }} disabled={actualizando}>
              <RefreshCw size={13} aria-hidden="true" className={actualizando ? 'animate-spin' : undefined} />
              {actualizando ? 'Actualizando…' : 'Actualizar'}
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-outline-variant bg-surface-container-lowest px-4 py-3">
        <ShieldCheck size={22} className="shrink-0 text-secondary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <strong className="block font-label-md text-on-surface">
            {entidadId ? 'Tus números ya tienen un lugar' : 'Empieza por tu empresa'}
          </strong>
          <p className="font-body-sm text-on-surface-variant">
            {entidadId ? 'Revisa tus comprobantes y pendientes del período.' : 'Registra tu primera empresa para ver tus números.'}
          </p>
        </div>
        <Link
          to={entidadId ? '/facturas' : '/configuracion/empresas'}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 font-label-sm font-semibold text-on-surface-variant hover:bg-surface-container hover:text-on-surface"
        >
          {entidadId ? 'Cargar comprobantes' : 'Registrar empresa'}
          <ArrowRight size={14} aria-hidden="true" />
        </Link>
      </div>

      <AdvancedStats
        kpis={kpisPulso}
        serie={pulso.serie ?? []}
        periodo={etiquetaPeriodo(pulso.resultado.periodo)}
        cobranza={{
          vencidas: pulso.cxc.vencidas,
          facturas: pulso.cxc.facturas,
          montoVencido: pulso.cxc.monto_vencido,
          porcentaje:
            pulso.cxc.total > 0 ? (pulso.cxc.monto_vencido / pulso.cxc.total) * 100 : 0,
        }}
        conciliacion={{
          pendientes: pulso.conciliacion.pendientes,
          total: pulso.conciliacion.total,
          porcentaje:
            pulso.conciliacion.total > 0
              ? (pulso.conciliacion.conciliados / pulso.conciliacion.total) * 100
              : 100,
        }}
      />

      {/* Bloque B — Requiere tu atención */}
      <Panel>
        <PanelHeader
          title="Bandeja de pendientes"
          description="Vencimientos fiscales, cartera y conciliación de la entidad mostrada."
          actions={
            pendientes.length > 0 ? (
              <Badge variant="warning" size="sm">
                {pendientes.length} {pendientes.length === 1 ? 'pendiente' : 'pendientes'}
              </Badge>
            ) : null
          }
        />
        <PanelBody className="p-0">
          {puedeConsultarSeguimiento && (
            <div className="flex flex-wrap gap-2 border-b border-outline-variant px-4 py-3" role="group" aria-label="Filtrar pendientes">
              <Button type="button" size="sm" variant={soloMios ? 'secondary' : 'primary'}
                aria-pressed={!soloMios} onClick={() => setSoloMios(false)}>Todos</Button>
              <Button type="button" size="sm" variant={soloMios ? 'primary' : 'secondary'}
                aria-pressed={soloMios} onClick={() => setSoloMios(true)}>
                Asignados a mí{asignados.isSuccess ? ` (${misPendientes.length})` : ''}
              </Button>
            </div>
          )}
          {cargandoAsignados && <p role="status" className="px-4 py-3">Cargando tus asignaciones…</p>}
          {errorAsignados && (
            <div className="space-y-2 px-4 py-3">
              <p role="alert">No se pudieron cargar tus asignaciones.</p>
              <Button type="button" size="sm" variant="secondary" onClick={() => void asignados.refetch()}>Reintentar</Button>
            </div>
          )}
          {fiscalPendiente && <p role="status" className="px-4 py-3">Cargando vencimientos fiscales…</p>}
          {errorFiscal && <div className="px-4 py-3">
            <Alert tone="danger" title="No se pudieron actualizar los vencimientos fiscales">
              Usa Actualizar para volver a consultar.
            </Alert>
          </div>}
          {pendientes.length === 0 && !fiscalPendiente && !errorFiscal && !cargandoAsignados && !errorAsignados && (
            <div className="px-4 py-4">
              <Alert tone="success" title={soloMios ? 'Sin pendientes asignados a ti' : 'Sin pendientes para mostrar'}>
                La bandeja se actualiza con los datos de los módulos a los que tienes acceso.
              </Alert>
            </div>
          )}
          {pendientes.length > 0 && (
            <ul className="divide-y divide-outline-variant/50">
              {pendientes.map((a) => {
                const estilo = SEVERIDAD[a.severidad] ?? SEVERIDAD.info;
                const seguimiento = seguimientoPorClave.get(a.id);
                const responsable = seguimiento?.assignee_user_id;
                const nombreResponsable = misClaves.has(a.id) ? 'Asignado a ti'
                  : responsable ? nombrePorId.get(responsable) ?? 'Con responsable' : 'Sin asignar';
                const fecha = seguimiento?.commitment_date;
                return (
                  <li
                    key={a.id}
                    className={`flex flex-wrap items-start gap-x-4 gap-y-2 border-l-[3px] px-4 py-4 ${estilo.borde} ${estilo.fondo}`}
                  >
                    <span
                      className={`mt-2 size-2 shrink-0 rounded-full ${estilo.barra}`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="font-label-md font-semibold text-on-surface">
                        {a.titulo}
                        <span className="ml-2 font-label-xs font-medium uppercase tracking-wide text-on-surface-variant">
                          {estilo.etiqueta}
                        </span>
                      </p>
                      <p className="mt-0.5 font-body-sm text-on-surface-variant">{a.mensaje}</p>
                      {puedeConsultarSeguimiento && asignados.isSuccess && (
                        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-on-surface-variant">
                          <span className="font-semibold text-primary">{ESTADOS[seguimiento?.progress ?? 'todo']}</span>
                          <span>{nombreResponsable}</span>
                          {fecha && <time dateTime={fecha}>Compromiso {fecha.split('-').reverse().join('/')}</time>}
                        </div>
                      )}
                    </div>
                    <Link
                      to={a.ruta}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 font-label-xs font-semibold text-primary transition-colors hover:bg-surface-container-low"
                    >
                      {a.accion}
                      <ArrowRight size={12} aria-hidden="true" />
                    </Link>
                    {orgId && entidadId && user && canAccessEntity(entidadId) && (
                      <PendingFollowup
                        key={`${user.id}:${entidadId}:${a.id}`}
                        orgId={orgId}
                        entityId={entidadId}
                        pendingKey={a.id}
                        userId={user.id}
                        editable={(activeRole === 'owner' || activeRole === 'admin') && canAccessEntity(entidadId, true)}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </PanelBody>
      </Panel>

      {/* Bloque C — Actividad reciente */}
      <RecentActivity
        items={actividad}
        accion={
          <Link
            to="/configuracion/auditoria"
            className="inline-flex items-center gap-1 font-label-xs font-semibold text-secondary hover:underline"
          >
            Ver historial completo en Auditoría
            <ArrowRight size={12} aria-hidden="true" />
          </Link>
        }
      />

      <section className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-outline-variant pt-5">
        <div>
          <p className="font-label-xs font-semibold uppercase tracking-wider text-secondary">Cada paso cuenta</p>
          <h2 className="font-headline-sm">Tu primer cierre empieza aquí</h2>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          <Link to="/configuracion/empresas" className="inline-flex items-center gap-2 font-label-sm font-semibold text-on-surface-variant hover:text-on-surface">
            <CheckCircle2 size={16} className="text-emerald-700" aria-hidden="true" />
            <span>1. Tu empresa</span>
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
          <Link to="/facturas" className="inline-flex items-center gap-2 font-label-sm font-semibold text-on-surface-variant hover:text-on-surface">
            <Circle size={16} className="text-warning" aria-hidden="true" />
            <span>2. Tus comprobantes</span>
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
          <Link to="/reportes" className="inline-flex items-center gap-2 font-label-sm font-semibold text-on-surface-variant hover:text-on-surface">
            <CircleDollarSign size={16} className="text-secondary" aria-hidden="true" />
            <span>3. Tu primer reporte</span>
            <ChevronRight size={14} aria-hidden="true" />
          </Link>
        </div>
      </section>
    </Page>
  );
}
