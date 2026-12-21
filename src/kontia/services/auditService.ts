// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Servicio de Auditoría Inmutable con Cadena Criptográfica (Hash Chain - P0-2)
 *
 * DOS CAMINOS DE ESCRITURA
 *
 * 1. `appendAuditEvent` / `previewNextEvent` — en memoria. NO escriben en la base
 *    de datos. Se usan en el prototipo (la UI del Módulo 1 sigue con datos mock)
 *    y para probar la cadena. `previewNextEvent` es además quien calcula el
 *    `previous_hash` que hay que enviar a la RPC.
 *
 * 2. `persistAuditEvent` — escribe en `public.audit_events` mediante la función
 *    `append_audit_event` de PostgreSQL (RPC).
 *
 * POR QUÉ RPC Y NO `.from('audit_events').insert()`
 * La migración 0002 revoca INSERT y DELETE sobre `audit_events` para `anon` y
 * `authenticated`. La única vía de escritura es la función `SECURITY DEFINER`,
 * que verifica en la misma transacción que `previous_hash` sea el último eslabón
 * real de la cadena. Un INSERT directo permitiría bifurcar o empalmar la cadena.
 */
import { AuditEvent } from '../types/kontia';
import { fallbackSha256 } from './normalization';
import { supabase } from '../lib/supabase';

export const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

export function calculateEventHash(
  previousHash: string,
  eventType: string,
  payload: Record<string, unknown>,
  actorId: string,
  timestamp: string
): string {
  const serializedPayload = JSON.stringify(payload, Object.keys(payload).sort());
  const blockRaw = `${previousHash}|${eventType}|${actorId}|${timestamp}|${serializedPayload}`;
  return fallbackSha256(blockRaw);
}

export function createGenesisEvent(
  organizationId: string,
  legalEntityId: string,
  actorId: string,
  actorName: string
): AuditEvent {
  const timestamp = new Date().toISOString();
  const payload = {
    message: 'Génesis de custodia fiscal para KONTIA Módulo 1',
    schemaVersion: '1.0.0',
    cffArticulos: ['Art. 28 CFF', 'Art. 69-B CFF', 'Art. 32-D CFF']
  };
  const currentHash = calculateEventHash(GENESIS_HASH, 'system_genesis', payload, actorId, timestamp);

  return {
    id: 'evt-genesis-0001',
    organization_id: organizationId,
    legal_entity_id: legalEntityId,
    event_type: 'system_genesis',
    actor_id: actorId,
    actor_name: actorName,
    ip_address: '127.0.0.1',
    previous_hash: GENESIS_HASH,
    current_hash: currentHash,
    payload,
    created_at: timestamp
  };
}

export function appendAuditEvent(
  chain: AuditEvent[],
  organizationId: string,
  legalEntityId: string,
  eventType: AuditEvent['event_type'],
  actorId: string,
  actorName: string,
  payload: Record<string, unknown>
): AuditEvent {
  const previousHash = chain.length > 0 ? chain[chain.length - 1].current_hash : GENESIS_HASH;
  const timestamp = new Date().toISOString();
  const currentHash = calculateEventHash(previousHash, eventType, payload, actorId, timestamp);

  const event: AuditEvent = {
    id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    organization_id: organizationId,
    legal_entity_id: legalEntityId,
    event_type: eventType,
    actor_id: actorId,
    actor_name: actorName,
    ip_address: '189.204.142.98',
    user_agent: 'KONTIA Cloud ERP Engine v1.0',
    previous_hash: previousHash,
    current_hash: currentHash,
    payload,
    created_at: timestamp
  };

  return event;
}

export interface ChainVerificationResult {
  isValid: boolean;
  totalBlocks: number;
  corruptedBlockIndex?: number;
  expectedHash?: string;
  actualHash?: string;
}

export function verifyAuditChain(chain: AuditEvent[]): ChainVerificationResult {
  if (chain.length === 0) {
    return { isValid: true, totalBlocks: 0 };
  }

  // Verificar bloque génesis
  const genesis = chain[0];
  if (genesis.previous_hash !== GENESIS_HASH) {
    return {
      isValid: false,
      totalBlocks: chain.length,
      corruptedBlockIndex: 0,
      expectedHash: GENESIS_HASH,
      actualHash: genesis.previous_hash
    };
  }

  const recalculatedGenesis = calculateEventHash(
    GENESIS_HASH,
    genesis.event_type,
    genesis.payload,
    genesis.actor_id,
    genesis.created_at
  );
  if (recalculatedGenesis !== genesis.current_hash) {
    return {
      isValid: false,
      totalBlocks: chain.length,
      corruptedBlockIndex: 0,
      expectedHash: recalculatedGenesis,
      actualHash: genesis.current_hash
    };
  }

  // Verificar eslabones subsecuentes
  for (let i = 1; i < chain.length; i++) {
    const prev = chain[i - 1];
    const curr = chain[i];

    if (curr.previous_hash !== prev.current_hash) {
      return {
        isValid: false,
        totalBlocks: chain.length,
        corruptedBlockIndex: i,
        expectedHash: prev.current_hash,
        actualHash: curr.previous_hash
      };
    }

    const recalculated = calculateEventHash(
      curr.previous_hash,
      curr.event_type,
      curr.payload,
      curr.actor_id,
      curr.created_at
    );
    if (recalculated !== curr.current_hash) {
      return {
        isValid: false,
        totalBlocks: chain.length,
        corruptedBlockIndex: i,
        expectedHash: recalculated,
        actualHash: curr.current_hash
      };
    }
  }

  return { isValid: true, totalBlocks: chain.length };
}

