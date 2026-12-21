/**
 * LoadingState / Skeleton — carga uniforme.
 *
 * Evita el salto de layout que producían los textos "Cargando…" de distinto
 * alto. El skeleton conserva el ritmo vertical de la pantalla.
 */
import type { ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { cn } from '@/kontia/lib/utils';

export function LoadingState({
  label = 'Cargando…',
  className,
}: {
  label?: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'flex items-center justify-center gap-2 px-4 py-10 font-body-sm text-on-surface-variant',
        className
      )}
    >
      <LoaderCircle size={16} className="animate-spin text-secondary" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('block animate-pulse rounded-md bg-surface-container-high', className)}
    />
  );
}
