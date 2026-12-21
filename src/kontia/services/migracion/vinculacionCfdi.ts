// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Vinculación de CFDI a partidas contables (dry-run)
 * ---------------------------------------------------------------------------
 * Lógica PURA para el dry-run de migración (CONTPAQi → KONTIA). No escribe nada.
 *
 * Decisiones confirmadas:
 *  · Dry-run: reporta Tipo B/C sin resolver (Opción 2). Migración real: el contador resuelve (Opción 1).
 *  · Ventana: ±30 días. Tolerancia: 0.01 MXN.
 *  · Motivos: catálogo cerrado de 10 valores.
 *
 * DIRECCIÓN
 *  · Póliza I (ingreso/cobro): CFDI emitido por la entidad (issuer_rfc = RFC propio).
 *  · Póliza E (egreso/pago): CFDI recibido (receiver_rfc = RFC propio).
 *  · Póliza D u otra: se deducción por tipo de cuenta (revenue → emitido; expense/cost →
 *    recibido; activo/pasivo → ambas).
 *
 * SEÑALES DE MATCH (en orden)
 *  1. UUID abreviado en el concepto de la partida (8 hex, ej. «Cobro factura 7805843F»).
 *  2. RFC de la contraparte + importe (total o subtotal, ±0.01) + fecha dentro de ±30 días.
 */

export const VENTANA_DIAS = 30;
export const TOLERANCIA = 0.01;

export const MOTIVOS_SIN_CFDI = [
  'depreciacion',
  'nomina',
  'ajuste_cierre',
  'apertura',
  'reclasificacion',
  'devolucion',
  'anticipo',
  'intereses',
  'comision_bancaria',
  'sin_cfdi_justificado',
] as const;
export type MotivoSinCfdi = (typeof MOTIVOS_SIN_CFDI)[number];

export interface LineaFiscal {
  id: string;
  entryId: string;
  polizaNumero: string;
  /** Tipo SAT de la póliza: I ingreso, E egreso, D diario, A apertura, C cierre. */
  polizaTipo?: string | null;
  fecha: string;
  concepto: string;
  cuentaTipo: string;
  debe: number;
  haber: number;
  rfc?: string | null;
  /** Número de línea dentro de la póliza (sólo para orden determinista del reporte). */
  lineNumber?: number;
}

export interface CfdiCandidato {
  uuid: string;
  totalAmount: number;
  subtotalAmount: number;
  issuerRfc: string;
  receiverRfc: string;
  fecha: string;
  paymentForm?: string | null;
}

export interface ResultadoClasificacion {
  tipo: 'A' | 'B' | 'C';
  candidatos: CfdiCandidato[];
  motivoSugerido: MotivoSinCfdi | null;
  notas: string[];
}

const MS_DIA = 86_400_000;
const aMs = (fecha: string): number => new Date(`${fecha.slice(0, 10)}T00:00:00Z`).getTime();

/** ¿La cuenta produce una línea fiscal? (informativo; el dry-run procesa todas las líneas) */
export function esLineaFiscal(cuentaTipo: string): boolean {
  const tipo = String(cuentaTipo ?? '').toLowerCase();
  return tipo === 'revenue' || tipo === 'expense' || tipo === 'cost';
}

/** Sugiere un motivo del catálogo a partir del concepto/cuenta (sólo sugerencia). */
export function sugerirMotivo(concepto: string, cuentaTipo?: string): MotivoSinCfdi {
  const texto = `${concepto} ${cuentaTipo ?? ''}`.toLowerCase();
  if (/nomina|nómina|sueldo|salario|aguinaldo|prestacion|prestación/.test(texto)) return 'nomina';
  if (/deprecia|amortiza/.test(texto)) return 'depreciacion';
  if (/apertura|saldo inicial/.test(texto)) return 'apertura';
  if (/cierre|ajuste fiscal|ajuste de cierre/.test(texto)) return 'ajuste_cierre';
  if (/reclasi|reclasificaci/.test(texto)) return 'reclasificacion';
  if (/devoluci|nota de cr[eé]dito/.test(texto)) return 'devolucion';
  if (/anticipo|dep[oó]sito en garant/.test(texto)) return 'anticipo';
  if (/inter[eé]s|intereses/.test(texto)) return 'intereses';
  if (/comisi[oó]n|comisiones bancarias/.test(texto)) return 'comision_bancaria';
  return 'sin_cfdi_justificado';
}

interface Direccion {
  emitidos: boolean;
  recibidos: boolean;
}

