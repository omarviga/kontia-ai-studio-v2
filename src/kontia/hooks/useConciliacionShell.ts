// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {requestDeadline} from '../services/requestDeadline';
/**
 * KONTIA — Shell de conciliación (datos, handlers y modales compartidos)
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * `LegacyModuleOnePage` era UNA página que servía cuatro rutas: conciliación, cuentas,
 * pólizas y proveedores. Toda la lógica (cargar datos, correr el motor, aprobar,
 * desvincular, abrir modales) vivía ahí dentro, así que no se podía reemplazar la pantalla
 * sin reescribir esa lógica cuatro veces.
 *
 * Este hook extrae exactamente esa lógica. Las pantallas nuevas la consumen y sólo se
 * ocupan de pintar: `/conciliacion`, `/cuentas` y `/proveedores`.
 *
 * QUÉ SE CONSERVA DEL LEGACY (inventario)
 *
 *   - Carga desde `useModuleData` (entidad, cuentas, movimientos, matches, pólizas, auditoría).
 *   - Selector de cuenta bancaria.
 *   - Correr el motor contra la base (`runReconciliation`) y recargar.
 *   - Aprobar y desvincular matches, que PERSISTEN (antes sólo cambiaban estado local).
 *   - Marcar partida en tránsito.
 *   - Abrir póliza del match, acta de conciliación, exportación CONTPAQi, importador y
 *     cadena de auditoría.
 *   - Guardia: no contabilizar si el periodo fiscal está cerrado.
 *
 * QUÉ SE ELIMINA
 *
 *   - `MOCK_DIMENSIONS`: las dimensiones contables nunca se capturaron. La tabla
 *     `accounting_dimensions` existe y está vacía, así que se pasa `[]` en lugar de datos
 *     inventados. Es el último mock que quedaba en una pantalla.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { useModuleData } from '@/kontia/hooks/useModuleData';
import { BANK_UPDATED_EVENT, type BankUpdatedEventDetail } from '@/kontia/hooks/useBankRealtimeSync';
import { runReconciliation } from '@/kontia/services/reconciliationService';
import { approveMatch, unlinkMatch } from '@/kontia/services/approveMatch';
import { getCurrentUser, getSupabase } from '@/kontia/lib/supabase';
import type {
  BankAccount,
  BankImport,
  BankTransaction,
  FiscalPeriod,
  JournalEntry,
  ReconciliationMatch,
} from '@/kontia/types/kontia';
import type { JournalEntryModal } from '@/kontia/components/JournalEntryModal';

/** Periodo fiscal vacío, para cuando la entidad todavía no tiene ninguno. */
export const PERIODO_VACIO: FiscalPeriod = {
  id: '',
  organization_id: '',
  legal_entity_id: '',
  fiscal_year: new Date().getFullYear(),
  month: new Date().getMonth() + 1,
  status: 'open',
};

export function claveMesPeriodo(p: Pick<FiscalPeriod, 'fiscal_year' | 'month'>): string {
  return `${p.fiscal_year}-${String(p.month).padStart(2, '0')}`;
}

/**
 * Combina `fiscalPeriods` de BD con cualquier mes `YYYY-MM` presente en
 * movimientos importados cuyo registro aún no exista en `fiscal_periods`.
 * Evita que movimientos recién importados queden ocultos bajo "Sin periodo registrado".
 */
