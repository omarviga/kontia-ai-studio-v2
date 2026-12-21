// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Pólizas de viáticos y Caja Chica sobre el contrato AccountingEntry
 * ---------------------------------------------------------------------------
 * Construye las líneas de asiento (cargo/abono) de cada evento contable del
 * ciclo de viáticos y de Caja Chica. NO ejecuta la contabilización: devuelve
 * el `AccountingEntry` para que el flujo humano de propuesta/aprobación lo
 * postee (regla: nada se contabiliza sin aprobación humana).
 *
 * Caja Chica NO es un gasto: es un FONDO (activo). Por eso el gasto de caja
 * chica no toca bancos; sólo la constitución y la reposición lo hacen.
 *
 * El cálculo fiscal (topes diarios, IVA proporcional, no deducible) NO se
 * duplica aquí: el caller entrega los montos ya calculados por el motor
 * existente (`viaticosDesdeCfdi` / `reglasViaticos`).
 */

import type {
  AccountingEntry,
  AccountingEntryBankRelation,
  AccountingEntryCfdiRelation,
} from './accountingEntry';

export interface LineaAsiento {
  cuenta: string;
  descripcionCuenta: string;
  concepto: string;
  debe: number;
  haber: number;
}

export interface DatosEntry {
  rfc: string;
  anio: number;
  mes: string;
  numUnIdenPol: string;
  fecha: string;
  concepto: string;
  lineas: LineaAsiento[];
  cfdis?: AccountingEntryCfdiRelation[];
  bancos?: AccountingEntryBankRelation[];
}

/** Envuelve las líneas en el contrato genérico `AccountingEntry`. */
export function construirEntry(d: DatosEntry): AccountingEntry {
  return {
    header: {
      rfc: d.rfc,
      anio: d.anio,
      mes: d.mes,
      tipoSolicitud: 'AF',
      numUnIdenPol: d.numUnIdenPol,
      fecha: d.fecha,
      concepto: d.concepto,
    },
    transactions: d.lineas.map((l) => ({
      numCta: l.cuenta,
      desCta: l.descripcionCuenta,
      concepto: l.concepto,
      debe: l.debe,
      haber: l.haber,
    })),
    cfdiRelations: d.cfdis ?? [],
    bankRelations: d.bancos ?? [],
    attachments: [],
  };
}

function cuentaDe(c: { cuenta: string; descripcion: string }): { cuenta: string; descripcionCuenta: string } {
  return { cuenta: c.cuenta, descripcionCuenta: c.descripcion };
}

// ---------------------------------------------------------------------------
// Viáticos
// ---------------------------------------------------------------------------

/** 1. Anticipo: Dr Anticipo Viáticos / Cr Bancos. Sin CFDI (CA-008). */
export function lineasAnticipoViatico(p: {
  anticipo: { cuenta: string; descripcion: string };
  bancos: { cuenta: string; descripcion: string };
  monto: number;
  concepto?: string;
}): LineaAsiento[] {
  const c = p.concepto ?? 'Anticipo de viáticos';
  return [
    { ...cuentaDe(p.anticipo), concepto: c, debe: p.monto, haber: 0 },
    { ...cuentaDe(p.bancos), concepto: c, debe: 0, haber: p.monto },
  ];
}

/**
 * 2. Comprobación: Dr Gastos + Dr IVA acreditable (+ no deducible / IVA no
 * acreditable) / Cr Anticipo Viáticos. Si el gasto excede el anticipo, la
 * diferencia se abona a Cuenta por pagar al empleado (CA-009/011).
 */
