// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Carga de datos reales del Módulo 1
 * ---------------------------------------------------------------------------
 * Sustituye el mock en memoria (`src/data/mockMexicanData.ts`) por consultas a
 * Supabase. La página legada declaraba en su cabecera que operaba con datos mock
 * y que "no asumas que escribe en la base de datos"; esto cierra esa brecha para
 * la LECTURA.
 *
 * ALCANCE: este hook lee. Las acciones que escriben (aprobar un match, editar una
 * póliza) siguen siendo locales; persistirlas es el paso siguiente — ver
 * `docs/CONCILIACION-PERSISTENCIA.md`.
 *
 * LO QUE HAY QUE RECONSTRUIR, Y POR QUÉ
 *
 * Los componentes del módulo esperan formas que la base no devuelve tal cual:
 *
 *  1. `matches` indexado por `tx.id`. En la base, un match apunta al movimiento
 *     con `bank_transaction_id`; el Workbench y el Drawer buscan por el id del
 *     movimiento.
 *
 *  2. `cfdi_links` ANIDADOS en el match. La base los normaliza en
 *     `match_cfdi_links`. Se agrupan y se les adjunta el CFDI completo, porque el
 *     Drawer muestra `link.cfdi.uuid`.
 *
 *  3. `journalEntries` con `lines`. En la base, las partidas están en
 *     `journal_lines`; los modales esperan el arreglo dentro de la póliza.
 */
import { useCallback, useEffect, useState } from 'react';
import { getSupabase } from '@/kontia/lib/supabase';
import { useAuth } from '@/kontia/contexts/AuthContext';
import type {
  AuditEvent,
  BankAccount,
  BankTransaction,
  CfdiDocument,
  ChartOfAccount,
  FiscalPeriod,
  JournalEntry,
  LegalEntity,
  ReconciliationMatch,
  ReconciliationSession,
} from '@/kontia/types/kontia';

export interface ModuleData {
  legalEntity: LegalEntity | null;
  bankAccounts: BankAccount[];
  accounts: ChartOfAccount[];
  fiscalPeriods: FiscalPeriod[];
  transactions: BankTransaction[];
  cfdis: CfdiDocument[];
  /** Indexados por `bank_transaction_id`, que es como los busca la UI. */
  matches: Record<string, ReconciliationMatch>;
  journalEntries: JournalEntry[];
  reconciliationSessions: ReconciliationSession[];
  auditEvents: AuditEvent[];
  loading: boolean;
  error: string | null;
  /** Secciones que fallaron en una carga parcial (el resto sí se muestra). */
  avisosParciales: string[];
}

const VACIO: ModuleData = {
  legalEntity: null,
  bankAccounts: [],
  accounts: [],
  fiscalPeriods: [],
  transactions: [],
  cfdis: [],
  matches: {},
  journalEntries: [],
  reconciliationSessions: [],
  auditEvents: [],
  loading: true,
  error: null,
  avisosParciales: [],
};

/** Fila de `match_cfdi_links` con el CFDI embebido, si se pudo traer. */
interface EnlaceFila {
  match_id: string;
  cfdi_document_id: string;
  allocated_amount: number | null;
  cfdi_documents?: CfdiDocument | CfdiDocument[] | null;
}

/**
 * Convierte filas de `reconciliation_matches` + `match_cfdi_links` en el mapa que
 * espera la UI, con los enlaces anidados y el CFDI adjunto.
 */
