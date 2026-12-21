// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Auxiliar de folios (Anexo 24, RepAuxFol 1.3)
 * ---------------------------------------------------------------------------
 * Cruza cada partida con `uuid_cfdi` contra los CFDI de la organización y genera, por póliza,
 * la lista de comprobantes (`ComprNal`).
 *
 * REGLAS
 *  · Sólo pólizas contabilizadas dentro del período.
 *  · `MontoTotal` = total del CFDI (no el monto parcial de la línea): el auxiliar reporta el
 *    comprobante completo; el pago parcial lo refleja el REP.
 *  · `RFC` = RFC del tercero en la partida; fallback al RFC emisor del CFDI.
 *  · `MetPagoAux` = forma de pago del CFDI (catálogo c_MetPagos, 01..17/98/99); fuera del catálogo
 *    se OMITE con advertencia (no se inventa). PUE/PPD son método de pago, NO este campo.
 *  · UUID huérfano (no existe en `cfdi_documents`) = ERROR BLOQUEANTE con póliza y línea.
 *
 * El candado principal es el de huérfanos: el SAT rechaza el paquete completo si un folio no
 * existe en su base.
 */
import {
  dentroDeRango,
  polizasContabilizadas,
  redondear2,
  type DatosContables,
  type PartidaContable,
  type PolizaContable,
} from './tipos.ts';
import { numeroPoliza } from './construirAuxiliarCuentas.ts';

export interface CfdiParaFolio {
  uuid: string;
  totalAmount: number;
  issuerRfc: string;
  /** Forma de pago del CFDI (catálogo c_MetPagos/c_FormaPago: 01..17, 98, 99). */
  paymentForm?: string | null;
}

export interface ComprobanteAuxiliarFolio {
  uuidCfdi: string;
  montoTotal: number;
  rfc: string;
  /** Código c_MetPagos (01..17, 98, 99). NO es PUE/PPD: esos son método de pago. */
  metPagoAux?: string;
}

export interface DetalleAuxiliarFolio {
  numUnIdenPol: string;
  fecha: string;
  comprobantes: ComprobanteAuxiliarFolio[];
}

export interface ResultadoAuxiliarFolios {
  folios: DetalleAuxiliarFolio[];
  advertencias: string[];
  /** Bloqueantes: huérfanos, pólizas descuadradas, RFC/monto inválidos. */
  errores: string[];
  polizasIncluidas: number;
  /** Detalle de cada UUID sin CFDI, para que el contador sepa exactamente qué corregir. */
  huerfanos: Array<{ uuid: string; poliza: string; linea: number }>;
}

/** Catálogo c_MetPagos del Anexo 24 (forma de pago; NO es PUE/PPD). */
const FORMA_PAGO_PATTERN = /^(0[1-9]|1[0-7]|98|99)$/;

function uuidValido(uuid: string): boolean {
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(uuid);
}

