/**
 * KONTIA — Guard de estado de suscripción en servidor
 * ---------------------------------------------------------------------------
 * Verifica en `sat_download_entitlements` si la organización tiene acceso
 * operativo vigente. En apego a la Cláusula 12 del Contrato marco:
 *   - Si la suscripción está suspendida o cancelada (`enabled = false` o
 *     `subscription_status in ('suspended','cancelled')`), bloquea endpoints
 *     operativos y de IA con HTTP 402.
 *   - Si `permitirExportacion = true`, permite consultar y descargar paquetes
 *     y acuses existentes incluso en suspensión para garantizar la vía de exportación.
 */
import {
  esSuscripcionSuspendida,
  normalizarEstadoSuscripcion,
  type SubscriptionStatus,
} from "../lib/subscriptionPolicy";
import type { ClienteSupabase } from "./httpHelpers";

export type ResultadoGuardiaSuscripcion =
  | {
      ok: true;
      status: SubscriptionStatus;
      planCode: string;
    }
  | {
      ok: false;
      status: 402;
      code: "subscription_suspended" | "subscription_cancelled";
      error: string;
    };

export async function verificarSuscripcionOperativa(params: {
  client: ClienteSupabase;
  adminClient?: ClienteSupabase | null | undefined;
  organizationId: string;
  permitirExportacion?: boolean | undefined;
}): Promise<ResultadoGuardiaSuscripcion> {
  if (params.permitirExportacion) {
    return { ok: true, status: "active", planCode: "unknown" };
  }

  const reader = params.adminClient ?? params.client;
  if (!reader || typeof reader.from !== "function") {
    return { ok: true, status: "active", planCode: "unknown" };
  }

  let row: Record<string, unknown> | null = null;
  try {
    const first = await reader
      .from("sat_download_entitlements")
      .select("plan_code, enabled, subscription_status")
      .eq("organization_id", params.organizationId)
      .maybeSingle();

    if (!first.error) {
      row = (first.data as Record<string, unknown> | null) ?? null;
    } else {
      // Compatibilidad antes de aplicar `hardening_planes_cobranza.sql` (sin columna `subscription_status`)
      const fallback = await reader
        .from("sat_download_entitlements")
        .select("plan_code, enabled")
        .eq("organization_id", params.organizationId)
        .maybeSingle();
      if (fallback.error) {
        return { ok: true, status: "active", planCode: "unknown" };
      }
      row = (fallback.data as Record<string, unknown> | null) ?? null;
    }
  } catch {
    return { ok: true, status: "active", planCode: "unknown" };
  }

  if (!row) {
    return { ok: true, status: "active", planCode: "unknown" };
  }

  const planCode = String(row["plan_code"] ?? "starter");
  const enabled = typeof row["enabled"] === "boolean" ? row["enabled"] : true;
  const rawStatus =
    typeof row["subscription_status"] === "string" ? row["subscription_status"] : null;
  const status = normalizarEstadoSuscripcion(rawStatus, enabled);

  if (esSuscripcionSuspendida(status)) {
    const isCancelled = status === "cancelled";
    return {
      ok: false,
      status: 402,
      code: isCancelled ? "subscription_cancelled" : "subscription_suspended",
      error: isCancelled
        ? "La suscripción de esta organización fue cancelada. La exportación de datos históricos sigue disponible conforme a la Cláusula 12."
        : "El acceso operativo está suspendido por falta de pago regularizable. La exportación de paquetes y datos sigue habilitada conforme a la Cláusula 12.",
    };
  }

  return { ok: true, status, planCode };
}
