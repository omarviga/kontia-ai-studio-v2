/**
 * KpiCard — indicador numérico de encabezado.
 *
 * En la app convivían cuatro patrones distintos de tarjeta KPI (con y sin icono,
 * con y sin contexto, tres tamaños de cifra). Este componente fija una sola
 * jerarquía: etiqueta, cifra y contexto, con un acento semántico opcional.
 */
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { cn } from '@/kontia/lib/utils';

export type KpiTone = 'neutral' | 'positive' | 'warning' | 'danger' | 'info';

const TONES: Record<KpiTone, { chip: string; icon: string; bar: string }> = {
  neutral: { chip: 'bg-surface-container text-on-surface-variant', icon: 'text-on-surface-variant', bar: 'bg-outline-variant' },
  positive: { chip: 'bg-success-container', icon: 'text-success', bar: 'bg-success' },
  warning: { chip: 'bg-warning-container', icon: 'text-warning', bar: 'bg-warning' },
  danger: { chip: 'bg-error-container', icon: 'text-error', bar: 'bg-error' },
  info: { chip: 'bg-info-container', icon: 'text-info', bar: 'bg-info' },
};

export interface KpiCardProps {
  label: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  tone?: KpiTone;
  icon?: LucideIcon;
  trend?: { value: ReactNode; direction: 'up' | 'down'; positive?: boolean };
  className?: string;
}

export function KpiCard({
  label,
  value,
  detail,
  tone = 'neutral',
  icon: Icon,
  trend,
  className,
}: KpiCardProps) {
  const palette = TONES[tone];
  const trendPositive = trend?.positive ?? trend?.direction === 'up';
  return (
    <article
      className={cn(
        'relative min-w-0 overflow-hidden rounded-[14px] border border-outline-variant bg-surface-container-lowest p-4 pt-5 shadow-card',
        className
      )}
    >
      <span aria-hidden="true" className={cn('absolute inset-x-0 top-0 h-[3px]', palette.bar)} />
      <div className="flex items-start justify-between gap-3">
        <p className="font-label-xs font-medium uppercase leading-snug tracking-[0.08em] text-on-surface-variant">{label}</p>
        {Icon ? (
          <span
            className={cn('grid size-7 shrink-0 place-items-center rounded-lg', palette.chip)}
            aria-hidden="true"
          >
            <Icon size={15} className={palette.icon} />
          </span>
        ) : null}
      </div>
      <p className="mt-3 break-words font-headline-lg leading-tight tabular-nums text-on-surface">
        {value}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        {trend ? (
          <span
            className={cn(
              'inline-flex items-center gap-0.5 rounded px-1 py-0.5 font-label-xs font-semibold tabular-nums',
              trendPositive
                ? 'bg-success-container text-on-success-container'
                : 'bg-error-container text-on-error-container'
            )}
          >
            {trend.direction === 'up' ? (
              <ArrowUpRight size={11} aria-hidden="true" />
            ) : (
              <ArrowDownRight size={11} aria-hidden="true" />
            )}
            {trend.value}
          </span>
        ) : null}
        {detail ? (
          <p className="font-label-xs leading-snug text-on-surface-variant">{detail}</p>
        ) : null}
      </div>
    </article>
  );
}

export function KpiRow({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('grid gap-3 sm:grid-cols-2 xl:grid-cols-4', className)}>{children}</div>
  );
}
