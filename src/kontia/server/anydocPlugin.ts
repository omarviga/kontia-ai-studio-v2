// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — API local de conversión de documentos con AnyDoc
 * ---------------------------------------------------------------------------
 * POST /api/documentos/convert  { fileName, base64 }
 *   -> { ok: true, markdown, formato }
 *   -> 422 { code: 'needsOcr', pages } cuando el PDF es escaneado
 *
 * POR QUÉ EN EL SERVIDOR
 *   AnyDoc usa un binario nativo (NAPI): no corre en el navegador. El PDF se manda al
 *   servidor de desarrollo, se convierte a Markdown y el texto regresa al cliente. No se
 *   persiste nada.
 *
 * ALCANCE
 *   Sólo existe con `npm run dev`. En producción el mismo contrato debe vivir en un
 *   backend/Edge Function; el aviso se documenta en `docs/OCR-ESTADOS-CUENTA.md`.
 */
import type { Connect, Plugin } from 'vite';
import { toMarkdownBytes, type Format } from '@firecrawl/anydoc';

const LIMITE_BYTES = 30 * 1024 * 1024;
const FORMATOS = new Set(['pdf', 'csv', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'epub']);

const leerJson = (req: Connect.IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    const trozos: Buffer[] = [];
    let total = 0;
    req.on('data', (c: Buffer) => {
      total += c.length;
      if (total > LIMITE_BYTES * 1.4) {
        reject(new Error('El archivo supera el límite de 30 MB.'));
        req.destroy();
        return;
      }
      trozos.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(trozos).toString('utf8')) as Record<string, unknown>);
      } catch {
        reject(new Error('El cuerpo no es JSON válido.'));
      }
    });
    req.on('error', reject);
  });

const responder = (res: Parameters<Connect.NextHandleFunction>[1], status: number, datos: unknown) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(datos));
};

export function anydocApi(): Plugin {
  return {
    name: 'kontia-anydoc-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/documentos/convert', async (req, res) => {
        if ((req.method ?? 'GET') !== 'POST') {
          responder(res, 405, { error: 'Sólo se admite POST.' });
          return;
        }
        try {
          const cuerpo = await leerJson(req);
          const fileName = String(cuerpo.fileName ?? '');
          const base64 = String(cuerpo.base64 ?? '');
          if (!fileName || !base64) {
            responder(res, 400, { error: 'Faltan fileName o base64.' });
            return;
          }
          const extension = fileName.toLowerCase().split('.').pop() ?? '';
          if (!FORMATOS.has(extension)) {
            responder(res, 400, { error: `Formato no soportado por AnyDoc: .${extension}` });
            return;
          }
          const bytes = Buffer.from(base64, 'base64');
          if (bytes.length === 0 || bytes.length > LIMITE_BYTES) {
            responder(res, 400, { error: 'Archivo vacío o mayor a 30 MB.' });
            return;
          }

          const markdown = await toMarkdownBytes(
            new Uint8Array(bytes),
            extension as unknown as Format
          );
          responder(res, 200, { ok: true, markdown, formato: extension });
        } catch (error) {
          const err = error as Error & { code?: string; pages?: number[]; pageCount?: number };
          if (err.code === 'needsOcr') {
            responder(res, 422, {
              code: 'needsOcr',
              pages: err.pages ?? [],
              pageCount: err.pageCount ?? 0,
              error: 'El PDF es escaneado: AnyDoc no hace OCR.',
            });
            return;
          }
          responder(res, 422, {
            code: err.code ?? 'error',
            error: err.message ?? 'No se pudo convertir el documento.',
          });
        }
      });
    },
  };
}