export function lineasComprobacionViatico(p: {
  gastos: Array<{ cuenta: string; descripcion: string; monto: number }>;
  ivaAcreditable: { cuenta: string; descripcion: string; monto: number };
  noDeducible?: { cuenta: string; descripcion: string; monto: number };
  ivaNoAcreditable?: { cuenta: string; descripcion: string; monto: number };
  anticipo: { cuenta: string; descripcion: string; aplicado: number };
  cxpEmpleado?: { cuenta: string; descripcion: string };
  concepto?: string;
}): LineaAsiento[] {
  const c = p.concepto ?? 'Comprobación de viáticos';
  const lineas: LineaAsiento[] = [];
  for (const g of p.gastos) {
    if (g.monto > 0) lineas.push({ ...cuentaDe(g), concepto: c, debe: g.monto, haber: 0 });
  }
  if (p.ivaAcreditable.monto > 0) lineas.push({ ...cuentaDe(p.ivaAcreditable), concepto: c, debe: p.ivaAcreditable.monto, haber: 0 });
  if (p.noDeducible && p.noDeducible.monto > 0) lineas.push({ ...cuentaDe(p.noDeducible), concepto: c, debe: p.noDeducible.monto, haber: 0 });
  if (p.ivaNoAcreditable && p.ivaNoAcreditable.monto > 0) lineas.push({ ...cuentaDe(p.ivaNoAcreditable), concepto: c, debe: p.ivaNoAcreditable.monto, haber: 0 });

  const totalDebe = Math.round(lineas.reduce((s, l) => s + l.debe, 0) * 100) / 100;
  if (p.anticipo.aplicado < 0 || p.anticipo.aplicado > totalDebe) {
    throw new Error('El anticipo aplicado no puede ser negativo ni mayor que el gasto comprobado.');
  }
  lineas.push({ ...cuentaDe(p.anticipo), concepto: c, debe: 0, haber: p.anticipo.aplicado });

  const reembolso = Math.round((totalDebe - p.anticipo.aplicado) * 100) / 100;
  if (reembolso > 0) {
    if (!p.cxpEmpleado) throw new Error('Falta la cuenta por pagar al empleado para el reembolso.');
    lineas.push({ ...cuentaDe(p.cxpEmpleado), concepto: `Reembolso al colaborador · ${c}`, debe: 0, haber: reembolso });
  }
  return lineas;
}

/** 3. Devolución de sobrante: Dr Bancos / Cr Anticipo Viáticos (CA-010). */
export function lineasDevolucionSobrante(p: {
  anticipo: { cuenta: string; descripcion: string };
  bancos: { cuenta: string; descripcion: string };
  monto: number;
  concepto?: string;
}): LineaAsiento[] {
  const c = p.concepto ?? 'Devolución de sobrante de viáticos';
  return [
    { ...cuentaDe(p.bancos), concepto: c, debe: p.monto, haber: 0 },
    { ...cuentaDe(p.anticipo), concepto: c, debe: 0, haber: p.monto },
  ];
}

/** 4a. Reembolso: Dr Gastos + IVA / Cr CxP empleado (lo cubre la comprobación). */
/** 4b. Pago del reembolso: Dr CxP empleado / Cr Bancos (CA-011). */
export function lineasPagoReembolso(p: {
  cxpEmpleado: { cuenta: string; descripcion: string };
  bancos: { cuenta: string; descripcion: string };
  monto: number;
  concepto?: string;
}): LineaAsiento[] {
  const c = p.concepto ?? 'Pago de reembolso de viáticos';
  return [
    { ...cuentaDe(p.cxpEmpleado), concepto: c, debe: p.monto, haber: 0 },
    { ...cuentaDe(p.bancos), concepto: c, debe: 0, haber: p.monto },
  ];
}

/** 9. Cancelación de comprobación: revierte gasto/IVA y restaura el anticipo. */
export function lineasCancelacionComprobacion(p: {
  gastos: Array<{ cuenta: string; descripcion: string; monto: number }>;
  ivaAcreditable: { cuenta: string; descripcion: string; monto: number };
  anticipo: { cuenta: string; descripcion: string; aplicado: number };
  concepto?: string;
}): LineaAsiento[] {
  const c = p.concepto ?? 'Cancelación de comprobación de viáticos';
  const lineas: LineaAsiento[] = [];
  for (const g of p.gastos) {
    if (g.monto > 0) lineas.push({ ...cuentaDe(g), concepto: c, debe: 0, haber: g.monto });
  }
  if (p.ivaAcreditable.monto > 0) lineas.push({ ...cuentaDe(p.ivaAcreditable), concepto: c, debe: 0, haber: p.ivaAcreditable.monto });
  const total = Math.round(lineas.reduce((s, l) => s + l.haber, 0) * 100) / 100;
  if (p.anticipo.aplicado > total) throw new Error('La cancelación no puede restaurar más anticipo del comprobado.');
  lineas.push({ ...cuentaDe(p.anticipo), concepto: c, debe: p.anticipo.aplicado, haber: 0 });
  const diferencia = Math.round((total - p.anticipo.aplicado) * 100) / 100;
  if (diferencia > 0) throw new Error('La cancelación debe revertir exactamente el anticipo aplicado.');
  return lineas;
}

