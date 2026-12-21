// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * Cliente del API local de AnyDoc.
 * El PDF viaja en base64 al servidor de desarrollo, se convierte a Markdown y regresa.
 * Si el PDF es escaneado, el servidor responde `needsOcr` y el llamador debe usar el OCR local.
 */

export interface AnyDocOk {
  markdown: string;
  formato: string;
}

export class AnyDocNeedsOcrError extends Error {
  readonly code = 'needsOcr';
  readonly pages: number[];
  constructor(pages: number[]) {
    super('El PDF es escaneado: AnyDoc no hace OCR.');
    this.pages = pages;
  }
}

const aBase64 = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => {
      const resultado = String(lector.result ?? '');
      resolve(resultado.includes(',') ? resultado.slice(resultado.indexOf(',') + 1) : resultado);
    };
    lector.onerror = () => reject(new Error('No se pudo leer el archivo para AnyDoc.'));
    lector.readAsDataURL(file);
  });

export async function convertirConAnyDoc(file: File): Promise<AnyDocOk> {
  const base64 = await aBase64(file);
  const respuesta = await fetch('/api/documentos/convert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileName: file.name, base64 }),
  });
  let datos: Record<string, unknown> = {};
  try {
    datos = (await respuesta.json()) as Record<string, unknown>;
  } catch {
    throw new Error(
      'AnyDoc no está disponible en este entorno (el API local sólo corre con npm run dev).'
    );
  }
  if (respuesta.status === 422 && datos.code === 'needsOcr') {
    throw new AnyDocNeedsOcrError(Array.isArray(datos.pages) ? datos.pages.map(Number) : []);
  }
  if (!respuesta.ok) {
    throw new Error(String(datos.error ?? `AnyDoc falló (HTTP ${respuesta.status}).`));
  }
  return { markdown: String(datos.markdown ?? ''), formato: String(datos.formato ?? '') };
}
