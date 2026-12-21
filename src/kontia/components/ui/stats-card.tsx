'use client';

import { motion } from 'motion/react';
import { cn } from '@/kontia/lib/utils';
import { NavIcon } from '@/kontia/components/layout/NavIcon';

export type TonoStats = 'positive' | 'negative' | 'warning' | 'neutral';

export interface StatsCardProps {
  titulo: string;
  valor: string;
  detalle?: string;
  /** Serie corta para el mini gráfico de barras (se normaliza). */
  tendencia?: number[];
  etiquetaTendencia?: string;
  tono?: TonoStats;
  icono?: string;
  className?: string;
}

const COLORES: Record<TonoStats, { valor: string; barra: string; fondo: string }> = {
  positive: { valor: 'text-on-success-container', barra: 'bg-success', fondo: 'bg-success-container' },
  negative: { valor: 'text-on-error-container', barra: 'bg-error', fondo: 'bg-error-container' },
  warning: { valor: 'text-on-warning-container', barra: 'bg-warning', fondo: 'bg-warning-container' },
  neutral: { valor: 'text-on-surface', barra: 'bg-primary', fondo: 'bg-surface-container-high' },
};

/**
 * Tarjeta de métrica con mini barras animadas.
 * Patrón adaptado de las Stats Cards de 21st.dev (kavikatiyar/stats-card-1) a los tokens de KONTIA.
 */
export function StatsCard({
  titulo,
  valor,
  detalle,
  tendencia,
  etiquetaTendencia,
  tono = 'neutral',
  icono,
  className,
}: StatsCardProps) {
  const color = COLORES[tono];
  const maximo = Math.max(...(tendencia?.length ? tendencia : [1]), 1);
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: 'easeOut' }}
      className={cn(
        'flex flex-col justify-between rounded-2xl border border-outline-variant bg-surface-container-lowest p-5 transition-colors hover:border-outline',
        className
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-bold uppercase tracking-widest text-on-surface-variant">
          {titulo}
        </p>
        {icono && (
          <span className={cn('flex size-8 items-center justify-center rounded-lg', color.fondo)}>
            <span className={color.valor}><NavIcon nombre={icono} size={18} /></span>
          </span>
        )}
      </div>
      <p className={cn('mt-2 text-2xl font-black tracking-tight tabular-nums', color.valor)}>{valor}</p>
      {detalle && <p className="mt-1 font-label-xs text-on-surface-variant">{detalle}</p>}
      {tendencia && tendencia.length > 0 && (
        <div className="mt-3">
          <div className="flex h-8 items-end gap-1" aria-hidden>
            {tendencia.map((n, i) => (
              <motion.span
                key={i}
                initial={{ height: 2 }}
                animate={{ height: `${Math.max(6, Math.round((Math.abs(n) / maximo) * 100))}%` }}
                transition={{ duration: 0.4, delay: i * 0.04 }}
                className={cn('flex-1 rounded-sm opacity-60', color.barra)}
              />
            ))}
          </div>
          {etiquetaTendencia && (
            <p className="mt-1 font-label-xs text-on-surface-variant">{etiquetaTendencia}</p>
          )}
        </div>
      )}
    </motion.div>
  );
}
