/**
 * KONTIA — Importación masiva de recibos XML de nómina con deduplicación estricta
 * --------------------------------------------------------------------------------
 * Permite cargar paquetes masivos (.zip o múltiples .xml) directamente en el módulo
 * de Nómina con validación y filtrado estricto por UUID y huella SHA-256:
 *   1. Solo acepta CFDI `TipoDeComprobante="N"` con complemento Nómina 1.2 válido.
 *   2. Calcula el UUID normalizado (mayúsculas) y `xmlHash = sha256Hex(xml)` idéntico
 *      al persistido por `parserDfn.ts`.
 *   3. Verifica duplicados en el servidor (`fiscal_documents` + `sat_metadata`, en lotes
 *      de 100 acotados a organización y empresa) Y dentro del propio paquete ZIP/selección.
 *   4. Detecta conflictos UUID con huella XML distinta (`uuid_conflicto`) y bloquea la
 *      sustitución silenciosa.
 *   5. Modo fail-closed: si falla la verificación contra el servidor, no permite confirmar
 *      la importación hasta reintentar con éxito.
 *   6. Revalida UUID y hash justo antes de persistir para evitar duplicados por carrera
 *      entre pestañas o usuarios concurrentes.
 */
import { MAX_BYTES_ARCHIVO, MAX_BYTES_LOTE, MAX_BYTES_ZIP } from "@/kontia/lib/limitesImportacion";
import { extraerXmlDeZip } from "@/kontia/lib/zipImport";
import { sha256Hex } from "@/kontia/services/bandejaInteligente/dfn";
import {
  detectarDuplicadosLote,
  type ResultadoDuplicadoItem,
  type SupabaseDuplicadosClient,
} from "@/kontia/services/xml/detectarDuplicadosLote";
import { detectarTipoCfdi, enrutarYGuardarCfdiXml } from "@/kontia/services/xml/enrutarCfdiXml";
import { parsearNomina12 } from "./parserNomina12";

export const MAX_RECIBOS_NOMINA_LOTE = 500;

const UUID_REGEX = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i;

export type EstadoItemNomina = "nuevo" | "duplicado" | "error";

export interface ItemPaqueteReciboNomina {
  index: number;
  nombreArchivo: string;
  estado: EstadoItemNomina;
  xml?: string | undefined;
  uuid?: string | undefined;
  xmlHash?: string | undefined;
  periodo?: string | undefined;
  fechaPago?: string | undefined;
  rfcEmisor?: string | undefined;
  rfcReceptor?: string | undefined;
  nombreReceptor?: string | undefined;
  numEmpleado?: string | undefined;
  percepciones?: number | undefined;
  deducciones?: number | undefined;
  isrRetenido?: number | undefined;
  neto?: number | undefined;
  duplicado?: boolean | undefined;
  duplicadoOrigen?: ResultadoDuplicadoItem["origen"] | undefined;
  duplicadoPor?: ResultadoDuplicadoItem["por"] | undefined;
  duplicadoMotivo?: string | undefined;
  error?: string | undefined;
}

export interface ResumenPaqueteRecibosNomina {
  totalLeidos: number;
  nuevos: number;
  duplicadosServidor: number;
  duplicadosLote: number;
  conflictosUuid: number;
  errores: number;
  totalNetoNuevo: number;
  periodos: string[];
  verificacionServidorOk: boolean;
  advertenciaServidor?: string | undefined;
}

export interface VistaPreviaPaqueteNomina {
  items: ItemPaqueteReciboNomina[];
  resumen: ResumenPaqueteRecibosNomina;
}

export interface ResultadoConfirmacionNomina {
  importados: number;
  omitidosDuplicadosServidor: number;
  omitidosDuplicadosLote: number;
  omitidosDuplicadosRevalidacion: number;
  errores: Array<{ nombreArchivo: string; uuid?: string | undefined; motivo: string }>;
  uuidsImportados: string[];
}

