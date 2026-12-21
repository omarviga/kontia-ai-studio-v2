/**
 * KONTIA — Cliente API de reglas de deducibilidad por empresa cliente
 * ---------------------------------------------------------------------------
 * Carga, guarda y cachea en memoria de sesión la configuración de políticas
 * y reglas personalizadas por `(organizationId, legalEntityId)` para que el
 * panel de configuración, Facturas y Bandeja Inteligente evalúen en sincronía.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import {
  crearConfigDeducibilidadDefault,
  type ConfigReglasDeducibilidadCliente,
  type PoliticaDeducibilidadCliente,
  type ReglaPersonalizadaDeducibilidad,
} from "./reglasDeducibilidadCliente";

const cacheCliente = new Map<
  string,
  { config: ConfigReglasDeducibilidadCliente; fetchedAt: number }
>();
const inflightCliente = new Map<string, Promise<ConfigReglasDeducibilidadCliente>>();
const CACHE_TTL_MS = 60_000;

function claveCache(organizationId: string, legalEntityId: string): string {
  return `${organizationId.trim()}::${legalEntityId.trim()}`;
}

async function obtenerTokenAcceso(): Promise<string | null> {
  try {
    const { data } = await getSupabase().auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function fetchJson<T>(url: string, init: RequestInit): Promise<T> {
  const token = await obtenerTokenAcceso();
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = { error: text };
    }
  }
  if (!res.ok) {
    const msg =
      typeof parsed["error"] === "string"
        ? parsed["error"]
        : `Error ${res.status} en reglas de deducibilidad`;
    throw new Error(msg);
  }
  return parsed as T;
}

export function invalidarCacheConfigDeducibilidadCliente(
  organizationId?: string,
  legalEntityId?: string,
): void {
  if (organizationId && legalEntityId) {
    const key = claveCache(organizationId, legalEntityId);
    cacheCliente.delete(key);
    inflightCliente.delete(key);
    return;
  }
  cacheCliente.clear();
  inflightCliente.clear();
}

export async function cargarConfigDeducibilidadCliente(
  organizationId: string,
  legalEntityId: string,
): Promise<ConfigReglasDeducibilidadCliente> {
  const qs = new URLSearchParams({
    organizationId: organizationId.trim(),
    legalEntityId: legalEntityId.trim(),
  });
  const data = await fetchJson<{ ok: boolean; config: ConfigReglasDeducibilidadCliente }>(
    `/api/sat/deducibilidad-reglas/config?${qs.toString()}`,
    { method: "GET" },
  );
  cacheCliente.set(claveCache(organizationId, legalEntityId), {
    config: data.config,
    fetchedAt: Date.now(),
  });
  return data.config;
}

export async function obtenerConfigDeducibilidadClienteCached(
  organizationId: string,
  legalEntityId: string,
): Promise<ConfigReglasDeducibilidadCliente | null> {
  if (!organizationId.trim() || !legalEntityId.trim()) return null;
  const key = claveCache(organizationId, legalEntityId);
  const hit = cacheCliente.get(key);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) {
    return hit.config;
  }
  const existing = inflightCliente.get(key);
  if (existing) return existing;

  const promesa = cargarConfigDeducibilidadCliente(organizationId, legalEntityId)
    .catch(() => {
      const def = crearConfigDeducibilidadDefault(organizationId, legalEntityId);
      cacheCliente.set(key, { config: def, fetchedAt: Date.now() });
      return def;
    })
    .finally(() => {
      inflightCliente.delete(key);
    });

  inflightCliente.set(key, promesa);
  return promesa;
}

export async function guardarConfigDeducibilidadCliente(params: {
  organizationId: string;
  legalEntityId: string;
  politica: PoliticaDeducibilidadCliente;
  reglas: ReglaPersonalizadaDeducibilidad[];
}): Promise<ConfigReglasDeducibilidadCliente> {
  const data = await fetchJson<{ ok: boolean; config: ConfigReglasDeducibilidadCliente }>(
    "/api/sat/deducibilidad-reglas/config",
    {
      method: "POST",
      body: JSON.stringify({
        organizationId: params.organizationId.trim(),
        legalEntityId: params.legalEntityId.trim(),
        politica: params.politica,
        reglas: params.reglas,
      }),
    },
  );
  cacheCliente.set(claveCache(params.organizationId, params.legalEntityId), {
    config: data.config,
    fetchedAt: Date.now(),
  });
  return data.config;
}
