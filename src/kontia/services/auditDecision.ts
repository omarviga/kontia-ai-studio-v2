// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Registro de auditoría para decisiones fiscales
 * ---------------------------------------------------------------------------
 * DEFECTO QUE CORRIGE
 *
 * `audit_events` estaba en **0 filas** con la tabla, la RPC y la cadena de hashes ya
 * construidas. Las decisiones del pilot (aprobar un match, revisar un concepto,
 * evaluar una corrección) no dejaban ningún rastro auditable, aunque son exactamente
 * las que hay que poder reconstruir.
 *
 * POR QUÉ UN HELPER Y NO LLAMAR LA RPC EN CADA SITIO
 *
 * `append_audit_event` exige el `previous_hash` exacto del último eslabón; si dos
 * procesos escriben a la vez, el segundo recibe «cadena desactualizada». Repetir esa
 * lógica en cada sitio es cómo se rompe una cadena. Aquí vive una vez: se lee el
 * último eslabón, se calcula el hash con `calculateEventHash` y se persiste.
 *
 * FALLAR NO ROMPE LA ACCIÓN DE NEGOCIO
 *
 * Si la auditoría falla, la decisión ya está tomada en la base. El helper devuelve
 * `{ ok: false, error }` en lugar de lanzar: el llamador decide si avisar. Pero NUNCA
 * se oculta: quien llama debe propagar el error a la UI, porque una decisión sin
 * auditoría es una decisión que no se puede probar.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { GENESIS_HASH, persistAuditEvent } from './auditService';
import type { AuditEvent } from '@/kontia/types/kontia';

export interface EntradaAuditoria {
  organizationId: string;
  legalEntityId?: string | null;
  eventType: AuditEvent['event_type'];
  payload: Record<string, unknown>;
  entityType?: string | null;
  entityId?: string | null;
}

export interface ResultadoAuditoria {
  ok: boolean;
  currentHash?: string;
  error?: string;
}

/**
 * Registra una decisión en la cadena de auditoría.
 *
 * @returns `ok: false` con el motivo si no se pudo. No lanza.
 */
export async function registrarDecisionAudit(
  entrada: EntradaAuditoria
): Promise<ResultadoAuditoria> {
  const sb = getSupabase();

  const user = await sb.auth.getUser();
  const actorId = user.data.user?.id ?? '';
  if (!actorId) {
    return { ok: false, error: 'Sin sesión: la auditoría exige un usuario autenticado.' };
  }

  // Último eslabón de la cadena para esta organización y entidad. El servidor
  // rechazará el evento si no coincide, así que leer mal aquí produce un error claro
  // («cadena desactualizada») y no una cadena corrupta.
  const { data: ultimo, error: errUltimo } = await sb
    .from('audit_events')
    .select('current_hash')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId ?? null)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1);
  if (errUltimo) {
    return { ok: false, error: `No se pudo leer la cadena: ${errUltimo.message}` };
  }
  const previousHash = String(ultimo?.[0]?.current_hash ?? GENESIS_HASH);

  const res = await persistAuditEvent({
    organizationId: entrada.organizationId,
    legalEntityId: (entrada.legalEntityId ?? null) as unknown as string,
    eventType: entrada.eventType,
    actorId,
    previousHash,
    payload: entrada.payload,
    entityType: entrada.entityType ?? null,
    entityId: entrada.entityId ?? null,
  });

  return res.ok
    ? { ok: true, currentHash: res.currentHash }
    : { ok: false, error: res.error ?? 'Error desconocido al auditar.' };
}