export function combinarPeriodosDisponibles(
  fiscalPeriods: FiscalPeriod[],
  transactions: Pick<BankTransaction, 'transaction_date'>[],
  organizationId = '',
  legalEntityId = '',
): FiscalPeriod[] {
  const porMes = new Map<string, FiscalPeriod>();
  for (const p of fiscalPeriods) {
    porMes.set(claveMesPeriodo(p), p);
  }
  for (const tx of transactions) {
    const ym = String(tx.transaction_date ?? '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym) || porMes.has(ym)) continue;
    const fiscal_year = Number(ym.slice(0, 4));
    const month = Number(ym.slice(5, 7));
    if (!Number.isInteger(fiscal_year) || !Number.isInteger(month) || month < 1 || month > 12) {
      continue;
    }
    porMes.set(ym, {
      id: `virtual:${ym}`,
      organization_id: organizationId,
      legal_entity_id: legalEntityId,
      fiscal_year,
      month,
      status: 'open',
    });
  }
  return [...porMes.values()].sort(
    (a, b) => b.fiscal_year * 100 + b.month - (a.fiscal_year * 100 + a.month),
  );
}

/**
 * Identificador del usuario actual.
 *
 * El servicio de conciliación lo exige para `journal_entries.created_by`. Se lee del
 * cliente de Supabase en lugar del contexto porque es el mismo valor que valida RLS.
 */
async function getUserId(): Promise<string | null> {
  const user = await getCurrentUser();
  return user?.id ?? null;
}

/** Dimensiones contables: la tabla existe y está vacía, no se inventan valores. */
type Dimensiones = Parameters<typeof JournalEntryModal>[0]['dimensions'];

export type Toast = { message: string; type: 'success' | 'info' | 'error' } | null;

export function useConciliacionShell() {
  const { activeOrganization } = useAuth();
  const datos = useModuleData(activeOrganization?.id ?? null);

  const [selectedAccount, setSelectedAccount] = useState<BankAccount | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  useEffect(() => {
    if (!selectedAccount && datos.bankAccounts.length > 0) {
      setSelectedAccount(datos.bankAccounts[0]);
    }
  }, [datos.bankAccounts, selectedAccount]);

  const legalEntity = datos.legalEntity;
  const cuentaActiva: BankAccount | null =
    (selectedAccount
      ? datos.bankAccounts.find((a) => a.id === selectedAccount.id)
      : undefined) ??
    datos.bankAccounts[0] ??
    null;
  const cuentas = datos.bankAccounts;

  const fiscalPeriods = useMemo(
    () =>
      combinarPeriodosDisponibles(
        datos.fiscalPeriods,
        datos.transactions,
        activeOrganization?.id ?? '',
        legalEntity?.id ?? '',
      ),
    [datos.fiscalPeriods, datos.transactions, activeOrganization?.id, legalEntity?.id],
  );

  const [selectedPeriodId, setSelectedPeriodId] = useState('');
  // Autoselección: por omisión, el período MÁS RECIENTE CON MOVIMIENTOS (priorizando la cuenta activa).
  // Si el usuario elige período manualmente, ya no se vuelve a autoseleccionar.
  const periodoAutoRef = useRef(true);
  const pendingFocusMonthRef = useRef<string | null>(null);
  const periodosSincronizadosRef = useRef<Set<string>>(new Set());

  const enfocarMesImportado = useCallback(
    (months?: string[]) => {
      const targetYm = [...(months ?? [])]
        .filter((ym) => /^\d{4}-\d{2}$/.test(ym))
        .sort((a, b) => b.localeCompare(a))[0];
      if (!targetYm) return;
      pendingFocusMonthRef.current = targetYm;
      const existente = fiscalPeriods.find((p) => claveMesPeriodo(p) === targetYm);
      if (existente) {
        pendingFocusMonthRef.current = null;
        setSelectedPeriodId(String(existente.id));
      }
    },
    [fiscalPeriods],
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onBankUpdated = (evt: Event) => {
      const detail = (evt as CustomEvent<BankUpdatedEventDetail>).detail;
      if (detail?.organizationId && activeOrganization?.id && detail.organizationId !== activeOrganization.id) return;
      if (detail?.legalEntityId && legalEntity?.id && detail.legalEntityId !== legalEntity.id) return;
      if (detail?.months && detail.months.length > 0) {
        enfocarMesImportado(detail.months);
      }
    };
    window.addEventListener(BANK_UPDATED_EVENT, onBankUpdated);
    return () => window.removeEventListener(BANK_UPDATED_EVENT, onBankUpdated);
  }, [activeOrganization?.id, legalEntity?.id, enfocarMesImportado]);

  // Si existen movimientos importados cuyo mes aún no tiene fila en `fiscal_periods`,
  // intentar crear el periodo real en segundo plano (best-effort, una vez por mes).
  const reloadDatos = datos.reload;
  useEffect(() => {
    if (datos.loading || !activeOrganization?.id || !legalEntity?.id || datos.transactions.length === 0) {
      return;
    }
    let sb: ReturnType<typeof getSupabase> | null = null;
    try {
      sb = getSupabase();
    } catch {
      return;
    }
    if (!sb || typeof sb.rpc !== 'function') return;

    const mesesEnBd = new Set(datos.fiscalPeriods.map((p) => claveMesPeriodo(p)));
    const faltantes = [
      ...new Set(
        datos.transactions
          .map((t) => String(t.transaction_date ?? '').slice(0, 7))
          .filter((ym) => /^\d{4}-\d{2}$/.test(ym) && !mesesEnBd.has(ym)),
      ),
    ].filter((ym) => {
      const key = `${legalEntity.id}:${ym}`;
      if (periodosSincronizadosRef.current.has(key)) return false;
      periodosSincronizadosRef.current.add(key);
      return true;
    });

    if (faltantes.length === 0) return;

    let cancelado = false;
    void Promise.allSettled(
      faltantes.map((ym) =>
        sb!.rpc('get_or_create_fiscal_period', {
          p_organization_id: activeOrganization.id,
          p_legal_entity_id: legalEntity.id,
          p_fecha: `${ym}-01`,
        }),
      ),
    ).then((resultados) => {
      if (cancelado) return;
      const algunoCreado = resultados.some(
        (r) => r.status === 'fulfilled' && !r.value.error,
      );
      if (algunoCreado) void reloadDatos();
    });

    return () => {
      cancelado = true;
    };
  }, [datos.loading, datos.fiscalPeriods, datos.transactions, activeOrganization?.id, legalEntity?.id, reloadDatos]);

  useEffect(() => {
    if (datos.loading || fiscalPeriods.length === 0) return;

    const pendingYm = pendingFocusMonthRef.current;
    if (pendingYm) {
      const match = fiscalPeriods.find((p) => claveMesPeriodo(p) === pendingYm);
      if (match) {
        pendingFocusMonthRef.current = null;
        if (String(match.id) !== selectedPeriodId) {
          setSelectedPeriodId(String(match.id));
        }
        return;
      }
    }

    if (selectedPeriodId.startsWith('virtual:')) {
      const ymVirtual = selectedPeriodId.slice('virtual:'.length);
      const realMatch = datos.fiscalPeriods.find((p) => claveMesPeriodo(p) === ymVirtual);
      if (realMatch) {
        setSelectedPeriodId(String(realMatch.id));
        return;
      }
    }

    const existeSeleccionado = fiscalPeriods.some((p) => String(p.id) === selectedPeriodId);
    if (existeSeleccionado && !periodoAutoRef.current) return;

    const txsCuenta = cuentaActiva
      ? (datos.transactions ?? []).filter((t) => t.bank_account_id === cuentaActiva.id)
      : (datos.transactions ?? []);
    const mesesCuenta = new Set(
      txsCuenta.map((t) => String(t.transaction_date ?? '').slice(0, 7)).filter(Boolean),
    );
    const mesesEntidad = new Set(
      (datos.transactions ?? [])
        .map((t) => String(t.transaction_date ?? '').slice(0, 7))
        .filter(Boolean),
    );
    const objetivo =
      fiscalPeriods.find((p) => mesesCuenta.has(claveMesPeriodo(p))) ??
      fiscalPeriods.find((p) => mesesEntidad.has(claveMesPeriodo(p))) ??
      fiscalPeriods[0];
    if (objetivo && String(objetivo.id) !== selectedPeriodId) {
      setSelectedPeriodId(String(objetivo.id));
    }
  }, [datos.loading, datos.fiscalPeriods, datos.transactions, fiscalPeriods, cuentaActiva, selectedPeriodId]);

  const elegirPeriodo = useCallback((id: string) => {
    periodoAutoRef.current = false;
    pendingFocusMonthRef.current = null;
    setSelectedPeriodId(id);
  }, []);

  const seleccionarMes = useCallback(
    (ym: string) => {
      const match = fiscalPeriods.find((p) => claveMesPeriodo(p) === ym);
      if (!match) return;
      periodoAutoRef.current = false;
      pendingFocusMonthRef.current = null;
      setSelectedPeriodId(String(match.id));
    },
    [fiscalPeriods],
  );

  const fiscalPeriod =
    fiscalPeriods.find((p) => p.id === selectedPeriodId) ?? fiscalPeriods[0] ?? PERIODO_VACIO;

  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([]);
  const [matches, setMatches] = useState<Record<string, ReconciliationMatch>>({});
  const [transactions, setTransactions] = useState<BankTransaction[]>([]);
  useEffect(() => {
    setJournalEntries(datos.journalEntries);
    setMatches(datos.matches);
    setTransactions(datos.transactions);
  }, [datos.journalEntries, datos.matches, datos.transactions]);

  const [selectedTxForDetail, setSelectedTxForDetail] = useState<BankTransaction | null>(null);
  const [editingJournalEntry, setEditingJournalEntry] = useState<JournalEntry | null>(null);
  const [isJournalModalOpen, setIsJournalModalOpen] = useState(false);
  const [isActModalOpen, setIsActModalOpen] = useState(false);
  const [isContpaqiModalOpen, setIsContpaqiModalOpen] = useState(false);
  const [isImporterModalOpen, setIsImporterModalOpen] = useState(false);
  const [isAuditModalOpen, setIsAuditModalOpen] = useState(false);

  const [toast, setToast] = useState<Toast>(null);
  const toastTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const approvalLock=useRef(false);
  useEffect(()=>()=>{if(toastTimer.current)clearTimeout(toastTimer.current);},[]);
  const dismissToast=useCallback(()=>{if(toastTimer.current)clearTimeout(toastTimer.current);setToast(null);},[]);
  const showToast = useCallback((message: string, type: 'success' | 'info' | 'error' = 'success',persistent=false) => {
    if(toastTimer.current)clearTimeout(toastTimer.current);
    setToast({ message, type });
    if(!persistent)toastTimer.current=setTimeout(()=>setToast(null),12000);
  }, []);

  /** Corre el motor EN LA BASE y recarga para mostrar lo recién persistido. */
  const runReasoningEngine = useCallback(async () => {
    if (!legalEntity || !cuentaActiva || !activeOrganization) {
      showToast('Falta entidad legal o cuenta bancaria para conciliar.', 'error');
      return;
    }
    setIsProcessing(true);
    try {
      const resumen = await runReconciliation({
        organizationId: activeOrganization.id,
        legalEntityId: legalEntity.id,
        bankAccountId: cuentaActiva.id,
        desde: `${fiscalPeriod.fiscal_year}-${String(fiscalPeriod.month).padStart(2, '0')}-01`,
        hasta: new Date(Date.UTC(fiscalPeriod.fiscal_year, fiscalPeriod.month, 0))
          .toISOString()
          .slice(0, 10),
        userId: (await getUserId()) ?? '',
      });
      await datos.reload();
      if (resumen.mensajeBloqueo) {
        showToast(
          `${resumen.mensajeBloqueo} ${resumen.movimientosBloqueadosSinVinculo} movimiento(s) bloqueado(s) sin vínculo.`,
          'error',
          true
        );
      } else {
        showToast(
          `Motor ejecutado y persistido: ${resumen.matches} match(es), ` +
            `${resumen.journalEntries} póliza(s), ${resumen.journalLines} partida(s).`
        );
      }
    } catch (e) {
      showToast(
        `Error en la conciliación: ${e instanceof Error ? e.message : String(e)}`,
        'error'
      );
    } finally {
      setIsProcessing(false);
    }
  }, [legalEntity, cuentaActiva, activeOrganization, fiscalPeriod, datos, showToast]);

  /**
   * Aprueba un match y PERSISTE la decisión. El estado local se actualiza después de que la
   * base confirmó: si algo falla se muestra el error en lugar de fingir éxito.
   */
  const handleApproveMatch = useCallback(
    async (_tx: BankTransaction, match: ReconciliationMatch) => {
      if(approvalLock.current)return;
      if (fiscalPeriod.status === 'closed') {showToast('No se puede contabilizar: el periodo fiscal se encuentra cerrado.','error',true);return;}
      approvalLock.current=true;setIsProcessing(true);
      showToast('Confirmando aprobación en el servidor… No repitas la operación.','info',true);
      try {
        const res=await requestDeadline(()=>approveMatch({matchId:String(match.id)}),{timeoutMs:30000,timeoutMessage:'No se recibió confirmación de la aprobación. Puede haber quedado guardada; actualiza el estado antes de repetir.'});
        setSelectedTxForDetail(null);
        const result=res.advertencias.length?`Aprobación con avisos: ${res.advertencias.join(' · ')}`:res.poliza_regenerada?`Póliza regenerada y contabilizada. Movimiento ${res.transaccion_actualizada?'conciliado':'sin cambio confirmado'} · ${res.polizas_actualizadas} póliza(s) contabilizada(s). Guardado en servidor.`:res.ya_estaba_confirmado?'La coincidencia ya estaba confirmada; no se repitió la aprobación.':`Coincidencia aprobada. Movimiento ${res.transaccion_actualizada?'conciliado':'sin cambio confirmado'} · ${res.polizas_actualizadas} póliza(s) contabilizada(s). Guardado en servidor.`;
        const resultType=res.advertencias.length?'error':'success';
        showToast(result,resultType,true);
        try{await requestDeadline(()=>datos.reload(),{timeoutMs:15000,timeoutMessage:'La actualización de la lista no respondió'});}
        catch{showToast(result+' No se pudo refrescar la lista. Recarga para consultar el estado; no vuelvas a aprobar.',res.advertencias.length?'error':'info',true);}
      }catch(e){showToast(`No se pudo confirmar el resultado: ${e instanceof Error?e.message:String(e)}`,'error',true);}
      finally{approvalLock.current=false;setIsProcessing(false);}
    },
    [fiscalPeriod.status,datos,showToast]
  );

  const handleUnlinkMatch = useCallback(
    async (tx: BankTransaction) => {
      const match = matches[tx.id];
      if (!match) {
        showToast('Este movimiento no tiene un match que desvincular.', 'error');
        return;
      }
      try {
        const res = await unlinkMatch({ matchId: String(match.id) });
        await datos.reload();
        setSelectedTxForDetail(null);
        showToast(
          `Match desvinculado y persistido: ${res.cfdis_liberados} CFDI liberado(s)` +
            (res.polizas_eliminadas > 0
              ? `, ${res.polizas_eliminadas} póliza(s) en borrador eliminada(s).`
              : '.')
        );
      } catch (e) {
        showToast(
          `No se pudo desvincular: ${e instanceof Error ? e.message : String(e)}`,
          'error'
        );
      }
    },
    [matches, datos, showToast]
  );

  const handleMarkInTransit = useCallback(
    (tx: BankTransaction) => {
      setTransactions((prev) =>
        prev.map((t) => (t.id === tx.id ? { ...t, status: 'in_transit' as const } : t))
      );
      setSelectedTxForDetail(null);
      showToast('Movimiento clasificado como partida en tránsito (en pantalla, sin guardar: se perderá al recargar).');
    },
    [showToast]
  );

  const handleOpenJournalEditor = useCallback(
    (tx: BankTransaction, match: ReconciliationMatch) => {
      const existing = journalEntries.find((e) => e.reconciliation_match_id === match.id);
      if (!existing) {
        showToast('Este match no tiene póliza asociada en la base de datos.', 'info');
        return;
      }
      setEditingJournalEntry(existing);
      setIsJournalModalOpen(true);
    },
    [journalEntries, showToast]
  );

  const handleSaveJournalEntry = useCallback(
    (updatedEntry: JournalEntry) => {
      setJournalEntries((prev) => {
        if (prev.some((e) => e.id === updatedEntry.id)) {
          return prev.map((e) => (e.id === updatedEntry.id ? updatedEntry : e));
        }
        return [...prev, updatedEntry];
      });
      showToast(`Póliza #${updatedEntry.entry_number} actualizada en pantalla (sin persistir).`);
    },
    [showToast]
  );

  const handleImportComplete = useCallback(
    (newImport: BankImport, newTxs: BankTransaction[]) => {
      setTransactions((prev) => [...prev, ...newTxs]);
      void datos.reload();
      showToast(
        `Importación completa: ${newImport.rows_imported} agregados, ` +
          `${newImport.rows_duplicated} duplicados omitidos.`
      );
    },
    [datos, showToast]
  );

  return {
    // datos
    datos,
    legalEntity,
    cuentaActiva,
    cuentas,
    fiscalPeriods,
    fiscalPeriod,
    transactions,
    matches,
    journalEntries,
    accounts: datos.accounts,
    auditEvents: datos.auditEvents,
    dimensions: [] as Dimensiones,

    // estado de operación
    isProcessing,
    selectedTxForDetail,
    setSelectedTxForDetail,
    editingJournalEntry,
    setEditingJournalEntry,
    setSelectedAccount,
    setSelectedPeriodId: elegirPeriodo,
    seleccionarMes,
    enfocarMesImportado,

    // modales
    isJournalModalOpen,
    setIsJournalModalOpen,
    isActModalOpen,
    setIsActModalOpen,
    isContpaqiModalOpen,
    setIsContpaqiModalOpen,
    isImporterModalOpen,
    setIsImporterModalOpen,
    isAuditModalOpen,
    setIsAuditModalOpen,

    // handlers
    runReasoningEngine,
    handleApproveMatch,
    handleUnlinkMatch,
    handleMarkInTransit,
    handleOpenJournalEditor,
    handleSaveJournalEntry,
    handleImportComplete,

    // ui
    toast,
    dismissToast,
    showToast,
  };
}

export type ConciliacionShell = ReturnType<typeof useConciliacionShell>;
