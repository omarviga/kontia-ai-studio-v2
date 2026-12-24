/**
 * KONTIA — Generación real de lotes TXT de nómina y dispersión bancaria
 * ---------------------------------------------------------------------------
 * Construye archivos TXT descargables exclusivamente a partir de datos reales:
 *   - Recibos CFDI Nómina 1.2 persistidos (`ReciboNominaExportable`), y/o
 *   - Líneas de dispersión bancaria persistidas (`LineaDispersion`).
 *
 * Nunca inventa trabajadores, CLABEs, RFCs ni cuotas patronales.
 * Formatos soportados:
 *   1. `detalle_tsv` (recomendado): TXT tabulado con encabezados compatibles
 *      con Excel y con `parsearDispersion` (re-importación en KONTIA). Incluye
 *      percepciones, gravado, exento, ISR retenido, IMSS obrero, INFONAVIT,
 *      deducciones, otros pagos y neto real por recibo.
 *   2. `dispersion_pipe_6`: layout bancario estricto de 6 campos separados por
 *      pipe (`SEC|CLABE|MONTO|NOMBRE|CONCEPTO|RFC`), compatible con el parser
 *      de Chekdor. Solo se habilita cuando todas las filas tienen CLABE real
 *      de 18 dígitos, RFC válido y monto positivo.
 */
import type { ReciboNominaExportable } from "@/kontia/services/nominaExportService";
import type { LineaDispersion } from "@/kontia/services/nominaService";

export type FormatoBatchNominaTxt = "detalle_tsv" | "dispersion_pipe_6";

export interface LineaDispersionConFecha extends LineaDispersion {
  fechaPago?: string | undefined;
}

export interface ResumenBatchNominaTxt {
  recibos: number;
  conClabeValida: number;
  sinClabeValida: number;
  conRfcValido: number;
  conMontoPositivo: number;
  percepciones: number;
  gravado: number;
  exento: number;
  isrRetenido: number;
  imssObrero: number;
  infonavit: number;
  deducciones: number;
  otrosPagos: number;
  neto: number;
}

export interface ResultadoBatchNominaTxt {
  contenido: string;
  nombreArchivo: string;
  formato: FormatoBatchNominaTxt;
  resumen: ResumenBatchNominaTxt;
  erroresLayoutPipe: string[];
}

const REGEX_CLABE = /^\d{18}$/;
const REGEX_RFC = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

export function redondear2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

export function esClabeValida(clabe: string | null | undefined): boolean {
  return REGEX_CLABE.test((clabe ?? "").trim());
}

export function esRfcValido(rfc: string | null | undefined): boolean {
  return REGEX_RFC.test((rfc ?? "").trim().toUpperCase());
}

