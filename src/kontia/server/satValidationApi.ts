/**
 * KONTIA — Handler Fetch API para certificados SAT y validación offline de sellos
 * ---------------------------------------------------------------------------
 * Sustituye el plugin de desarrollo `satValidationPlugin.ts` (que leía `.env.local`
 * con `node:fs`). Usa exclusivamente `process.env` a través de `httpHelpers.ts`.
 *
 * Rutas:
 *   POST /api/sat/certificados/importar  — sube un certificado X.509 (.cer/.pem) a staging
 *   POST /api/sat/validar-sellos         — valida offline el SelloSAT de hasta 1,000 CFDI
 *
 * Si el entorno de ejecución no ofrece `node:crypto.X509Certificate`, responde 501
 * de forma explícita en lugar de fallar con error no controlado.
 */
import type { TfdParaValidar } from "../services/sat/selloSat";
import {
  autenticarUsuario,
  base64ABytes,
  esUuid,
  leerJsonConLimite,
  responderJson,
  verificarMembresia,
} from "./httpHelpers";

const LIMITE_IMPORTAR_JSON_BYTES = 256 * 1024;
const LIMITE_CERT_BYTES = 64 * 1024;
const LIMITE_VALIDAR_JSON_BYTES = 32 * 1024;
const REGEX_RFC = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;

async function cargarCryptoX509() {
  try {
    const mod = await import("node:crypto");
    if (typeof mod.X509Certificate !== "function") return null;
    return mod.X509Certificate;
  } catch {
    return null;
  }
}

function esFechaValida(valor: string): string | null {
  const fecha = new Date(valor);
  return Number.isFinite(fecha.getTime()) ? fecha.toISOString() : null;
}

