/**
 * Panel — contenedor base de contenido.
 *
 * Una sola superficie para tablas, formularios y resúmenes: borde de 1px,
 * radio de 14px y sombra discreta. Reemplaza la mezcla previa de `rounded-xl`,
 * `rounded-2xl`, `shadow-sm` y bloques sin borde.
 */
import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/kontia/lib/utils';

export function Panel({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <section
      className={cn(
        'overflow-hidden rounded-[14px] border border-outline-variant bg-surface-container-lowest shadow-card',
        className
      )}
      {...props}
    />
  );
}

export function PanelHeader({
  title,
  description,
  actions,
  className,
  children,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-outline-variant/80 px-5 py-3.5',
        className
      )}
    >
      {children ?? (
        <div className="min-w-0">
          {title ? <h2 className="font-headline-sm text-on-surface">{title}</h2> : null}
          {description ? (
            <p className="mt-0.5 font-body-sm text-on-surface-variant">{description}</p>
          ) : null}
        </div>
      )}
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function PanelBody({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('p-5', className)} {...props} />;
}

export function PanelFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 border-t border-outline-variant/80 px-5 py-3',
        className
      )}
      {...props}
    />
  );
}
