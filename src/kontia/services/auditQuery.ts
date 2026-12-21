// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Consulta y verificación de la cadena de auditoría
 * ---------------------------------------------------------------------------
 * LECTURA ÚNICA. Este módulo no escribe ni corrige nada: expone lo que ya está en
 * `audit_events` y comprueba dos cosas distintas, que conviene no confundir:
 *
 *   1. ENLACE — cada evento declara como `previous_hash` el `current_hash` del
 *      anterior. Detecta que se haya BORRADO o INSERTADO un eslabón.
 *
 *   2. CONTENIDO — se recalcula el hash a partir de los datos guardados y se compara
 *      con el almacenado. Detecta que se haya MODIFICADO el payload.
 *
 * DIFERENCIA CRÍTICA (defecto encontrado al construir la pantalla)
 *
 * La verificación de contenido de los primeros eventos NO es posible. El hash se
 * calculó con la hora del cliente y `created_at` es la hora del servidor: difieren por
 * milisegundos, así que recalcular con `created_at` nunca coincide.
 *
 * Medido sobre los 21 eventos originales: **0 de 21** verificaban contenido.
 *
 * Corrección aplicada en `persistAuditEvent`: el timestamp del hash se guarda en el
 * payload como `_hashed_at`. Los eventos nuevos sí son verificables en contenido; los
 * anteriores quedan como «solo enlace verificable» y así se informa en la pantalla, sin
 * fingir que están verificados.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { calculateEventHash, GENESIS_HASH } from './auditService';
import type { AuditEvent } from '@/kontia/types/kontia';

export interface EventoAuditoria {
  id: string;
  organization_id: string;
  legal_entity_id: string | null;
  event_type: string;
  entity_type: string | null;
  entity_id: string | null;
  actor_id: string;
  previous_hash: string;
  current_hash: string;
  payload: Record<string, unknown>;
  created_at: string;
  /** Resumen legible de a quién afectó la decisión. */
  referencia: string;
}

export interface ResultadoVerificacion {
  total: number;
  /** Cadenas independientes (una por organización + entidad legal). */
  cadenas: number;
  enlaces_ok: number;
  enlaces_rotos: number;
  /** Eventos cuyo contenido se puede recalcular (tienen `_hashed_at`). */
  contenido_verificable: number;
  contenido_ok: number;
  contenido_discrepante: number;
  /** Primer eslabón roto, si hay. */
  primer_roto: { id: string; event_type: string; created_at: string; motivo: string } | null;
}

/** Texto corto con a quién afectó el evento. */
function resumirReferencia(e: {
  entity_type: string | null;
  entity_id: string | null;
  payload: Record<string, unknown>;
}): string {
  const p = e.payload ?? {};
  if (p.match_id) return `match ${String(p.match_id).slice(0, 8)}`;
  if (Array.isArray(p.concepto_ids) && p.concepto_ids.length > 0) {
    const n = p.concepto_ids.length;
    return `${n} concepto(s) · ${String(p.concepto_ids[0]).slice(0, 8)}…`;
  }
  if (p.grupo_correccion_id) return `grupo corrección ${String(p.grupo_correccion_id).slice(0, 8)}`;
  if (e.entity_type && e.entity_id) {
    return `${e.entity_type} ${String(e.entity_id).slice(0, 8)}`;
  }
  return e.entity_type ?? '—';
}

