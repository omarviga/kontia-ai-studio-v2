import { useEffect, useRef } from 'react';
import { getSupabase } from '@/kontia/lib/supabase';

export const PPD_REP_UPDATED_EVENT = 'kontia:ppd-rep-updated';

export interface PpdRepEventDetail {
  organizationId?: string | undefined;
  legalEntityId?: string | undefined;
  collectionId?: string | undefined;
  motivo?: string | undefined;
  timestamp: number;
}

const TABLAS_REALTIME_PPD_REP = [
  'payment_collections',
  'payment_applications',
  'payment_complements',
  'payment_complement_documents',
  'payment_complement_references',
] as const;

/**
 * Emite una notificación interna para que todas las vistas PPD/REP abiertas
 * (selector de facturas, monitor sin REP, bandeja REP 2.0 y detalle de cobro)
 * sincronicen sus datos en tiempo real, incluso sin WebSocket activo.
 */
export function notificarActualizacionPpdRep(
  detalle: Omit<PpdRepEventDetail, 'timestamp'> = {},
): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    const payload: PpdRepEventDetail = { ...detalle, timestamp: Date.now() };
    window.dispatchEvent(new CustomEvent<PpdRepEventDetail>(PPD_REP_UPDATED_EVENT, { detail: payload }));
  } catch {
    // Entornos sin CustomEvent completo (e.g., SSR o polyfills mínimos) no deben fallar.
  }
}

/**
 * Sincroniza en tiempo real las vistas PPD/REP combinando:
 * 1) Eventos internos `kontia:ppd-rep-updated` (actualización inmediata en la misma sesión).
 * 2) Suscripción Supabase Realtime (`postgres_changes`) cuando el cliente lo soporta.
 *
 * Los eventos se agrupan con debounce para evitar ráfagas de consultas en operaciones masivas.
 */
export function useRepRealtimeSync(params: {
  organizationId?: string | null | undefined;
  legalEntityId?: string | null | undefined;
  collectionId?: string | null | undefined;
  onUpdate: () => void | Promise<void>;
  debounceMs?: number | undefined;
  enabled?: boolean | undefined;
}): void {
  const {
    organizationId,
    legalEntityId,
    collectionId,
    onUpdate,
    debounceMs = 300,
    enabled = true,
  } = params;

  const callbackRef = useRef(onUpdate);
  callbackRef.current = onUpdate;

  useEffect(() => {
    if (!enabled || !organizationId) return;

    let timer: ReturnType<typeof setTimeout> | null = null;
    const programar = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void callbackRef.current();
      }, debounceMs);
    };

    const onCustomEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<PpdRepEventDetail>).detail;
      if (detail?.organizationId && detail.organizationId !== organizationId) return;
      if (legalEntityId && detail?.legalEntityId && detail.legalEntityId !== legalEntityId) return;
      if (collectionId && detail?.collectionId && detail.collectionId !== collectionId) return;
      programar();
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(PPD_REP_UPDATED_EVENT, onCustomEvent);
    }

    let channel: { unsubscribe?: () => unknown } | null = null;
    let sb: ReturnType<typeof getSupabase> | null = null;
    try {
      sb = getSupabase();
      if (sb && typeof sb.channel === 'function') {
        const channelName = [
          'ppd-rep-sync',
          organizationId,
          legalEntityId ?? 'all',
          collectionId ?? 'all',
        ].join(':');
        const created = sb.channel(channelName);
        if (created && typeof created.on === 'function' && typeof created.subscribe === 'function') {
          for (const table of TABLAS_REALTIME_PPD_REP) {
            created.on(
              'postgres_changes',
              {
                event: '*',
                schema: 'public',
                table,
                filter: `organization_id=eq.${organizationId}`,
              },
              (payload: { new?: Record<string, unknown>; old?: Record<string, unknown> }) => {
                const row = (payload?.new ?? payload?.old ?? {}) as Record<string, unknown>;
                const rowEntityId = row['legal_entity_id'];
                if (legalEntityId && rowEntityId && String(rowEntityId) !== legalEntityId) {
                  return;
                }
                if (collectionId) {
                  const rowCollectionId = String(
                    row['collection_id'] ?? row['payment_collection_id'] ?? row['id'] ?? '',
                  );
                  if (rowCollectionId && rowCollectionId !== collectionId) return;
                }
                programar();
              },
            );
          }
          created.subscribe();
          channel = created;
        }
      }
    } catch {
      // Realtime es una mejora progresiva; si no está disponible se mantiene el bus local.
      channel = null;
    }

    return () => {
      if (timer) clearTimeout(timer);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(PPD_REP_UPDATED_EVENT, onCustomEvent);
      }
      if (channel) {
        try {
          if (sb && typeof sb.removeChannel === 'function') {
            void sb.removeChannel(channel as never);
          } else if (typeof channel.unsubscribe === 'function') {
            void channel.unsubscribe();
          }
        } catch {
          // Limpieza best-effort.
        }
      }
    };
  }, [organizationId, legalEntityId, collectionId, debounceMs, enabled]);
}
