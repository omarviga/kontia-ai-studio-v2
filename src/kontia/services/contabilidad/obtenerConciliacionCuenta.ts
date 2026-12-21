/**
 * KONTIA — Conciliación por cuenta bancaria: integración de datos
 * ---------------------------------------------------------------------------
 * Reutiliza el cálculo puro `conciliarCuentaBancaria` (Etapa 5) + la resolución de
 * correspondencia (Etapa 4) + la balanza (saldo contable vinculado). No crea un motor nuevo.
 *
 * Saldo bancario = posición de `bank_accounts.current_balance` (fuente bancaria).
 * Saldo contable = saldo de la cuenta contable VINCULADA (pólizas, vía balanza).
 * La diferencia y el estado salen de `conciliarCuentaBancaria`.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarDatosContables } from './cargarDatosContables';
import { calcularBalanza } from './calcularBalanza';
import { resolverCorrespondenciaBancaria, type VinculoFlujo, type VinculoResuelto } from './resolverCorrespondencia';
import { conciliarCuentaBancaria, type ResultadoConciliacionCuenta } from './conciliacionCuentaBancaria';
import { dentroDeRango, polizasContabilizadas } from './tipos';

export interface ConciliacionCuentaCargada {
  bankAccountId: string;
  correspondencia: VinculoResuelto;
  resultado: ResultadoConciliacionCuenta;
}

export async function obtenerConciliacionCuenta(opts: {
  legalEntityId: string;
  bankAccountId: string;
  desde: string;
  hasta: string;
}): Promise<ConciliacionCuentaCargada> {
  const sb = getSupabase();
  const [datos, bancoRes, linksRes, movsRes] = await Promise.all([
    cargarDatosContables(opts.legalEntityId),
    sb.from('bank_accounts').select('id, organization_id, currency, current_balance').eq('id', opts.bankAccountId).single(),
    sb.from('bank_account_links').select('id, bank_account_id, account_id, valid_from, valid_to').eq('legal_entity_id', opts.legalEntityId),
    sb.from('bank_transactions').select('id, transaction_date, transaction_type, amount, status').eq('bank_account_id', opts.bankAccountId).gte('transaction_date', opts.desde).lte('transaction_date', opts.hasta),
  ]);

  if (bancoRes.error) {
    throw new Error(`Leyendo cuenta bancaria: ${bancoRes.error.message}`);
  }
  if (linksRes.error) {
    throw new Error(`Leyendo correspondencia bancaria-contable: ${linksRes.error.message}`);
  }
  if (movsRes.error) {
    throw new Error(`Leyendo movimientos bancarios: ${movsRes.error.message}`);
  }
  const banco = bancoRes.data;
  if (!banco) throw new Error('Cuenta bancaria no encontrada.');

  const links: VinculoFlujo[] = (linksRes.data ?? []).map((l) => ({
    id: String(l.id),
    bankAccountId: String(l.bank_account_id),
    accountId: String(l.account_id),
    validFrom: String(l.valid_from),
    validTo: l.valid_to ? String(l.valid_to) : null,
  }));

  const correspondencia = resolverCorrespondenciaBancaria(links, opts.bankAccountId, opts.hasta);

  // Saldo contable de la cuenta vinculada (balanza) + movimientos del período.
  const balanza = calcularBalanza(datos, { desde: opts.desde, hasta: opts.hasta });
  const filaContable = correspondencia.accountId
    ? balanza.filas.find((f) => f.accountId === correspondencia.accountId)
    : undefined;

  const movimientosContables = polizasContabilizadas(datos.polizas)
    .filter((p) => dentroDeRango(p.date, opts.desde, opts.hasta))
    .flatMap((p) =>
      p.lines
        .filter((l) => l.accountId === correspondencia.accountId)
        .map((l) => ({
          id: `${p.id}:${l.accountId}`,
          fecha: p.date,
          debe: Number(l.debit ?? 0),
          haber: Number(l.credit ?? 0),
          conciliado: false, // la vinculación contable↔banco precisa se integra en una fase posterior
        }))
    );

  const movimientosBancarios = (movsRes.data ?? []).map((m) => ({
    id: String(m.id),
    fecha: String(m.transaction_date),
    tipo: (String(m.transaction_type).toLowerCase() === 'credit' ? 'credit' : 'debit') as 'credit' | 'debit',
    monto: Number(m.amount ?? 0),
    conciliado: String(m.status) === 'reconciled',
  }));

  // Saldo inicial bancario = saldo actual menos el neto del período (para que final == current_balance).
  const netoPeriodo = movimientosBancarios.reduce((a, m) => a + (m.tipo === 'credit' ? m.monto : -m.monto), 0);
  const saldoInicialBanco = Number(banco.current_balance ?? 0) - netoPeriodo;

  const resultado = conciliarCuentaBancaria({
    organizationId: String(banco.organization_id),
    legalEntityId: opts.legalEntityId,
    bankAccountId: opts.bankAccountId,
    monedaBanco: String(banco.currency ?? 'MXN'),
    monedaContable: 'MXN',
    desde: opts.desde,
    hasta: opts.hasta,
    correspondencia,
    saldoInicialBanco,
    saldoInicialContable: filaContable?.saldoInicial ?? 0,
    movimientosBancarios,
    movimientosContables,
  });

  return { bankAccountId: opts.bankAccountId, correspondencia, resultado };
}
