// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Parser de CFDI Nómina 1.2 → Modelo canónico (HT-001/HU-001/HU-002)
 * ---------------------------------------------------------------------------
 * Capa 1 de las tres: el parser lee el XML y produce el modelo canónico con
 * `accountingEvents`. NO genera pólizas. Si mañana el complemento pasa de 1.2
 * a 1.3, sólo cambia este parser; el motor contable no se toca.
 *
 * IMPORTANTE — esquema real de Nómina 1.2 (verificado contra el XSD del SAT):
 *  · Los datos del trabajador están en `nomina12:Receptor` (NO existe
 *    `nomina12:Empleado`). El RFC del empleado es `cfdi:Receptor/@Rfc`.
 *  · Los totales son ATRIBUTOS de `nomina12:Nomina` (TotalPercepciones,
 *    TotalDeducciones, TotalOtrosPagos), de `Percepciones` (TotalSueldos,
 *    TotalGravado, TotalExento) y de `Deducciones` (TotalImpuestosRetenidos,
 *    TotalOtrasDeducciones). NO existe `nomina12:Totales`.
 *  · NO existe `NetoPagado`: el neto es `cfdi:Comprobante/@Total`, que equivale
 *    a TotalPercepciones + TotalOtrosPagos − TotalDeducciones.
 *  · `PeriodicidadPago` es atributo de `nomina12:Receptor`.
 */

import { DOMParser } from '@xmldom/xmldom';
import type {
  AccountingEvent,
  CanonicalDeduction,
  CanonicalDocument,
  CanonicalEarning,
  CanonicalEmployee,
  CanonicalIncapacity,
  CanonicalOtherPayment,
  CanonicalTotals,
  CategoriaDeduccion,
  TipoGravamen,
} from './modeloCanonico';

const NS_CFDI = 'http://www.sat.gob.mx/cfd/4';
const NS_NOMINA = 'http://www.sat.gob.mx/nomina12';
const NS_TFD = 'http://www.sat.gob.mx/TimbreFiscalDigital';

export interface ContextoParseo {
  tenantId: string;
  costCenter?: string;
  branch?: string;
  policyTemplate?: string;
  /** Estatus del CFDI según el SAT (vigente por defecto). */
  estatusSAT?: 'VIGENTE' | 'CANCELADO';
}

const num = (v: string | null | undefined): number => {
  const n = Number(String(v ?? '').trim());
  return Number.isFinite(n) ? n : 0;
};

const attr = (el: XmlNodo, nombre: string): string =>
  el ? String(el.getAttribute(nombre) ?? '').trim() : '';

/**
 * El DOM de `@xmldom/xmldom` no comparte el tipo `Element` del navegador (le
 * faltan classList, className, etc.). El parser trabaja con el nodo XML nativo
 * de la librería, por eso usa este alias local.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type XmlNodo = any;

function hijos(root: XmlNodo, ns: string, local: string): XmlNodo[] {
  const lista = root.getElementsByTagNameNS(ns, local);
  return lista ? Array.from(lista) : [];
}

function primer(root: XmlNodo, ns: string, local: string): XmlNodo | null {
  return hijos(root, ns, local)[0] ?? null;
}

/** HU-001: detecta si el CFDI es de nómina (TipoDeComprobante = N). */
export function detectarTipoCfdi(xml: string): 'NOMINA' | null {
  try {
    const dom = new DOMParser({ onError: () => {} }).parseFromString(xml.replace(/^\uFEFF/, ''), 'text/xml');
    const raiz = dom.documentElement;
    if (!raiz) return null;
    return attr(raiz, 'TipoDeComprobante') === 'N' ? 'NOMINA' : null;
  } catch {
    return null;
  }
}

function normalizarGravamen(gravado: number, exento: number): TipoGravamen {
  if (gravado > 0 && exento > 0) return 'MIXTO';
  if (exento > 0) return 'EXENTO';
  return 'GRAVADO';
}

/** Clasifica una deducción por código SAT: ISR / seguridad social / otro. */
function categoriaDeduccion(codigo: string): CategoriaDeduccion {
  if (codigo === '002') return 'IMPUESTO'; // ISR
  // 001 Seguridad social, 003 Aportaciones al retiro, 005 Fondo de vivienda/Infonavit.
  if (['001', '003', '005'].includes(codigo)) return 'SEGURIDAD_SOCIAL';
  // 004 Otros (p. ej. «Ajuste al neto»), 009 cuotas sindicales, etc.
  return 'OTRO';
}

/**
 * Construye los `accountingEvents` que consumirá el motor contable.
 * Modelo de provisión: Dr Sueldos + Dr Otros pagos / Cr ISR retenido /
 * Cr IMSS retenido / Cr Sueldos por pagar.
 */