/* ==========================================================================
   Persistencia en la base de datos (migración 0002)
   ========================================================================== */

export interface PersistAuditInput {
  organizationId: string;
  legalEntityId: string;
  eventType: AuditEvent['event_type'];
  actorId: string;
  /**
   * `previous_hash` del eslabón actual de la cadena. Se obtiene con
   * `previewNextEvent(...).previous_hash`. El servidor rechaza el evento si no
   * coincide con el último `current_hash` real.
   */
  previousHash: string;
  payload: Record<string, unknown>;
  /** Tipo del objeto afectado (ej. 'sat_credential'), para trazabilidad. */
  entityType?: string | null;
  /** Id del objeto afectado. */
  entityId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface PersistAuditResult {
  ok: boolean;
  /** Hash del evento insertado. */
  currentHash?: string;
  previousHash?: string;
  error?: string;
}

/**
 * Añade un evento a la cadena inmutable en `public.audit_events`.
 *
 * Usa la RPC `append_audit_event`, única vía de escritura (la migración 0002
 * revoca INSERT y DELETE directos). El servidor exige que `previousHash` sea
 * exactamente el último `current_hash` de esa organización/entidad, así que la
 * cadena no se puede bifurcar ni empalmar sobre un estado superado.
 *
 * Si otro proceso insertó primero, el servidor devuelve "cadena desactualizada" y
 * hay que releer la cadena y reintentar.
 *
 * El `current_hash` se calcula aquí con `calculateEventHash`, el mismo algoritmo
 * que usa `verifyAuditChain`, para que la cadena siga siendo verificable.
 */
export async function persistAuditEvent(
  input: PersistAuditInput
): Promise<PersistAuditResult> {
  const ipAddress = input.ipAddress ?? '127.0.0.1';
  const userAgent = input.userAgent ?? 'KONTIA Web';
  const timestamp = new Date().toISOString();

  // El timestamp con el que se calcula el hash se GUARDA en el payload como
  // `_hashed_at`. Sin esto el hash no se puede recomprobar: se calculó con la hora del
  // cliente y `created_at` es la hora del servidor, así que difieren por milisegundos
  // y la verificación de contenido falla SIEMPRE.
  //
  // Con `_hashed_at` guardado, `verificarEvento()` puede recalcular el hash y detectar
  // manipulación del payload. `created_at` sigue siendo la hora autoritativa del
  // servidor para ordenar la cadena.
  const payload = { ...input.payload, _hashed_at: timestamp };
  const currentHash = calculateEventHash(
    input.previousHash,
    input.eventType,
    payload,
    input.actorId,
    timestamp
  );

  const { data, error } = await supabase.rpc('append_audit_event', {
    p_organization_id: input.organizationId,
    p_legal_entity_id: input.legalEntityId,
    p_event_type: input.eventType,
    p_actor_id: input.actorId,
    p_payload: payload,
    p_previous_hash: input.previousHash,
    p_current_hash: currentHash,
    p_entity_type: input.entityType ?? null,
    p_entity_id: input.entityId ?? null,
    p_ip_address: ipAddress,
    p_user_agent: userAgent,
  });

  if (error) {
    let message = error.message;
    if (error.code === 'PGRST202') {
      message =
        'La función append_audit_event no existe en la base de datos. ' +
        'Aplica supabase/migrations/0002_grants_and_rls.sql.';
    } else if (
      error.code === '42501' ||
      /permission denied|rol autorizado|sesión autenticada|no coincide con la sesión/i.test(message)
    ) {
      message =
        'Sin permiso para escribir auditoría: tu membresía debe estar activa con rol ' +
        'owner, admin, accountant, treasury o auditor.';
    } else if (/desactualizada|cadena de auditoría/i.test(message) || error.code === '40001') {
      message = 'La cadena de auditoría avanzó en otro proceso. Vuelve a intentar el evento.';
    }
    return { ok: false, error: message };
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | { current_hash?: string; previous_hash?: string }
    | null;

  return {
    ok: true,
    currentHash: row?.current_hash ?? currentHash,
    previousHash: row?.previous_hash ?? input.previousHash,
  };
}

/**
 * Construye el próximo eslabón a partir de la cadena conocida.
 *
 * Devuelve el `AuditEvent` completo (en memoria), con el `previous_hash` que hay
 * que enviar a `persistAuditEvent` y el `current_hash` ya calculado, de modo que
 * la UI se pueda actualizar de inmediato.
 */
export function previewNextEvent(
  chain: AuditEvent[],
  organizationId: string,
  legalEntityId: string,
  eventType: AuditEvent['event_type'],
  actorId: string,
  actorName: string,
  payload: Record<string, unknown>,
  timestamp = new Date().toISOString()
): AuditEvent {
  const previousHash = chain.length > 0 ? chain[chain.length - 1].current_hash : GENESIS_HASH;
  const currentHash = calculateEventHash(previousHash, eventType, payload, actorId, timestamp);

  return {
    id: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    organization_id: organizationId,
    legal_entity_id: legalEntityId,
    event_type: eventType,
    actor_id: actorId,
    actor_name: actorName,
    previous_hash: previousHash,
    current_hash: currentHash,
    payload,
    created_at: timestamp,
  };
}
