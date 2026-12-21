/**
 * KONTIA — Extracción de XML desde el ZIP del SAT
 * ---------------------------------------------------------------------------
 * El SAT entrega las facturas en un ZIP. Se descomprime en el navegador y se extraen
 * solo los `.xml` (ignorando metadatos de macOS y archivos que no son XML).
 */
import { unzipSync } from 'fflate';

export interface XmlDeZip {
  name: string;
  xml: string;
}

export function extraerXmlDeZip(bytes: Uint8Array): XmlDeZip[] {
  const zip = unzipSync(bytes);
  const salida: XmlDeZip[] = [];
  for (const [entry, content] of Object.entries(zip)) {
    if (!/\.xml$/i.test(entry)) continue;
    if (entry.includes('__MACOSX') || entry.split('/').some((s) => s.startsWith('._'))) continue;
    salida.push({
      name: entry.split('/').pop() || entry,
      xml: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content),
    });
  }
  return salida;
}
