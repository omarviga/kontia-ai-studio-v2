/**
 * KONTIA — Saldo bancario para la conciliación del Flujo de Efectivo
 * ---------------------------------------------------------------------------
 * Suma el saldo bancario ÚNICAMENTE de cuentas bancarias:
 *   1. en MXN (moneda funcional),
 *   2. con correspondencia vigente (`bank_account_links`), y
 *   3. cuya cuenta contable vinculada es una cuenta de EFECTIVO del catálogo.
 *
 * Las cuentas excluidas se REPORTAN (sin_correspondencia, moneda_distinta, no_efectivo),
 * nunca se omiten en silencio. El extracto NO es fuente del flujo: es contraste.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { resolverSaldoUnicoCuenta, type MovimientoBanco } from '../bankOverviewService';

const r2 = (n: number): number => Math.round(n * 100) / 100;

/** Suma de `current_balance` de un conjunto de cuentas bancarias (puro, testeable). */
export function saldoBancarioFinal(cuentas: Array<{ current_balance?: number | null }>): number {
  return r2((cuentas ?? []).reduce((a, c) => a + Number(c.current_balance ?? 0), 0));
}

export interface SaldoBancarioConciliado {
  total: number; // Σ current_balance de bancos MXN vinculados a una cuenta de efectivo
  incluidas: number;
  sinCorrespondencia: number;
  monedaDistinta: number;
  noEfectivo: number;
}

/** Cálculo puro: filtra bancos MXN vinculados a cuentas de efectivo (correspondencia). */
export function calcularSaldoBancarioConciliado(
  bancos: Array<{ id: string; currency: string; currentBalance: number }>,
  links: Array<{ bankAccountId: string; accountId: string }>,
  efectivoContable: ReadonlySet<string>
): SaldoBancarioConciliado {
  const cuentaPorBanco = new Map(links.map((l) => [l.bankAccountId, l.accountId]));
  let total = 0;
  let incluidas = 0;
  let sinCorrespondencia = 0;
  let monedaDistinta = 0;
  let noEfectivo = 0;
  for (const b of bancos) {
    if (b.currency !== 'MXN') {
      monedaDistinta++;
      continue;
    }
    const cuenta = cuentaPorBanco.get(b.id);
    if (!cuenta) {
      sinCorrespondencia++;
      continue;
    }
    if (!efectivoContable.has(cuenta)) {
      noEfectivo++;
      continue;
    }
    total += b.currentBalance;
    incluidas++;
  }
  return { total: r2(total), incluidas, sinCorrespondencia, monedaDistinta, noEfectivo };
}

/** Saldo bancario conciliado (MXN + correspondencia + efectivo) de una entidad legal. */
export async function obtenerSaldoBancarioConciliado(
  legalEntityId: string,
  efectivoContable: ReadonlySet<string>
): Promise<SaldoBancarioConciliado> {
  const sb = getSupabase();
  const [{ data: bancos, error: errBancos }, { data: links, error: errLinks }] = await Promise.all([
    sb.from('bank_accounts').select('id, currency, current_balance').eq('legal_entity_id', legalEntityId).eq('is_active', true),
    sb.from('bank_account_links').select('bank_account_id, account_id').eq('legal_entity_id', legalEntityId).is('valid_to', null),
  ]);
  if (errBancos) throw new Error(`Leyendo saldo bancario: ${errBancos.message}`);
  if (errLinks) throw new Error(`Leyendo correspondencia: ${errLinks.message}`);
  const listaBancos = bancos ?? [];
  const sinSaldoIds = listaBancos
    .filter((b) => Number(b.current_balance ?? 0) === 0)
    .map((b) => String(b.id));
  let movs: MovimientoBanco[] = [];
  if (sinSaldoIds.length > 0) {
    const { data: txData } = await sb
      .from('bank_transactions')
      .select('id, bank_account_id, transaction_date, transaction_type, amount, balance_after, status, created_at')
      .eq('legal_entity_id', legalEntityId)
      .in('bank_account_id', sinSaldoIds)
      .order('transaction_date', { ascending: false })
      .limit(2000);
    movs = (txData ?? []) as MovimientoBanco[];
  }
  return calcularSaldoBancarioConciliado(
    listaBancos.map((b) => {
      const unico = resolverSaldoUnicoCuenta(
        { id: String(b.id), current_balance: Number(b.current_balance ?? 0) },
        movs
      );
      return { id: String(b.id), currency: String(b.currency), currentBalance: unico.saldo };
    }),
    (links ?? []).map((l) => ({ bankAccountId: String(l.bank_account_id), accountId: String(l.account_id) })),
    efectivoContable
  );
}

/**
 * Igual que `obtenerSaldoBancarioConciliado`, pero deriva el conjunto de cuentas de efectivo
 * del catálogo (es_efectivo o clasificacion_balance='efectivo'). Útil para consumidores que no
 * cargan `DatosContables` (dashboard, BI, inteligencia).
 */
export async function obtenerSaldoBancarioConciliadoAuto(
  legalEntityId: string
): Promise<SaldoBancarioConciliado> {
  const sb = getSupabase();
  const { data: cuentas, error } = await sb
    .from('chart_of_accounts')
    .select('id, es_efectivo, clasificacion_balance')
    .eq('legal_entity_id', legalEntityId);
  if (error) throw new Error(`Leyendo catálogo para efectivo: ${error.message}`);
  const efectivo = new Set<string>(
    (cuentas ?? [])
      .filter((c) => c.es_efectivo === true || c.clasificacion_balance === 'efectivo')
      .map((c) => String(c.id))
  );
  return obtenerSaldoBancarioConciliado(legalEntityId, efectivo);
}
