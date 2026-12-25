/**
 * KONTIA — Handler Fetch API para /api/contabilidad/*
 * ---------------------------------------------------------------------------
 * Sustituye el router Express `accountingApi.ts` / `accountingPlugin.ts` (que
 * sólo existía en desarrollo) por un handler estándar `Request -> Response`
 * compatible con `src/server.ts`.
 *
 * Rutas atendidas:
 *   GET  /api/contabilidad/exportaciones/:id  — recupera paquete y ZIPs con SHA-256
 *   POST /api/contabilidad/acuse              — valida y conserva acuse PDF/XML (máx. 5 MB)
 *   GET  /api/contabilidad/acuses/:id         — genera URL firmada temporal (60 s)
 *   POST /api/contabilidad/generar            — devuelve 501 explícito porque la
 *        validación XSD oficial (Python + lxml + docs/anexo24/*.xsd) no está
 *        instalada en este entorno de servidor.
 */
import { strToU8, zipSync } from "fflate";
import type { ArchivoContable } from "../services/contabilidad/paqueteAnexo24";
import {
  autenticarUsuario,
  base64ABytes,
  bytesABase64,
  esUuid,
  leerJsonConLimite,
  responderJson,
  sha256Hex,
  verificarMembresia,
} from "./httpHelpers";
import { verificarSuscripcionOperativa } from "./subscriptionGuard";

const LIMITE_ACUSE_BYTES = 5 * 1024 * 1024;
const LIMITE_JSON_ACUSE_BYTES = 8 * 1024 * 1024;
const ROLES_ESCRITURA = ["owner", "admin", "accountant"] as const;
const ESTADOS_ACUSE = new Set(["presented", "accepted", "rejected"]);

async function construirDescargas(files: ArchivoContable[]) {
  const resultado: Array<{ nombre: string; sha256: string; base64: string; xml: string }> = [];
  for (const archivo of files) {
    const bytes = zipSync(
      { [archivo.nombre]: [strToU8(archivo.xml), { mtime: new Date("1980-01-01T00:00:00Z") }] },
      { level: 6 },
    );
    resultado.push({
      nombre: archivo.nombre.replace(/\.xml$/i, ".zip"),
      sha256: await sha256Hex(bytes),
      base64: bytesABase64(bytes),
      xml: archivo.xml,
    });
  }
  return resultado;
}

function esPdf(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 5 &&
    bytes[0] === 0x25 && // %
    bytes[1] === 0x50 && // P
    bytes[2] === 0x44 && // D
    bytes[3] === 0x46 && // F
    bytes[4] === 0x2d // -
  );
}