/** Lista los eventos, del más reciente al más antiguo. */
export async function listarEventos(opciones: {
  /** OBLIGATORIO: sin organización, un usuario con dos empresas ve eventos ajenos. */
  organizationId: string;
  limite?: number;
}): Promise<EventoAuditoria[]> {
  if (!opciones.organizationId) {
    throw new Error('listarEventos requiere organizationId: la auditoría nunca se lee sin empresa.');
  }
  const sb = getSupabase();
  const q = sb
    .from('audit_events')
    .select('id, organization_id, legal_entity_id, event_type, entity_type, entity_id, actor_id, previous_hash, current_hash, payload, created_at')
    .eq('organization_id', opciones.organizationId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(opciones.limite ?? 200);

  const { data, error } = await q;
  if (error) throw new Error(`Leyendo la auditoría: ${error.message}`);

  return (data ?? []).map((e) => ({
    id: String(e.id),
    organization_id: String(e.organization_id),
    legal_entity_id: (e.legal_entity_id as string | null) ?? null,
    event_type: String(e.event_type),
    entity_type: (e.entity_type as string | null) ?? null,
    entity_id: (e.entity_id as string | null) ?? null,
    actor_id: String(e.actor_id),
    previous_hash: String(e.previous_hash),
    current_hash: String(e.current_hash),
    payload: (e.payload ?? {}) as Record<string, unknown>,
    created_at: String(e.created_at),
    referencia: resumirReferencia({
      entity_type: (e.entity_type as string | null) ?? null,
      entity_id: (e.entity_id as string | null) ?? null,
      payload: (e.payload ?? {}) as Record<string, unknown>,
    }),
  }));
}

/**
 * Verifica la cadena completa.
 *
 * Devuelve por separado los enlaces y el contenido: un evento puede tener el enlace
 * correcto y el contenido no verificable (los anteriores a `_hashed_at`). Mezclarlos
 * daría un «íntegro» engañoso.
 */
export async function verificarCadena(organizationId: string): Promise<ResultadoVerificacion> {
  if (!organizationId) {
    throw new Error('verificarCadena requiere organizationId: no se verifica la cadena de otra empresa.');
  }
  const sb = getSupabase();
  const { data, error } = await sb
    .from('audit_events')
    .select('id, organization_id, legal_entity_id, event_type, actor_id, previous_hash, current_hash, payload, created_at')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(5000);
  if (error) throw new Error(`Verificando la cadena: ${error.message}`);

  const eventos = data ?? [];
  const res: ResultadoVerificacion = {
    total: eventos.length,
    cadenas: 0,
    enlaces_ok: 0,
    enlaces_rotos: 0,
    contenido_verificable: 0,
    contenido_ok: 0,
    contenido_discrepante: 0,
    primer_roto: null,
  };

  const ultimoPorCadena = new Map<string, string>();
  for (const e of eventos) {
    const clave = `${e.organization_id}|${e.legal_entity_id ?? ''}`;
    if (!ultimoPorCadena.has(clave)) res.cadenas++;
    const esperado = ultimoPorCadena.get(clave) ?? GENESIS_HASH;

    // --- Enlace -------------------------------------------------------------
    if (String(e.previous_hash) === esperado) {
      res.enlaces_ok++;
    } else {
      res.enlaces_rotos++;
      if (!res.primer_roto) {
        res.primer_roto = {
          id: String(e.id),
          event_type: String(e.event_type),
          created_at: String(e.created_at),
          motivo:
            `previous_hash no coincide con el eslabón anterior de su cadena ` +
            `(esperado ${esperado.slice(0, 12)}…, declarado ${String(e.previous_hash).slice(0, 12)}…)`,
        };
      }
    }
    ultimoPorCadena.set(clave, String(e.current_hash));

    // --- Contenido ----------------------------------------------------------
    const payload = (e.payload ?? {}) as Record<string, unknown>;
    const ts = payload._hashed_at;
    if (typeof ts !== 'string' || !ts) {
      // Evento anterior a la corrección: no verificable en contenido.
      continue;
    }
    res.contenido_verificable++;
    const recalculado = calculateEventHash(
      String(e.previous_hash),
      String(e.event_type),
      payload,
      String(e.actor_id),
      ts
    );
    if (recalculado === String(e.current_hash)) res.contenido_ok++;
    else res.contenido_discrepante++;
  }

  return res;
}

/** Describe el resultado en una frase (para el badge de la pantalla). */
export function describirVerificacion(v: ResultadoVerificacion): {
  estado: 'integra' | 'parcial' | 'rota' | 'vacia';
  titulo: string;
  detalle: string;
} {
  if (v.total === 0) {
    return { estado: 'vacia', titulo: 'Sin eventos', detalle: 'La cadena de auditoría está vacía.' };
  }
  if (v.enlaces_rotos > 0 || v.contenido_discrepante > 0) {
    return {
      estado: 'rota',
      titulo: 'Cadena comprometida',
      detalle:
        `${v.enlaces_rotos} enlace(s) roto(s)` +
        (v.contenido_discrepante > 0
          ? ` · ${v.contenido_discrepante} evento(s) con contenido alterado`
          : ''),
    };
  }
  if (v.contenido_verificable < v.total) {
    return {
      estado: 'parcial',
      titulo: 'Enlaces íntegros · contenido parcialmente verificable',
      detalle:
        `${v.enlaces_ok}/${v.total} enlaces correctos · ` +
        `${v.contenido_ok}/${v.contenido_verificable} contenidos verificados · ` +
        `${v.total - v.contenido_verificable} evento(s) anteriores a \`_hashed_at\` ` +
        'no son verificables en contenido',
    };
  }
  return {
    estado: 'integra',
    titulo: 'Cadena íntegra',
    detalle: `${v.enlaces_ok}/${v.total} enlaces y ${v.contenido_ok}/${v.contenido_verificable} contenidos verificados`,
  };
}

export type { AuditEvent };
