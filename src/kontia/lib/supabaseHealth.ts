/**
 * KONTIA — Diagnóstico de conexión e integridad del esquema Supabase
 * ---------------------------------------------------------------------------
 * Comprueba, contra el proyecto real, tres cosas:
 *   1. Que la URL y la clave pública estén configuradas.
 *   2. Qué tablas del esquema responden (existen y son legibles).
 *   3. Si el esquema tiene permisos (GRANT) aplicados.
 *
 * Ante un error con `code === '42501'` (insufficient_privilege) PostgREST
 * responde HTTP 401. Ese caso significa que faltan GRANT y/o políticas RLS,
 * no que la clave sea incorrecta.
 */
import { supabase, supabaseConfig, SUPABASE_KEY_SOURCE } from './supabase';

/** Tablas del esquema KONTIA que se esperan en el proyecto. */
export const KONTIA_TABLES = [
  'organizations',
  'memberships',
  'legal_entities',
  'fiscal_periods',
  'bank_accounts',
  'bank_imports',
  'bank_transactions',
  'chart_of_accounts',
  'accounting_dimensions',
  'cfdi_documents',
  'payment_complements',
  'payment_complement_documents',
  'exchange_rates',
  'reconciliation_sessions',
  'reconciliation_matches',
  'match_cfdi_links',
  'journal_entries',
  'journal_lines',
  'audit_events',
] as const;

export type TableProbeStatus = 'ok' | 'rls_denied' | 'missing' | 'error';

export interface TableProbe {
  table: string;
  status: TableProbeStatus;
  code?: string;
  message?: string;
}

export interface SupabaseHealth {
  configured: boolean;
  missingEnv: readonly string[];
  keySource: string | null;
  endpoint: string | null;
  reachable: boolean;
  latencyMs?: number;
  /** `auth/v1/settings` respondió: la URL y la clave son válidas. */
  authReachable: boolean;
  tables: TableProbe[];
  schemaReady: boolean;
  summary: string;
}

/**
 * Traduce un error de PostgREST a una causa accionable.
 * `PGRST205` = tabla inexistente; `42501` = falta GRANT/RLS.
 */
function classify(code: string | undefined, message: string | undefined): TableProbeStatus {
  if (code === 'PGRST205') return 'missing';
  if (code === '42501' || code === 'PGRST301') return 'rls_denied';
  if (!code && message && /does not exist/i.test(message)) return 'missing';
  return 'error';
}

/**
 * Sondea la conexión y las tablas del esquema.
 * @param options.tables     Tablas a sondear (por defecto, el esquema KONTIA completo).
 * @param options.timeoutMs  Tiempo máximo total del sondeo.
 */
export async function checkSupabaseHealth(options?: {
  tables?: readonly string[];
  timeoutMs?: number;
}): Promise<SupabaseHealth> {
  const tables = options?.tables ?? KONTIA_TABLES;
  const base: SupabaseHealth = {
    configured: supabaseConfig.isConfigured,
    missingEnv: supabaseConfig.missing,
    keySource: SUPABASE_KEY_SOURCE,
    endpoint: supabaseConfig.url ?? null,
    reachable: false,
    authReachable: false,
    tables: [],
    schemaReady: false,
    summary: '',
  };

  if (!supabaseConfig.isConfigured) {
    return {
      ...base,
      summary: `Sin configurar. Faltan: ${supabaseConfig.missing.join(', ')}`,
    };
  }

  const startedAt = Date.now();

  // 1. Ping de autenticación: valida URL + clave sin depender del esquema.
  try {
    const { error } = await supabase.auth.getSession();
    base.authReachable = !error || error.name !== 'AuthRetryableFetchError';
  } catch {
    base.authReachable = false;
  }

  // 2. Ping de base de datos por tabla. Un `select` con `head` no trae filas.
  const probes = await Promise.all(
    tables.map(async (table): Promise<TableProbe> => {
      try {
        const { error } = await supabase.from(table).select('*', { count: 'exact', head: true });
        if (!error) return { table, status: 'ok' };
        return { table, status: classify(error.code, error.message), code: error.code, message: error.message };
      } catch (err) {
        return { table, status: 'error', message: err instanceof Error ? err.message : String(err) };
      }
    })
  );

  base.tables = probes;
  base.reachable = probes.some((p) => p.status === 'ok' || p.status === 'rls_denied');
  base.latencyMs = Date.now() - startedAt;

  const ok = probes.filter((p) => p.status === 'ok').length;
  const missing = probes.filter((p) => p.status === 'missing').length;
  const denied = probes.filter((p) => p.status === 'rls_denied').length;
  base.schemaReady = ok === probes.length;

  let summary: string;
  if (base.schemaReady) {
    summary = `Conexión correcta: ${ok}/${probes.length} tablas accesibles.`;
  } else if (missing === probes.length) {
    summary =
      `La base de datos responde pero el esquema KONTIA no está aplicado (${missing}/${probes.length} tablas inexistentes). ` +
      'Ejecuta `supabase/migrations/0001_kontia_p0_schema_and_rls.sql` en el SQL Editor.';
  } else if (denied > 0) {
    summary =
      `${ok} tablas accesibles, ${denied} con permisos insuficientes (42501) y ${missing} inexistentes. ` +
      'Faltan GRANT y/o políticas RLS: aplica la migración de permisos.';
  } else {
    summary = `${ok}/${probes.length} tablas accesibles (${missing} inexistentes).`;
  }

  return { ...base, summary };
}
