/**
 * KONTIA — Motor contable de nómina (HU-003/004/005/006/007/009)
 * ---------------------------------------------------------------------------
 * Capa 3 de las tres. Consume el MODELO CANÓNICO (`accountingEvents`), nunca
 * el XML. Genera borradores (`PolicyDraft`) para revisión del contador: nada
 * se contabiliza sin aprobación humana.
 */

import type { CanonicalDocument, CanonicalEmployee } from './modeloCanonico';
import { validarIntegridadNomina } from './parserNomina12';

export interface CuentaNomina {
  cuenta: string;
  descripcion: string;
}

/** Plantilla contable por cliente (HU-005): evento contable → cuenta. */
export interface PlantillaContableNomina {
  rfc: string;
  mapeo: Record<string, CuentaNomina>;
}

/** Cuentas por defecto cuando el cliente no configuró plantilla. */
export const CONCEPTOS_NOMINA: Record<string, CuentaNomina> = {
  SALARY: { cuenta: '6010-001', descripcion: 'Sueldos y salarios' },
  ISR_WITHHELD: { cuenta: '2130-001', descripcion: 'ISR retenido' },
  IMSS_WITHHELD: { cuenta: '2140-001', descripcion: 'IMSS retenido' },
  INFONAVIT_WITHHELD: { cuenta: '2150-001', descripcion: 'Infonavit retenido' },
  OTHER_DEDUCTION: { cuenta: '2160-001', descripcion: 'Otras deducciones' },
  OTHER_PAYMENT: { cuenta: '6200-001', descripcion: 'Otros pagos' },
  NET_PAYABLE: { cuenta: '2100-001', descripcion: 'Sueldos por pagar' },
  BANK: { cuenta: '1100-001', descripcion: 'Bancos' },
};

export function plantillaPorDefecto(rfc: string): PlantillaContableNomina {
  return { rfc, mapeo: { ...CONCEPTOS_NOMINA } };
}

export interface EntradaPoliza {
  cuenta: string;
  descripcion: string;
  concepto: string;
  debe: number;
  haber: number;
}

export interface PolicyDraft {
  type: 'PAYROLL_ACCRUAL' | 'PAYROLL_PAYMENT';
  date: string;
  concept: string;
  entries: EntradaPoliza[];
  origen: {
    documentId: string;
    employeeRfc: string;
    employeeName: string;
  };
}

function cuentaDe(plantilla: PlantillaContableNomina, tipo: string): CuentaNomina {
  return plantilla.mapeo[tipo] ?? CONCEPTOS_NOMINA[tipo] ?? { cuenta: '9999-999', descripcion: `Sin mapeo: ${tipo}` };
}

/**
 * HU-004: póliza de provisión desde `accountingEvents`.
 * Ej.: Dr Sueldos 15,000 / Cr ISR 1,500 / Cr IMSS 500 / Cr Sueldos por pagar 13,000.
 */
export function construirPolizaProvision(doc: CanonicalDocument, plantilla: PlantillaContableNomina): PolicyDraft {
  const entries: EntradaPoliza[] = doc.accountingEvents.map((e) => {
    const c = cuentaDe(plantilla, e.eventType);
    return {
      cuenta: c.cuenta,
      descripcion: c.descripcion,
      concepto: e.concept,
      debe: e.side === 'DEBIT' ? e.amount : 0,
      haber: e.side === 'CREDIT' ? e.amount : 0,
    };
  });
  return {
    type: 'PAYROLL_ACCRUAL',
    date: doc.document.fechaEmision.slice(0, 10),
    concept: `Provisión de nómina · ${doc.employee?.employeeNumber ?? doc.document.nombreReceptor} · ${doc.document.fechaEmision.slice(0, 10)}`,
    entries,
    origen: {
      documentId: doc.document.documentId,
      employeeRfc: doc.employee?.rfc ?? doc.document.rfcReceptor,
      employeeName: doc.document.nombreReceptor,
    },
  };
}