export function limpiarCampoTextoTxt(valor: string | null | undefined): string {
  return (valor ?? "")
    .replace(/[\r\n\t|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizarNombreLookup(nombre: string | null | undefined): string {
  return (nombre ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

function formatearMontoTxt(valor: number): string {
  return redondear2(valor).toFixed(2);
}

/**
 * Cruza recibos con líneas de dispersión persistidas para recuperar CLABEs
 * reales de 18 dígitos sin inventar cuentas bancarias.
 *
 * Prioridad de emparejamiento:
 *   1. RFC + fecha de pago + monto exacto (al centavo)
 *   2. RFC + monto exacto (si hay una única CLABE real)
 *   3. RFC (solo si ese RFC siempre usa la misma CLABE real)
 *   4. Nombre normalizado + monto exacto (respaldo si falta RFC)
 */
export function enriquecerClabesDesdeDispersion(
  recibos: readonly ReciboNominaExportable[],
  lineas: readonly LineaDispersionConFecha[],
): Map<string, string> {
  const porRfcFechaMonto = new Map<string, string>();
  const porRfcMonto = new Map<string, Set<string>>();
  const porRfc = new Map<string, Set<string>>();
  const porNombreMonto = new Map<string, Set<string>>();

  const registrar = (mapa: Map<string, Set<string>>, clave: string, clabe: string) => {
    const actual = mapa.get(clave);
    if (actual) {
      actual.add(clabe);
    } else {
      mapa.set(clave, new Set([clabe]));
    }
  };

  for (const l of lineas) {
    const clabe = (l.clabe ?? "").trim();
    if (!esClabeValida(clabe)) continue;
    const rfc = (l.rfc ?? "").trim().toUpperCase();
    const montoTxt = formatearMontoTxt(l.monto);
    const fecha = (l.fechaPago ?? "").slice(0, 10);
    const nombreNorm = normalizarNombreLookup(l.nombre);

    if (rfc) {
      if (fecha) {
        porRfcFechaMonto.set(`${rfc}|${fecha}|${montoTxt}`, clabe);
      }
      registrar(porRfcMonto, `${rfc}|${montoTxt}`, clabe);
      registrar(porRfc, rfc, clabe);
    }
    if (nombreNorm) {
      registrar(porNombreMonto, `${nombreNorm}|${montoTxt}`, clabe);
    }
  }

  const unicaClabe = (set: Set<string> | undefined): string | null => {
    if (!set || set.size !== 1) return null;
    const iter = set.values().next();
    return iter.done ? null : iter.value;
  };

  const resultado = new Map<string, string>();
  for (const r of recibos) {
    const rfc = (r.rfc ?? "").trim().toUpperCase();
    const montoTxt = formatearMontoTxt(r.neto);
    const fecha = (r.fechaPago ?? "").slice(0, 10);
    const nombreNorm = normalizarNombreLookup(r.nombre);

    const encontrada =
      (rfc && fecha ? porRfcFechaMonto.get(`${rfc}|${fecha}|${montoTxt}`) : undefined) ??
      (rfc ? unicaClabe(porRfcMonto.get(`${rfc}|${montoTxt}`)) : null) ??
      (rfc ? unicaClabe(porRfc.get(rfc)) : null) ??
      (nombreNorm ? unicaClabe(porNombreMonto.get(`${nombreNorm}|${montoTxt}`)) : null);

    if (encontrada) {
      resultado.set(r.id, encontrada);
    }
  }

  return resultado;
}

export function resumirRecibosParaBatch(
  recibos: readonly ReciboNominaExportable[],
  clabesPorRecibo?: ReadonlyMap<string, string>,
): ResumenBatchNominaTxt {
  let conClabeValida = 0;
  let conRfcValido = 0;
  let conMontoPositivo = 0;
  let percepciones = 0;
  let gravado = 0;
  let exento = 0;
  let isrRetenido = 0;
  let imssObrero = 0;
  let infonavit = 0;
  let deducciones = 0;
  let otrosPagos = 0;
  let neto = 0;

  for (const r of recibos) {
    const clabe = clabesPorRecibo?.get(r.id) ?? "";
    if (esClabeValida(clabe)) conClabeValida += 1;
    if (esRfcValido(r.rfc)) conRfcValido += 1;
    if (Number.isFinite(r.neto) && r.neto > 0) conMontoPositivo += 1;
    percepciones += r.percepciones || 0;
    gravado += r.gravado || 0;
    exento += r.exento || 0;
    isrRetenido += r.isrRetenido || 0;
    imssObrero += r.imssObrero || 0;
    infonavit += r.infonavit || 0;
    deducciones += r.deducciones || 0;
    otrosPagos += r.otrosPagos || 0;
    neto += r.neto || 0;
  }

  return {
    recibos: recibos.length,
    conClabeValida,
    sinClabeValida: Math.max(0, recibos.length - conClabeValida),
    conRfcValido,
    conMontoPositivo,
    percepciones: redondear2(percepciones),
    gravado: redondear2(gravado),
    exento: redondear2(exento),
    isrRetenido: redondear2(isrRetenido),
    imssObrero: redondear2(imssObrero),
    infonavit: redondear2(infonavit),
    deducciones: redondear2(deducciones),
    otrosPagos: redondear2(otrosPagos),
    neto: redondear2(neto),
  };
}

export function nombreArchivoBatchNomina(opts: {
  periodo: string;
  empresaRfc?: string | null | undefined;
  fechaPago?: string | null | undefined;
  formato: FormatoBatchNominaTxt;
}): string {
  const rfcLimpio = (opts.empresaRfc ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9Ñ&]/g, "");
  const refTiempo =
    opts.fechaPago && /^\d{4}-\d{2}-\d{2}$/.test(opts.fechaPago)
      ? opts.fechaPago
      : opts.periodo || "sin-periodo";
  const prefijo = opts.formato === "dispersion_pipe_6" ? "dispersion-nomina" : "lote-nomina";
  return rfcLimpio ? `${prefijo}-${rfcLimpio}-${refTiempo}.txt` : `${prefijo}-${refTiempo}.txt`;
}

export function construirBatchNominaTxt(opts: {
  recibos: readonly ReciboNominaExportable[];
  periodo: string;
  formato: FormatoBatchNominaTxt;
  empresaRfc?: string | null | undefined;
  fechaPago?: string | null | undefined;
  clabesPorRecibo?: ReadonlyMap<string, string> | undefined;
}): ResultadoBatchNominaTxt {
  if (opts.recibos.length === 0) {
    throw new Error("No hay recibos de nómina reales para generar el archivo TXT.");
  }

  const ordenados = [...opts.recibos].sort((a, b) => {
    const f = a.fechaPago.localeCompare(b.fechaPago);
    if (f !== 0) return f;
    const n = a.nombre.localeCompare(b.nombre, "es-MX");
    if (n !== 0) return n;
    return a.uuid.localeCompare(b.uuid);
  });

  const resumen = resumirRecibosParaBatch(ordenados, opts.clabesPorRecibo);
  const erroresLayoutPipe: string[] = [];

  for (let i = 0; i < ordenados.length; i += 1) {
    const r = ordenados[i]!;
    const sec = i + 1;
    const clabe = (opts.clabesPorRecibo?.get(r.id) ?? "").trim();
    const rfc = (r.rfc ?? "").trim().toUpperCase();
    if (!esClabeValida(clabe)) {
      erroresLayoutPipe.push(
        `Fila ${sec} (${limpiarCampoTextoTxt(r.nombre) || rfc || r.uuid}): falta CLABE real de 18 dígitos.`,
      );
    }
    if (!esRfcValido(rfc)) {
      erroresLayoutPipe.push(
        `Fila ${sec} (${limpiarCampoTextoTxt(r.nombre) || r.uuid}): RFC inválido «${rfc || "vacío"}».`,
      );
    }
    if (!Number.isFinite(r.neto) || r.neto <= 0) {
      erroresLayoutPipe.push(
        `Fila ${sec} (${limpiarCampoTextoTxt(r.nombre) || rfc || r.uuid}): el neto debe ser mayor que 0.`,
      );
    }
  }

  const etiquetaFecha =
    opts.fechaPago && /^\d{4}-\d{2}-\d{2}$/.test(opts.fechaPago) ? opts.fechaPago : opts.periodo;
  const conceptoBase = `NOMINA ${etiquetaFecha}`;

  let contenido: string;

  if (opts.formato === "dispersion_pipe_6") {
    if (erroresLayoutPipe.length > 0) {
      throw new Error(
        `No se puede generar el layout bancario de 6 campos porque faltan datos obligatorios (${erroresLayoutPipe.length} incidencia(s)). Usa el formato «Detalle TXT (TSV)» o importa primero la dispersión con CLABEs reales.`,
      );
    }
    contenido = ordenados
      .map((r, i) => {
        const sec = i + 1;
        const clabe = (opts.clabesPorRecibo?.get(r.id) ?? "").trim();
        const monto = formatearMontoTxt(r.neto);
        const nombre = limpiarCampoTextoTxt(r.nombre);
        const concepto = limpiarCampoTextoTxt(conceptoBase);
        const rfc = (r.rfc ?? "").trim().toUpperCase();
        return `${sec}|${clabe}|${monto}|${nombre}|${concepto}|${rfc}`;
      })
      .join("\r\n");
  } else {
    const encabezado = [
      "SEC",
      "FECHA_PAGO",
      "NUM_EMPLEADO",
      "RFC",
      "NOMBRE",
      "CLABE",
      "PERCEPCIONES",
      "GRAVADO",
      "EXENTO",
      "ISR_RETENIDO",
      "IMSS_OBRERO",
      "INFONAVIT",
      "DEDUCCIONES",
      "OTROS_PAGOS",
      "MONTO",
      "CONCEPTO",
      "UUID",
      "ESTATUS_SAT",
      "ORIGEN",
    ].join("\t");

    const filas = ordenados.map((r, i) => {
      const sec = i + 1;
      const clabe = (opts.clabesPorRecibo?.get(r.id) ?? "").trim();
      const clabeSalida = esClabeValida(clabe) ? clabe : "";
      const concepto = limpiarCampoTextoTxt(
        r.fechaPago ? `NOMINA ${r.fechaPago}` : conceptoBase,
      );
      return [
        String(sec),
        limpiarCampoTextoTxt(r.fechaPago),
        limpiarCampoTextoTxt(r.numEmpleado),
        limpiarCampoTextoTxt(r.rfc).toUpperCase(),
        limpiarCampoTextoTxt(r.nombre),
        clabeSalida,
        formatearMontoTxt(r.percepciones),
        formatearMontoTxt(r.gravado),
        formatearMontoTxt(r.exento),
        formatearMontoTxt(r.isrRetenido),
        formatearMontoTxt(r.imssObrero),
        formatearMontoTxt(r.infonavit),
        formatearMontoTxt(r.deducciones),
        formatearMontoTxt(r.otrosPagos),
        formatearMontoTxt(r.neto),
        concepto,
        limpiarCampoTextoTxt(r.uuid),
        limpiarCampoTextoTxt(r.estatusSat),
        r.origen === "cfdi_dfn" ? "CFDI_NOMINA_1_2" : "DISPERSION_BANCARIA",
      ].join("\t");
    });

    contenido = [encabezado, ...filas].join("\r\n");
  }

  return {
    contenido,
    nombreArchivo: nombreArchivoBatchNomina({
      periodo: opts.periodo,
      empresaRfc: opts.empresaRfc,
      fechaPago: opts.fechaPago,
      formato: opts.formato,
    }),
    formato: opts.formato,
    resumen,
    erroresLayoutPipe,
  };
}
