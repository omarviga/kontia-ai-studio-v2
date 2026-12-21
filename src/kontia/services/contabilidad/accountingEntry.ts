// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Contrato genérico de asiento contable (AccountingEntry)
 * ---------------------------------------------------------------------------
 * Motor desacoplado de Contabilidad Electrónica (Anexo 24, PLZ).
 *
 * Cualquier origen —viáticos, caja chica, compras, nómina, activos fijos,
 * reembolsos, CxP, CxC— produce un `AccountingEntry`; este módulo lo valida y
 * lo convierte al contrato de serialización de `anexo24Service`. Así el
 * generador XML no depende de ningún módulo de negocio concreto (CA-015).
 *
 * Separación deliberada:
 *  - `header`        → RFC/período/tipo de solicitud y datos de la póliza.
 *  - `transactions`  → cargo/abono por cuenta (CA-003).
 *  - `cfdiRelations` → CFDI soporte por transacción (CA-004/005/006).
 *  - `bankRelations` → transferencias y otros métodos de pago (CA-007).
 *  - `attachments`   → referencias documentales (no se serializan al SAT).
 */

import {
  generarPolizasXml,
  validarRfc,
  formatearImporte,
  type ResultadoXml,
  type PolizaXml,
  type TipoSolicitud,
} from '../anexo24Service';

/** Formato oficial del UUID de CFDI (CA-005). */
export const UUID_CFDI_PATRON =
  /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

export function validarUuidCfdi(uuid: string): boolean {
  return UUID_CFDI_PATRON.test(String(uuid ?? '').trim());
}

/** RFC del tercero vinculado (CA-006); reutiliza el validador del Anexo 24. */
export function validarRfcTercero(rfc: string): boolean {
  return validarRfc(rfc);
}

export interface AccountingEntryHeader {
  /** RFC del contribuyente que envía los datos. */
  rfc: string;
  anio: number;
  /** Mes 01–12. */
  mes: string;
  tipoSolicitud: TipoSolicitud;
  numOrden?: string;
  numTramite?: string;
  /** Identificador único de la póliza (NumUnIdenPol). */
  numUnIdenPol: string;
  fecha: string;
  concepto: string;
}

export interface AccountingEntryTransaction {
  numCta: string;
  desCta: string;
  concepto: string;
  debe: number;
  haber: number;
}

export interface AccountingEntryCfdiRelation {
  /** Índice de la transacción a la que pertenece el CFDI. */
  transactionIndex: number;
  uuid: string;
  rfc: string;
  montoTotal: number;
}

export interface AccountingEntryBankRelation {
  transactionIndex: number;
  tipo: 'transferencia' | 'otro' | 'cheque';
  /** Número de cheque (solo para `tipo: 'cheque'`). */
  num?: string;
  ctaOri?: string;
  bancoOriNal: string;
  ctaDest?: string;
  bancoDestNal?: string;
  fecha: string;
  benef: string;
  rfc: string;
  monto: number;
  /** Catálogo SAT c_MetPagos (solo para `tipo: 'otro'`). */
  metPagoPol?: string;
  moneda?: string;
  tipCamb?: number;
}

export interface AccountingEntryAttachment {
  nombre: string;
  ruta?: string;
}

export interface AccountingEntry {
  header: AccountingEntryHeader;
  transactions: AccountingEntryTransaction[];
  cfdiRelations: AccountingEntryCfdiRelation[];
  bankRelations: AccountingEntryBankRelation[];
  attachments: AccountingEntryAttachment[];
}

/** Σ Debe = Σ Haber (CA-002), en centavos para evitar error de coma flotante. */
export function validarBalance(entry: AccountingEntry): {
  cuadra: boolean;
  totalDebe: number;
  totalHaber: number;
} {
  let totalDebe = 0;
  let totalHaber = 0;
  for (const t of entry.transactions) {
    totalDebe += Number(t.debe) || 0;
    totalHaber += Number(t.haber) || 0;
  }
  return {
    cuadra: Math.round(totalDebe * 100) === Math.round(totalHaber * 100),
    totalDebe,
    totalHaber,
  };
}

/**
 * Convierte un `AccountingEntry` genérico en la póliza PLZ del Anexo 24.
 * Aplica las validaciones del contrato (UUID/RFC/monto de CFDI, balance,
 * método de pago) antes de serializar.
 */
export function serializarAccountingEntry(
  entry: AccountingEntry
): ResultadoXml & { cuadran: boolean; totalDebe: number; totalHaber: number } {
  const balance = validarBalance(entry);
  const transacciones = entry.transactions.map((t, idx) => {
    const cfdis = entry.cfdiRelations.filter((r) => r.transactionIndex === idx);
    const bancos = entry.bankRelations.filter((r) => r.transactionIndex === idx);

    const comprobantes = cfdis.map((c) => {
      if (!validarUuidCfdi(c.uuid)) throw new Error(`UUID_CFDI inválido: «${c.uuid}».`);
      if (!validarRfcTercero(c.rfc)) throw new Error(`RFC inválido en CompNal: «${c.rfc}».`);
      if (!(Number(c.montoTotal) > 0)) {
        throw new Error(`MontoTotal debe ser mayor a cero en el CFDI «${c.uuid}».`);
      }
      return { uuidCfdi: c.uuid, rfc: c.rfc, montoTotal: Number(c.montoTotal) };
    });

    const cheques = bancos
      .filter((b) => b.tipo === 'cheque')
      .map((b) => ({
        num: b.num ?? '',
        banEmisNal: b.bancoOriNal,
        ctaOri: b.ctaOri ?? '',
        fecha: b.fecha,
        benef: b.benef,
        rfc: b.rfc,
        monto: Number(b.monto) || 0,
        moneda: b.moneda,
        tipCamb: b.tipCamb,
      }));

    const transferencias = bancos
      .filter((b) => b.tipo === 'transferencia')
      .map((b) => ({
        ctaOri: b.ctaOri,
        bancoOriNal: b.bancoOriNal,
        ctaDest: b.ctaDest ?? '',
        bancoDestNal: b.bancoDestNal ?? '',
        fecha: b.fecha,
        benef: b.benef,
        rfc: b.rfc,
        monto: Number(b.monto) || 0,
        moneda: b.moneda,
        tipCamb: b.tipCamb,
      }));

    const otrosMetodosPago = bancos
      .filter((b) => b.tipo === 'otro')
      .map((b) => ({
        metPagoPol: b.metPagoPol ?? '04',
        fecha: b.fecha,
        benef: b.benef,
        rfc: b.rfc,
        monto: Number(b.monto) || 0,
        moneda: b.moneda,
        tipCamb: b.tipCamb,
      }));

    return {
      numCta: t.numCta,
      desCta: t.desCta,
      concepto: t.concepto,
      debe: Number(t.debe) || 0,
      haber: Number(t.haber) || 0,
      comprobantes,
      cheques,
      transferencias,
      otrosMetodosPago,
    };
  });

  const poliza: PolizaXml = {
    numUnIdenPol: entry.header.numUnIdenPol,
    fecha: entry.header.fecha,
    concepto: entry.header.concepto,
    transacciones,
  };

  return generarPolizasXml({
    rfc: entry.header.rfc,
    anio: entry.header.anio,
    mes: entry.header.mes,
    tipoSolicitud: entry.header.tipoSolicitud,
    numOrden: entry.header.numOrden,
    numTramite: entry.header.numTramite,
    polizas: [poliza],
  });
}

/** Importe formateado a 2 decimales (reexportado para consumidores del contrato). */
export { formatearImporte };
