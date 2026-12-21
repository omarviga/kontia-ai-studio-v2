/**
 * KONTIA — Lógica pura del CRM comercial de propietarios (pruebas y conversión).
 * ---------------------------------------------------------------------------
 * Reglas aprobadas para las pruebas de prospecto:
 *  - Duración por defecto: 14 días (`DEFAULT_TRIAL_DAYS`).
 *  - Extensión: +7 días desde el vencimiento actual (o desde ahora si ya venció).
 *  - Días restantes: se redondea SIEMPRE hacia arriba; nunca negativos.
 *  - "Por vencer": el prospecto sigue activo y le quedan <= 3 días.
 *  - "Vencida": el instante de vencimiento ya pasó.
 *  - "Convertido": el prospecto pasó a plan de cliente.
 */

export const DEFAULT_TRIAL_DAYS = 14;
export const TRIAL_EXTEND_DAYS = 7;
export const EXPIRING_THRESHOLD_DAYS = 3;

export type TrialState = 'active' | 'expiring' | 'expired' | 'converted';

export interface TrialRecord {
  status?: string | null;
  trial_ends_at?: string | null;
  plan_name?: string | null;
  converted_at?: string | null;
}

export function addDays(iso: string, days: number): string {
  const base = new Date(iso).getTime();
  return new Date(base + days * 86_400_000).toISOString();
}

/** Días restantes de la prueba, redondeados hacia arriba y con mínimo 0. */
export function trialDaysLeft(trialEndsAt: string, now: string): number {
  const remainingMs = new Date(trialEndsAt).getTime() - new Date(now).getTime();
  if (remainingMs <= 0) return 0;
  return Math.ceil(remainingMs / 86_400_000);
}

/** Estado trial/expiring/expired/convierte a partir del instante actual. */
export function getTrialState(record: TrialRecord, now: string): TrialState {
  if (String(record?.status ?? 'trial') === 'converted') return 'converted';
  const endsAt = String(record?.trial_ends_at ?? '');
  if (!endsAt) return 'expired';
  const end = new Date(endsAt).getTime();
  const current = new Date(now).getTime();
  if (end <= current) return 'expired';
  return trialDaysLeft(endsAt, now) <= EXPIRING_THRESHOLD_DAYS ? 'expiring' : 'active';
}

/** Extiende la prueba: +7 días desde el vencimiento actual o desde ahora si ya venció. */
export function extendedTrialEnd(currentEnd: string, now: string): string {
  const end = new Date(currentEnd).getTime();
  const base = end > new Date(now).getTime() ? end : new Date(now).getTime();
  return new Date(base + TRIAL_EXTEND_DAYS * 86_400_000).toISOString();
}
