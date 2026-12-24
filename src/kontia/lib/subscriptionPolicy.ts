/**
 * KONTIA — Política de capacidades de plan y reglas contractuales (Cláusula 12)
 * ---------------------------------------------------------------------------
 * Centraliza los límites por plan (RFC, usuarios internos, cuentas bancarias)
 * y las reglas de mora/suspensión pactadas en el Contrato marco y Anexo A:
 *   - Contador (`starter`): 3 RFC · 2 usuarios · 1 cuenta bancaria/RFC
 *   - Despacho (`despacho`): 15 RFC (+ adicionales) · 6 usuarios · 5 cuentas/RFC
 *   - Despacho Pro (`enterprise`): 30 RFC (+ adicionales) · 15 usuarios · a medida
 *   - PyME legado (`pyme`): 5 RFC · 3 usuarios · 3 cuentas/RFC (compatibilidad)
 *   - Cláusula 12 (Impago): tras 2 mensualidades consecutivas vencidas se puede
 *     suspender el acceso operativo manteniendo habilitada la exportación de datos.
 */
import { PLANS, type Plan } from "@/kontia/lib/plans";

export type PlanCode = "starter" | "pyme" | "despacho" | "enterprise";
export type SubscriptionStatus =
  | "active"
  | "trial"
  | "past_due"
  | "suspended"
  | "cancelled";

export interface LimitesPlan {
  code: PlanCode;
  name: string;
  rfcs: number;
  users: number;
  banksPerRfc: number | null;
}

export interface EvaluacionCapacidadPlan {
  planCode: PlanCode;
  planName: string;
  status: SubscriptionStatus;
  suspendida: boolean;
  enMora: boolean;
  soloExportacion: boolean;
  rfcs: { usados: number; limite: number; disponible: number; excedido: boolean };
  usuarios: { usados: number; limite: number; disponible: number; excedido: boolean };
  bancosPorRfc: {
    usados: number;
    limite: number | null;
    disponible: number | null;
    excedido: boolean;
  };
  puedeCrearRfc: boolean;
  puedeInvitarUsuario: boolean;
  puedeAgregarBanco: boolean;
  motivoBloqueoRfc: string | null;
  motivoBloqueoUsuario: string | null;
}

export interface CargoMoraInput {
  status: string;
  dueDate: string;
  period: string;
  totalCents: number;
  paidCents: number;
}

export interface EvaluacionImpagoContrato {
  cargosVencidos: number;
  mesesConsecutivosVencidos: number;
  saldoVencidoCents: number;
  calificaSuspensionContrato: boolean;
}

const LEGACY_PYME_PLAN: LimitesPlan = {
  code: "pyme",
  name: "PyME",
  rfcs: 5,
  users: 3,
  banksPerRfc: 3,
};

function encontrarPlanCatalogo(rawCode?: string | null): Plan | undefined {
  const code = (rawCode ?? "").trim().toLowerCase();
  if (!code) return undefined;
  return PLANS.find((p) => p.code === code);
}

export function resolverLimitesPlan(
  planCode?: string | null,
  extraRfcs = 0,
): LimitesPlan {
  const normalized = (planCode ?? "").trim().toLowerCase();
  if (normalized === "pyme") {
    return {
      ...LEGACY_PYME_PLAN,
      rfcs: LEGACY_PYME_PLAN.rfcs + Math.max(0, extraRfcs),
    };
  }
  const found = encontrarPlanCatalogo(normalized) ?? PLANS[0]!;
  return {
    code: found.code,
    name: found.name,
    rfcs: found.rfcs + Math.max(0, extraRfcs),
    users: found.users,
    banksPerRfc: found.banksPerRfc,
  };
}

export function normalizarEstadoSuscripcion(
  rawStatus?: string | null,
  enabled?: boolean | null,
): SubscriptionStatus {
  const status = (rawStatus ?? "").trim().toLowerCase();
  if (enabled === false) {
    return status === "cancelled" ? "cancelled" : "suspended";
  }
  if (
    status === "active" ||
    status === "trial" ||
    status === "past_due" ||
    status === "suspended" ||
    status === "cancelled"
  ) {
    return status;
  }
  return "active";
}

export function esSuscripcionSuspendida(status: SubscriptionStatus): boolean {
  return status === "suspended" || status === "cancelled";
}

