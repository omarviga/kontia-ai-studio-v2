/**
 * Alert — aviso en línea con tono semántico.
 *
 * Antes cada pantalla componía sus banners con `bg-amber-50 border-amber-200`
 * y variantes. Aquí el contraste y el espaciado se definen una sola vez sobre
 * los tokens `success` / `warning` / `info` / `error`.
 */
import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, OctagonAlert, X } from 'lucide-react';
import { cn } from '@/kontia/lib/utils';

export type AlertTone = 'info' | 'success' | 'warning' | 'danger';

const TONES: Record<AlertTone, { shell: string; title: string; Icon: typeof Info }> = {
  info: {
    shell: 'border-info/25 bg-info-container text-on-info-container',
    title: 'text-on-info-container',
    Icon: Info,
  },
  success: {
    shell: 'border-success/25 bg-success-container text-on-success-container',
    title: 'text-on-success-container',
    Icon: CheckCircle2,
  },
  warning: {
    shell: 'border-warning/25 bg-warning-container text-on-warning-container',
    title: 'text-on-warning-container',
    Icon: AlertTriangle,
  },
  danger: {
    shell: 'border-error/25 bg-error-container text-on-error-container',
    title: 'text-on-error-container',
    Icon: OctagonAlert,
  },
};

export function Alert({
  tone = 'info',
  title,
  children,
  action,
  onDismiss,
  icon,
  className,
}: {
  tone?: AlertTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  icon?: ReactNode;
  className?: string;
}) {
  const palette = TONES[tone];
  const Icon = palette.Icon;
  return (
    <div
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cn(
        'flex items-start gap-2.5 rounded-xl border px-3.5 py-3 font-body-sm',
        palette.shell,
        className
      )}
    >
      <span className="mt-px shrink-0" aria-hidden="true">
        {icon ?? <Icon size={16} />}
      </span>
      <div className="min-w-0 flex-1">
        {title ? <p className={cn('font-label-md font-semibold', palette.title)}>{title}</p> : null}
        {children ? <div className="mt-0.5 leading-relaxed opacity-90">{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Cerrar aviso"
          className="-mr-1 -mt-1 shrink-0 rounded p-1 transition-colors hover:bg-black/5"
        >
          <X size={14} />
        </button>
      ) : null}
    </div>
  );
}
