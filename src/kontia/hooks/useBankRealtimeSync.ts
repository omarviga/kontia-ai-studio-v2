import { useEffect, useRef } from 'react';
import { getSupabase } from '@/kontia/lib/supabase';

export const BANK_UPDATED_EVENT = 'kontia:bank-updated';

export interface BankUpdatedEventDetail {
  organizationId?: string | undefined;
  legalEntityId?: string | undefined;
  bankAccountId?: string | undefined;
  motivo?: string | undefined;
  months?: string[] | undefined;
  timestamp: number;
}

const TABLAS_REALTIME_BANCOS = [
  'bank_transactions',
  'bank_accounts',
  'bank_account_links',
  'reconciliation_matches',
  'match_cfdi_links',
] as const;

/**
 * Notifica a las vistas bancarias y de conciliación abiertas que hubo cambios
 * (importación de movimientos, vínculo contable, aprobación/desvinculación).
 */
export function notificarActualizacionBancos(
  detalle: Omit<BankUpdatedEventDetail, 'timestamp'> = {},
): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    const payload: BankUpdatedEventDetail = { ...detalle, timestamp: Date.now() };
    window.dispatchEvent(new CustomEvent<BankUpdatedEventDetail>(BANK_UPDATED_EVENT, { detail: payload }));
  } catch {
    // Entornos sin CustomEvent completo no deben interrumpir la operación.
  }
}

/**
 * Sincroniza conciliación y movimientos bancarios en tiempo real mediante:
 * 1) Bus local `kontia:bank-updated` (inmediato en la misma pestaña).
 * 2) Suscripción Supabase Realtime (`postgres_changes`) con debounce.
 */
export function useBankRealtimeSync(params: {
  organizationId?: string | null | undefined;
  legalEntityId?: string | null | undefined;
  bankAccountId?: string | null | undefined;
  onUpdate: () => void | Promise<void>;
  debounceMs?: number | undefined;
  enabled?: boolean | undefined;
}): void {
  const {
    organizationId,
    legalEntityId,
    bankAccountId,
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
      const detail = (evt as CustomEvent<BankUpdatedEventDetail>).detail;
      if (detail?.organizationId && detail.organizationId !== organizationId) return;
      if (legalEntityId && detail?.legalEntityId && detail.legalEntityId !== legalEntityId) return;
      if (bankAccountId && detail?.bankAccountId && detail.bankAccountId !== bankAccountId) return;
      programar();
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener(BANK_UPDATED_EVENT, onCustomEvent);
    }

    let channel: { unsubscribe?: () => unknown } | null = null;
    let sb: ReturnType<typeof getSupabase> | null = null;
    try {
      sb = getSupabase();
      if (sb && typeof sb.channel === 'function') {
        const channelName = [
          'bank-sync',
          organizationId,
          legalEntityId ?? 'all',
          bankAccountId ?? 'all',
        ].join(':');
        const created = sb.channel(channelName);
        if (created && typeof created.on === 'function' && typeof created.subscribe === 'function') {
          for (const table of TABLAS_REALTIME_BANCOS) {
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
                if (bankAccountId) {
                  const rowAccountId = row['bank_account_id'];
                  if (rowAccountId && String(rowAccountId) !== bankAccountId) {
                    return;
                  }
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
      channel = null;
    }

    return () => {
      if (timer) clearTimeout(timer);
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener(BANK_UPDATED_EVENT, onCustomEvent);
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
  }, [organizationId, legalEntityId, bankAccountId, debounceMs, enabled]);
}