export async function manejarPeticionValidacionSat(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const ruta = url.pathname.replace(/\/+$/, "");

  if (request.method !== "POST") {
    return responderJson(405, { error: "Método no permitido. Usa POST." });
  }

  if (ruta === "/api/sat/certificados/importar") {
    const auth = await autenticarUsuario(request, { requiereServiceRole: true });
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });
    if (!auth.adminClient) {
      return responderJson(503, { error: "Backend de certificados no configurado." });
    }

    const X509Certificate = await cargarCryptoX509();
    if (!X509Certificate) {
      return responderJson(501, {
        error: "La lectura de certificados X.509 no está disponible en este entorno de servidor.",
      });
    }

    const lectura = await leerJsonConLimite(request, LIMITE_IMPORTAR_JSON_BYTES);
    if (!lectura.ok) return responderJson(lectura.status, { error: lectura.error });

    const orgIdRaw = lectura.data["organizationId"];
    if (orgIdRaw !== undefined) {
      if (!esUuid(orgIdRaw)) {
        return responderJson(400, { error: "organizationId inválido." });
      }
      const membresia = await verificarMembresia(
        auth.userClient,
        orgIdRaw,
        auth.user.id,
        ["owner", "admin"],
      );
      if (!membresia.ok) return responderJson(membresia.status, { error: membresia.error });
    } else {
      const { data: membresiaAdmin, error: errAdmin } = await auth.userClient
        .from("memberships")
        .select("organization_id")
        .eq("user_id", auth.user.id)
        .eq("status", "active")
        .in("role", ["owner", "admin"])
        .limit(1)
        .maybeSingle();
      if (errAdmin || !membresiaAdmin) {
        return responderJson(403, {
          error: "Solo usuarios con rol owner o admin pueden importar certificados SAT.",
        });
      }
    }

    const fileNameRaw = typeof lectura.data["fileName"] === "string"
      ? lectura.data["fileName"].trim()
      : "certificado.cer";
    const fileName = fileNameRaw.slice(0, 160) || "certificado.cer";
    const base64 = typeof lectura.data["base64"] === "string" ? lectura.data["base64"] : "";
    const sourceRaw = typeof lectura.data["source"] === "string" ? lectura.data["source"].trim() : "";
    const source = (sourceRaw || fileName).slice(0, 160);

    const bytes = base64ABytes(base64);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > LIMITE_CERT_BYTES) {
      return responderJson(400, { error: "Falta el certificado o excede el tamaño permitido (64 KB)." });
    }

    let x509: InstanceType<typeof X509Certificate>;
    try {
      x509 = new X509Certificate(bytes);
    } catch {
      return responderJson(422, { error: "No es un certificado X.509 válido (.cer/.pem)." });
    }

    const { normalizarSerialCertificado } = await import("../services/sat/selloSat");
    const noCertificado = normalizarSerialCertificado(String(x509.serialNumber ?? ""));
    if (!noCertificado) {
      return responderJson(422, { error: "Certificado sin número de serie utilizable." });
    }

    const validFrom = esFechaValida(x509.validFrom);
    const validTo = esFechaValida(x509.validTo);
    if (!validFrom || !validTo) {
      return responderJson(422, { error: "Certificado con vigencia inválida." });
    }

    const { data: aprobado } = await auth.adminClient
      .from("sat_certificates")
      .select("no_certificado")
      .eq("no_certificado", noCertificado)
      .maybeSingle();

    if (aprobado) {
      return responderJson(200, {
        ok: true,
        estado: "ya_aprobado",
        no_certificado: noCertificado,
        mensaje: "El certificado ya está aprobado para validar sellos.",
      });
    }

    const { data, error } = await auth.adminClient
      .from("sat_certificates_staging")
      .insert({
        no_certificado: noCertificado,
        pem: x509.toString(),
        valid_from: validFrom,
        valid_to: validTo,
        source,
        metadata: { fileName, imported_by: auth.user.id },
      })
      .select("id, no_certificado")
      .single();

    if (error || !data) {
      return responderJson(422, { error: error?.message ?? "No se pudo guardar el certificado." });
    }

    return responderJson(200, {
      ok: true,
      estado: "staging",
      no_certificado: noCertificado,
      valid_from: validFrom,
      valid_to: validTo,
      staging_id: data["id"],
      mensaje: "Certificado en staging; un administrador debe aprobarlo antes de usarlo.",
    });
  }

  if (ruta === "/api/sat/validar-sellos") {
    const auth = await autenticarUsuario(request, { requiereServiceRole: true });
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });
    if (!auth.adminClient) {
      return responderJson(503, { error: "Backend de validación no configurado." });
    }

    const X509Certificate = await cargarCryptoX509();
    if (!X509Certificate) {
      return responderJson(501, {
        error: "La validación criptográfica X.509 no está disponible en este entorno de servidor.",
      });
    }

    const lectura = await leerJsonConLimite(request, LIMITE_VALIDAR_JSON_BYTES);
    if (!lectura.ok) return responderJson(lectura.status, { error: lectura.error });

    const organizationId = lectura.data["organizationId"];
    const legalEntityId = lectura.data["legalEntityId"];
    const limiteRaw = Number(lectura.data["limite"] ?? 300);
    const limite = Number.isFinite(limiteRaw) ? Math.min(Math.max(Math.round(limiteRaw), 1), 1000) : 300;

    if (!esUuid(organizationId) || !esUuid(legalEntityId)) {
      return responderJson(400, { error: "organizationId y legalEntityId válidos requeridos." });
    }

    const membresia = await verificarMembresia(auth.userClient, organizationId, auth.user.id);
    if (!membresia.ok) return responderJson(membresia.status, { error: membresia.error });

    const { data: certs, error: errCert } = await auth.adminClient
      .from("sat_certificates")
      .select("no_certificado, pem")
      .eq("status", "approved");
    if (errCert) {
      return responderJson(500, { error: "No se pudieron consultar los certificados SAT." });
    }
    const certPorNo = new Map<string, string>(
      (certs ?? []).map((c) => [String(c["no_certificado"] ?? ""), String(c["pem"] ?? "")]),
    );

    const { data: documentos, error: errDocs } = await auth.adminClient
      .from("cfdi_documents")
      .select(
        "id, uuid, sat_status, issuer_rfc, receiver_rfc, sello_cfd, sello_sat, no_certificado_sat, tfd_version, rfc_prov_certif, stamp_date",
      )
      .eq("organization_id", organizationId)
      .eq("legal_entity_id", legalEntityId)
      .eq("sello_sat_status", "no_revisado")
      .order("issue_date", { ascending: false })
      .limit(limite);
    if (errDocs) {
      return responderJson(500, { error: "No se pudieron consultar los CFDI pendientes." });
    }

    const rfcs = [
      ...new Set(
        (documentos ?? [])
          .flatMap((d) => [d["issuer_rfc"], d["receiver_rfc"]])
          .filter(Boolean)
          .map(String),
      ),
    ];
    const { data: listas } = rfcs.length
      ? await auth.adminClient.from("sat_listas_69b").select("rfc, lista_type").in("rfc", rfcs)
      : { data: [] };
    const riesgoPorRfc = new Map<string, string[]>();
    for (const fila of listas ?? []) {
      const rfc = String(fila["rfc"] ?? "");
      riesgoPorRfc.set(rfc, [...(riesgoPorRfc.get(rfc) ?? []), String(fila["lista_type"] ?? "")]);
    }

    const { verificarSelloSat } = await import("../services/sat/selloSat");
    const resumen = {
      revisados: 0,
      validos: 0,
      invalidos: 0,
      no_verificables: 0,
      actualizados: 0,
      errores: 0,
    };

    for (const doc of documentos ?? []) {
      const tfd: TfdParaValidar = {
        version: doc["tfd_version"] === null || doc["tfd_version"] === undefined
          ? "1.1"
          : String(doc["tfd_version"]),
        uuid: String(doc["uuid"] ?? ""),
        fechaTimbrado: String(doc["stamp_date"] ?? ""),
        rfcProvCertif:
          doc["rfc_prov_certif"] === null || doc["rfc_prov_certif"] === undefined
            ? null
            : String(doc["rfc_prov_certif"]),
        selloCfd:
          doc["sello_cfd"] === null || doc["sello_cfd"] === undefined
            ? null
            : String(doc["sello_cfd"]),
        selloSat:
          doc["sello_sat"] === null || doc["sello_sat"] === undefined
            ? null
            : String(doc["sello_sat"]),
        noCertificadoSat: String(doc["no_certificado_sat"] ?? ""),
      };

      const pemSat = certPorNo.get(tfd.noCertificadoSat);
      const sello = verificarSelloSat(
        tfd,
        pemSat ? { noCertificado: tfd.noCertificadoSat, pem: pemSat } : null,
      );
      const rfcEmisorOk = REGEX_RFC.test(String(doc["issuer_rfc"] ?? ""));
      const rfcReceptorOk = REGEX_RFC.test(String(doc["receiver_rfc"] ?? ""));
      const timbreOk = Boolean(
        tfd.uuid && tfd.fechaTimbrado && tfd.selloCfd && tfd.selloSat && tfd.noCertificadoSat,
      );
      const cancelado = String(doc["sat_status"] ?? "") !== "vigente";
      const lista = riesgoPorRfc.get(String(doc["issuer_rfc"] ?? "")) ?? [];
      const ahoraIso = new Date().toISOString();

      const validacion = {
        sello: {
          status: sello.status,
          reason: sello.reason,
          cadena_hash: sello.cadenaHash ?? null,
          sello_cfd_estructura: sello.selloCfdEstructura,
        },
        timbre: { ok: timbreOk },
        rfc: { emisor_ok: rfcEmisorOk, receptor_ok: rfcReceptorOk },
        cancelado: { cancelado, fuente: "estatus_al_descargar" },
        lista_69b: { rfc: doc["issuer_rfc"], listas: lista },
        checked_at: ahoraIso,
        alcance: "offline; no sustituye estado vigente en línea",
      };

      const { error } = await auth.adminClient
        .from("cfdi_documents")
        .update({
          sello_sat_status: sello.status,
          sello_sat_reason: sello.reason,
          sello_validation_hash: sello.cadenaHash ?? null,
          sello_validated_at: ahoraIso,
          sat_validation: validacion,
          sat_validated_at: ahoraIso,
        })
        .eq("id", doc["id"])
        .eq("organization_id", organizationId)
        .eq("legal_entity_id", legalEntityId);

      if (error) {
        resumen.errores += 1;
        continue;
      }
      resumen.revisados += 1;
      resumen.actualizados += 1;
      if (sello.status === "valido") resumen.validos += 1;
      else if (sello.status === "invalido") resumen.invalidos += 1;
      else resumen.no_verificables += 1;
    }

    return responderJson(200, {
      ok: true,
      ...resumen,
      limite,
      certificados_aprobados: certPorNo.size,
      mensaje:
        certPorNo.size === 0
          ? "No hay certificados SAT aprobados: todos los sellos quedan no_verificable."
          : `Validación offline terminada: ${resumen.revisados} CFDI revisados.`,
    });
  }

  return responderJson(404, { error: "Ruta de validación SAT no encontrada." });
}
