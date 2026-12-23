/**
 * KONTIA — Exportador cliente del Paquete Mensual SAT
 * ---------------------------------------------------------------------------
 * Empaqueta 100 % en navegador (sin depender de /api/contabilidad/generar en
 * desarrollo) todos los archivos del cierre mensual:
 *   - Cada archivo de Anexo 24 en su .zip oficial individual (`<RFC><AAAA><MM><TIPO>.zip`
 *     con `<RFC><AAAA><MM><TIPO>.xml` adentro, fecha fija 1980-01-01 para reproducibilidad).
 *   - Archivo de carga masiva DIOT (`DIOT_<RFC>_<AAAA><MM>.txt`, 54 campos CRLF, sin BOM).
 *   - Resumen fiscal CSV (UTF-8 con BOM para Excel) con IVA, ISR, DIOT, conciliación
 *     de retención de IVA a proveedores y obligaciones del período.
 *   - `MANIFIESTO.json` con metadatos, advertencias, errores y hashes SHA-256.
 *
 * KONTIA prepara; el contador revisa, firma (e.firma) y presenta en el portal del SAT.
 */
import { strToU8, zipSync, type Zippable } from "fflate";
import {
  generarCsvComparacionCruzada,
  type ResumenComparacionCruzada,
} from "./comparacionCruzadaIvaIsrService";
import { generarTxtDiot } from "./diotService";
import type { ArchivoContable } from "./contabilidad/paqueteAnexo24";
import type { PaqueteMensual } from "./paqueteMensualService";

const MTIME_REPRODUCIBLE = new Date("1980-01-01T00:00:00Z");

export interface ArchivoEmpaquetado {
  nombre: string;
  rutaZip: string;
  bytes: Uint8Array;
  sha256: string;
  mimeType: string;
}

export interface ManifiestoPaqueteMensual {
  version: string;
  presentacion: "manual";
  aviso: string;
  entidad: {
    legalEntityId: string;
    rfc: string;
    nombre: string;
    regimen: string;
  };
  periodo: {
    anio: number;
    mes: number;
    clave: string;
    estado: string;
  };
  listo: boolean;
  razones: string[];
  declaracion: {
    ivaTrasladadoMxn: number;
    ivaAcreditableMxn: number;
    ivaRetenidoClientesMxn: number;
    ivaACargoMxn: number;
    ivaAFavorMxn: number;
    isrProvisionalMxn: number;
    advertencias: string[];
  };
  diot: {
    proveedores: number;
    base16Mxn: number;
    iva16Mxn: number;
    retIvaProveedoresMxn: number;
    valido: boolean;
    errores: string[];
  };
  conciliacionRetIva: {
    retenidoDiot: number;
    retenidoIvaRecibidos: number;
    obligacionRetIva: number | null;
  } | null;
  anexo24: {
    archivos: Array<{ nombreXml: string; nombreZip: string; tipo: string; advertencias: string[] }>;
    cuentasConMovimiento: number;
    polizas: number;
    errores: string[];
  };
  obligaciones: {
    total: number;
    pendientes: number;
    vencidas: number;
  };
  nomina: {
    estado: string;
  };
  conciliacionCruzada: {
    estadoGeneral: string;
    totalCruces: number;
    totalCorrectos: number;
    totalAdvertencias: number;
    totalDiscrepancias: number;
    cfdisPfSinRetencionIsr: number;
    toleranciaCentavos: number;
  } | null;
  archivos: Array<{
    ruta: string;
    tamanoBytes: number;
    sha256: string;
  }>;
}

export interface OpcionesConstruirPaqueteZip {
  conciliacionCruzada?: ResumenComparacionCruzada | null | undefined;
}

export interface PaqueteZipResult {
  nombreZip: string;
  bytes: Uint8Array;
  sha256: string;
  manifiesto: ManifiestoPaqueteMensual;
}

/** Normaliza RFC para nombres oficiales del SAT (mayúsculas, alfanumérico/Ñ/&). */
function limpiarRfc(rfc: string): string {
  return String(rfc ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9Ñ&]/g, "");
}

function clavePeriodo(anio: number, mes: number): string {
  return `${anio}${String(mes).padStart(2, "0")}`;
}

/**
 * Calcula hash SHA-256 en hexadecimal usando Web Crypto (disponible en navegador y Node 20+).
 */
