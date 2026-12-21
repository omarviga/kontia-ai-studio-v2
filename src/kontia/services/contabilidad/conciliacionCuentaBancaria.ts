// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Conciliación precisa por cuenta bancaria (Etapa 5, cálculo puro)
 * ---------------------------------------------------------------------------
 * Construye la posición de conciliación de UNA cuenta bancaria, usando la correspondencia
 * bancaria-contable como ÚNICA fuente de asignación (sin heurísticas de nombre/código).
 *
 * FUENTES (documentadas):
 *   - Banco: `bank_accounts.initial_balance` + `bank_transactions` (credit=entrada, debit=salida).
 *   - Contable: saldo de la cuenta vinculada (debe=entrada, haber=salida), sólo pólizas posted.
 *   - Correspondencia: `resolverCorrespondenciaBancaria` (fecha efectiva, vigencia histórica).
 *
 * No se cierra, postea ni ajusta nada: sólo reporta la posición y clasifica la diferencia.
 */
import type { VinculoResuelto } from './resolverCorrespondencia';

export type EstadoDiferencia =
  | 'sin_diferencia'
  | 'diferencia_temporal'
  | 'diferencia_permanente'
  | 'diferencia_indeterminada'
  | 'sin_correspondencia'
  | 'correspondencia_invalida'
  | 'moneda_no_comparable';

export interface MovimientoBancarioConciliacion {
  id: string;
  fecha: string; // YYYY-MM-DD
  tipo: 'credit' | 'debit';
  monto: number;
  conciliado: boolean;
}

export interface MovimientoContableConciliacion {
  id: string;
  fecha: string;
  debe: number;
  haber: number;
  conciliado: boolean;
}

export interface TipoCambioAplicado {
  from: string;
  to: string;
  tasa: number;
  fecha: string;
  fuente: string;
}

export interface InsumoConciliacionCuenta {
  organizationId: string;
  legalEntityId: string;
  bankAccountId: string;
  monedaBanco: string;
  monedaContable: string;
  desde: string;
  hasta: string;
  correspondencia: VinculoResuelto;
  saldoInicialBanco: number;
  saldoInicialContable: number;
  movimientosBancarios: MovimientoBancarioConciliacion[];
  movimientosContables: MovimientoContableConciliacion[];
  tipoCambio?: TipoCambioAplicado;
  /** Motivo documentado que convierte una diferencia en PERMANENTE (evidencia suficiente). */
  evidenciaPermanente?: string;
}

export interface ResultadoConciliacionCuenta {
  organizationId: string;
  legalEntityId: string;
  bankAccountId: string;
  moneda: string;
  desde: string;
  hasta: string;
  correspondencia: VinculoResuelto;
  saldoBancarioInicial: number;
  entradasBancarias: number;
  salidasBancarias: number;
  saldoBancarioFinal: number;
  saldoContableInicial: number;
  entradasContables: number;
  salidasContables: number;
  saldoContableFinal: number;
  conciliados: number;
  bancariosPendientes: number;
  contablesPendientes: number;
  diferencia: number;
  estado: EstadoDiferencia;
  detalle: string;
  tipoCambio?: TipoCambioAplicado;
}

const TOLERANCIA = 0.01;
const suma = (nums: number[]): number => nums.reduce((a, n) => a + n, 0);

