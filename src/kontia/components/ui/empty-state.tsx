/**
 * EmptyState — estado vacío consistente.
 *
 * Las pantallas alternaban entre un `p` suelto, una caja gris y un placeholder
 * con icono. Este componente usa siempre la misma voz y deja una acción clara.
 */
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/kontia/lib/utils';

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 px-6 py-12 text-center',
        className
      )}
    >
      {Icon ? (
        <span className="mb-1 grid size-10 place-items-center rounded-xl bg-surface-container text-on-surface-variant">
          <Icon size={19} aria-hidden="true" />
        </span>
      ) : null}
      <p className="font-headline-sm text-on-surface">{title}</p>
      {description ? (
        <p className="max-w-[52ch] font-body-sm leading-relaxed text-on-surface-variant">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
