// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Servicio de Caja Chica (fondo, gasto, reposición, arqueo)
 * ---------------------------------------------------------------------------
 * Persiste los eventos en las tablas de la migración 0208 y construye la
 * propuesta contable (`AccountingEntry`) con las funciones puras del módulo de
 * pólizas. Nada se contabiliza sin aprobación humana: este servicio registra el
 * evento y deja la propuesta lista para el flujo de aprobación.
 *
 * Caja Chica es un FONDO (activo): el gasto no toca bancos; sólo la
 * constitución y la reposición lo hacen.
 */

import { getSupabase } from '@/kontia/lib/supabase';
import {
  construirEntry,
  lineasConstitucionCajaChica,
  lineasGastoCajaChica,
  lineasReposicionCajaChica,
  lineasArqueoCajaChica,
  type LineaAsiento,
} from './contabilidad/polizasViaticosCajaChica';
import type { AccountingEntry, AccountingEntryCfdiRelation } from './contabilidad/accountingEntry';

export interface ContextoCajaChica {
  organizationId: string;
  legalEntityId: string;
  userId: string;
  rfc: string;
  anio: number;
  mes: string;
}

export interface CuentaRef {
  cuenta: string;
  descripcion: string;
}

async function insertar(tabla: string, fila: Record<string, unknown>): Promise<string> {
  const sb = getSupabase();
  const { data, error } = await sb.from(tabla).insert(fila).select('id').single();
  if (error) throw new Error(`Guardando ${tabla}: ${error.message}`);
  return String((data as { id: string }).id);
}