export type GuardarReciboNominaFn = (params: {
  name: string;
  xml: string;
  organizationId: string;
  legalEntityId: string;
  userId: string;
  rfc: string;
}) => Promise<{ status: string; uuid: string }>;

export interface ProgresoPaqueteNomina {
  hechos: number;
  total: number;
  fase: "leyendo" | "verificando" | "importando";
}

function construirResumen(
  items: ItemPaqueteReciboNomina[],
  verificacionServidorOk: boolean,
  advertenciaServidor?: string,
): ResumenPaqueteRecibosNomina {
  let nuevos = 0;
  let duplicadosServidor = 0;
  let duplicadosLote = 0;
  let conflictosUuid = 0;
  let errores = 0;
  let totalNetoNuevo = 0;
  const periodos = new Set<string>();

  for (const it of items) {
    if (it.estado === "error") {
      errores++;
      continue;
    }
    if (it.estado === "duplicado") {
      if (it.duplicadoOrigen === "servidor") duplicadosServidor++;
      else duplicadosLote++;
      if (it.duplicadoPor === "uuid_conflicto") conflictosUuid++;
      continue;
    }
    nuevos++;
    totalNetoNuevo += it.neto ?? 0;
    if (it.periodo) periodos.add(it.periodo);
  }

  return {
    totalLeidos: items.length,
    nuevos,
    duplicadosServidor,
    duplicadosLote,
    conflictosUuid,
    errores,
    totalNetoNuevo: Math.round(totalNetoNuevo * 100) / 100,
    periodos: [...periodos].sort(),
    verificacionServidorOk,
    ...(advertenciaServidor ? { advertenciaServidor } : {}),
  };
}

async function leerBytesArchivo(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("No se pudo leer el archivo."));
    reader.readAsArrayBuffer(file);
  });
}

async function leerTextoArchivo(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return (await file.text()).replace(/^\uFEFF/, "");
  }
  const bytes = await leerBytesArchivo(file);
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

/**
 * Lee archivos `.zip` y `.xml`, valida que cada documento sea un CFDI de Nómina 1.2
 * válido y aplica detección estricta de duplicados por UUID y SHA-256 (servidor + lote).
 */
