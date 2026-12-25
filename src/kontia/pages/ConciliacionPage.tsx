// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Conciliación bancaria
 * ---------------------------------------------------------------------------
 * Antes esta ruta renderizaba `LegacyModuleOnePage`: una página que servía cuatro secciones
 * y traía la lógica de todas mezclada. El motor y el workbench ya estaban probados, pero la
 * cara del producto era la vieja.
 *
 * Ahora `/conciliacion` es una pantalla propia que usa el shell compartido
 * (`useConciliacionShell`) y el `ReconciliationWorkbench` existente. Se conserva TODO lo que
 * hacía el legacy (inventario: selector de cuenta, correr motor, aprobar/desvincular
 * persistente, partida en tránsito, póliza del match, acta, exportación CONTPAQi,
 * importador) y se elimina el último mock (dimensiones contables inventadas).
 *
 * SE AGREGA lo que en el legacy no tenía disparador: el botón de la cadena de auditoría
 * existía en el estado pero ningún control lo abría.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/kontia/components/ui/page';
import { ReconciliationWorkbench } from '@/kontia/components/ReconciliationWorkbench';
import { MatchDetailDrawer } from '@/kontia/components/MatchDetailDrawer';
import { JournalEntryModal } from '@/kontia/components/JournalEntryModal';
import { ReconciliationActModal } from '@/kontia/components/ReconciliationActModal';
import { ContpaqiExportModal } from '@/kontia/components/ContpaqiExportModal';
import { AuditChainModal } from '@/kontia/components/AuditChainModal';
import { FileImporterModal } from '@/kontia/components/importer/FileImporterModal';
import { VinculoContableModal } from '@/kontia/components/VinculoContableModal';
import { ShellToast } from '@/kontia/components/ShellToast';
import { useConciliacionShell } from '@/kontia/hooks/useConciliacionShell';
import { useBankRealtimeSync, notificarActualizacionBancos } from '@/kontia/hooks/useBankRealtimeSync';
import {scopeReconciliation,reconciliationBankBalance,type ReconciliationFilter} from '../services/reconciliationView';
import { obtenerConciliacionCuenta, type ConciliacionCuentaCargada } from '@/kontia/services/contabilidad/obtenerConciliacionCuenta';
import { etiquetaCuentaBancaria, mensajeBloqueoSinVinculo } from '@/kontia/services/contabilidad/bloqueoSinVinculo';
import {
  cargarEstadosPpdDeMovimientos,
  clasificarMovimientosSinSoporte,
  generarCsvSinSoporte,
} from '@/kontia/services/contabilidad/reporteMovimientosSinSoporte';
import type { EstadoPagoPpd } from '@/kontia/services/pagosPpd';
import { EVENTO_CFDI_ACTUALIZADO } from '@/kontia/lib/invalidarCfdi';
import { Link } from 'react-router-dom';
import {Wallet,CheckCircle2,Clock3,ArrowLeftRight,Link2,Unlink,AlertTriangle,Download,FileWarning,ChevronDown,ExternalLink} from 'lucide-react';

