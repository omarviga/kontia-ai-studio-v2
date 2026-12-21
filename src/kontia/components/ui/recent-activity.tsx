'use client';

import { motion } from 'motion/react';
import { History } from 'lucide-react';
import { NavIcon } from '@/kontia/components/layout/NavIcon';
import { cn } from '@/kontia/lib/utils';
import { EmptyState } from '@/kontia/components/ui/empty-state';

export type TonoActividad = 'success' | 'info' | 'warning' | 'neutral';

export interface ItemActividad {
  id: string;
  titulo: string;
  tiempo: string;
  icono?: string;
  tono?: TonoActividad;
}

const TONOS: Record<TonoActividad, { icono: string }> = {
  success: { icono: 'bg-success-container text-on-success-container' },
  info: { icono: 'bg-info-container text-on-info-container' },
  warning: { icono: 'bg-warning-container text-on-warning-container' },
  neutral: { icono: 'bg-surface-container text-on-surface-variant' },
};

/**
 * Tarjeta de actividad reciente con línea de tiempo.
 * Patrón adaptado de Recent Activity Card (21st.dev / olewandowski1/activity-1) a datos de auditoría.
 */
export function RecentActivity({
  items,
  accion,
  vacio = 'Sin actividad registrada todavía.',
  className,
}: {
  items: ItemActividad[];
  accion?: React.ReactNode;
  vacio?: string;
  className?: string;
}) {
  return (
    <section
      className={cn(
        'rounded-[14px] border border-outline-variant bg-surface-container-lowest shadow-card',
        className
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/80 px-5 py-3.5">
        <h2 className="font-headline-sm text-on-surface">Actividad reciente</h2>
        {accion}
      </div>
      {items.length === 0 ? (
        <EmptyState icon={History} title="Sin actividad todavía" description={vacio} className="py-10" />
      ) : (
        <ol className="relative px-5 py-3">
          <span
            className="absolute bottom-5 left-[38px] top-5 w-px bg-outline-variant"
            aria-hidden="true"
          />
          {items.map((item, index) => {
            const tono = TONOS[item.tono ?? 'neutral'];
            return (
              <motion.li
                key={item.id}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.3, delay: index * 0.04 }}
                className="relative flex items-start gap-3 rounded-lg px-1 py-2 transition-colors hover:bg-surface-container-low/50"
              >
                <span
                  className={cn(
                    'relative z-10 flex size-7 shrink-0 items-center justify-center rounded-full ring-4 ring-surface-container-lowest',
                    tono.icono
                  )}
                >
                  <NavIcon nombre={item.icono ?? 'history'} size={15} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-body-sm text-on-surface">{item.titulo}</p>
                  <p className="mt-0.5 font-label-xs text-on-surface-variant">{item.tiempo}</p>
                </div>
              </motion.li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