export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const raw = typeof data === "string" ? strToU8(data) : data;
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Nombre oficial del archivo ZIP para Anexo 24: `<RFC><AAAA><MM><TIPO>.zip`.
 */
export function nombreArchivoZipAnexo24(archivo: Pick<ArchivoContable, "nombre">): string {
  const limpio = String(archivo.nombre ?? "").trim();
  if (/\.xml$/i.test(limpio)) {
    return limpio.replace(/\.xml$/i, ".zip");
  }
  return `${limpio}.zip`;
}

/** Nombre sugerido para el archivo TXT de carga masiva DIOT. */
export function nombreArchivoDiotTxt(rfc: string, anio: number, mes: number): string {
  return `DIOT_${limpiarRfc(rfc)}_${clavePeriodo(anio, mes)}.txt`;
}

/** Nombre sugerido para el ZIP consolidado del cierre mensual. */
export function nombrePaqueteMensualZip(rfc: string, anio: number, mes: number): string {
  return `PAQUETE_SAT_${limpiarRfc(rfc)}_${clavePeriodo(anio, mes)}.zip`;
}

/** Empaqueta un archivo individual de Anexo 24 en su `.zip` oficial del SAT. */
export function empaquetarArchivoAnexo24Zip(archivo: ArchivoContable): {
  nombreZip: string;
  bytes: Uint8Array;
} {
  const nombreXml = archivo.nombre;
  const nombreZip = nombreArchivoZipAnexo24(archivo);
  const bytes = zipSync(
    {
      [nombreXml]: [strToU8(archivo.xml), { mtime: MTIME_REPRODUCIBLE }],
    },
    { level: 6 },
  );
  return { nombreZip, bytes };
}

