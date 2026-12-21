/**
 * Page — marco tipográfico de una pantalla.
 *
 * Centraliza lo que antes cada página resolvía a mano: eyebrow, título, descripción,
 * acciones y una fila opcional de metadatos. El ancho y el padding viven en
 * `.workspace-content` (index.css), no aquí, para que todas las pantallas alineen.
 */
import type { ReactNode } from 'react';
import { cn } from '@/kontia/lib/utils';

export function Page({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('space-y-6', className)}>{children}</div>;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  meta,
  actions,
  className,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn('flex flex-wrap items-end justify-between gap-x-6 gap-y-3', className)}>
      <div className="min-w-0">
        {eyebrow ? (
          <p className="mb-1 font-label-xs font-semibold uppercase tracking-[0.14em] text-secondary">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="mt-1 font-headline-lg text-on-surface">{title}</h1>
        {description ? (
          <p className="mt-1.5 max-w-[68ch] font-body-sm text-on-surface-variant">{description}</p>
        ) : null}
        {meta ? (
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-label-xs text-on-surface-variant">
            {meta}
          </div>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function SectionHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-center justify-between gap-3', className)}>
      <div className="min-w-0">
        <h2 className="font-headline-sm text-on-surface">{title}</h2>
        {description ? (
          <p className="mt-1 font-body-sm text-on-surface-variant">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
