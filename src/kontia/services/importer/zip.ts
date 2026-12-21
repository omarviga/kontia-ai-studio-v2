/**
 * KONTIA — Desempaquetado de paquetes de descarga masiva del SAT
 * ---------------------------------------------------------------------------
 * El SAT entrega los CFDI en paquetes ZIP con esta estructura:
 *
 *   <uuid>.xml                     -> cada CFDI (nombre = UUID del comprobante)
 *   <id_solicitud>_<uuid>_metadata.txt  -> metadatos en formato pipe-delimited
 *
 * Puntos que importan y no son obvios:
 *
 *  1. El ZIP del SAT **no usa UTF-8** en los nombres ni en la metadata: es
 *     latin-1 (ISO-8859-1). Decodificar como UTF-8 corrompe acentos en razones
 *     sociales. Los XML sí declaran su codificación, así que se leen como bytes
 *     y se dejan al parser.
 *
 *  2. Un paquete puede traer **sólo metadata** (cuando se solicitó
 *     `TipoDescargaMasivaTerceros.METADATA`), o XML + metadata. Hay que tolerar
 *     ambas formas.
 *
 *  3. El archivo de metadata **no es un CFDI**: su primera línea es la cabecera y
 *     no debe intentar parsearse como XML.
 *
 *  4. Los paquetes pueden venir **anidados**: el SAT a veces entrega un ZIP que
 *     contiene ZIPs. Se desciende un nivel.
 */
import { unzipSync, strFromU8 } from 'fflate';
import { parseCFDI } from './parsers/cfdi';
import type { CanonicalCfdi } from '@/kontia/types/importer';

export interface ContenidoPaquete {
  /** CFDI parseados correctamente. */
  cfdis: CanonicalCfdi[];
  /** Un error por cada XML que no se pudo parsear. */
  errores: Array<{ archivo: string; mensaje: string }>;
  /** Nombres de los archivos de metadata encontrados (no se parsean aquí). */
  archivosMetadata: string[];
  /** Filas de metadata, si había archivos `*_metadata.txt`. */
  filasMetadata: number;
}

/** ¿El nombre corresponde al archivo de metadata del SAT? */
function esMetadata(nombre: string): boolean {
  return /_metadata\.txt$/i.test(nombre) || /metadata\.txt$/i.test(nombre);
}

/** ¿El nombre parece un CFDI (XML)? */
function esXml(nombre: string): boolean {
  return /\.xml$/i.test(nombre);
}

/**
 * Desempaqueta un ZIP de descarga masiva y parsea todos sus CFDI.
 *
 * @param zip Contenido binario del paquete.
 */
export async function desempaquetarCfdi(zip: Uint8Array): Promise<ContenidoPaquete> {
  const resultado: ContenidoPaquete = {
    cfdis: [],
    errores: [],
    archivosMetadata: [],
    filasMetadata: 0,
  };

  let entradas: Record<string, Uint8Array>;
  try {
    entradas = unzipSync(zip);
  } catch (e) {
    throw new Error(
      `El paquete no es un ZIP válido: ${(e as Error).message}. ` +
        'Los paquetes del SAT llegan así cuando la descarga se interrumpió; reintenta la descarga.'
    );
  }

  for (const [nombre, contenido] of Object.entries(entradas)) {
    // El SAT puede anidar ZIPs: se desciende un nivel.
    if (/\.zip$/i.test(nombre)) {
      const anidado = await desempaquetarCfdi(contenido);
      resultado.cfdis.push(...anidado.cfdis);
      resultado.errores.push(...anidado.errores);
      resultado.archivosMetadata.push(...anidado.archivosMetadata);
      resultado.filasMetadata += anidado.filasMetadata;
      continue;
    }

    if (esMetadata(nombre)) {
      resultado.archivosMetadata.push(nombre);
      // latin-1: el SAT no usa UTF-8 en estos archivos.
      const texto = strFromU8(contenido, true);
      resultado.filasMetadata += contarFilasMetadata(texto);
      continue;
    }

    if (!esXml(nombre)) {
      // No es XML ni metadata: podría ser un .txt de error del SAT.
      resultado.errores.push({
        archivo: nombre,
        mensaje: 'Archivo inesperado en el paquete (ni XML ni metadata).',
      });
      continue;
    }

    // El XML se lee como UTF-8 con reemplazo: el propio XML declara su
    // codificación y el parser de DOM la respeta. Forzar latin-1 aquí rompería
    // los XML que sí son UTF-8, que son la mayoría.
    const xml = strFromU8(contenido, false);
    try {
      resultado.cfdis.push(await parseCFDI(xml));
    } catch (e) {
      resultado.errores.push({ archivo: nombre, mensaje: (e as Error).message });
    }
  }

  return resultado;
}

/**
 * Cuenta las filas de un archivo de metadata del SAT.
 *
 * El formato es pipe-delimited (`|`) con cabecera en la primera línea. Se cuenta
 * por saltos de línea en lugar de parsear, porque aquí sólo interesa el volumen:
 * el parseo de metadata completo es trabajo del reconciliador, no del importador.
 */
function contarFilasMetadata(texto: string): number {
  const lineas = texto.split(/\r?\n/).filter((l) => l.trim() !== '');
  // La primera línea no vacía es la cabecera.
  return Math.max(0, lineas.length - 1);
}

/** ¿El paquete contiene al menos un CFDI parseable? */
export function tieneCfdis(contenido: ContenidoPaquete): boolean {
  return contenido.cfdis.length > 0;
}
