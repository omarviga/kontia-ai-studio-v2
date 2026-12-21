/**
 * KONTIA — Regeneración del borrador de un match sin póliza (recuperación)
 * ---------------------------------------------------------------------------
 * Reconstruye la póliza en borrador de un match que no la tiene (en
 * particular, un match ya «confirmado» sin póliza: el estado heredado de
 * ene/nov 2026) reutilizando `buildProposedJournalEntry`, la misma función
 * del motor. No reimplementa la póliza ni recalcula IVA.
 *
 * Es una función pura: la persistencia (insertar el borrador y
 * contabilizarlo) la hace `approveMatch`.
 */
import type {
  BankTransaction,
  ChartOfAccount,
  JournalEntry,
  ReconciliationMatch,
} from '@/kontia/types/kontia';
import { buildProposedJournalEntry } from './reconciliationEngine';
import type { VinculoFlujo } from './contabilidad/resolverCorrespondencia';
import {
  etiquetaCuentaBancaria,
  verificarVinculoParaFecha,
} from './contabilidad/bloqueoSinVinculo';

/** ¿Un match en este estado y con este número de pólizas necesita borrador? */
export function necesitaBorrador(status: string, numeroPolizas: number): boolean {
  if (numeroPolizas > 0) return false;
  return status === 'proposed' || status === 'manual_override' || status === 'confirmed';
}

/**
 * Construye el borrador que le falta a un match.
 *
 * @throws Error de bloqueo («no está vinculada… Vincúlala en /cuentas…») si
 *   la cuenta sigue sin vínculo vigente para la fecha del movimiento.
 * @throws El error de `buildProposedJournalEntry` si falta otra cuenta.
 */
export function construirBorradorRegenerado(
  match: ReconciliationMatch,
  tx: BankTransaction,
  accounts: ChartOfAccount[],
  fiscalPeriodId: string,
  correspondencia: VinculoFlujo[],
  etiqueta?: string
): JournalEntry {
  const etiquetaCuenta = etiqueta ?? etiquetaCuentaBancaria();
  const verificacion = verificarVinculoParaFecha(
    correspondencia,
    tx.bank_account_id,
    tx.transaction_date,
    etiquetaCuenta
  );
  if (verificacion.bloqueado) {
    throw new Error(verificacion.mensaje ?? 'La cuenta bancaria no está vinculada a una cuenta contable.');
  }

  const poliza = buildProposedJournalEntry(match, tx, accounts, fiscalPeriodId, correspondencia);

  const lineasValidas = (poliza.lines ?? []).filter((l) => {
    const debe = Number(l.debit ?? 0);
    const haber = Number(l.credit ?? 0);
    return (debe > 0 && haber === 0) || (haber > 0 && debe === 0);
  });
  if (lineasValidas.length < 2) {
    throw new Error(
      `La póliza regenerada quedó con ${lineasValidas.length} partida(s) válida(s): se necesitan al menos 2.`
    );
  }
  const debe = lineasValidas.reduce((a, l) => a + Number(l.debit ?? 0), 0);
  const haber = lineasValidas.reduce((a, l) => a + Number(l.credit ?? 0), 0);
  if (Math.abs(debe - haber) > 0.005) {
    throw new Error(`La póliza regenerada no cuadra (debe ${debe}, haber ${haber}).`);
  }
  return { ...poliza, lines: lineasValidas };
}