function hoy(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Ajusta el saldo disponible del fondo. Antes sólo se fijaba al crear el
 * fondo; ahora cada evento (gasto, reposición, arqueo) lo mantiene al día.
 */
async function ajustarSaldo(fondoId: string, delta: number): Promise<void> {
  const sb = getSupabase();
  const { data, error } = await sb.from('petty_cash_funds').select('saldo_actual').eq('id', fondoId).single();
  if (error) throw new Error(`Leyendo el saldo del fondo: ${error.message}`);
  const actual = Number((data as { saldo_actual?: number } | null)?.saldo_actual ?? 0);
  const nuevo = Math.round((actual + delta) * 100) / 100;
  const { error: errUpdate } = await sb.from('petty_cash_funds').update({ saldo_actual: nuevo }).eq('id', fondoId);
  if (errUpdate) throw new Error(`Actualizando el saldo del fondo: ${errUpdate.message}`);
}

/** 1. Constitución del fondo: Dr Caja Chica / Cr Bancos. */
export async function crearFondoCajaChica(
  ctx: ContextoCajaChica,
  entrada: {
    fondoFolio: string;
    responsableId?: string | null;
    responsableNombre: string;
    montoAsignado: number;
    cajaChica: CuentaRef;
    bancos: CuentaRef;
  }
): Promise<{ fondoId: string; entry: AccountingEntry }> {
  if (!(entrada.montoAsignado > 0)) throw new Error('El monto asignado debe ser mayor a cero.');
  const lineas: LineaAsiento[] = lineasConstitucionCajaChica({
    cajaChica: entrada.cajaChica,
    bancos: entrada.bancos,
    monto: entrada.montoAsignado,
  });
  const entry = construirEntry({
    rfc: ctx.rfc,
    anio: ctx.anio,
    mes: ctx.mes,
    numUnIdenPol: `CC-${entrada.fondoFolio}-CONST`,
    fecha: hoy(),
    concepto: 'Constitución de fondo de caja chica',
    lineas,
  });
  const fondoId = await insertar('petty_cash_funds', {
    organization_id: ctx.organizationId,
    legal_entity_id: ctx.legalEntityId,
    fondo_folio: entrada.fondoFolio,
    responsable_id: entrada.responsableId ?? null,
    responsable_nombre: entrada.responsableNombre,
    monto_asignado: entrada.montoAsignado,
    saldo_actual: entrada.montoAsignado,
    fecha_creacion: hoy(),
    created_by: ctx.userId,
  });
  return { fondoId, entry };
}

/** 2. Registro de gasto: Dr Gasto + IVA / Cr Caja Chica (no toca bancos). */
export async function registrarGastoCajaChica(
  ctx: ContextoCajaChica,
  entrada: {
    fondoId: string;
    gastos: Array<{ cuenta: string; descripcion: string; monto: number }>;
    ivaAcreditable?: CuentaRef;
    ivaMonto?: number;
    /** Cuenta de gastos no deducibles (620000500000) para el split. */
    gastoNoDeducible?: CuentaRef;
    /** Cuenta de IVA no acreditable para el split. */
    ivaNoAcreditable?: CuentaRef;
    cfdiUuid?: string;
    /** RFC del emisor del CFDI (necesario para el CompNal). */
    cfdiRfc?: string;
    /** Monto total del CFDI (necesario para el CompNal). */
    cfdiMontoTotal?: number;
    cajaChica: CuentaRef;
    deducibilidad?: {
      status: 'DEDUCTIBLE' | 'PARCIALMENTE_DEDUCIBLE' | 'OBSERVADO' | 'NO_DEDUCTIBLE';
      deductibleAmount: number;
      nonDeductibleAmount: number;
      ivaAccreditable: number;
      ivaNonAccreditable: number;
      deducibility: unknown;
    };
  }
): Promise<{ gastoId: string; entry: AccountingEntry }> {
  const base = entrada.gastos.reduce((s, g) => s + g.monto, 0);
  const totalGasto = base + (entrada.ivaMonto ?? 0);
  if (!(totalGasto > 0)) throw new Error('El gasto de caja chica debe ser mayor a cero.');

  const lineas: LineaAsiento[] = [];
  const dictamen = entrada.deducibilidad;
  if (dictamen) {
    // Split deducible / no deducible e IVA según el dictamen (Medio 2).
    const cuentaGasto = entrada.gastos[0];
    if (!cuentaGasto) throw new Error('El gasto de caja chica requiere al menos una cuenta de gasto.');
    if (dictamen.deductibleAmount > 0) {
      lineas.push({ cuenta: cuentaGasto.cuenta, descripcionCuenta: cuentaGasto.descripcion, concepto: 'Gasto de caja chica · deducible', debe: dictamen.deductibleAmount, haber: 0 });
    }
    if (dictamen.nonDeductibleAmount > 0) {
      if (!entrada.gastoNoDeducible) throw new Error('Falta la cuenta de gastos no deducibles para el split.');
      lineas.push({ cuenta: entrada.gastoNoDeducible.cuenta, descripcionCuenta: entrada.gastoNoDeducible.descripcion, concepto: 'Gasto de caja chica · no deducible', debe: dictamen.nonDeductibleAmount, haber: 0 });
    }
    if (dictamen.ivaAccreditable > 0) {
      if (!entrada.ivaAcreditable) throw new Error('Falta la cuenta de IVA acreditable.');
      lineas.push({ cuenta: entrada.ivaAcreditable.cuenta, descripcionCuenta: entrada.ivaAcreditable.descripcion, concepto: 'IVA acreditable', debe: dictamen.ivaAccreditable, haber: 0 });
    }
    if (dictamen.ivaNonAccreditable > 0) {
      if (!entrada.ivaNoAcreditable) throw new Error('Falta la cuenta de IVA no acreditable para el split.');
      lineas.push({ cuenta: entrada.ivaNoAcreditable.cuenta, descripcionCuenta: entrada.ivaNoAcreditable.descripcion, concepto: 'IVA no acreditable', debe: dictamen.ivaNonAccreditable, haber: 0 });
    }
    const totalDebe = Math.round(lineas.reduce((s, l) => s + l.debe, 0) * 100) / 100;
    lineas.push({ cuenta: entrada.cajaChica.cuenta, descripcionCuenta: entrada.cajaChica.descripcion, concepto: 'Gasto de caja chica', debe: 0, haber: totalDebe });
  } else {
    // Sin dictamen: asiento directo (comportamiento previo).
    lineas.push(
      ...lineasGastoCajaChica({
        gastos: entrada.gastos,
        ivaAcreditable: entrada.ivaAcreditable && entrada.ivaMonto ? { ...entrada.ivaAcreditable, monto: entrada.ivaMonto } : undefined,
        cajaChica: entrada.cajaChica,
      })
    );
  }

  // Medio 1: ligar el CFDI al asiento para que el XML lleve CompNal.
  const cfdis: AccountingEntryCfdiRelation[] = [];
  if (entrada.cfdiUuid) {
    if (!entrada.cfdiRfc || !entrada.cfdiMontoTotal || entrada.cfdiMontoTotal <= 0) {
      throw new Error('Para ligar el CFDI al asiento se requiere UUID, RFC del emisor y MontoTotal > 0.');
    }
    cfdis.push({ transactionIndex: 0, uuid: entrada.cfdiUuid, rfc: entrada.cfdiRfc, montoTotal: entrada.cfdiMontoTotal });
  }

  const entry = construirEntry({
    rfc: ctx.rfc,
    anio: ctx.anio,
    mes: ctx.mes,
    numUnIdenPol: `CC-GASTO-${entrada.fondoId.slice(0, 8)}`,
    fecha: hoy(),
    concepto: 'Registro de gasto de caja chica',
    lineas,
    cfdis,
  });
  const gastoId = await insertar('petty_cash_expenses', {
    organization_id: ctx.organizationId,
    legal_entity_id: ctx.legalEntityId,
    fund_id: entrada.fondoId,
    expense_date: hoy(),
    cfdi_uuid: entrada.cfdiUuid ?? null,
    source: 'CAJA_CHICA',
    payment_method: 'EFECTIVO',
    amount: totalGasto,
    iva_trasladado: entrada.ivaMonto ?? 0,
    deducibility_status: entrada.deducibilidad?.status ?? 'OBSERVADO',
    deductible_amount: entrada.deducibilidad?.deductibleAmount ?? 0,
    non_deductible_amount: entrada.deducibilidad?.nonDeductibleAmount ?? 0,
    iva_acreditable: entrada.deducibilidad?.ivaAccreditable ?? 0,
    iva_non_acreditable: entrada.deducibilidad?.ivaNonAccreditable ?? 0,
    deducibility: entrada.deducibilidad?.deducibility ?? null,
    created_by: ctx.userId,
  });
  await ajustarSaldo(entrada.fondoId, -totalGasto);
  return { gastoId, entry };
}

/** 3. Reposición: Dr Caja Chica / Cr Bancos. */
export async function reponerFondoCajaChica(
  ctx: ContextoCajaChica,
  entrada: {
    fondoId: string;
    monto: number;
    cajaChica: CuentaRef;
    bancos: CuentaRef;
    bankTransactionId?: string | null;
    /**
     * Datos bancarios reales de la reposición. Si faltan, NO se adjunta la
     * relación Transferencia: un PLZ con cuentas/beneficiario vacíos no es válido.
     */
    transferencia?: {
      bancoOriNal: string;
      ctaOri?: string;
      bancoDestNal: string;
      ctaDest: string;
      benef: string;
      rfc: string;
    };
  }
): Promise<{ reposicionId: string; entry: AccountingEntry }> {
  if (!(entrada.monto > 0)) throw new Error('La reposición debe ser mayor a cero.');
  const lineas = lineasReposicionCajaChica({
    cajaChica: entrada.cajaChica,
    bancos: entrada.bancos,
    monto: entrada.monto,
  });
  const bancos = entrada.transferencia
    ? [
        {
          transactionIndex: 1,
          tipo: 'transferencia' as const,
          bancoOriNal: entrada.transferencia.bancoOriNal,
          ctaOri: entrada.transferencia.ctaOri,
          ctaDest: entrada.transferencia.ctaDest,
          bancoDestNal: entrada.transferencia.bancoDestNal,
          fecha: hoy(),
          benef: entrada.transferencia.benef,
          rfc: entrada.transferencia.rfc,
          monto: entrada.monto,
        },
      ]
    : undefined;
  const entry = construirEntry({
    rfc: ctx.rfc,
    anio: ctx.anio,
    mes: ctx.mes,
    numUnIdenPol: `CC-REPO-${entrada.fondoId.slice(0, 8)}`,
    fecha: hoy(),
    concepto: 'Reposición de fondo de caja chica',
    lineas,
    bancos,
  });
  const reposicionId = await insertar('petty_cash_replenishments', {
    organization_id: ctx.organizationId,
    legal_entity_id: ctx.legalEntityId,
    fund_id: entrada.fondoId,
    monto: entrada.monto,
    fecha: hoy(),
    bank_transaction_id: entrada.bankTransactionId ?? null,
    created_by: ctx.userId,
  });
  await ajustarSaldo(entrada.fondoId, entrada.monto);
  return { reposicionId, entry };
}

/** 4. Arqueo: ajuste por faltante o sobrante contra Diferencias de Caja. */
export async function registrarArqueoCajaChica(
  ctx: ContextoCajaChica,
  entrada: {
    fondoId: string;
    saldoTeorico: number;
    saldoFisico: number;
    cajaChica: CuentaRef;
    diferencias: CuentaRef;
  }
): Promise<{ arqueoId: string; entry: AccountingEntry | null }> {
  const diferencia = Math.round((entrada.saldoTeorico - entrada.saldoFisico) * 100) / 100;
  const tipo = diferencia === 0 ? 'cuadra' : diferencia > 0 ? 'faltante' : 'sobrante';
  const entry =
    tipo === 'cuadra'
      ? null
      : construirEntry({
          rfc: ctx.rfc,
          anio: ctx.anio,
          mes: ctx.mes,
          numUnIdenPol: `CC-ARQ-${entrada.fondoId.slice(0, 8)}`,
          fecha: hoy(),
          concepto: `Ajuste por arqueo de caja chica (${tipo})`,
          lineas: lineasArqueoCajaChica({
            cajaChica: entrada.cajaChica,
            diferencias: entrada.diferencias,
            diferencia: Math.abs(diferencia),
            tipo,
          }),
        });
  const arqueoId = await insertar('petty_cash_audits', {
    organization_id: ctx.organizationId,
    legal_entity_id: ctx.legalEntityId,
    fund_id: entrada.fondoId,
    fecha: hoy(),
    saldo_teorico: entrada.saldoTeorico,
    saldo_fisico: entrada.saldoFisico,
    diferencia,
    tipo,
    created_by: ctx.userId,
  });
  // El arqueo ajusta el saldo disponible al físico (faltante resta, sobrante suma).
  if (tipo === 'faltante') await ajustarSaldo(entrada.fondoId, -Math.abs(diferencia));
  else if (tipo === 'sobrante') await ajustarSaldo(entrada.fondoId, Math.abs(diferencia));
  return { arqueoId, entry };
}
