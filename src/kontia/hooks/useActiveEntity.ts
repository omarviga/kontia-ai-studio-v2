/**
 * KONTIA — Empresa activa persistente
 * ---------------------------------------------------------------------------
 * La empresa (legal_entity) activa se guarda por organización en localStorage y se comparte entre
 * todos los módulos. Antes cada página elegía `entidades[0]`, así que cambiar de módulo mostraba
 * otra empresa. Ahora el selector del shell fija la empresa y todas las páginas la respetan.
 */
import { useCallback, useEffect, useState } from 'react';
import { getSupabase } from '@/kontia/lib/supabase';
import { getActiveLegalEntityId, setActiveLegalEntityIdGlobal } from '@/kontia/lib/activeEntity';

const clave = (orgId: string) => `kontia:activeEntity:${orgId}`;
const claveAuth = (orgId: string) => `kontia_active_entity:${orgId}`;

export interface EntidadActiva {
  id: string;
  rfc: string;
  legal_name: string | null;
}

export function leerEmpresaActiva(orgId: string): string | null {
  try {
    return localStorage.getItem(clave(orgId)) ?? localStorage.getItem(claveAuth(orgId)) ?? null;
  } catch {
    return null;
  }
}

export const ACTIVE_ENTITY_EVENT = 'kontia:active-entity-changed';

export function escribirEmpresaActiva(orgId: string, entityId: string): void {
  let cambio = false;
  try {
    const prev = localStorage.getItem(clave(orgId));
    const prevAuth = localStorage.getItem(claveAuth(orgId));
    if (prev !== entityId) {
      localStorage.setItem(clave(orgId), entityId);
      cambio = true;
    }
    if (prevAuth !== entityId) {
      localStorage.setItem(claveAuth(orgId), entityId);
      cambio = true;
    }
  } catch {
    // localStorage puede estar bloqueado; el fallback es la memoria global / primera empresa.
    cambio = getActiveLegalEntityId() !== entityId;
  }
  if (getActiveLegalEntityId() !== entityId) {
    setActiveLegalEntityIdGlobal(entityId);
    cambio = true;
  }
  if (cambio && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(ACTIVE_ENTITY_EVENT, { detail: { orgId, entityId } }));
  }
}

/** Carga las empresas accesibles y resuelve la activa (global, guardada o la primera). Si la consulta falla, devuelve `error` para que la UI no lo confunda con «sin empresa registrada». */
export async function cargarEmpresasYActiva(orgId: string): Promise<{ entities: EntidadActiva[]; activa: string | null; error: string | null }> {
  const sb = getSupabase();
  const { data, error } = await sb.from('legal_entities').select('id, rfc, legal_name').eq('organization_id', orgId).order('legal_name');
  if (error) return { entities: [], activa: null, error: error.message };
  const entities = (data ?? []).map((e) => ({
    id: String(e.id),
    rfc: String(e.rfc ?? ''),
    legal_name: e.legal_name === null ? null : String(e.legal_name),
  }));
  const globalActiva = getActiveLegalEntityId();
  const guardada = leerEmpresaActiva(orgId);
  const activa =
    globalActiva && entities.some((e) => e.id === globalActiva)
      ? globalActiva
      : guardada && entities.some((e) => e.id === guardada)
        ? guardada
        : entities[0]?.id ?? null;
  if (activa) escribirEmpresaActiva(orgId, activa);
  return { entities, activa, error: null };
}

export function useActiveEntity(orgId: string | null) {
  const [entities, setEntities] = useState<EntidadActiva[]>([]);
  const [entityId, setEntityIdState] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) { setEntities([]); setEntityIdState(null); setCargando(false); setError(null); return; }
    let vivo = true;
    void cargarEmpresasYActiva(orgId).then(({ entities: lista, activa, error: err }) => {
      if (!vivo) return;
      setEntities(lista);
      setEntityIdState(activa);
      setError(err);
      setCargando(false);
    });
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ orgId?: string; entityId?: string }>).detail;
      if (detail?.orgId === orgId && detail.entityId) {
        setEntityIdState(detail.entityId);
      }
    };
    window.addEventListener(ACTIVE_ENTITY_EVENT, onChange);
    return () => {
      vivo = false;
      window.removeEventListener(ACTIVE_ENTITY_EVENT, onChange);
    };
  }, [orgId]);

  const setEntityId = useCallback((id: string) => {
    if (!orgId) return;
    escribirEmpresaActiva(orgId, id);
    setEntityIdState(id);
  }, [orgId]);

  return { entities, entityId, setEntityId, cargando, error };
}