function escaparCsv(valor: unknown): string {
  const texto = valor === null || valor === undefined ? "" : String(valor);
  if (/[",\r\n]/.test(texto)) {
    return `"${texto.replace(/"/g, '""')}"`;
  }
  return texto;
}

const centavosAPesos = (centavos: number | null | undefined): number =>
  typeof centavos === "number" && Number.isFinite(centavos) ? Math.round(centavos) / 100 : 0;

/**
 * Genera el resumen CSV (con BOM UTF-8 para apertura correcta en Excel)
 * con las cifras clave del cierre mensual y las obligaciones registradas.
 */
export function generarResumenCsvPaquete(paquete: PaqueteMensual): string {
  const { encabezado, declaracion, diot, anexo24, obligaciones, nomina, conciliacionRetIva } =
    paquete;
  const mm = String(encabezado.mes).padStart(2, "0");
  const filas: Array<[string, string, string | number]> = [
    ["Encabezado", "RFC", encabezado.rfc],
    ["Encabezado", "Razón social", encabezado.nombre],
    ["Encabezado", "Régimen", encabezado.regimen],
    ["Encabezado", "Período", `${encabezado.anio}-${mm}`],
    ["Encabezado", "Estado período", encabezado.periodoEstado],
    ["Encabezado", "Estado paquete", paquete.listo ? "Listo para revisar" : "No listo"],
    ["Declaración IVA", "IVA trasladado (MXN)", centavosAPesos(declaracion.iva?.trasladadoCentavos)],
    [
      "Declaración IVA",
      "IVA acreditable (MXN)",
      centavosAPesos(declaracion.iva?.acreditableCentavos),
    ],
    [
      "Declaración IVA",
      "IVA retenido por clientes (MXN)",
      centavosAPesos(declaracion.iva?.retenidoCentavos),
    ],
    ["Declaración IVA", "IVA a cargo (MXN)", centavosAPesos(declaracion.iva?.aCargoCentavos)],
    ["Declaración IVA", "IVA a favor (MXN)", centavosAPesos(declaracion.iva?.aFavorCentavos)],
    ["Declaración ISR", "ISR provisional (MXN)", centavosAPesos(declaracion.isr?.isrCentavos)],
    ["DIOT", "Proveedores", diot.resumen.proveedores],
    ["DIOT", "Base 16 % (MXN)", diot.resumen.base16],
    ["DIOT", "IVA acreditable 16 % (MXN)", diot.resumen.iva16],
    ["DIOT", "IVA retenido a proveedores - campo 48 (MXN)", diot.resumen.retIva],
    ["DIOT", "Validación layout", diot.validacion.valido ? "OK" : "Con errores"],
    ["Conciliación ret. IVA", "DIOT campo 48 (MXN)", conciliacionRetIva?.retenidoDiot ?? 0],
    [
      "Conciliación ret. IVA",
      "CFDI recibidos vigentes tipo I (MXN)",
      conciliacionRetIva?.retenidoIvaRecibidos ?? 0,
    ],
    [
      "Conciliación ret. IVA",
      "Obligación retenciones_iva (MXN)",
      conciliacionRetIva?.obligacionRetIva ?? "",
    ],
    ["Anexo 24", "Cuentas con movimiento", anexo24.cuentas],
    ["Anexo 24", "Pólizas contabilizadas", anexo24.polizas],
    ["Anexo 24", "Archivos generados", anexo24.archivos.map((a) => a.tipo).join(" ")],
    ["Nómina", "Estado", nomina.estado],
  ];

  for (const ob of obligaciones.rows) {
    const monto = ob.presentedAmount ?? ob.calculatedAmount ?? "";
    filas.push([
      "Obligación",
      `${ob.obligationKey} (${ob.status} · vence ${ob.dueDate})`,
      typeof monto === "number" ? monto : String(monto),
    ]);
  }

  for (const razon of paquete.razones) {
    filas.push(["Motivo bloqueo", "Paquete no listo", razon]);
  }

  const encabezadoCsv = ["Sección", "Concepto", "Valor"].map(escaparCsv).join(",");
  const cuerpo = filas.map((fila) => fila.map(escaparCsv).join(",")).join("\r\n");
  return `\uFEFF${encabezadoCsv}\r\n${cuerpo}\r\n`;
}

/**
 * Construye en cliente el ZIP consolidado del cierre mensual SAT con:
 *   - `anexo24/<RFC><AAAA><MM><TIPO>.zip` (uno por cada XML generado)
 *   - `diot/DIOT_<RFC>_<AAAA><MM>.txt` (cuando existen filas DIOT)
 *   - `resumen/resumen_declaracion_<RFC>_<AAAA><MM>.csv`
 *   - `MANIFIESTO.json` (hashes SHA-256 de cada archivo contenido)
 */
export async function construirPaqueteMensualZip(
  paquete: PaqueteMensual,
  opciones: OpcionesConstruirPaqueteZip = {},
): Promise<PaqueteZipResult> {
  const { encabezado, declaracion, diot, anexo24, obligaciones, nomina, conciliacionRetIva } =
    paquete;
  const cruce = opciones.conciliacionCruzada ?? null;
  const rfcLimpio = limpiarRfc(encabezado.rfc);
  const periodoClave = clavePeriodo(encabezado.anio, encabezado.mes);
  const entradasZip: Zippable = {};
  const registroArchivos: Array<{ ruta: string; tamanoBytes: number; sha256: string }> = [];

  const agregarEntrada = async (ruta: string, bytes: Uint8Array, nivel: 0 | 6 = 6) => {
    entradasZip[ruta] = [bytes, { mtime: MTIME_REPRODUCIBLE, level: nivel }];
    registroArchivos.push({
      ruta,
      tamanoBytes: bytes.byteLength,
      sha256: await sha256Hex(bytes),
    });
  };

  // 1. Archivos oficiales de Contabilidad Electrónica (cada uno en su .zip SAT individual).
  const resumenAnexoArchivos: ManifiestoPaqueteMensual["anexo24"]["archivos"] = [];
  for (const archivo of anexo24.archivos) {
    const { nombreZip, bytes } = empaquetarArchivoAnexo24Zip(archivo);
    await agregarEntrada(`anexo24/${nombreZip}`, bytes, 0);
    resumenAnexoArchivos.push({
      nombreXml: archivo.nombre,
      nombreZip,
      tipo: archivo.tipo,
      advertencias: archivo.advertencias ?? [],
    });
  }

  // 2. TXT DIOT oficial (sin BOM, CRLF, 54 campos).
  if (diot.filas.length > 0) {
    const nombreDiot = nombreArchivoDiotTxt(rfcLimpio, encabezado.anio, encabezado.mes);
    const contenidoDiot = generarTxtDiot(diot.filas);
    await agregarEntrada(`diot/${nombreDiot}`, strToU8(contenidoDiot), 6);
  }

  // 3. Resumen CSV para revisión del contador en Excel.
  const nombreCsv = `resumen_declaracion_${rfcLimpio}_${periodoClave}.csv`;
  await agregarEntrada(`resumen/${nombreCsv}`, strToU8(generarResumenCsvPaquete(paquete)), 6);

  // 3b. Conciliación fiscal cruzada IVA vs. retenciones ISR (si se incluyó).
  if (cruce) {
    const nombreCruceCsv = `conciliacion_iva_isr_${rfcLimpio}_${periodoClave}.csv`;
    await agregarEntrada(
      `conciliacion/${nombreCruceCsv}`,
      strToU8(generarCsvComparacionCruzada(cruce)),
      6,
    );
  }

  // 4. Manifiesto verificable con hashes SHA-256.
  const manifiesto: ManifiestoPaqueteMensual = {
    version: "paquete-mensual-sat.1",
    presentacion: "manual",
    aviso:
      "KONTIA prepara los cálculos y archivos para revisión del contador. La firma (e.firma) y presentación ante el SAT se realizan manualmente en el portal oficial.",
    entidad: {
      legalEntityId: encabezado.legalEntityId,
      rfc: encabezado.rfc,
      nombre: encabezado.nombre,
      regimen: encabezado.regimen,
    },
    periodo: {
      anio: encabezado.anio,
      mes: encabezado.mes,
      clave: `${encabezado.anio}-${String(encabezado.mes).padStart(2, "0")}`,
      estado: encabezado.periodoEstado,
    },
    listo: paquete.listo,
    razones: paquete.razones,
    declaracion: {
      ivaTrasladadoMxn: centavosAPesos(declaracion.iva?.trasladadoCentavos),
      ivaAcreditableMxn: centavosAPesos(declaracion.iva?.acreditableCentavos),
      ivaRetenidoClientesMxn: centavosAPesos(declaracion.iva?.retenidoCentavos),
      ivaACargoMxn: centavosAPesos(declaracion.iva?.aCargoCentavos),
      ivaAFavorMxn: centavosAPesos(declaracion.iva?.aFavorCentavos),
      isrProvisionalMxn: centavosAPesos(declaracion.isr?.isrCentavos),
      advertencias: declaracion.advertencias,
    },
    diot: {
      proveedores: diot.resumen.proveedores,
      base16Mxn: diot.resumen.base16,
      iva16Mxn: diot.resumen.iva16,
      retIvaProveedoresMxn: diot.resumen.retIva,
      valido: diot.validacion.valido,
      errores: diot.validacion.errores,
    },
    conciliacionRetIva: conciliacionRetIva ?? null,
    anexo24: {
      archivos: resumenAnexoArchivos,
      cuentasConMovimiento: anexo24.cuentas,
      polizas: anexo24.polizas,
      errores: anexo24.errores,
    },
    obligaciones: {
      total: obligaciones.rows.length,
      pendientes: obligaciones.resumen.pendientes,
      vencidas: obligaciones.resumen.vencidas,
    },
    nomina: {
      estado: nomina.estado,
    },
    conciliacionCruzada: cruce
      ? {
          estadoGeneral: cruce.estadoGeneral,
          totalCruces: cruce.totalCruces,
          totalCorrectos: cruce.totalCorrectos,
          totalAdvertencias: cruce.totalAdvertencias,
          totalDiscrepancias: cruce.totalDiscrepancias,
          cfdisPfSinRetencionIsr: cruce.cfdisPfSinRetencionIsr,
          toleranciaCentavos: cruce.toleranciaCentavos,
        }
      : null,
    archivos: registroArchivos,
  };

  entradasZip["MANIFIESTO.json"] = [
    strToU8(JSON.stringify(manifiesto, null, 2)),
    { mtime: MTIME_REPRODUCIBLE, level: 6 },
  ];

  const bytes = zipSync(entradasZip, { level: 6 });
  const nombreZip = nombrePaqueteMensualZip(rfcLimpio, encabezado.anio, encabezado.mes);
  const sha256 = await sha256Hex(bytes);

  return { nombreZip, bytes, sha256, manifiesto };
}

/** Dispara la descarga en navegador de un archivo binario o de texto. */
export function descargarArchivoCliente(
  nombre: string,
  contenido: Uint8Array | string,
  mimeType: string,
): void {
  const bytes = typeof contenido === "string" ? strToU8(contenido) : contenido;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = nombre;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