export function evaluarCapacidadPlan(params: {
  planCode?: string | null | undefined;
  extraRfcs?: number | undefined;
  rfcLimitOverride?: number | null | undefined;
  userLimitOverride?: number | null | undefined;
  bankLimitOverride?: number | null | undefined;
  subscriptionStatus?: string | null | undefined;
  enabled?: boolean | null | undefined;
  rfcsUsados: number;
  usuariosUsados?: number | undefined;
  bancosEnEntidadUsados?: number | undefined;
}): EvaluacionCapacidadPlan {
  const base = resolverLimitesPlan(params.planCode, params.extraRfcs ?? 0);
  const status = normalizarEstadoSuscripcion(params.subscriptionStatus, params.enabled);
  const suspendida = esSuscripcionSuspendida(status);
  const enMora = status === "past_due";

  const limiteRfcs = Math.max(
    1,
    typeof params.rfcLimitOverride === "number" && params.rfcLimitOverride > 0
      ? params.rfcLimitOverride
      : base.rfcs,
  );
  const limiteUsuarios = Math.max(
    1,
    typeof params.userLimitOverride === "number" && params.userLimitOverride > 0
      ? params.userLimitOverride
      : base.users,
  );
  const limiteBancos =
    params.bankLimitOverride !== undefined ? params.bankLimitOverride : base.banksPerRfc;

  const rfcsUsados = Math.max(0, params.rfcsUsados);
  const usuariosUsados = Math.max(0, params.usuariosUsados ?? 0);
  const bancosUsados = Math.max(0, params.bancosEnEntidadUsados ?? 0);

  const rfcsExcedido = rfcsUsados >= limiteRfcs;
  const usuariosExcedido = usuariosUsados >= limiteUsuarios;
  const bancosExcedido = limiteBancos !== null && bancosUsados >= limiteBancos;

  let motivoBloqueoRfc: string | null = null;
  if (suspendida) {
    motivoBloqueoRfc =
      "Suscripción suspendida: puedes exportar datos y acuses, pero no dar de alta nuevos RFC hasta regularizar el pago.";
  } else if (rfcsExcedido) {
    motivoBloqueoRfc = `Alcanzaste el límite de ${limiteRfcs} RFC del plan ${base.name}. Mejora tu plan o contrata RFC adicionales para registrar más empresas.`;
  }

  let motivoBloqueoUsuario: string | null = null;
  if (suspendida) {
    motivoBloqueoUsuario =
      "Suscripción suspendida: la invitación de nuevos usuarios está deshabilitada hasta confirmar el pago.";
  } else if (usuariosExcedido) {
    motivoBloqueoUsuario = `Alcanzaste el cupo de ${limiteUsuarios} usuario(s) interno(s) del plan ${base.name}. Cambia de plan para agregar más miembros.`;
  }

  return {
    planCode: base.code,
    planName: base.name,
    status,
    suspendida,
    enMora,
    soloExportacion: suspendida,
    rfcs: {
      usados: rfcsUsados,
      limite: limiteRfcs,
      disponible: Math.max(0, limiteRfcs - rfcsUsados),
      excedido: rfcsExcedido,
    },
    usuarios: {
      usados: usuariosUsados,
      limite: limiteUsuarios,
      disponible: Math.max(0, limiteUsuarios - usuariosUsados),
      excedido: usuariosExcedido,
    },
    bancosPorRfc: {
      usados: bancosUsados,
      limite: limiteBancos,
      disponible: limiteBancos === null ? null : Math.max(0, limiteBancos - bancosUsados),
      excedido: bancosExcedido,
    },
    puedeCrearRfc: !suspendida && !rfcsExcedido,
    puedeInvitarUsuario: !suspendida && !usuariosExcedido,
    puedeAgregarBanco: !suspendida && !bancosExcedido,
    motivoBloqueoRfc,
    motivoBloqueoUsuario,
  };
}

function indiceMes(periodIso: string): number | null {
  const m = /^(\d{4})-(\d{2})/.exec(periodIso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || month < 1 || month > 12) return null;
  return year * 12 + (month - 1);
}

/**
 * Cláusula 12 (Impago): identifica si un cliente acumula al menos 2 mensualidades
 * consecutivas vencidas para habilitar la suspensión operativa tras requerimiento.
 */
export function evaluarReglaSuspensionImpago(
  cargosCliente: readonly CargoMoraInput[],
  hoy = new Date().toISOString().slice(0, 10),
): EvaluacionImpagoContrato {
  const vencidos = cargosCliente.filter(
    (c) =>
      c.status !== "paid" &&
      c.status !== "cancelled" &&
      Math.max(0, c.totalCents - c.paidCents) > 0 &&
      c.dueDate.slice(0, 10) < hoy.slice(0, 10),
  );

  if (vencidos.length === 0) {
    return {
      cargosVencidos: 0,
      mesesConsecutivosVencidos: 0,
      saldoVencidoCents: 0,
      calificaSuspensionContrato: false,
    };
  }

  const saldoVencidoCents = vencidos.reduce(
    (acc, c) => acc + Math.max(0, c.totalCents - c.paidCents),
    0,
  );

  const meses = Array.from(
    new Set(
      vencidos
        .map((c) => indiceMes(c.period))
        .filter((idx): idx is number => idx !== null),
    ),
  ).sort((a, b) => a - b);

  let maxRacha = meses.length > 0 ? 1 : 0;
  let rachaActual = maxRacha;
  for (let i = 1; i < meses.length; i += 1) {
    if (meses[i]! === meses[i - 1]! + 1) {
      rachaActual += 1;
      if (rachaActual > maxRacha) maxRacha = rachaActual;
    } else {
      rachaActual = 1;
    }
  }

  return {
    cargosVencidos: vencidos.length,
    mesesConsecutivosVencidos: maxRacha,
    saldoVencidoCents,
    calificaSuspensionContrato: maxRacha >= 2,
  };
}
