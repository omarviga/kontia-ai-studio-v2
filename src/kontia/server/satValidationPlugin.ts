// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — API local de certificados SAT y validación offline de sellos (Hito 2)
 * ---------------------------------------------------------------------------
 * POST /api/sat/certificados/importar  { fileName, base64, source }  (usuario autenticado)
 * POST /api/sat/validar-sellos         { organizationId, legalEntityId, limite } (miembro)
 *
 * Sólo desarrollo (`npm run dev`). En producción requiere backend/Edge Function.
 * La validación es OFFLINE: no consulta al SAT, no presenta declaraciones y no marca
 * "vigente en línea".
 */
import type { Connect, Plugin } from 'vite';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { verificarSelloSat, type TfdParaValidar } from '../services/sat/selloSat.ts';

const ROOT = process.cwd();
const leerEnv = (): Record<string, string> => {
  const ruta = resolve(ROOT, '.env.local');
  if (!existsSync(ruta)) return {};
  const env: Record<string, string> = {};
  for (const raw of readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) env[line.slice(0, eq).trim()] = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
  }
  return env;
};
const ENV = leerEnv();
const admin = () =>
  createClient(ENV.VITE_SUPABASE_URL ?? '', ENV.SUPABASE_SERVICE_ROLE_KEY ?? '', {
    auth: { persistSession: false },
  });