function construirEventos(
  totales: CanonicalTotals,
  deducciones: CanonicalDeduction[],
  otrosPagos: CanonicalOtherPayment[]
): AccountingEvent[] {
  const eventos: AccountingEvent[] = [];
  if (totales.totalEarnings > 0) {
    eventos.push({ eventType: 'SALARY', concept: 'Sueldos y salarios', amount: totales.totalEarnings, side: 'DEBIT' });
  }
  for (const d of deducciones) {
    if (d.amount <= 0) continue;
    const eventType: AccountingEvent['eventType'] =
      d.code === '002' ? 'ISR_WITHHELD' : d.code === '001' ? 'IMSS_WITHHELD' : d.code === '009' ? 'INFONAVIT_WITHHELD' : 'OTHER_DEDUCTION';
    eventos.push({ eventType, concept: d.description || `Deducción ${d.code}`, amount: d.amount, side: 'CREDIT' });
  }
  // M2: los otros pagos (subsidio, etc.) SÍ llegan a la póliza como cargo.
  for (const o of otrosPagos) {
    if (o.amount <= 0) continue;
    eventos.push({ eventType: 'OTHER_PAYMENT', concept: o.description || `Otro pago ${o.code}`, amount: o.amount, side: 'DEBIT' });
  }
  if (totales.netAmount > 0) {
    eventos.push({ eventType: 'NET_PAYABLE', concept: 'Sueldos por pagar', amount: totales.netAmount, side: 'CREDIT' });
  }
  return eventos;
}

/** Parser principal: CFDI Nómina 1.2 → CanonicalDocument. */
export function parsearNomina12(xml: string, ctx: ContextoParseo): CanonicalDocument {
  if (!ctx.tenantId) throw new Error('Falta tenantId para el modelo canónico.');
  const parseErrors: string[] = [];
  const dom = new DOMParser({ onError: (_l: string, m: string) => { parseErrors.push(m); } }).parseFromString(xml.replace(/^\uFEFF/, ''), 'text/xml');
  if (parseErrors.length) throw new Error(`XML malformado: ${parseErrors[0]}`);

  const comprobante = dom.documentElement;
  if (!comprobante) throw new Error('XML sin elemento raíz.');
  if (attr(comprobante, 'TipoDeComprobante') !== 'N') {
    throw new Error('El CFDI no es de nómina (TipoDeComprobante distinto de N).');
  }

  const tfd = primer(comprobante, NS_TFD, 'TimbreFiscalDigital');
  const uuid = attr(tfd, 'UUID');
  if (!uuid) throw new Error('El CFDI no tiene UUID en el TimbreFiscalDigital.');

  const emisorEl = primer(comprobante, NS_CFDI, 'Emisor');
  const receptorEl = primer(comprobante, NS_CFDI, 'Receptor');
  const rfcEmisor = attr(emisorEl, 'Rfc').toUpperCase();
  const nombreEmisor = attr(emisorEl, 'Nombre');
  const rfcReceptor = attr(receptorEl, 'Rfc').toUpperCase();
  const nombreReceptor = attr(receptorEl, 'Nombre');

  const nomina = primer(comprobante, NS_NOMINA, 'Nomina');
  if (!nomina) throw new Error('El CFDI no contiene el complemento Nómina.');

  // Datos del trabajador: nomina12:Receptor (NO existe Empleado).
  const receptorNomina = primer(nomina, NS_NOMINA, 'Receptor');
  const employee: CanonicalEmployee = {
    employeeNumber: attr(receptorNomina, 'NumEmpleado') || undefined,
    rfc: rfcReceptor,
    curp: attr(receptorNomina, 'Curp') || undefined,
    nss: attr(receptorNomina, 'NumSeguridadSocial') || undefined,
    hireDate: attr(receptorNomina, 'FechaInicioRelLaboral') || undefined,
    employeeType: attr(receptorNomina, 'TipoContrato') || undefined,
    unionized: attr(receptorNomina, 'Sindicalizado') === 'Sí',
    department: attr(receptorNomina, 'Departamento') || undefined,
    position: attr(receptorNomina, 'Puesto') || undefined,
    contractType: attr(receptorNomina, 'TipoContrato') || undefined,
    workdayType: attr(receptorNomina, 'TipoJornada') || undefined,
    regimenType: attr(receptorNomina, 'TipoRegimen') || undefined,
    riskClass: attr(receptorNomina, 'RiesgoPuesto') || undefined,
    bankAccount: attr(receptorNomina, 'CuentaBancaria') || undefined,
  };

  const percepcionesEl = primer(nomina, NS_NOMINA, 'Percepciones');
  const earnings: CanonicalEarning[] = hijos(percepcionesEl ?? nomina, NS_NOMINA, 'Percepcion').map((p) => {
    const gravado = num(attr(p, 'ImporteGravado'));
    const exento = num(attr(p, 'ImporteExento'));
    const codigo = attr(p, 'TipoPercepcion');
    return {
      code: codigo,
      description: attr(p, 'Concepto') || `Percepción ${codigo}`,
      taxType: normalizarGravamen(gravado, exento),
      taxableAmount: gravado,
      exemptAmount: exento,
      amount: Math.round((gravado + exento) * 100) / 100,
    };
  });

  const deduccionesEl = primer(nomina, NS_NOMINA, 'Deducciones');
  const deductions: CanonicalDeduction[] = hijos(deduccionesEl ?? nomina, NS_NOMINA, 'Deduccion').map((d) => {
    const codigo = attr(d, 'TipoDeduccion');
    return {
      code: codigo,
      description: attr(d, 'Concepto') || `Deducción ${codigo}`,
      amount: num(attr(d, 'Importe')),
      category: categoriaDeduccion(codigo),
    };
  });

  const otrosEl = primer(nomina, NS_NOMINA, 'OtrosPagos');
  const otherPayments: CanonicalOtherPayment[] = hijos(otrosEl ?? nomina, NS_NOMINA, 'OtroPago').map((o) => ({
    code: attr(o, 'TipoOtroPago'),
    description: attr(o, 'Concepto') || `Otro pago ${attr(o, 'TipoOtroPago')}`,
    amount: num(attr(o, 'Importe')),
  }));

  const incapacidadesEl = primer(nomina, NS_NOMINA, 'Incapacidades');
  const incapacities: CanonicalIncapacity[] = hijos(incapacidadesEl ?? nomina, NS_NOMINA, 'Incapacidad').map((i) => ({
    type: attr(i, 'TipoIncapacidad'),
    days: num(attr(i, 'DiasIncapacidad')),
    amount: num(attr(i, 'ImporteMonetario')),
  }));

  // Totales: atributos de Nomina/Percepciones + Total del Comprobante (neto).
  const totalPercepciones = num(attr(nomina, 'TotalPercepciones'));
  const totalDeducciones = num(attr(nomina, 'TotalDeducciones'));
  const totalOtrosPagos = num(attr(nomina, 'TotalOtrosPagos'));
  const totalSueldos = num(attr(percepcionesEl, 'TotalSueldos'));
  const totalGravado = num(attr(percepcionesEl, 'TotalGravado'));
  const totalExento = num(attr(percepcionesEl, 'TotalExento'));
  const totalComprobante = num(attr(comprobante, 'Total'));
  const totals: CanonicalTotals = {
    grossSalary: totalSueldos,
    totalEarnings: totalPercepciones,
    totalDeductions: totalDeducciones,
    totalOtherPayments: totalOtrosPagos,
    // NO existe NetoPagado; el neto es el Total del CFDI.
    netAmount: totalComprobante,
    taxableAmount: totalGravado,
    exemptAmount: totalExento,
  };

  const fechaEmision = attr(comprobante, 'Fecha');
  const fechaPago = attr(nomina, 'FechaPago') || undefined;
  const fechaPeriodo = fechaPago ?? fechaEmision;
  const anio = Number(fechaPeriodo.slice(0, 4)) || new Date().getFullYear();
  const mes = Number(fechaPeriodo.slice(5, 7)) || new Date().getMonth() + 1;

  return {
    tenantId: ctx.tenantId,
    taxpayerRFC: rfcEmisor,
    source: 'SAT',
    documentType: 'NOMINA',
    document: {
      documentId: uuid,
      cfdiVersion: '4.0',
      complementVersion: attr(nomina, 'Version') || '1.2',
      rfcEmisor,
      nombreEmisor,
      rfcReceptor,
      nombreReceptor,
      fechaEmision,
      fechaPago,
      estatusSAT: ctx.estatusSAT ?? 'VIGENTE',
      subtotal: num(attr(comprobante, 'SubTotal')),
      total: totalComprobante,
      moneda: attr(comprobante, 'Moneda') || 'MXN',
    },
    employee,
    earnings,
    deductions,
    otherPayments,
    incapacities,
    totals,
    accounting: {
      fiscalYear: anio,
      month: mes,
      periodicity: attr(receptorNomina, 'PeriodicidadPago') || undefined,
      companyRFC: rfcEmisor,
      costCenter: ctx.costCenter,
      branch: ctx.branch,
      policyTemplate: ctx.policyTemplate,
    },
    accountingEvents: construirEventos(totals, deductions, otherPayments),
  };
}