function construirMatches(
  filas: Array<Record<string, unknown>>,
  enlaces: EnlaceFila[]
): Record<string, ReconciliationMatch> {
  const porMatch = new Map<string, EnlaceFila[]>();
  for (const e of enlaces) {
    if (!porMatch.has(e.match_id)) porMatch.set(e.match_id, []);
    porMatch.get(e.match_id)!.push(e);
  }

  const mapa: Record<string, ReconciliationMatch> = {};
  for (const f of filas) {
    const id = String(f.id);
    const txId = String(f.bank_transaction_id);
    const links = (porMatch.get(id) ?? []).map((e, i) => {
      // PostgREST devuelve la relación como objeto o como arreglo según el tipo
      // de relación; se normaliza.
      const cfdi = Array.isArray(e.cfdi_documents) ? e.cfdi_documents[0] : e.cfdi_documents;
      return {
        id: `${id}-link-${i}`,
        organization_id: String(f.organization_id),
        legal_entity_id: String(f.legal_entity_id),
        match_id: id,
        cfdi_document_id: e.cfdi_document_id,
        allocated_amount: Number(e.allocated_amount ?? 0),
        cfdi: cfdi ?? undefined,
      };
    });

    mapa[txId] = {
      id,
      organization_id: String(f.organization_id),
      legal_entity_id: String(f.legal_entity_id),
      session_id: String(f.session_id),
      bank_transaction_id: txId,
      strategy: f.strategy as ReconciliationMatch['strategy'],
      confidence_score: Number(f.confidence_score),
      score_breakdown: f.score_breakdown as ReconciliationMatch['score_breakdown'],
      explanation: String(f.explanation),
      status: f.status as ReconciliationMatch['status'],
      cfdi_links: links,
      created_at: String(f.created_at),
    };
  }
  return mapa;
}

/** Agrupa `journal_lines` dentro de su póliza, que es como los modales las usan. */
function construirPolizas(
  entradas: Array<Record<string, unknown>>,
  lineas: Array<Record<string, unknown>>
): JournalEntry[] {
  const porEntrada = new Map<string, Array<Record<string, unknown>>>();
  for (const l of lineas) {
    const id = String(l.journal_entry_id);
    if (!porEntrada.has(id)) porEntrada.set(id, []);
    porEntrada.get(id)!.push(l);
  }

  return entradas.map((e) => {
    const id = String(e.id);
    const propias = (porEntrada.get(id) ?? []).sort(
      (a, b) => Number(a.line_number) - Number(b.line_number)
    );
    return {
      ...(e as unknown as JournalEntry),
      lines: propias.map((l) => ({
        ...(l as unknown as JournalEntry['lines'][number]),
        line_number: Number(l.line_number),
        debit: Number(l.debit ?? 0),
        credit: Number(l.credit ?? 0),
      })),
    };
  });
}

/**
 * Carga los datos reales de una organización.
 *
 * @param organizationId Organización activa.
 * @param legalEntityId Entidad legal; si se omite, se usa la primera de la
 *   organización. El módulo trabaja sobre una entidad a la vez.
 */