/** HU-007: póliza de pago Dr Sueldos por pagar / Cr Bancos (si hay NetoPagado). */
export function construirPolizaPago(doc: CanonicalDocument, plantilla: PlantillaContableNomina): PolicyDraft | null {
  const neto = Math.round(doc.totals.netAmount * 100) / 100;
  if (neto <= 0) return null;
  const cxp = cuentaDe(plantilla, 'NET_PAYABLE');
  const banco = cuentaDe(plantilla, 'BANK');
  return {
    type: 'PAYROLL_PAYMENT',
    date: (doc.document.fechaPago ?? doc.document.fechaEmision).slice(0, 10),
    concept: `Pago de nómina · ${doc.document.documentId}`,
    entries: [
      { cuenta: cxp.cuenta, descripcion: cxp.descripcion, concepto: 'Pago de sueldos por pagar', debe: neto, haber: 0 },
      { cuenta: banco.cuenta, descripcion: banco.descripcion, concepto: 'Pago de sueldos por pagar', debe: 0, haber: neto },
    ],
    origen: {
      documentId: doc.document.documentId,
      employeeRfc: doc.employee?.rfc ?? doc.document.rfcReceptor,
      employeeName: doc.document.nombreReceptor,
    },
  };
}

/** HU-006: generación masiva (Empresa A, B, C… → borradores). */
export interface ResultadoMasivo {
  borradores: PolicyDraft[];
  errores: Array<{ documentId: string; error: string }>;
}

export function generarPolizasMasivas(
  docs: CanonicalDocument[],
  plantillas: Record<string, PlantillaContableNomina>,
  opciones?: { incluirPago?: boolean }
): ResultadoMasivo {
  const borradores: PolicyDraft[] = [];
  const errores: Array<{ documentId: string; error: string }> = [];
  for (const doc of docs) {
    try {
      // M1: no se genera borrador si la nómina no cuadra.
      const integridad = validarIntegridadNomina(doc);
      if (!integridad.valido) throw new Error(integridad.errores.join(' · '));
      const plantilla = plantillas[doc.taxpayerRFC] ?? plantillaPorDefecto(doc.taxpayerRFC);
      borradores.push(construirPolizaProvision(doc, plantilla));
      if (opciones?.incluirPago) {
        const pago = construirPolizaPago(doc, plantilla);
        if (pago) borradores.push(pago);
      }
    } catch (e) {
      errores.push({ documentId: doc.document.documentId, error: (e as Error).message });
    }
  }
  return { borradores, errores };
}

// ---------------------------------------------------------------------------
// HU-003 — Expediente laboral automático
// ---------------------------------------------------------------------------

export interface ExpedienteLaboral {
  creable: boolean;
  empleado: CanonicalEmployee;
  faltantes: string[];
}

/** Regla: si existe CFDI con RFC + CURP + NSS, se puede crear el empleado. */
export function construirExpedienteLaboral(doc: CanonicalDocument): ExpedienteLaboral {
  const empleado: CanonicalEmployee = doc.employee ?? { rfc: doc.document.rfcReceptor };
  const faltantes: string[] = [];
  if (!empleado.rfc) faltantes.push('RFC');
  if (!empleado.curp) faltantes.push('CURP');
  if (!empleado.nss) faltantes.push('NSS');
  return { creable: faltantes.length === 0, empleado, faltantes };
}

// ---------------------------------------------------------------------------
// HU-009 — Reporte de retenciones
// ---------------------------------------------------------------------------

export interface FilaRetencion {
  rfcEmisor: string;
  nombreEmisor: string;
  rfcEmpleado: string;
  nombreEmpleado: string;
  periodo: string;
  isr: number;
  imss: number;
  infonavit: number;
  subsidio: number;
  neto: number;
}

export function reporteRetenciones(docs: CanonicalDocument[]): FilaRetencion[] {
  return docs.map((d) => ({
    rfcEmisor: d.document.rfcEmisor,
    nombreEmisor: d.document.nombreEmisor,
    rfcEmpleado: d.employee?.rfc ?? d.document.rfcReceptor,
    nombreEmpleado: d.document.nombreReceptor,
    periodo: `${d.accounting.fiscalYear}-${String(d.accounting.month).padStart(2, '0')}`,
    isr: d.deductions.filter((x) => x.code === '002').reduce((s, x) => s + x.amount, 0),
    imss: d.deductions.filter((x) => x.code === '001').reduce((s, x) => s + x.amount, 0),
    infonavit: d.deductions.filter((x) => x.code === '009').reduce((s, x) => s + x.amount, 0),
    // El subsidio es sólo TipoOtroPago 002 (Subsidio para el empleo). Otros
    // pagos como 999 «Ajuste al neto» NO son subsidio y no se suman aquí.
    subsidio: d.otherPayments.filter((x) => x.code === '002').reduce((s, x) => s + x.amount, 0),
    neto: d.totals.netAmount,
  }));
}
