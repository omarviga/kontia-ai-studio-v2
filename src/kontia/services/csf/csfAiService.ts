/**
 * KONTIA — Cliente HTTP para análisis inteligente de CSF (`POST /api/csf/analyze`).
 * No importa SDKs de IA ni claves en el navegador; envía la sesión Supabase activa
 * como Bearer token al backend.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import type { CsfExtraida } from "@/kontia/services/csf/csfParser";
import type { DestinoCsf } from "@/kontia/services/csf/csfSyncService";

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
]);

function inferirMimeType(file: File): string {
  const mime = (file.type || "").trim().toLowerCase();
  if (ALLOWED_TYPES.has(mime)) return mime;
  if (/\.pdf$/i.test(file.name)) return "application/pdf";
  if (/\.png$/i.test(file.name)) return "image/png";
  if (/\.jpe?g$/i.test(file.name)) return "image/jpeg";
  if (/\.webp$/i.test(file.name)) return "image/webp";
  return mime;
}

function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function obtenerAccessToken(): Promise<string | null> {
  try {
    const { data } = await getSupabase().auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function invocarAnalisisCsf(payload: Record<string, unknown>): Promise<CsfExtraida> {
  const token = await obtenerAccessToken();
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (token) {
    headers["authorization"] = `Bearer ${token}`;
  }

  const response = await fetch("/api/csf/analyze", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  let data: { csf?: CsfExtraida; error?: string } = {};
  try {
    data = (await response.json()) as { csf?: CsfExtraida; error?: string };
  } catch {
    // Respuesta no JSON
  }

  if (!response.ok || !data.csf) {
    throw new Error(
      data.error || `No se pudo analizar la constancia con IA (HTTP ${response.status}).`,
    );
  }

  return data.csf;
}

export async function analizarCsfConIaArchivo(
  file: File,
  opts?: {
    targetRoleHint?: DestinoCsf | "auto";
    organizationId?: string | null;
    onProgreso?: (mensaje: string) => void;
  },
): Promise<CsfExtraida> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("El archivo excede el tamaño máximo permitido de 15 MB.");
  }
  const mimeType = inferirMimeType(file);
  if (!ALLOWED_TYPES.has(mimeType)) {
    throw new Error(
      `Formato no compatible para IA (${file.name}). Usa PDF, PNG, JPG o WEBP.`,
    );
  }

  opts?.onProgreso?.(`Preparando ${file.name} para análisis con IA…`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fileBase64 = bytesToBase64(bytes);

  opts?.onProgreso?.(`Analizando ${file.name} con IA (Gemini)…`);
  return invocarAnalisisCsf({
    fileBase64,
    mimeType,
    fileName: file.name,
    targetRoleHint: opts?.targetRoleHint ?? "auto",
    organizationId: opts?.organizationId ?? undefined,
  });
}

export async function analizarCsfConIaTexto(opts: {
  rawText?: string;
  xmlText?: string;
  fileName?: string;
  targetRoleHint?: DestinoCsf | "auto";
  organizationId?: string | null;
  onProgreso?: (mensaje: string) => void;
}): Promise<CsfExtraida> {
  const rawText = (opts.rawText ?? "").trim();
  const xmlText = (opts.xmlText ?? "").trim();
  if (!rawText && !xmlText) {
    throw new Error("Pega el texto de la CSF, XML u OCR antes de analizar.");
  }

  opts.onProgreso?.("Analizando texto fiscal con IA (Gemini)…");
  return invocarAnalisisCsf({
    rawText: rawText || undefined,
    xmlText: xmlText || undefined,
    fileName: opts.fileName ?? "texto-csf.txt",
    targetRoleHint: opts.targetRoleHint ?? "auto",
    organizationId: opts.organizationId ?? undefined,
  });
}
