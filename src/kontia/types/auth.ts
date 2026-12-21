/**
 * KONTIA — Tipos de autenticación, organizaciones y membresías
 * ---------------------------------------------------------------------------
 * NOTA SOBRE LOS VALORES PERMITIDOS
 *
 * Estos tipos se alinean con las restricciones `check` REALES de la base de
 * datos, verificadas contra el proyecto Supabase, no con el boceto inicial:
 *
 *  - `memberships.role`  ∈ owner | admin | accountant | treasury | auditor | viewer
 *  - `memberships.status` ∈ active | invited | suspended
 *      (NO existe 'removed': la BD lo rechazaría)
 *  - `organizations.plan_tier` ∈ pilot | starter | professional | enterprise
 *
 * Si tu base de datos sólo acepta ('pilot','growth','enterprise'), actualiza la
 * restricción con supabase/migrations/0003_plan_tier.sql, o reduce esta unión.
 * Un valor fuera de la restricción hace que el INSERT falle.
 */

export type UserRole =
  | 'owner'
  | 'admin'
  | 'accountant'
  | 'treasury'
  | 'auditor'
  | 'viewer';

export type MembershipStatus = 'active' | 'invited' | 'suspended';

export type PlanTier = 'pilot' | 'starter' | 'professional' | 'enterprise';

export interface Organization {
  id: string;
  name: string;
  plan_tier: PlanTier;
  created_at: string;
}

export interface LegalEntity {
  id: string;
  organization_id: string;
  rfc: string;
  legal_name: string;
  tax_regime: string;
  fiscal_year: number;
}

/**
 * Membresía de un usuario en una organización.
 *
 * La tabla `memberships` real NO tiene columnas `email` ni `full_name` (el
 * archivo `src/db/schema.sql` del repo las declara, pero la base de datos no
 * las tiene). Por eso el nombre del usuario se toma de `auth.users`, no de aquí.
 */
export interface Membership {
  id: string;
  organization_id: string;
  user_id: string;
  role: UserRole;
  status: MembershipStatus;
  created_at: string;
  organization: Organization;
}

/** Roles con permiso de escritura contable (espejo de has_org_role en la BD). */
export const WRITE_ROLES: UserRole[] = ['owner', 'admin', 'accountant', 'treasury'];

/** ¿El rol puede crear/editar registros contables y fiscales? */
export function canWrite(role: UserRole | undefined | null): boolean {
  return role != null && WRITE_ROLES.includes(role);
}

/** ¿El rol administra la organización (invitar, cambiar roles)? */
export function canAdmin(role: UserRole | undefined | null): boolean {
  return role === 'owner' || role === 'admin';
}