export function construirAuxiliarFolios(
  datos: DatosContables,
  cfdis: CfdiParaFolio[],
  periodo: { desde: string; hasta: string }
): ResultadoAuxiliarFolios {
  const { desde, hasta } = periodo;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(desde) || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) {
    throw new Error('El período del auxiliar de folios requiere fechas AAAA-MM-DD.');
  }

  const porUuid = new Map<string, CfdiParaFolio>();
  for (const cfdi of cfdis) porUuid.set(String(cfdi.uuid).toUpperCase(), cfdi);

  const advertencias: string[] = [];
  const errores: string[] = [];
  const huerfanos: Array<{ uuid: string; poliza: string; linea: number }> = [];
  const incluibles = polizasContabilizadas(datos.polizas);

  // Partida doble de toda póliza hasta el final del período.
  for (const poliza of incluibles) {
    if (String(poliza.date).slice(0, 10) > hasta) continue;
    const debe = redondear2(poliza.lines.reduce((acc, l) => acc + Number(l.debit ?? 0), 0));
    const haber = redondear2(poliza.lines.reduce((acc, l) => acc + Number(l.credit ?? 0), 0));
    if (Math.round(debe * 100) !== Math.round(haber * 100)) {
      errores.push(
        `Póliza ${numeroPoliza(poliza)} descuadrada: debe ${debe.toFixed(2)} vs haber ${haber.toFixed(2)}.`
      );
    }
  }

  const delPeriodo = incluibles.filter((p) =>
    dentroDeRango(String(p.date).slice(0, 10), desde, hasta)
  );

  const folios: DetalleAuxiliarFolio[] = [];
  let polizasConFolios = 0;
  let polizasSinFolios = 0;

  for (const poliza of delPeriodo) {
    const vistos = new Set<string>();
    const comprobantes: ComprobanteAuxiliarFolio[] = [];

    poliza.lines.forEach((linea: PartidaContable, indice: number) => {
      const uuid = String(linea.uuidCfdi ?? '').trim().toUpperCase();
      if (!uuid) return;
      if (vistos.has(uuid)) {
        advertencias.push(
          `Póliza ${numeroPoliza(poliza)}: el CFDI ${uuid} aparece repetido; se reporta una vez.`
        );
        return;
      }
      vistos.add(uuid);

      if (!uuidValido(uuid)) {
        errores.push(
          `Póliza ${numeroPoliza(poliza)}, línea ${indice + 1}: UUID con formato inválido (${uuid}).`
        );
        return;
      }
      const cfdi = porUuid.get(uuid);
      if (!cfdi) {
        huerfanos.push({ uuid, poliza: numeroPoliza(poliza), linea: indice + 1 });
        errores.push(
          `Póliza ${numeroPoliza(poliza)}, línea ${indice + 1}: el CFDI ${uuid} no existe en cfdi_documents.`
        );
        return;
      }

      const rfc = String(linea.rfc ?? '').trim().toUpperCase() || String(cfdi.issuerRfc ?? '').trim().toUpperCase();
      if (!rfc) {
        errores.push(
          `Póliza ${numeroPoliza(poliza)}: el CFDI ${uuid} no tiene RFC (ni en la partida ni en el CFDI).`
        );
        return;
      }
      if (!Number.isFinite(Number(cfdi.totalAmount)) || Number(cfdi.totalAmount) <= 0) {
        errores.push(`Póliza ${numeroPoliza(poliza)}: el CFDI ${uuid} no tiene MontoTotal válido.`);
        return;
      }

      const formaPago = String(cfdi.paymentForm ?? '').trim();
      let metPagoAux: string | undefined;
      if (FORMA_PAGO_PATTERN.test(formaPago)) {
        metPagoAux = formaPago;
      } else {
        advertencias.push(
          `CFDI ${uuid}: forma de pago «${formaPago || 'vacía'}» no es código c_MetPagos válido; MetPagoAux se omite.`
        );
      }

      comprobantes.push({
        uuidCfdi: uuid,
        montoTotal: redondear2(Number(cfdi.totalAmount)),
        rfc,
        metPagoAux,
      });
    });

    if (comprobantes.length === 0) {
      polizasSinFolios++;
      continue;
    }
    polizasConFolios++;
    folios.push({
      numUnIdenPol: numeroPoliza(poliza),
      fecha: String(poliza.date).slice(0, 10),
      comprobantes,
    });
  }

  folios.sort((a, b) =>
    a.fecha === b.fecha
      ? a.numUnIdenPol.localeCompare(b.numUnIdenPol)
      : a.fecha.localeCompare(b.fecha)
  );

  if (delPeriodo.length === 0) {
    advertencias.push('No hay pólizas contabilizadas en el período.');
  } else if (polizasConFolios === 0) {
    advertencias.push(
      'Ninguna póliza del período tiene CFDI vinculado en journal_lines.uuid_cfdi: no se genera un folio vacío.'
    );
  }
  if (polizasSinFolios > 0) {
    advertencias.push(
      `${polizasSinFolios} póliza(s) sin CFDI vinculado: no forman DetAuxFol (no se inventan folios).`
    );
  }

  return {
    folios,
    advertencias,
    errores,
    polizasIncluidas: polizasConFolios,
    huerfanos,
  };
}

/** Valida una póliza de folios ya construida (para la UI antes de generar). */
export function validarFolios(folios: DetalleAuxiliarFolio[]): string[] {
  const errores: string[] = [];
  if (folios.length === 0) errores.push('El auxiliar de folios requiere al menos un DetAuxFol.');
  for (const folio of folios) {
    if (!folio.numUnIdenPol.trim()) errores.push('DetAuxFol sin NumUnIdenPol.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(folio.fecha)) {
      errores.push(`DetAuxFol ${folio.numUnIdenPol}: fecha inválida (${folio.fecha}).`);
    }
    if (folio.comprobantes.length === 0) {
      errores.push(`DetAuxFol ${folio.numUnIdenPol} sin comprobantes.`);
    }
    for (const c of folio.comprobantes) {
      if (!uuidValido(c.uuidCfdi)) errores.push(`UUID inválido: ${c.uuidCfdi}.`);
      if (!c.rfc) errores.push(`CFDI ${c.uuidCfdi} sin RFC.`);
      if (!Number.isFinite(c.montoTotal) || c.montoTotal < 0) {
        errores.push(`CFDI ${c.uuidCfdi}: MontoTotal inválido.`);
      }
      if (c.metPagoAux && !FORMA_PAGO_PATTERN.test(c.metPagoAux)) {
        errores.push(`CFDI ${c.uuidCfdi}: MetPagoAux inválido (${c.metPagoAux}).`);
      }
    }
  }
  return errores;
}
