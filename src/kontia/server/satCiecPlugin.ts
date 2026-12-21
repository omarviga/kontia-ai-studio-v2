// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Plugin de Vite: API local para el login CIEC del SAT
 * ---------------------------------------------------------------------------
 * Monta un pequeño API en el servidor de desarrollo para que la interfaz web pueda
 * autenticarse contra el SAT **sin terminal**.
 *
 * POR QUÉ UN MIDDLEWARE Y NO LLAMAR AL SAT DESDE EL NAVEGADOR
 *
 *   · CORS: el SAT no envía cabeceras `Access-Control-Allow-*`.
 *   · TLS: el SAT usa DH de 1024 bits y no publica intermedios; el navegador no
 *     completa el handshake.
 *   · La contraseña debe quedarse del lado del servidor, no en el cliente.
 *
 * ENDPOINTS
 *
 *   POST /api/sat/ciec/iniciar    { rfc, password }
 *        -> { sessionId, captcha }   (captcha es un data URL listo para <img>)
 *
 *   POST /api/sat/ciec/verificar  { sessionId, captcha }
 *        -> { exito, mensaje, captchaInvalido, credencialesInvalidas, captchaNuevo? }
 *
 *   POST /api/sat/ciec/cancelar   { sessionId }
 *        -> { ok: true }
 *
 * ALCANCE: esto sólo existe con `npm run dev`. En producción el mismo contrato debe
 * vivir en un backend (Edge Function), nunca en el bundle del cliente.
 */
import type { Connect, Plugin } from 'vite';

import {
  cancelarSesion,
  cerrarSesionAutenticada,
  explorarPortal,
  iniciarLogin,
  sesionAutenticadaViva,
  verificarCaptcha,
} from './satCiec.ts';

/** Lee y parsea el cuerpo JSON de una petición. */
async function leerJson(req: Connect.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const trozos: Buffer[] = [];
    req.on('data', (c: Buffer) => trozos.push(c));
    req.on('end', () => {
      const texto = Buffer.concat(trozos).toString('utf8');
      if (!texto) return resolve({});
      try {
        resolve(JSON.parse(texto) as Record<string, unknown>);
      } catch {
        reject(new Error('El cuerpo de la petición no es JSON válido.'));
      }
    });
    req.on('error', reject);
  });
}

function responder(res: Parameters<Connect.NextHandleFunction>[1], status: number, datos: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  // El API es local y devuelve datos sensibles (captcha, estado de login): sin caché.
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(datos));
}

export function satCiecApi(): Plugin {
  return {
    name: 'kontia-sat-ciec-api',
    apply: 'serve', // sólo en el servidor de desarrollo
    configureServer(server) {
      server.middlewares.use('/api/sat/ciec', async (req, res) => {
        const ruta = (req.url ?? '').split('?')[0].replace(/\/$/, '');
        const metodo = req.method ?? 'GET';

        if (metodo !== 'POST') {
          responder(res, 405, { error: 'Sólo se admite POST.' });
          return;
        }

        try {
          const cuerpo = await leerJson(req);
          const texto = (v: unknown) => (typeof v === 'string' ? v : '');

          if (ruta === '/iniciar') {
            const inicio = await iniciarLogin(texto(cuerpo.rfc), texto(cuerpo.password));
            responder(res, 200, inicio);
            return;
          }

          if (ruta === '/verificar') {
            const resultado = await verificarCaptcha(
              texto(cuerpo.sessionId),
              texto(cuerpo.captcha)
            );
            responder(res, 200, resultado);
            return;
          }

          if (ruta === '/cancelar') {
            cancelarSesion(texto(cuerpo.sessionId));
            responder(res, 200, { ok: true });
            return;
          }

          if (ruta === '/viva') {
            const viva = await sesionAutenticadaViva(texto(cuerpo.sesionAutenticada));
            responder(res, 200, { viva });
            return;
          }

          if (ruta === '/explorar') {
            const exploracion = await explorarPortal(texto(cuerpo.sesionAutenticada));
            responder(res, 200, exploracion);
            return;
          }

          if (ruta === '/salir') {
            cerrarSesionAutenticada(texto(cuerpo.sesionAutenticada));
            responder(res, 200, { ok: true });
            return;
          }

          responder(res, 404, { error: `Ruta no encontrada: ${ruta}` });
        } catch (e) {
          // Los mensajes son para el usuario final (los muestra la UI), no pilas de
          // error. No se registra la contraseña en ningún caso.
          const mensaje = e instanceof Error ? e.message : String(e);
          responder(res, 400, { error: mensaje });
        }
      });
    },
  };
}