const leerJson = (req: Connect.IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    const trozos: Buffer[] = [];
    req.on('data', (c: Buffer) => trozos.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(trozos).toString('utf8')) as Record<string, unknown>);
      } catch {
        reject(new Error('Cuerpo JSON inválido.'));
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

const usuarioDe = async (req: Connect.IncomingMessage) => {
  const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const sb = admin();
  const { data, error } = await sb.auth.getUser(token);
  return error ? null : data.user;
};

const serialDecimal = (hex: string): string => {
  try {
    return BigInt(`0x${hex}`).toString(10);
  } catch {
    return '';
  }
};

export function satValidationApi(): Plugin {
  return {
    name: 'kontia-sat-validation-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/sat/certificados/importar', async (req, res) => {
        if ((req.method ?? 'GET') !== 'POST') return responder(res, 405, { error: 'Sólo POST.' });
        try {
          const usuario = await usuarioDe(req);
          if (!usuario) return responder(res, 401, { error: 'Sesión requerida.' });
          const cuerpo = await leerJson(req);
          const fileName = String(cuerpo.fileName ?? 'certificado.cer');
          const base64 = String(cuerpo.base64 ?? '');
          if (!base64) return responder(res, 400, { error: 'Falta el certificado.' });
          const bytes = Buffer.from(base64, 'base64');
          let x509: X509Certificate;
          try {
            x509 = new X509Certificate(bytes);
          } catch {
            return responder(res, 422, { error: 'No es un certificado X.509 válido (.cer/.pem).' });
          }
          const noCertificado = serialDecimal(String(x509.serialNumber ?? ''));
          if (!noCertificado) return responder(res, 422, { error: 'Certificado sin serial utilizable.' });
          const sb = admin();
          const { data: aprobado } = await sb
            .from('sat_certificates')
            .select('no_certificado')
            .eq('no_certificado', noCertificado)
            .maybeSingle();
          if (aprobado) {
            return responder(res, 200, {
              ok: true,
              estado: 'ya_aprobado',
              no_certificado: noCertificado,
              mensaje: 'El certificado ya está aprobado para validar sellos.',
            });
          }
          const { data, error } = await sb
            .from('sat_certificates_staging')
            .insert({
              no_certificado: noCertificado,
              pem: x509.toString(),
              valid_from: new Date(x509.validFrom).toISOString(),
              valid_to: new Date(x509.validTo).toISOString(),
              source: String(cuerpo.source ?? fileName),
              metadata: { fileName, imported_by: usuario.id },
            })
            .select('id, no_certificado')
            .single();
          if (error) return responder(res, 422, { error: error.message });
          return responder(res, 200, {
            ok: true,
            estado: 'staging',
            no_certificado: noCertificado,
            valid_from: x509.validFrom,
            valid_to: x509.validTo,
            staging_id: data.id,
            mensaje: 'Certificado en staging; un admin debe aprobarlo antes de usarlo.',
          });
        } catch (error) {
          return responder(res, 500, { error: (error as Error).message });
        }
      });

      server.middlewares.use('/api/sat/validar-sellos', async (req, res) => {
        if ((req.method ?? 'GET') !== 'POST') return responder(res, 405, { error: 'Sólo POST.' });
        try {
          const usuario = await usuarioDe(req);
          if (!usuario) return responder(res, 401, { error: 'Sesión requerida.' });
          const cuerpo = await leerJson(req);
          const organizationId = String(cuerpo.organizationId ?? '');
          const legalEntityId = String(cuerpo.legalEntityId ?? '');
          const limite = Math.min(Math.max(Number(cuerpo.limite ?? 300), 1), 1000);
          if (!organizationId || !legalEntityId) {
            return responder(res, 400, { error: 'Faltan organizationId y legalEntityId.' });
          }
          const sb = admin();
          const { data: membresia } = await sb
            .from('memberships')
            .select('role, status')
            .eq('organization_id', organizationId)
            .eq('user_id', usuario.id)
            .eq('status', 'active')
            .maybeSingle();
          if (!membresia) return responder(res, 403, { error: 'Sin acceso a la organización.' });

          const { data: certs, error: errCert } = await sb
            .from('sat_certificates')
            .select('no_certificado, pem')
            .eq('status', 'approved');
          if (errCert) return responder(res, 500, { error: errCert.message });
          const certPorNo = new Map((certs ?? []).map((c) => [String(c.no_certificado), String(c.pem)]));

          const { data: documentos, error: errDocs } = await sb
            .from('cfdi_documents')
            .select(
              'id, uuid, sat_status, issuer_rfc, receiver_rfc, sello_cfd, sello_sat, no_certificado_sat, tfd_version, rfc_prov_certif, stamp_date'
            )
            .eq('organization_id', organizationId)
            .eq('legal_entity_id', legalEntityId)
            .eq('sello_sat_status', 'no_revisado')
            .order('issue_date', { ascending: false })
            .limit(limite);
          if (errDocs) return responder(res, 500, { error: errDocs.message });

          const rfcs = [...new Set((documentos ?? []).flatMap((d) => [d.issuer_rfc, d.receiver_rfc]).filter(Boolean).map(String))];
          const { data: listas } = rfcs.length
            ? await sb.from('sat_listas_69b').select('rfc, lista_type').in('rfc', rfcs)
            : { data: [] };
          const riesgoPorRfc = new Map<string, string[]>();
          for (const fila of listas ?? []) {
            const rfc = String(fila.rfc);
            riesgoPorRfc.set(rfc, [...(riesgoPorRfc.get(rfc) ?? []), String(fila.lista_type)]);
          }

          const resumen = { revisados: 0, validos: 0, invalidos: 0, no_verificables: 0, actualizados: 0, errores: 0 };
          for (const doc of documentos ?? []) {
            const tfd: TfdParaValidar = {
              version: doc.tfd_version === null ? '1.1' : String(doc.tfd_version),
              uuid: String(doc.uuid),
              fechaTimbrado: String(doc.stamp_date ?? ''),
              rfcProvCertif: doc.rfc_prov_certif === null ? null : String(doc.rfc_prov_certif),
              selloCfd: doc.sello_cfd === null ? null : String(doc.sello_cfd),
              selloSat: doc.sello_sat === null ? null : String(doc.sello_sat),
              noCertificadoSat: String(doc.no_certificado_sat ?? ''),
            };
            const pemSat = certPorNo.get(tfd.noCertificadoSat);
            const sello = verificarSelloSat(
              tfd,
              pemSat ? { noCertificado: tfd.noCertificadoSat, pem: pemSat } : null
            );
            const rfcEmisorOk = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(String(doc.issuer_rfc ?? ''));
            const rfcReceptorOk = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(String(doc.receiver_rfc ?? ''));
            const timbreOk = Boolean(tfd.uuid && tfd.fechaTimbrado && tfd.selloCfd && tfd.selloSat && tfd.noCertificadoSat);
            const cancelado = String(doc.sat_status) !== 'vigente';
            const lista = riesgoPorRfc.get(String(doc.issuer_rfc ?? '')) ?? [];
            const validacion = {
              sello: {
                status: sello.status,
                reason: sello.reason,
                cadena_hash: sello.cadenaHash ?? null,
                sello_cfd_estructura: sello.selloCfdEstructura,
              },
              timbre: { ok: timbreOk },
              rfc: { emisor_ok: rfcEmisorOk, receptor_ok: rfcReceptorOk },
              cancelado: { cancelado, fuente: 'estatus_al_descargar' },
              lista_69b: { rfc: doc.issuer_rfc, listas: lista },
              checked_at: new Date().toISOString(),
              alcance: 'offline; no sustituye estado vigente en línea',
            };
            const { error } = await sb
              .from('cfdi_documents')
              .update({
                sello_sat_status: sello.status,
                sello_sat_reason: sello.reason,
                sello_validation_hash: sello.cadenaHash ?? null,
                sello_validated_at: new Date().toISOString(),
                sat_validation: validacion,
                sat_validated_at: new Date().toISOString(),
              })
              .eq('id', doc.id);
            if (error) {
              resumen.errores += 1;
              continue;
            }
            resumen.revisados += 1;
            resumen.actualizados += 1;
            if (sello.status === 'valido') resumen.validos += 1;
            else if (sello.status === 'invalido') resumen.invalidos += 1;
            else resumen.no_verificables += 1;
          }
          return responder(res, 200, {
            ok: true,
            ...resumen,
            limite,
            certificados_aprobados: certPorNo.size,
            mensaje:
              certPorNo.size === 0
                ? 'No hay certificados SAT aprobados: todos los sellos quedan no_verificable.'
                : `Validación offline terminada: ${resumen.revisados} CFDI revisados.`,
          });
        } catch (error) {
          return responder(res, 500, { error: (error as Error).message });
        }
      });
    },
  };
}