export async function prepararPaqueteRecibosNomina(params: {
  files: File[];
  organizationId: string;
  legalEntityId: string;
  rfcEmpresa: string;
  supabase?: SupabaseDuplicadosClient | undefined;
  onProgress?: ((progreso: ProgresoPaqueteNomina) => void) | undefined;
  signal?: AbortSignal | undefined;
}): Promise<VistaPreviaPaqueteNomina> {
  const xmls: Array<{ name: string; xml: string }> = [];
  const erroresLectura: ItemPaqueteReciboNomina[] = [];
  let bytesTotales = 0;

  for (const file of params.files) {
    if (params.signal?.aborted) break;
    if (/\.zip$/i.test(file.name)) {
      try {
        const bytes = await leerBytesArchivo(file);
        if (!bytes.length || bytes.length > MAX_BYTES_ZIP) {
          throw new Error(`ZIP vacío o mayor a ${Math.round(MAX_BYTES_ZIP / 1024 / 1024)} MB.`);
        }
        const extraidos = extraerXmlDeZip(bytes);
        if (extraidos.length === 0) {
          erroresLectura.push({
            index: -1,
            nombreArchivo: file.name,
            estado: "error",
            error: "El archivo ZIP no contiene archivos .xml.",
          });
          continue;
        }
        for (const x of extraidos) {
          bytesTotales += x.xml.length;
          xmls.push({ name: x.name, xml: x.xml });
        }
      } catch (e) {
        erroresLectura.push({
          index: -1,
          nombreArchivo: file.name,
          estado: "error",
          error: `ZIP inválido: ${e instanceof Error ? e.message : String(e)}`,
        });
      }
      continue;
    }

    if (!/\.xml$/i.test(file.name)) {
      erroresLectura.push({
        index: -1,
        nombreArchivo: file.name,
        estado: "error",
        error: "Formato no compatible. Solo se aceptan archivos .xml o .zip.",
      });
      continue;
    }

    try {
      if (!file.size || file.size > MAX_BYTES_ARCHIVO) {
        throw new Error(
          `Archivo vacío o mayor a ${Math.round(MAX_BYTES_ARCHIVO / 1024 / 1024)} MB.`,
        );
      }
      const xml = await leerTextoArchivo(file);
      bytesTotales += xml.length;
      xmls.push({ name: file.name, xml });
    } catch (e) {
      erroresLectura.push({
        index: -1,
        nombreArchivo: file.name,
        estado: "error",
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  if (xmls.length > MAX_RECIBOS_NOMINA_LOTE) {
    throw new Error(
      `Máximo ${MAX_RECIBOS_NOMINA_LOTE} recibos XML por paquete (recibidos: ${xmls.length}). Divide el paquete en lotes más pequeños.`,
    );
  }
  if (bytesTotales > MAX_BYTES_LOTE) {
    throw new Error(
      `El lote supera ${Math.round(MAX_BYTES_LOTE / 1024 / 1024)} MB. Divide el paquete en varios archivos.`,
    );
  }

  const rfcNorm = params.rfcEmpresa.trim().toUpperCase();
  const items: ItemPaqueteReciboNomina[] = [];

  for (const errItem of erroresLectura) {
    items.push({ ...errItem, index: items.length });
  }

  const totalXml = xmls.length;
  for (let i = 0; i < totalXml; i++) {
    if (params.signal?.aborted) break;
    const entry = xmls[i];
    if (!entry) continue;
    const { name, xml } = entry;
    const idx = items.length;
    try {
      if (!xml.trim()) throw new Error("El archivo XML está vacío.");
      const byteLen = new TextEncoder().encode(xml).length;
      if (byteLen > MAX_BYTES_ARCHIVO) {
        throw new Error(`Supera ${Math.round(MAX_BYTES_ARCHIVO / 1024 / 1024)} MB por XML.`);
      }

      const tipo = detectarTipoCfdi(xml);
      if (tipo !== "N") {
        throw new Error(
          `Tipo ${tipo} no corresponde a recibo de nómina (este importador solo admite CFDI tipo N).`,
        );
      }

      const parsed = parsearNomina12(xml, {
        tenantId: params.organizationId,
        estatusSAT: "VIGENTE",
      });

      const uuid = parsed.document.documentId.trim().toUpperCase();
      if (!UUID_REGEX.test(uuid)) {
        throw new Error(`UUID inválido o ausente en TimbreFiscalDigital (${uuid || "vacío"}).`);
      }

      const rfcEmisor = (parsed.document.rfcEmisor ?? "").trim().toUpperCase();
      const rfcReceptor = (parsed.document.rfcReceptor ?? "").trim().toUpperCase();
      if (rfcNorm && rfcEmisor !== rfcNorm && rfcReceptor !== rfcNorm) {
        throw new Error(
          `El recibo no corresponde a la empresa activa (${rfcNorm}); emisor ${rfcEmisor || "—"}.`,
        );
      }

      const xmlHash = sha256Hex(xml);
      const fechaPago = parsed.document.fechaPago || parsed.document.fechaEmision.slice(0, 10);
      const periodo = /^\d{4}-\d{2}/.test(fechaPago) ? fechaPago.slice(0, 7) : undefined;
      const isrRetenido = parsed.deductions
        .filter((d) => String(d.code).padStart(3, "0") === "002")
        .reduce((acc, d) => acc + (d.amount ?? 0), 0);

      items.push({
        index: idx,
        nombreArchivo: name,
        estado: "nuevo",
        xml,
        uuid,
        xmlHash,
        periodo,
        fechaPago,
        rfcEmisor,
        rfcReceptor,
        nombreReceptor: parsed.document.nombreReceptor ?? "",
        numEmpleado: parsed.employee?.employeeNumber ?? "",
        percepciones: parsed.totals.totalEarnings,
        deducciones: parsed.totals.totalDeductions,
        isrRetenido: Math.round(isrRetenido * 100) / 100,
        neto: parsed.totals.netAmount,
      });
    } catch (e) {
      items.push({
        index: idx,
        nombreArchivo: name,
        estado: "error",
        error: e instanceof Error ? e.message : String(e),
      });
    }

    if (params.onProgress && (i === totalXml - 1 || (i + 1) % 10 === 0)) {
      params.onProgress({ hechos: i + 1, total: totalXml, fase: "leyendo" });
    }
  }

  return verificarDuplicadosPaqueteNomina({
    items,
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    supabase: params.supabase,
    onProgress: params.onProgress,
  });
}

/**
 * Ejecuta (o reintenta) la verificación estricta de duplicados por UUID y SHA-256
 * tanto contra el servidor como dentro del propio paquete.
 */
export async function verificarDuplicadosPaqueteNomina(params: {
  items: ItemPaqueteReciboNomina[];
  organizationId: string;
  legalEntityId: string;
  supabase?: SupabaseDuplicadosClient | undefined;
  onProgress?: ((progreso: ProgresoPaqueteNomina) => void) | undefined;
}): Promise<VistaPreviaPaqueteNomina> {
  // Limpiar marcas previas antes de re-evaluar.
  const baseItems: ItemPaqueteReciboNomina[] = params.items.map((it) => {
    if (it.estado === "error") return it;
    return {
      ...it,
      estado: "nuevo",
      duplicado: undefined,
      duplicadoOrigen: undefined,
      duplicadoPor: undefined,
      duplicadoMotivo: undefined,
    };
  });

  const candidatos = baseItems
    .filter((it) => it.estado !== "error" && (it.uuid || it.xmlHash))
    .map((it) => ({
      index: it.index,
      tipoCfdi: "N" as const,
      uuid: it.uuid ?? "",
      xmlHash: it.xmlHash ?? "",
    }));

  if (candidatos.length === 0) {
    return {
      items: baseItems,
      resumen: construirResumen(baseItems, true),
    };
  }

  params.onProgress?.({ hechos: 0, total: candidatos.length, fase: "verificando" });

  const dupRes = await detectarDuplicadosLote({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    items: candidatos,
    ...(params.supabase ? { supabase: params.supabase } : {}),
  });

  const itemsActualizados = baseItems.map((it) => {
    const info = dupRes.porIndice.get(it.index);
    if (!info) return it;
    return {
      ...it,
      estado: "duplicado" as const,
      duplicado: true,
      duplicadoOrigen: info.origen,
      duplicadoPor: info.por,
      duplicadoMotivo: info.motivo,
    };
  });

  params.onProgress?.({
    hechos: candidatos.length,
    total: candidatos.length,
    fase: "verificando",
  });

  return {
    items: itemsActualizados,
    resumen: construirResumen(
      itemsActualizados,
      dupRes.verificacionServidorOk,
      dupRes.advertencia,
    ),
  };
}

/**
 * Persiste únicamente los recibos `nuevo`, aplicando fail-closed si la verificación
 * previa falló y revalidando UUID/hash en servidor justo antes de insertar.
 */
export async function confirmarPaqueteRecibosNomina(params: {
  vistaPrevia: VistaPreviaPaqueteNomina;
  organizationId: string;
  legalEntityId: string;
  userId: string;
  rfcEmpresa: string;
  supabase?: SupabaseDuplicadosClient | undefined;
  guardarFn?: GuardarReciboNominaFn | undefined;
  onProgress?: ((progreso: ProgresoPaqueteNomina) => void) | undefined;
  signal?: AbortSignal | undefined;
}): Promise<ResultadoConfirmacionNomina> {
  if (!params.vistaPrevia.resumen.verificacionServidorOk) {
    throw new Error(
      "No se puede confirmar la importación porque no se pudo completar la verificación de duplicados en el servidor. Reintenta la verificación primero.",
    );
  }

  const omitidosDuplicadosServidor = params.vistaPrevia.resumen.duplicadosServidor;
  const omitidosDuplicadosLote = params.vistaPrevia.resumen.duplicadosLote;
  const candidatos = params.vistaPrevia.items.filter(
    (it) => it.estado === "nuevo" && !it.duplicado && !it.error && Boolean(it.xml),
  );

  if (candidatos.length === 0) {
    return {
      importados: 0,
      omitidosDuplicadosServidor,
      omitidosDuplicadosLote,
      omitidosDuplicadosRevalidacion: 0,
      errores: [],
      uuidsImportados: [],
    };
  }

  // Revalidación final estricta contra el servidor para evitar carreras entre pestañas.
  const revalidacion = await detectarDuplicadosLote({
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    items: candidatos.map((it) => ({
      index: it.index,
      tipoCfdi: "N" as const,
      uuid: it.uuid ?? "",
      xmlHash: it.xmlHash ?? "",
    })),
    ...(params.supabase ? { supabase: params.supabase } : {}),
  });

  if (!revalidacion.verificacionServidorOk) {
    throw new Error(
      `Revalidación de duplicados fallida antes de guardar: ${revalidacion.advertencia ?? "error de conexión"}. No se importó ningún recibo.`,
    );
  }

  const aGuardar = candidatos.filter((it) => !revalidacion.porIndice.has(it.index));
  const omitidosDuplicadosRevalidacion = candidatos.length - aGuardar.length;

  const guardar: GuardarReciboNominaFn =
    params.guardarFn ??
    (async ({ name, xml, organizationId, legalEntityId, userId, rfc }) => {
      const res = await enrutarYGuardarCfdiXml(name, xml, {
        organizationId,
        legalEntityId,
        userId,
        rfc,
        direction: "auto",
      });
      return { status: res.status, uuid: res.uuid };
    });

  let importados = 0;
  let extraOmitidos = 0;
  const errores: ResultadoConfirmacionNomina["errores"] = [];
  const uuidsImportados: string[] = [];

  const CONCURRENCIA = 4;
  params.onProgress?.({ hechos: 0, total: aGuardar.length, fase: "importando" });

  for (let i = 0; i < aGuardar.length; i += CONCURRENCIA) {
    if (params.signal?.aborted) break;
    const bloque = aGuardar.slice(i, i + CONCURRENCIA);
    await Promise.all(
      bloque.map(async (item) => {
        try {
          const res = await guardar({
            name: item.nombreArchivo,
            xml: item.xml ?? "",
            organizationId: params.organizationId,
            legalEntityId: params.legalEntityId,
            userId: params.userId,
            rfc: params.rfcEmpresa,
          });
          if (res.status === "existing") {
            extraOmitidos++;
          } else {
            importados++;
            if (res.uuid) uuidsImportados.push(res.uuid.toUpperCase());
          }
        } catch (e) {
          errores.push({
            nombreArchivo: item.nombreArchivo,
            uuid: item.uuid,
            motivo: e instanceof Error ? e.message : String(e),
          });
        }
      }),
    );
    params.onProgress?.({
      hechos: Math.min(i + CONCURRENCIA, aGuardar.length),
      total: aGuardar.length,
      fase: "importando",
    });
  }

  return {
    importados,
    omitidosDuplicadosServidor,
    omitidosDuplicadosLote,
    omitidosDuplicadosRevalidacion: omitidosDuplicadosRevalidacion + extraOmitidos,
    errores,
    uuidsImportados,
  };
}
