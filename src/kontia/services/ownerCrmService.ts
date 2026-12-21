// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Servicio del CRM comercial de propietarios (datos en Supabase).
 * ---------------------------------------------------------------------------
 * Patron canonico del panel privado: tablas `owner_*` con RLS de administrador
 * (`public.admin_es_kontia()`) y mutaciones via RPC `owner_crm_*` (security definer).
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { DEFAULT_TRIAL_DAYS } from '@/kontia/lib/ownerCrm';

export type ProspectStatus = 'trial' | 'converted' | 'archived';
export type ProspectActivityKind = 'note' | 'call' | 'trial_extended' | 'converted' | 'created';

export interface Prospect {
  id: string;
  owner_id: string;
  contact_name: string;
  firm_name: string;
  email: string;
  phone: string | null;
  estimated_rfcs: number;
  trial_days: number;
  trial_started_at: string;
  trial_ends_at: string;
  status: ProspectStatus;
  plan_name: string | null;
  converted_at: string | null;
  notes: string | null;
  password: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProspectActivity {
  id: string;
  prospect_id: string;
  owner_id: string;
  kind: string;
  body: string;
  created_at: string;
}

const mapProspect = (r: Record<string, unknown>): Prospect => ({
  id: String(r.id ?? ''),
  owner_id: String(r.owner_id ?? ''),
  contact_name: String(r.contact_name ?? ''),
  firm_name: String(r.firm_name ?? ''),
  email: String(r.email ?? ''),
  phone: r.phone ? String(r.phone) : null,
  estimated_rfcs: Number(r.estimated_rfcs ?? 3),
  trial_days: Number(r.trial_days ?? DEFAULT_TRIAL_DAYS),
  trial_started_at: String(r.trial_started_at ?? ''),
  trial_ends_at: String(r.trial_ends_at ?? ''),
  status: String(r.status ?? 'trial') as ProspectStatus,
  plan_name: r.plan_name ? String(r.plan_name) : null,
  converted_at: r.converted_at ? String(r.converted_at) : null,
  notes: r.notes ? String(r.notes) : null,
  password: r.password ? String(r.password) : null,
  created_at: String(r.created_at ?? ''),
  updated_at: String(r.updated_at ?? ''),
});

export async function cargarProspectos(): Promise<Prospect[]> {
  const { data, error } = await getSupabase().from('owner_prospects').select('*').order('created_at', { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => mapProspect(r as Record<string, unknown>));
}

export async function cargarActividades(prospectId: string): Promise<ProspectActivity[]> {
  const { data, error } = await getSupabase()
    .from('owner_prospect_activities')
    .select('*')
    .eq('prospect_id', prospectId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map(
    (r) =>
      ({
        id: String(r.id ?? ''),
        prospect_id: String(r.prospect_id ?? ''),
        owner_id: String(r.owner_id ?? ''),
        kind: String(r.kind ?? 'note'),
        body: String(r.body ?? ''),
        created_at: String(r.created_at ?? ''),
      }) as ProspectActivity
  );
}

export async function crearProspecto(input: {
  ownerId: string;
  contactName: string;
  firmName: string;
  email: string;
  phone?: string;
  estimatedRfcs?: number;
  trialDays?: number;
  notes?: string;
  password?: string;
}): Promise<Prospect> {
  const { data, error } = await getSupabase().rpc('owner_crm_create_prospect', {
    p_owner_id: input.ownerId,
    p_contact_name: input.contactName,
    p_firm_name: input.firmName,
    p_email: input.email,
    p_phone: input.phone ?? null,
    p_estimated_rfcs: input.estimatedRfcs ?? 3,
    p_trial_days: input.trialDays ?? DEFAULT_TRIAL_DAYS,
    p_notes: input.notes ?? null,
    p_password: input.password ?? null,
  });
  if (error) throw new Error(error.message);
  const id = String(data);
  const { data: created, error: readError } = await getSupabase().from('owner_prospects').select('*').eq('id', id).single();
  if (readError) throw new Error(readError.message);
  return mapProspect(created as Record<string, unknown>);
}

export async function extenderPrueba(id: string, ownerId: string): Promise<void> {
  const { error } = await getSupabase().rpc('owner_crm_extend_trial', { p_id: id, p_owner_id: ownerId });
  if (error) throw new Error(error.message);
}

export async function convertirProspecto(id: string, ownerId: string, planName: string): Promise<void> {
  const { error } = await getSupabase().rpc('owner_crm_convert_prospect', { p_id: id, p_owner_id: ownerId, p_plan_name: planName });
  if (error) throw new Error(error.message);
}

export async function agregarActividad(prospectId: string, ownerId: string, kind: ProspectActivityKind, body: string): Promise<void> {
  const { error } = await getSupabase().rpc('owner_crm_add_activity', { p_prospect_id: prospectId, p_owner_id: ownerId, p_kind: kind, p_body: body });
  if (error) throw new Error(error.message);
}