export function ConciliacionPage() {
  const s = useConciliacionShell();
  const [filtroRequest,setFiltroRequest]=useState<{filter:ReconciliationFilter;nonce:number}|null>(null);
  const scopedTransactions = useMemo(
    () => (s.cuentaActiva ? scopeReconciliation(s.transactions, s.cuentaActiva, s.fiscalPeriod) : []),
    [s.cuentaActiva, s.transactions, s.fiscalPeriod],
  );
  const periodoActualYm = `${s.fiscalPeriod.fiscal_year}-${String(s.fiscalPeriod.month).padStart(2, '0')}`;
  const otrosMesesConMovimientos = useMemo(() => {
    if (!s.cuentaActiva) return [] as Array<{ ym: string; count: number }>;
    const conteos = new Map<string, number>();
    for (const tx of s.transactions) {
      if (tx.bank_account_id !== s.cuentaActiva.id) continue;
      const ym = String(tx.transaction_date ?? '').slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(ym) || ym === periodoActualYm) continue;
      conteos.set(ym, (conteos.get(ym) ?? 0) + 1);
    }
    return [...conteos.entries()]
      .map(([ym, count]) => ({ ym, count }))
      .sort((a, b) => b.ym.localeCompare(a.ym));
  }, [s.cuentaActiva, s.transactions, periodoActualYm]);
  const periodEntries=s.journalEntries.filter(e=>e.legal_entity_id===s.legalEntity?.id&&e.fiscal_period_id===s.fiscalPeriod.id);
  const periodEntriesContabilizadas=periodEntries.filter(e=>e.status==='posted').length;
  // Contar 'draft' explícitamente: una entrada 'reversed' (p. ej. al reabrir período) no es borrador.
  const periodEntriesBorrador=periodEntries.filter(e=>e.status==='draft').length;
  const conciliados=scopedTransactions.filter(t=>t.status==='reconciled').length;
  const pendientes=scopedTransactions.length-conciliados;
  const allAccountTransactions = useMemo(
    () => (s.cuentaActiva ? s.transactions.filter(t => t.bank_account_id === s.cuentaActiva.id) : []),
    [s.cuentaActiva, s.transactions],
  );
  const bank=s.cuentaActiva?reconciliationBankBalance(s.cuentaActiva,allAccountTransactions):null;
  const saldoBanco=bank?.amount;
  // Puede haber varias sesiones para la misma cuenta y período (una por corrida del motor).
  // Tomar la más reciente por created_at; sin ordenar, el saldo cambiaba entre recargas.
  const sesionConciliacion=s.cuentaActiva
    ?[...s.datos.reconciliationSessions]
       .filter(x=>x.bank_account_id===s.cuentaActiva.id&&x.fiscal_period_id===s.fiscalPeriod.id)
       .sort((a,b)=>String(b.created_at??'').localeCompare(String(a.created_at??'')))[0]
    :undefined;
  const saldoLibros=sesionConciliacion?Number(sesionConciliacion.ledger_balance):null;
  const [conciliacion, setConciliacion] = useState<ConciliacionCuentaCargada | null>(null);
  const [conciliacionError, setConciliacionError] = useState<string | null>(null);
  const [isVinculoModalOpen, setIsVinculoModalOpen] = useState(false);
  const [estadosPpd, setEstadosPpd] = useState<Map<string, EstadoPagoPpd>>(new Map());
  const [filtroSinSoporte, setFiltroSinSoporte] = useState<'todos' | 'sin_factura' | 'ppd_sin_rep'>('todos');
  const [busquedaSinSoporte, setBusquedaSinSoporte] = useState('');
  const [recargaVinculoNonce, setRecargaVinculoNonce] = useState(0);
  const sinVinculo = Boolean(
    s.cuentaActiva &&
      conciliacion &&
      (conciliacion.correspondencia.estado === 'sin_correspondencia' ||
        conciliacion.correspondencia.estado === 'ambigua' ||
        conciliacion.resultado.estado === 'sin_correspondencia')
  );
  const esAmbigua = Boolean(conciliacion?.correspondencia.estado === 'ambigua');
  const estadoVinculo: 'cargando' | 'vinculada' | 'sin_vinculo' | 'ambigua' | 'error' = conciliacionError
    ? 'error'
    : !conciliacion
      ? 'cargando'
      : esAmbigua
        ? 'ambigua'
        : sinVinculo
          ? 'sin_vinculo'
          : 'vinculada';
  const etiquetaActiva = s.cuentaActiva
    ? etiquetaCuentaBancaria(s.cuentaActiva.bank_name, s.cuentaActiva.account_number)
    : 'Cuenta bancaria';
  const motivoBloqueo = esAmbigua
    ? conciliacion?.correspondencia.razon ?? 'Correspondencia bancaria-contable ambigua. Revísala en /cuentas.'
    : mensajeBloqueoSinVinculo(etiquetaActiva);
  const confirmadosSinPoliza = Object.values(s.matches).filter(
    (m) =>
      m.status === 'confirmed' &&
      !s.journalEntries.some((e) => e.reconciliation_match_id === m.id)
  ).length;

  const reloadDatos = s.datos.reload;
  const refrescarTodo = useCallback(async () => {
    setRecargaVinculoNonce((n) => n + 1);
    await reloadDatos();
  }, [reloadDatos]);

  useBankRealtimeSync({
    organizationId: s.legalEntity?.organization_id,
    legalEntityId: s.legalEntity?.id,
    bankAccountId: s.cuentaActiva?.id,
    onUpdate: refrescarTodo,
  });

  useEffect(() => {
    const onCfdiUpdated = () => {
      void refrescarTodo();
    };
    window.addEventListener(EVENTO_CFDI_ACTUALIZADO, onCfdiUpdated);
    return () => {
      window.removeEventListener(EVENTO_CFDI_ACTUALIZADO, onCfdiUpdated);
    };
  }, [refrescarTodo]);

  useEffect(() => {
    if (!s.cuentaActiva || !s.legalEntity || !s.fiscalPeriod) {
      setConciliacion(null);
      setConciliacionError(null);
      return;
    }
    let vivo = true;
    setConciliacionError(null);
    const year = s.fiscalPeriod.fiscal_year;
    const month = String(s.fiscalPeriod.month).padStart(2, '0');
    const desde = `${year}-${month}-01`;
    const hasta = new Date(Date.UTC(year, s.fiscalPeriod.month, 0)).toISOString().slice(0, 10);
    void obtenerConciliacionCuenta({ legalEntityId: s.legalEntity.id, bankAccountId: s.cuentaActiva.id, desde, hasta })
      .then((r) => {
        if (vivo) {
          setConciliacion(r);
          setConciliacionError(null);
        }
      })
      .catch((e) => {
        if (vivo) {
          setConciliacion(null);
          setConciliacionError(e instanceof Error ? e.message : String(e));
        }
      });
    return () => { vivo = false; };
  }, [s.cuentaActiva, s.legalEntity, s.fiscalPeriod, recargaVinculoNonce]);

  useEffect(() => {
    if (!s.cuentaActiva || scopedTransactions.length === 0) {
      setEstadosPpd((prev) => (prev.size === 0 ? prev : new Map()));
      return;
    }
    let vivo = true;
    void cargarEstadosPpdDeMovimientos(scopedTransactions, s.matches)
      .then((mapa) => {
        if (vivo) setEstadosPpd((prev) => (prev.size === 0 && mapa.size === 0 ? prev : mapa));
      })
      .catch(() => {
        if (vivo) setEstadosPpd((prev) => (prev.size === 0 ? prev : new Map()));
      });
    return () => { vivo = false; };
  }, [s.cuentaActiva, scopedTransactions, s.matches]);

  const reporteSinSoporte = useMemo(
    () => clasificarMovimientosSinSoporte(scopedTransactions, s.matches, estadosPpd),
    [scopedTransactions, s.matches, estadosPpd],
  );
  const itemsSinSoporte = useMemo(() => {
    const porMotivo =
      filtroSinSoporte === 'todos'
        ? reporteSinSoporte.items
        : reporteSinSoporte.items.filter((item) => item.motivo === filtroSinSoporte);
    const q = busquedaSinSoporte.trim().toLowerCase();
    if (!q) return porMotivo;
    return porMotivo.filter(
      (item) =>
        item.descripcion.toLowerCase().includes(q) ||
        item.uuidsRelacionados.some((u) => u.toLowerCase().includes(q)),
    );
  }, [reporteSinSoporte.items, filtroSinSoporte, busquedaSinSoporte]);

  const descargarCsvSinSoporte = () => {
    if (itemsSinSoporte.length === 0) return;
    const csv = generarCsvSinSoporte(itemsSinSoporte);
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `movimientos-sin-soporte-${s.fiscalPeriod.fiscal_year}-${String(s.fiscalPeriod.month).padStart(2, '0')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="portfolio-page reconciliation-page space-y-5">
      {s.datos.loading && (
        <div className="flex items-center gap-space-sm font-body-sm text-on-surface-variant">
          <span className="w-4 h-4 rounded-full border-2 border-secondary border-t-transparent animate-spin" />
          Cargando datos de la organización…
        </div>
      )}

      {!s.datos.loading && s.datos.error && (
        <div className="p-space-md rounded-2xl border border-rose-300 bg-rose-50 font-body-sm text-rose-900">
          <strong className="font-semibold">No se pudieron cargar los datos.</strong>
          <p className="mt-1">{s.datos.error}</p>
        </div>
      )}

      {!s.datos.loading && !s.datos.error && s.datos.avisosParciales.length > 0 && (
        <div role="status" className="p-space-md rounded-xl border border-amber-300 bg-amber-50 font-body-sm text-amber-900">
          <strong className="font-semibold">Carga parcial:</strong>{' '}
          {s.datos.avisosParciales.join(' · ')} Lo demás se muestra con normalidad.
        </div>
      )}

      {!s.datos.loading && !s.datos.error && !s.legalEntity && (
        <div className="p-space-md rounded-xl bg-surface-container-low border border-outline-variant font-body-sm text-on-surface-variant">
          Esta organización todavía no tiene una <strong>entidad legal</strong>. La
          conciliación opera sobre una entidad; créala para empezar.
        </div>
      )}

      {!s.datos.loading && !s.datos.error && s.legalEntity && !s.cuentaActiva && (
        <div className="p-space-md rounded-xl bg-surface-container-low border border-outline-variant font-body-sm text-on-surface-variant">
          La entidad <strong>{s.legalEntity.legal_name}</strong> no tiene{' '}
          <strong>cuentas bancarias</strong> registradas. Añade una para conciliar.
        </div>
      )}

      {!s.datos.loading && !s.datos.error && s.legalEntity && s.cuentaActiva && (
        <>
          <PageHeader
            eyebrow="Bancos y tesorería"
            title="Conciliación bancaria"
            description={
              <>
                {s.legalEntity.legal_name} · {s.legalEntity.rfc} ·{' '}
                {s.fiscalPeriod.status === 'open' ? 'Periodo abierto' : s.fiscalPeriod.status}
                {' · '}
                {scopedTransactions.length} movimiento(s) · {periodEntriesContabilizadas} contabilizada(s){periodEntriesBorrador>0?` · ${periodEntriesBorrador} en borrador`:''}
              </>
            }
            actions={
              <div className="flex flex-wrap items-center gap-space-xs">
                <span className="font-label-xs text-on-surface-variant">Cuenta:</span>
                <select
                  aria-label="Cuenta bancaria"
                  disabled={s.isProcessing}
                  value={s.cuentaActiva.id}
                  onChange={(e) => {
                    const acc = s.cuentas.find((a) => a.id === e.target.value);
                    if (acc) { s.setSelectedAccount(acc); s.setSelectedTxForDetail(null); }
                  }}
                  className="h-9 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
                >
                  {s.cuentas.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.bank_name} · {acc.account_number}
                    </option>
                  ))}
                </select>
                {estadoVinculo === 'vinculada' && (
                  <span
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 font-label-xs font-medium text-emerald-800"
                    title={conciliacion?.correspondencia.razon ?? 'Cuenta bancaria vinculada a su cuenta contable.'}
                  >
                    <Link2 size={14} aria-hidden="true" />
                    Vinculada
                  </span>
                )}
                {estadoVinculo === 'sin_vinculo' && (
                  <button
                    type="button"
                    onClick={() => setIsVinculoModalOpen(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-2.5 font-label-xs font-semibold text-rose-800 hover:bg-rose-100"
                    title={motivoBloqueo}
                  >
                    <Unlink size={14} aria-hidden="true" />
                    Sin vínculo
                  </button>
                )}
                {estadoVinculo === 'ambigua' && (
                  <button
                    type="button"
                    onClick={() => setIsVinculoModalOpen(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 font-label-xs font-semibold text-amber-900 hover:bg-amber-100"
                    title={motivoBloqueo}
                  >
                    <AlertTriangle size={14} aria-hidden="true" />
                    Vínculo ambiguo
                  </button>
                )}
                {estadoVinculo === 'error' && (
                  <span
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-2.5 font-label-xs font-semibold text-rose-800"
                    title={conciliacionError ?? undefined}
                  >
                    <AlertTriangle size={14} aria-hidden="true" />
                    Error de vínculo
                  </span>
                )}
                <select aria-label="Periodo de conciliación" disabled={s.isProcessing} value={s.fiscalPeriod.id} onChange={e=>{s.setSelectedPeriodId(e.target.value);s.setSelectedTxForDetail(null);}} className="recon-secondary">
                  {!s.fiscalPeriods.length&&<option value="">Sin periodo registrado</option>}
                  {s.fiscalPeriods.map(p=><option key={p.id} value={p.id}>{p.fiscal_year}-{String(p.month).padStart(2,'0')} · {p.status==='open'?'Abierto':'Cerrado / restringido'}</option>)}
                </select>
                <button
                  type="button"
                  onClick={() => s.setIsAuditModalOpen(true)}
                  className="h-9 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-label-xs font-semibold text-on-surface"
                  title="Ver la cadena de auditoría inmutable"
                >
                  Ver auditoría
                </button>
              </div>
            }
          />

          <section className="portfolio-metrics" aria-label="Resumen de la cuenta y periodo">
            {[
              { Icon: ArrowLeftRight, title: 'Movimientos', value: String(scopedTransactions.length), note: `${s.fiscalPeriod.fiscal_year} · Mes ${s.fiscalPeriod.month}`, filter: 'all' as ReconciliationFilter },
              { Icon: CheckCircle2, title: 'Conciliados', value: String(conciliados), note: 'Estado registrado en KONTIA', filter: 'reconciled' as ReconciliationFilter },
              { Icon: Clock3, title: 'Por revisar', value: String(pendientes), note: 'Incluye partidas en tránsito', filter: 'pending' as ReconciliationFilter },
              { Icon: Wallet, title: 'Saldo de referencia', value: typeof saldoBanco === 'number' ? saldoBanco.toLocaleString('es-MX', { style: 'currency', currency: s.cuentaActiva.currency }) : '—', note: bank?.source ? `${s.cuentaActiva.currency} · ${bank.source}` : s.cuentaActiva.currency },
              {
                Icon:
                  estadoVinculo === 'sin_vinculo'
                    ? Unlink
                    : estadoVinculo === 'ambigua' || estadoVinculo === 'error'
                      ? AlertTriangle
                      : Link2,
                title: 'Contable vinculado',
                value: conciliacionError
                  ? 'Error'
                  : estadoVinculo === 'ambigua'
                    ? 'Ambiguo'
                    : conciliacion && conciliacion.resultado.estado !== 'sin_correspondencia'
                      ? conciliacion.resultado.saldoContableFinal.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })
                      : 'Sin vínculo',
                note: conciliacionError
                  ? conciliacionError
                  : estadoVinculo === 'sin_vinculo'
                    ? 'Falta correspondencia activa · vincula en /cuentas'
                    : estadoVinculo === 'ambigua'
                      ? 'Más de un vínculo aplica · revisa en /cuentas'
                      : conciliacion
                        ? `${conciliacion.correspondencia.razon ? `${conciliacion.correspondencia.razon} · ` : ''}${conciliacion.resultado.estado} · dif ${conciliacion.resultado.diferencia.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })}`
                        : 'Calculando…',
                tone:
                  estadoVinculo === 'sin_vinculo' || estadoVinculo === 'error'
                    ? 'danger'
                    : estadoVinculo === 'ambigua'
                      ? 'warning'
                      : undefined,
              },
            ].map(({ Icon, title, value, note, filter, tone }) => {
              const MetricIcon = Icon as typeof Wallet;
              const clicable = Boolean(filter);
              const toneClass =
                tone === 'danger'
                  ? 'border-rose-300 bg-rose-50/70 text-rose-900'
                  : tone === 'warning'
                    ? 'border-amber-300 bg-amber-50/70 text-amber-900'
                    : '';
              const valueClass =
                tone === 'danger'
                  ? 'text-rose-800'
                  : tone === 'warning'
                    ? 'text-amber-900'
                    : '';
              return (
                <article
                  key={String(title)}
                  role={clicable ? 'button' : undefined}
                  tabIndex={clicable ? 0 : undefined}
                  onClick={() => filter && setFiltroRequest({ filter, nonce: Date.now() })}
                  onKeyDown={(e) => { if (filter && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setFiltroRequest({ filter, nonce: Date.now() }); } }}
                  className={[
                    clicable ? 'cursor-pointer transition hover:bg-surface-container-low' : '',
                    toneClass,
                  ].filter(Boolean).join(' ') || undefined}
                  title={filter ? 'Filtrar la tabla por este estado' : undefined}
                >
                  <div><span>{String(title)}</span><MetricIcon size={18} aria-hidden="true" /></div>
                  <strong className={valueClass || undefined}>{String(value)}</strong>
                  <small>{String(note)}{filter ? ' · clic para filtrar' : ''}</small>
                </article>
              );
            })}
          </section>

          {conciliacionError && (
            <div role="alert" className="flex flex-wrap items-start gap-3 rounded-xl border border-rose-300 bg-rose-50 p-space-md font-body-sm text-rose-900">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-rose-700" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <strong className="font-semibold">
                  No se pudo leer la correspondencia bancaria-contable
                </strong>
                <p className="mt-0.5">{conciliacionError}</p>
              </div>
            </div>
          )}

          {!conciliacionError && sinVinculo && (
            <div
              role="alert"
              className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-space-md font-body-sm ${
                esAmbigua
                  ? 'border-amber-300 bg-amber-50 text-amber-950'
                  : 'border-rose-300 bg-rose-50 text-rose-950'
              }`}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                {esAmbigua ? (
                  <AlertTriangle size={20} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
                ) : (
                  <Unlink size={20} className="mt-0.5 shrink-0 text-rose-700" aria-hidden="true" />
                )}
                <div className="min-w-0">
                  <strong className="font-semibold">
                    {esAmbigua
                      ? 'Correspondencia bancaria-contable ambigua'
                      : 'Acción requerida: cuenta sin correspondencia contable activa'}
                  </strong>
                  <p className="mt-0.5">
                    {motivoBloqueo} Mientras no exista un vínculo vigente, no se pueden buscar coincidencias automáticas ni aprobar pólizas.
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIsVinculoModalOpen(true)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3.5 py-2 font-label-xs font-semibold text-white transition-colors ${
                    esAmbigua
                      ? 'bg-amber-700 hover:bg-amber-800'
                      : 'bg-rose-700 hover:bg-rose-800'
                  }`}
                >
                  <Link2 size={14} aria-hidden="true" />
                  Vincular ahora
                </button>
                <Link
                  to="/cuentas"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-current/25 bg-white/70 px-3 py-2 font-label-xs font-semibold hover:bg-white"
                >
                  Abrir /cuentas
                </Link>
              </div>
            </div>
          )}

          {!sinVinculo && confirmadosSinPoliza > 0 && (
            <div role="alert" className="p-space-md rounded-xl border border-amber-300 bg-amber-50 font-body-sm text-amber-900">
              <strong className="font-semibold">
                Hay {confirmadosSinPoliza} match(es) confirmado(s) sin póliza.
              </strong>{' '}
              Abre cada movimiento y usa «Regenerar y contabilizar póliza» para crear y contabilizar su borrador.
            </div>
          )}

          {scopedTransactions.length === 0 && otrosMesesConMovimientos.length > 0 && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-300 bg-sky-50 p-space-md font-body-sm text-sky-950"
            >
              <div>
                <strong className="font-semibold">
                  No hay movimientos en {periodoActualYm} para {etiquetaActiva}.
                </strong>{' '}
                Esta cuenta tiene movimientos importados en{' '}
                {otrosMesesConMovimientos
                  .slice(0, 3)
                  .map((m) => `${m.ym} (${m.count})`)
                  .join(', ')}
                .
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {otrosMesesConMovimientos.slice(0, 3).map((m) => (
                  <button
                    key={m.ym}
                    type="button"
                    onClick={() => {
                      s.seleccionarMes(m.ym);
                      s.setSelectedTxForDetail(null);
                    }}
                    className="rounded-lg bg-sky-700 px-3 py-1.5 font-label-xs font-semibold text-white hover:bg-sky-800"
                  >
                    Ver {m.ym} ({m.count})
                  </button>
                ))}
              </div>
            </div>
          )}

          <ReconciliationWorkbench
            key={`${s.cuentaActiva.id}:${s.fiscalPeriod.id}`}
            bankAccount={s.cuentaActiva}
            fiscalPeriod={s.fiscalPeriod}
            transactions={scopedTransactions}
            matches={s.matches}
            isProcessing={s.isProcessing}
            onRunEngine={s.runReasoningEngine}
            onOpenMatchDetail={(tx) => s.setSelectedTxForDetail(tx)}
            onQuickApprove={s.handleApproveMatch}
            onOpenImporter={() => s.setIsImporterModalOpen(true)}
            onOpenContpaqiExport={() => s.setIsContpaqiModalOpen(true)}
            onOpenReconciliationAct={() => s.setIsActModalOpen(true)}
            ledgerBalance={saldoLibros}
            filterRequest={filtroRequest ?? undefined}
            correspondenciaBloqueada={sinVinculo}
            motivoBloqueo={sinVinculo ? motivoBloqueo : undefined}
          />

          <details
            open={reporteSinSoporte.ppdSinRep > 0}
            className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"
          >
            <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileWarning size={18} className="text-amber-700" aria-hidden="true" />
                <span className="font-semibold text-on-surface">
                  Movimientos sin factura o sin REP
                </span>
                <span className="text-xs text-on-surface-variant">
                  ({reporteSinSoporte.total} en el periodo · {reporteSinSoporte.sinFactura} sin factura · {reporteSinSoporte.ppdSinRep} PPD sin REP)
                </span>
              </div>
              <ChevronDown size={16} className="text-on-surface-variant" aria-hidden="true" />
            </summary>

            <div className="mt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { key: 'todos' as const, label: `Todos (${reporteSinSoporte.total})` },
                    { key: 'sin_factura' as const, label: `Sin factura (${reporteSinSoporte.sinFactura})` },
                    { key: 'ppd_sin_rep' as const, label: `PPD sin REP (${reporteSinSoporte.ppdSinRep})` },
                  ].map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setFiltroSinSoporte(tab.key)}
                      className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                        filtroSinSoporte === tab.key
                          ? 'bg-primary text-on-primary'
                          : 'border border-outline-variant text-on-surface hover:bg-surface-container-low'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                  <input
                    type="search"
                    value={busquedaSinSoporte}
                    onChange={(e) => setBusquedaSinSoporte(e.target.value)}
                    placeholder="Buscar descripción o UUID…"
                    aria-label="Buscar movimientos sin soporte"
                    className="h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2.5 text-xs text-on-surface placeholder:text-on-surface-variant"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to="/cobranza/ppd?tab=monitor"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-container-low"
                  >
                    <ExternalLink size={14} aria-hidden="true" />
                    Ir a Pagos PPD / REP
                  </Link>
                  <button
                    type="button"
                    onClick={descargarCsvSinSoporte}
                    disabled={itemsSinSoporte.length === 0}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-outline-variant px-3 py-1.5 text-xs font-medium text-on-surface hover:bg-surface-container-low disabled:opacity-50"
                  >
                    <Download size={14} aria-hidden="true" />
                    Descargar CSV
                  </button>
                </div>
              </div>

              {itemsSinSoporte.length === 0 ? (
                <p className="rounded-lg bg-surface-container-low px-3 py-3 text-sm text-on-surface-variant">
                  Todos los movimientos de este filtro cuentan con respaldo documental completo.
                </p>
              ) : (
                <div className="max-h-80 overflow-auto rounded-lg border border-outline-variant">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-surface-container-low text-on-surface-variant">
                      <tr>
                        <th className="p-2">Fecha</th>
                        <th className="p-2">Descripción</th>
                        <th className="p-2">Motivo</th>
                        <th className="p-2 text-right">Monto</th>
                        <th className="p-2 text-right">Acción</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-outline-variant/60">
                      {itemsSinSoporte.map((item) => {
                        const txRef = scopedTransactions.find((tx) => tx.id === item.transactionId);
                        return (
                          <tr key={`${item.transactionId}-${item.motivo}`}>
                            <td className="whitespace-nowrap p-2 font-mono">{item.fecha}</td>
                            <td className="p-2">
                              <p className="max-w-md truncate font-medium text-on-surface" title={item.descripcion}>
                                {item.descripcion}
                              </p>
                              {item.uuidsRelacionados.length > 0 && (
                                <p className="font-mono text-[11px] text-on-surface-variant">
                                  {item.uuidsRelacionados.join(', ')}
                                </p>
                              )}
                            </td>
                            <td className="p-2">
                              <span
                                className={`inline-block rounded px-2 py-0.5 font-medium ${
                                  item.motivo === 'ppd_sin_rep'
                                    ? 'bg-amber-100 text-amber-900'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {item.motivo === 'ppd_sin_rep' ? 'PPD sin REP' : 'Sin factura'}
                              </span>
                            </td>
                            <td className="whitespace-nowrap p-2 text-right font-mono tabular-nums">
                              {item.monto.toLocaleString('es-MX', {
                                style: 'currency',
                                currency: s.cuentaActiva.currency,
                              })}
                            </td>
                            <td className="whitespace-nowrap p-2 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                {txRef && (
                                  <button
                                    type="button"
                                    onClick={() => s.setSelectedTxForDetail(txRef)}
                                    className="rounded border border-outline-variant px-2 py-1 text-[11px] font-medium text-on-surface hover:bg-surface-container-low"
                                  >
                                    Ver detalle
                                  </button>
                                )}
                                {item.motivo === 'ppd_sin_rep' ? (
                                  <Link
                                    to="/cobranza/ppd?tab=monitor"
                                    className="rounded bg-primary px-2 py-1 text-[11px] font-medium text-on-primary hover:opacity-95"
                                  >
                                    Revisar REP
                                  </Link>
                                ) : (
                                  <Link
                                    to="/contabilidad/bandeja-inteligente"
                                    className="rounded border border-outline-variant px-2 py-1 text-[11px] font-medium text-on-surface hover:bg-surface-container-low"
                                  >
                                    Abrir Buzón
                                  </Link>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </details>

      <MatchDetailDrawer
        isOpen={Boolean(s.selectedTxForDetail)}
        onClose={() => s.setSelectedTxForDetail(null)}
        transaction={s.selectedTxForDetail}
        match={s.selectedTxForDetail ? s.matches[s.selectedTxForDetail.id] : null}
        accounts={s.accounts}
        dimensions={s.dimensions}
        fiscalPeriod={s.fiscalPeriod}
        approvalBusy={s.isProcessing}
        onApproveMatch={s.handleApproveMatch}
        onUnlinkMatch={s.handleUnlinkMatch}
        onMarkInTransit={s.handleMarkInTransit}
        onOpenJournalEditor={s.handleOpenJournalEditor}
        organizationId={s.datos.legalEntity?.organization_id}
        legalEntityId={s.datos.legalEntity?.id}
        onManualMatchCreated={() => {
          notificarActualizacionBancos({
            organizationId: s.datos.legalEntity?.organization_id,
            legalEntityId: s.datos.legalEntity?.id,
            bankAccountId: s.cuentaActiva?.id,
            motivo: 'match_manual_creado',
          });
          void refrescarTodo();
        }}
      />

      <JournalEntryModal
        isOpen={s.isJournalModalOpen}
        onClose={() => {
          s.setIsJournalModalOpen(false);
          s.setEditingJournalEntry(null);
        }}
        entry={s.editingJournalEntry}
        accounts={s.accounts}
        dimensions={s.dimensions}
        fiscalPeriod={s.fiscalPeriod}
        onSave={s.handleSaveJournalEntry}
      />

      {s.legalEntity && s.cuentaActiva && (
        <ReconciliationActModal
          isOpen={s.isActModalOpen}
          onClose={() => s.setIsActModalOpen(false)}
          legalEntity={s.legalEntity}
          bankAccount={s.cuentaActiva}
          period={s.fiscalPeriod}
          transactions={scopedTransactions}
          entries={periodEntries}
        />
      )}

      <ContpaqiExportModal
        isOpen={s.isContpaqiModalOpen}
        onClose={() => s.setIsContpaqiModalOpen(false)}
        entries={periodEntries}
      />

      {s.legalEntity && s.cuentaActiva && (
        <FileImporterModal
          isOpen={s.isImporterModalOpen}
          onClose={() => s.setIsImporterModalOpen(false)}
          legalEntityId={s.legalEntity.id}
          bankAccountId={s.cuentaActiva.id}
          onImported={({ months }) => {
            s.enfocarMesImportado(months);
            void refrescarTodo();
          }}
        />
      )}

      {s.legalEntity && s.cuentaActiva && (
        <VinculoContableModal
          isOpen={isVinculoModalOpen}
          onClose={() => setIsVinculoModalOpen(false)}
          organizationId={s.legalEntity.organization_id}
          legalEntityId={s.legalEntity.id}
          bankAccountId={s.cuentaActiva.id}
          bankAccountLabel={etiquetaActiva}
          onLinked={refrescarTodo}
        />
      )}

      <AuditChainModal
        isOpen={s.isAuditModalOpen}
        onClose={() => s.setIsAuditModalOpen(false)}
        auditChain={s.auditEvents}
        organizationId={s.legalEntity?.organization_id ?? null}
      />
        </>
      )}

      <ShellToast toast={s.toast} onDismiss={s.dismissToast} />
    </div>
  );
}