function direccionDe(linea: LineaFiscal): Direccion {
  const tipoPoliza = String(linea.polizaTipo ?? '').trim().toUpperCase();
  if (tipoPoliza === 'I') return { emitidos: true, recibidos: false };
  if (tipoPoliza === 'E') return { emitidos: false, recibidos: true };
  if (tipoPoliza === 'A' || tipoPoliza === 'C') return { emitidos: false, recibidos: false };

  const cuenta = String(linea.cuentaTipo ?? '').toLowerCase();
  if (cuenta === 'revenue') return { emitidos: true, recibidos: false };
  if (cuenta === 'expense' || cuenta === 'cost') return { emitidos: false, recibidos: true };
  return { emitidos: true, recibidos: true };
}

/** UUID abreviado (8 hex) en el concepto: pista fuerte que ya dejó el sistema anterior. */
export function uuidEnConcepto(concepto: string): string | null {
  const match = /\b([0-9a-f]{8})\b/i.exec(String(concepto ?? ''));
  return match ? match[1].toUpperCase() : null;
}

/**
 * Busca candidatos CFDI para una línea.
 * El UUID del concepto manda; después RFC+importe+fecha (ventana ±30, tolerancia 0.01).
 */
export function buscarCandidatos(
  linea: LineaFiscal,
  cfdis: CfdiCandidato[],
  rfcPropio: string,
  opciones: { ventanaDias?: number; tolerancia?: number } = {}
): CfdiCandidato[] {
  const ventana = opciones.ventanaDias ?? VENTANA_DIAS;
  const tolerancia = opciones.tolerancia ?? TOLERANCIA;
  const propio = rfcPropio.trim().toUpperCase();
  const direccion = direccionDe(linea);
  const montoLinea = Number(linea.debe || 0) + Number(linea.haber || 0);
  const fechaLinea = aMs(linea.fecha);
  const rfcLinea = String(linea.rfc ?? '').trim().toUpperCase();
  const prefijo = uuidEnConcepto(linea.concepto);

  const candidatos: CfdiCandidato[] = [];
  for (const cfdi of cfdis) {
    const emisor = cfdi.issuerRfc.trim().toUpperCase();
    const receptor = cfdi.receiverRfc.trim().toUpperCase();

    // Dirección según póliza/cuenta.
    const aplicaEmitido = direccion.emitidos && emisor === propio;
    const aplicaRecibido = direccion.recibidos && receptor === propio;
    if (!aplicaEmitido && !aplicaRecibido) continue;

    // Pista fuerte: UUID abreviado en el concepto.
    if (prefijo && cfdi.uuid.replace(/-/g, '').toUpperCase().startsWith(prefijo)) {
      candidatos.push(cfdi);
      continue;
    }

    // RFC de la contraparte si la línea lo trae.
    if (rfcLinea) {
      const contraparte = aplicaEmitido ? receptor : emisor;
      if (contraparte !== rfcLinea) continue;
    }

    const diferencia = Math.abs(aMs(cfdi.fecha) - fechaLinea) / MS_DIA;
    if (diferencia > ventana) continue;

    const coincideTotal = Math.abs(Number(cfdi.totalAmount) - montoLinea) <= tolerancia;
    const coincideSubtotal = Math.abs(Number(cfdi.subtotalAmount) - montoLinea) <= tolerancia;
    if (coincideTotal || coincideSubtotal) candidatos.push(cfdi);
  }
  // Orden determinista: el reporte no debe cambiar entre corridas.
  return candidatos.sort((a, b) => a.uuid.localeCompare(b.uuid));
}

/**
 * Clasifica una línea: A (1 candidato), B (2+ candidatos) o C (sin candidato).
 * `cfdisUsados` marca CFDI ya vinculados a líneas de **otras** pólizas (conflicto real).
 */
export function clasificarLinea(
  linea: LineaFiscal,
  cfdis: CfdiCandidato[],
  rfcPropio: string,
  opciones: { ventanaDias?: number; tolerancia?: number; cfdisUsados?: Set<string> } = {}
): ResultadoClasificacion {
  const candidatos = buscarCandidatos(linea, cfdis, rfcPropio, opciones);
  const notas: string[] = [];
  if (uuidEnConcepto(linea.concepto) && candidatos.length === 1) {
    notas.push('UUID abreviado encontrado en el concepto');
  }
  if (candidatos.length === 0) {
    return {
      tipo: 'C',
      candidatos: [],
      motivoSugerido: sugerirMotivo(linea.concepto, linea.cuentaTipo),
      notas,
    };
  }
  const usados = opciones.cfdisUsados ?? new Set<string>();
  const enConflicto = candidatos.some((c) => usados.has(c.uuid.toUpperCase()));
  if (enConflicto) notas.push('el CFDI candidato ya está vinculado a otra póliza');
  if (candidatos.length > 1) notas.push('varios CFDI candidatos');
  return {
    tipo: candidatos.length === 1 && !enConflicto ? 'A' : 'B',
    candidatos,
    motivoSugerido: null,
    notas,
  };
}