export async function manejarPeticionContabilidad(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const subruta = url.pathname.replace(/^\/api\/contabilidad/, "").replace(/\/+$/, "");

  // POST /api/contabilidad/generar — honesto 501 (no finge validación XSD)
  if (subruta === "/generar") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const auth = await autenticarUsuario(request);
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });
    const mensaje =
      "La validación XSD oficial en servidor (Python + lxml + esquemas docs/anexo24) " +
      "no está habilitada en este entorno. Usa «Paquete mensual» para generar y descargar " +
      "los XML de Anexo 24 en el navegador (sin validación XSD remota).";
    return responderJson(501, {
      code: "xsd_validator_unavailable",
      error: mensaje,
      errores: [mensaje],
    });
  }

  // GET /api/contabilidad/exportaciones/:id
  const matchExport = /^\/exportaciones\/([^/]+)$/.exec(subruta);
  if (matchExport) {
    if (request.method !== "GET") {
      return responderJson(405, { error: "Método no permitido. Usa GET." });
    }
    const exportId = matchExport[1] ?? "";
    if (!esUuid(exportId)) {
      return responderJson(400, { error: "Identificador de paquete inválido." });
    }
    const auth = await autenticarUsuario(request);
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });

    const { data, error } = await auth.userClient
      .from("accounting_exports")
      .select("id, organization_id, manifest, files, snapshot_id")
      .eq("id", exportId)
      .single();

    if (error || !data) {
      return responderJson(404, { error: "Paquete no disponible." });
    }

    const organizationId = String(data["organization_id"] ?? "");
    const membresia = await verificarMembresia(auth.userClient, organizationId, auth.user.id);
    if (!membresia.ok) {
      return responderJson(membresia.status, { error: membresia.error });
    }

    const archivosRaw = Array.isArray(data["files"]) ? (data["files"] as ArchivoContable[]) : [];
    const archivos = await construirDescargas(archivosRaw);
    return responderJson(200, {
      id: data["id"],
      snapshotId: data["snapshot_id"],
      manifest: data["manifest"],
      archivos,
    });
  }

  // GET /api/contabilidad/acuses/:id
  const matchAcuse = /^\/acuses\/([^/]+)$/.exec(subruta);
  if (matchAcuse) {
    if (request.method !== "GET") {
      return responderJson(405, { error: "Método no permitido. Usa GET." });
    }
    const acuseId = matchAcuse[1] ?? "";
    if (!esUuid(acuseId)) {
      return responderJson(400, { error: "Identificador de acuse inválido." });
    }
    const auth = await autenticarUsuario(request, { requiereServiceRole: true });
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });

    const { data, error } = await auth.userClient
      .from("accounting_receipts")
      .select("organization_id, file_path")
      .eq("id", acuseId)
      .single();

    if (error || !data || !auth.adminClient) {
      return responderJson(404, { error: "Acuse no disponible." });
    }

    const organizationId = String(data["organization_id"] ?? "");
    const membresia = await verificarMembresia(auth.userClient, organizationId, auth.user.id);
    if (!membresia.ok) {
      return responderJson(membresia.status, { error: membresia.error });
    }

    const filePath = String(data["file_path"] ?? "");
    if (!filePath || filePath.includes("..") || !filePath.startsWith(`${organizationId}/`)) {
      return responderJson(403, { error: "Ruta de acuse inválida." });
    }

    const signed = await auth.adminClient.storage
      .from("accounting-evidence")
      .createSignedUrl(filePath, 60);
    if (signed.error || !signed.data) {
      return responderJson(502, { error: "No se pudo abrir el acuse." });
    }
    return responderJson(200, { url: signed.data.signedUrl });
  }

  // POST /api/contabilidad/acuse
  if (subruta === "/acuse") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    const auth = await autenticarUsuario(request, { requiereServiceRole: true });
    if (!auth.ok) return responderJson(auth.status, { error: auth.error });
    if (!auth.adminClient) {
      return responderJson(503, { error: "Backend de almacenamiento no configurado." });
    }

    const lectura = await leerJsonConLimite(request, LIMITE_JSON_ACUSE_BYTES);
    if (!lectura.ok) return responderJson(lectura.status, { error: lectura.error });

    const exportId = lectura.data["exportId"];
    const base64 = lectura.data["base64"];
    const status = lectura.data["status"];
    const note = lectura.data["note"];

    if (!esUuid(exportId)) {
      return responderJson(400, { error: "Identificador de paquete inválido." });
    }
    if (
      typeof status !== "string" ||
      !ESTADOS_ACUSE.has(status) ||
      typeof note !== "string" ||
      note.trim().length < 5 ||
      note.trim().length > 1000 ||
      typeof base64 !== "string"
    ) {
      return responderJson(400, { error: "Estado, nota (mínimo 5 caracteres) y archivo requeridos." });
    }

    const { data: exp, error: errExp } = await auth.userClient
      .from("accounting_exports")
      .select("id, organization_id, legal_entity_id")
      .eq("id", exportId)
      .single();
    if (errExp || !exp) {
      return responderJson(404, { error: "Paquete no disponible." });
    }

    const organizationId = String(exp["organization_id"] ?? "");
    const legalEntityId = String(exp["legal_entity_id"] ?? "");
    const membresia = await verificarMembresia(
      auth.userClient,
      organizationId,
      auth.user.id,
      ROLES_ESCRITURA,
    );
    if (!membresia.ok) {
      return responderJson(membresia.status, { error: membresia.error });
    }

    const suscripcion = await verificarSuscripcionOperativa({
      client: auth.userClient,
      adminClient: auth.adminClient,
      organizationId,
    });
    if (!suscripcion.ok) {
      return responderJson(suscripcion.status, {
        code: suscripcion.code,
        error: suscripcion.error,
      });
    }

    const bytes = base64ABytes(base64);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > LIMITE_ACUSE_BYTES) {
      return responderJson(400, { error: "El acuse debe medir entre 1 byte y 5 MB." });
    }

    const pdf = esPdf(bytes);
    if (!pdf) {
      const texto = new TextDecoder("utf-8", { fatal: false }).decode(bytes).trimStart();
      if (!texto.startsWith("<?xml") || /<!DOCTYPE|<!ENTITY/i.test(texto)) {
        return responderJson(400, { error: "Adjunte un acuse PDF o XML válido (sin DTD)." });
      }
    }

    const hash = await sha256Hex(bytes);
    const path = `${organizationId}/${legalEntityId}/${exportId}/${hash}.${pdf ? "pdf" : "xml"}`;
    const up = await auth.adminClient.storage
      .from("accounting-evidence")
      .upload(path, bytes, {
        contentType: pdf ? "application/pdf" : "application/xml",
        upsert: false,
      });

    if (up.error) {
      const errObj = up.error as { statusCode?: string | number; error?: string };
      if (String(errObj.statusCode ?? "") !== "409" && errObj.error !== "Duplicate") {
        return responderJson(502, { error: "No se pudo conservar el acuse." });
      }
    }

    const saved = await auth.adminClient.from("accounting_receipts").upsert(
      {
        export_id: exportId,
        organization_id: organizationId,
        legal_entity_id: legalEntityId,
        reported_status: status,
        file_path: path,
        file_hash: hash,
        note: note.trim(),
        created_by: auth.user.id,
      },
      { onConflict: "export_id,file_hash,reported_status", ignoreDuplicates: true },
    );

    if (saved.error) {
      return responderJson(500, { error: "No se pudo registrar el acuse." });
    }

    return responderJson(200, {
      ok: true,
      status,
      file_hash: hash,
      verification: "manual",
    });
  }

  return responderJson(404, { error: "Ruta contable no encontrada." });
}