/** Conciliación de una cuenta bancaria en un período. Cálculo puro, sin redondeos intermedios. */
export function conciliarCuentaBancaria(insumo: InsumoConciliacionCuenta): ResultadoConciliacionCuenta {
  const base: ResultadoConciliacionCuenta = {
    organizationId: insumo.organizationId,
    legalEntityId: insumo.legalEntityId,
    bankAccountId: insumo.bankAccountId,
    moneda: insumo.monedaBanco,
    desde: insumo.desde,
    hasta: insumo.hasta,
    correspondencia: insumo.correspondencia,
    saldoBancarioInicial: insumo.saldoInicialBanco,
    entradasBancarias: 0,
    salidasBancarias: 0,
    saldoBancarioFinal: insumo.saldoInicialBanco,
    saldoContableInicial: insumo.saldoInicialContable,
    entradasContables: 0,
    salidasContables: 0,
    saldoContableFinal: insumo.saldoInicialContable,
    conciliados: 0,
    bancariosPendientes: 0,
    contablesPendientes: 0,
    diferencia: 0,
    estado: 'sin_diferencia',
    detalle: '',
    tipoCambio: insumo.tipoCambio,
  };

  // Estados de bloqueo (no se calcula sin correspondencia ni con monedas incomparables).
  if (insumo.correspondencia.estado === 'sin_correspondencia') {
    return { ...base, estado: 'sin_correspondencia', detalle: 'No hay correspondencia bancaria-contable para la cuenta bancaria.' };
  }
  if (insumo.correspondencia.estado === 'ambigua') {
    return { ...base, estado: 'correspondencia_invalida', detalle: insumo.correspondencia.razon ?? 'Correspondencia ambigua.' };
  }
  if (insumo.monedaBanco !== insumo.monedaContable && !insumo.tipoCambio) {
    return {
      ...base,
      estado: 'moneda_no_comparable',
      detalle: `Monedas distintas (banco ${insumo.monedaBanco} vs contable ${insumo.monedaContable}) sin tipo de cambio aplicable.`,
    };
  }

  // Banco: credit = entrada, debit = salida.
  const entradasBancarias = suma(insumo.movimientosBancarios.filter((m) => m.tipo === 'credit').map((m) => m.monto));
  const salidasBancarias = suma(insumo.movimientosBancarios.filter((m) => m.tipo === 'debit').map((m) => m.monto));
  const saldoBancarioFinal = insumo.saldoInicialBanco + entradasBancarias - salidasBancarias;

  // Contable: en una cuenta de efectivo, debe = entrada, haber = salida.
  const entradasContables = suma(insumo.movimientosContables.map((m) => m.debe));
  const salidasContables = suma(insumo.movimientosContables.map((m) => m.haber));
  const saldoContableFinal = insumo.saldoInicialContable + entradasContables - salidasContables;

  const conciliados = insumo.movimientosBancarios.filter((m) => m.conciliado).length;
  const bancariosPendientes = insumo.movimientosBancarios.filter((m) => !m.conciliado).length;
  const contablesPendientes = insumo.movimientosContables.filter((m) => !m.conciliado).length;

  // Diferencia en moneda funcional (si hay tipo de cambio, se convierte el saldo bancario).
  const factor = insumo.tipoCambio ? insumo.tipoCambio.tasa : 1;
  const saldoBancarioComparable = insumo.tipoCambio ? saldoBancarioFinal * factor : saldoBancarioFinal;
  const diferencia = saldoBancarioComparable - saldoContableFinal;

  // Clasificación de la diferencia con evidencia.
  let estado: EstadoDiferencia = 'sin_diferencia';
  let detalle = 'Conciliado: banco y contable coinciden.';
  if (Math.abs(diferencia) > TOLERANCIA) {
    if (insumo.evidenciaPermanente) {
      estado = 'diferencia_permanente';
      detalle = `Diferencia permanente documentada: ${insumo.evidenciaPermanente}`;
    } else {
      const pendienteBancoNeto = suma(
        insumo.movimientosBancarios.filter((m) => !m.conciliado).map((m) => (m.tipo === 'credit' ? m.monto : -m.monto))
      ) * factor;
      const pendienteContableNeto = suma(
        insumo.movimientosContables.filter((m) => !m.conciliado).map((m) => m.debe - m.haber)
      );
      if (Math.abs(diferencia - pendienteBancoNeto) <= TOLERANCIA) {
        estado = 'diferencia_temporal';
        detalle = 'La diferencia coincide con movimientos bancarios pendientes de contabilizar (en tránsito).';
      } else if (Math.abs(diferencia - pendienteContableNeto) <= TOLERANCIA) {
        estado = 'diferencia_temporal';
        detalle = 'La diferencia coincide con pólizas pendientes de conciliación bancaria.';
      } else {
        estado = 'diferencia_indeterminada';
        detalle = 'La diferencia no se explica por pendientes; se requiere evidencia para clasificarla como permanente.';
      }
    }
  }

  return {
    ...base,
    entradasBancarias,
    salidasBancarias,
    saldoBancarioFinal,
    entradasContables,
    salidasContables,
    saldoContableFinal,
    conciliados,
    bancariosPendientes,
    contablesPendientes,
    diferencia,
    estado,
    detalle,
  };
}