/** Conciliación de 4 términos (CA-013). */
export function conciliarAnticipoViatico(p: {
  anticipoEntregado: number;
  gastosComprobados: number;
  sobranteDevuelto: number;
  reembolsoAdicional: number;
}): { saldo: number; cuadra: boolean; mensaje?: string } {
  const saldo =
    Math.round((p.anticipoEntregado - p.gastosComprobados - p.sobranteDevuelto + p.reembolsoAdicional) * 100) / 100;
  const cuadra = Math.abs(saldo) < 0.005;
  return {
    saldo,
    cuadra,
    mensaje: cuadra ? undefined : 'La comisión presenta diferencias pendientes de conciliación.',
  };
}

// ---------------------------------------------------------------------------
// Caja Chica — fondo, no gasto
// ---------------------------------------------------------------------------

/** CC-1. Constitución del fondo: Dr Caja Chica / Cr Bancos. */
export function lineasConstitucionCajaChica(p: {
  cajaChica: { cuenta: string; descripcion: string };
  bancos: { cuenta: string; descripcion: string };
  monto: number;
  concepto?: string;
}): LineaAsiento[] {
  return lineasAnticipoViatico({
    anticipo: p.cajaChica,
    bancos: p.bancos,
    monto: p.monto,
    concepto: p.concepto ?? 'Constitución de fondo de caja chica',
  });
}

/** CC-2. Registro de gasto: Dr Gasto + Dr IVA / Cr Caja Chica (no toca bancos). */
export function lineasGastoCajaChica(p: {
  gastos: Array<{ cuenta: string; descripcion: string; monto: number }>;
  ivaAcreditable?: { cuenta: string; descripcion: string; monto: number };
  cajaChica: { cuenta: string; descripcion: string };
  concepto?: string;
}): LineaAsiento[] {
  const c = p.concepto ?? 'Registro de gasto de caja chica';
  const lineas: LineaAsiento[] = [];
  for (const g of p.gastos) {
    if (g.monto > 0) lineas.push({ ...cuentaDe(g), concepto: c, debe: g.monto, haber: 0 });
  }
  if (p.ivaAcreditable && p.ivaAcreditable.monto > 0) {
    lineas.push({ ...cuentaDe(p.ivaAcreditable), concepto: c, debe: p.ivaAcreditable.monto, haber: 0 });
  }
  const total = Math.round(lineas.reduce((s, l) => s + l.debe, 0) * 100) / 100;
  if (total <= 0) throw new Error('El gasto de caja chica debe ser mayor a cero.');
  lineas.push({ ...cuentaDe(p.cajaChica), concepto: c, debe: 0, haber: total });
  return lineas;
}

/** CC-3. Reposición del fondo: Dr Caja Chica / Cr Bancos. */
export function lineasReposicionCajaChica(p: {
  cajaChica: { cuenta: string; descripcion: string };
  bancos: { cuenta: string; descripcion: string };
  monto: number;
  concepto?: string;
}): LineaAsiento[] {
  return lineasAnticipoViatico({
    anticipo: p.cajaChica,
    bancos: p.bancos,
    monto: p.monto,
    concepto: p.concepto ?? 'Reposición de fondo de caja chica',
  });
}

/** CC-4. Ajuste por arqueo: faltante o sobrante contra Diferencias de Caja. */
export function lineasArqueoCajaChica(p: {
  cajaChica: { cuenta: string; descripcion: string };
  diferencias: { cuenta: string; descripcion: string };
  diferencia: number;
  tipo: 'faltante' | 'sobrante';
  concepto?: string;
}): LineaAsiento[] {
  if (!(p.diferencia > 0)) throw new Error('La diferencia de arqueo debe ser mayor a cero.');
  const c = p.concepto ?? `Ajuste por arqueo de caja chica (${p.tipo})`;
  if (p.tipo === 'faltante') {
    return [
      { ...cuentaDe(p.diferencias), concepto: c, debe: p.diferencia, haber: 0 },
      { ...cuentaDe(p.cajaChica), concepto: c, debe: 0, haber: p.diferencia },
    ];
  }
  return [
    { ...cuentaDe(p.cajaChica), concepto: c, debe: p.diferencia, haber: 0 },
    { ...cuentaDe(p.diferencias), concepto: c, debe: 0, haber: p.diferencia },
  ];
}