export function useModuleData(
  organizationId: string | null,
  legalEntityId?: string | null
): ModuleData & { reload: () => Promise<void> } {
  const { activeLegalEntityId } = useAuth();
  const entidadObjetivo = legalEntityId ?? activeLegalEntityId;
  const [datos, setDatos] = useState<ModuleData>(VACIO);

  const cargar = useCallback(async () => {
    if (!organizationId) {
      setDatos({ ...VACIO, loading: false });
      return;
    }
    const supabase = getSupabase();
    setDatos((d) => ({ ...d, loading: true, error: null }));

    try {
      // ------------------------------------------------ 1. Entidad legal
      // El módulo trabaja sobre una entidad. Si no se indica, se usa la primera
      // de la organización.
      let entidadQuery = supabase
        .from('legal_entities')
        .select('*')
        .eq('organization_id', organizationId);
      if (entidadObjetivo) entidadQuery = entidadQuery.eq('id', entidadObjetivo);
      const { data: entidades, error: errEnt } = await entidadQuery
        .order('created_at', { ascending: true })
        .limit(1);

      if (errEnt) throw new Error(`Leyendo la entidad legal: ${errEnt.message}`);
      const entidad = (entidades?.[0] ?? null) as unknown as LegalEntity | null;

      if (!entidad) {
        // Sin entidad legal no hay nada que mostrar. No es un error: una
        // organización recién creada está en este estado.
        setDatos({ ...VACIO, loading: false });
        return;
      }

      // ------------------------------------------------ 2. Datos en paralelo
      // Consultas independientes: se lanzan juntas en lugar de encadenarlas, que
      // en serie sumaría latencias.
      const settledModulo = await Promise.allSettled([
          supabase.from('chart_of_accounts').select('*').eq('legal_entity_id', entidad.id),
          supabase
            .from('fiscal_periods')
            .select('*')
            .eq('legal_entity_id', entidad.id)
            .order('fiscal_year', { ascending: false })
            .order('month', { ascending: false }),
          supabase.from('bank_accounts').select('*').eq('legal_entity_id', entidad.id),
          supabase
            .from('bank_transactions')
            .select('*')
            .eq('legal_entity_id', entidad.id)
            .order('transaction_date', { ascending: false })
            .limit(1000),
          supabase
            .from('cfdi_documents')
            .select('*')
            .eq('legal_entity_id', entidad.id)
            .order('issue_date', { ascending: false })
            .limit(500),
          supabase
            .from('journal_entries')
            .select('*')
            .eq('legal_entity_id', entidad.id)
            .order('entry_date', { ascending: false })
            .limit(500),
          supabase.from('journal_lines').select('*').eq('legal_entity_id', entidad.id).limit(500),
          supabase
            .from('reconciliation_matches')
            .select('*')
            .eq('legal_entity_id', entidad.id)
            .order('created_at', { ascending: false })
            .limit(500),
          supabase.from('reconciliation_sessions').select('*').eq('legal_entity_id', entidad.id).order('created_at', { ascending: false }),
          supabase
            .from('audit_events')
            .select('*')
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: true })
            .limit(200),
        ]);

      // Carga parcial: una sección que falla no descarta el módulo entero; se
      // anota en avisosParciales y esa sección queda vacía, a la vista del usuario.
      const NOMBRES_SECCION = ['catálogo contable', 'periodos fiscales', 'cuentas bancarias', 'movimientos bancarios', 'CFDI', 'pólizas', 'partidas', 'matches', 'sedes', 'auditoría'];
      const extraerSeccion = (i: number): { data: unknown[] | null; error: { message: string } | null } => {
        const s = settledModulo[i];
        if (s.status === 'fulfilled') {
          const v = s.value as { data: unknown[] | null; error: { message: string } | null };
          return { data: v.data ?? null, error: v.error ?? null };
        }
        return { data: null, error: { message: s.reason instanceof Error ? s.reason.message : String(s.reason) } };
      };
      const [cuentas, periodos, banco, tx, cfdi, polizas, lineas, matches, sesiones, auditoria] =
        NOMBRES_SECCION.map((_, i) => extraerSeccion(i));
      const avisosParciales: string[] = [];
      [cuentas, periodos, banco, tx, cfdi, polizas, lineas, matches, sesiones, auditoria].forEach((r, i) => {
        if (r.error) avisosParciales.push(`No se pudo cargar ${NOMBRES_SECCION[i]}: ${r.error.message}`);
      });

      // ------------------------------------- 3. Enlaces a CFDI de los matches
      const idsMatches = (matches.data ?? []).map((m) => String((m as { id?: unknown }).id));
      let enlaces: EnlaceFila[] = [];
      if (idsMatches.length > 0) {
        const { data: filas, error: errEnlaces } = await supabase
          .from('match_cfdi_links')
          .select('match_id, cfdi_document_id, allocated_amount, cfdi_documents(*)')
          .in('match_id', idsMatches);
        if (errEnlaces) {
          throw new Error(`Leyendo los enlaces a CFDI: ${errEnlaces.message}`);
        }
        enlaces = (filas ?? []) as unknown as EnlaceFila[];
      }

      setDatos({
        legalEntity: entidad,
        bankAccounts: (banco.data ?? []) as unknown as BankAccount[],
        accounts: (cuentas.data ?? []) as unknown as ChartOfAccount[],
        fiscalPeriods: (periodos.data ?? []) as unknown as FiscalPeriod[],
        transactions: (tx.data ?? []) as unknown as BankTransaction[],
        cfdis: (cfdi.data ?? []) as unknown as CfdiDocument[],
        matches: construirMatches(
          (matches.data ?? []) as unknown as Array<Record<string, unknown>>,
          enlaces
        ),
        journalEntries: construirPolizas(
          (polizas.data ?? []) as unknown as Array<Record<string, unknown>>,
          (lineas.data ?? []) as unknown as Array<Record<string, unknown>>
        ),
        reconciliationSessions: (sesiones.data ?? []) as unknown as ReconciliationSession[],
        auditEvents: (auditoria.data ?? []) as unknown as AuditEvent[],
        loading: false,
        error: null,
        avisosParciales,
      });
    } catch (e) {
      setDatos((d) => ({
        ...d,
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      }));
    }
  }, [organizationId, entidadObjetivo, activeLegalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  return { ...datos, reload: cargar };
}