/**
 * HU-008: integridad de la nómina antes de contabilizar.
 * Fórmula corregida: percepciones + otros pagos = deducciones + neto.
 */
export function validarIntegridadNomina(doc: CanonicalDocument): { valido: boolean; errores: string[] } {
  const errores: string[] = [];
  const t = doc.totals;
  const debe = Math.round((t.totalEarnings + t.totalOtherPayments) * 100) / 100;
  const haber = Math.round((t.totalDeductions + t.netAmount) * 100) / 100;
  if (debe !== haber) {
    errores.push(
      `Percepciones + otros pagos (${debe.toFixed(2)}) no coincide con deducciones + neto (${haber.toFixed(2)}).`
    );
  }
  const cargos = Math.round(
    doc.accountingEvents.reduce((s, e) => s + (e.side === 'DEBIT' ? e.amount : 0), 0) * 100
  ) / 100;
  const abonos = Math.round(
    doc.accountingEvents.reduce((s, e) => s + (e.side === 'CREDIT' ? e.amount : 0), 0) * 100
  ) / 100;
  if (cargos !== abonos) {
    errores.push(`Los accountingEvents no cuadran: cargos ${cargos.toFixed(2)} vs abonos ${abonos.toFixed(2)}.`);
  }
  return { valido: errores.length === 0, errores };
}
