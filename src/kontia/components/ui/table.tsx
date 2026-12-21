/**
 * Table — primitivas de tabla densa.
 *
 * Mantiene `table-fixed` y el contenedor con scroll horizontal (candado
 * `test:tablas`). La cabecera es sticky dentro del contenedor, las cifras se
 * alinean a la derecha y las filas bajaron de 19px a 12px de padding vertical
 * para mostrar más datos sin perder legibilidad.
 */
import type {
  HTMLAttributes,
  TdHTMLAttributes,
  ThHTMLAttributes,
} from 'react';
import { cn } from '@/kontia/lib/utils';

export function Table({ className, ...props }: HTMLAttributes<HTMLTableElement>) {
  return (
    <div className="w-full overflow-x-auto">
      <table className={cn('w-full table-fixed border-collapse text-left', className)} {...props} />
    </div>
  );
}

export function TableHeader({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <thead
      className={cn(
        'sticky top-0 z-10 bg-surface-container-low shadow-[inset_0_-1px_0_var(--color-outline-variant)]',
        className
      )}
      {...props}
    />
  );
}

export function TableBody({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn('divide-y divide-outline-variant/60', className)} {...props} />;
}

export function TableRow({ className, ...props }: HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr className={cn('transition-colors hover:bg-surface-container-low/70', className)} {...props} />
  );
}

export function TableHead({ className, scope = 'col', ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      scope={scope}
      // Sin `whitespace-nowrap`: un header largo fuerza ancho mínimo y desborda en pantallas
      // angostas. Con `table-fixed` el texto debe poder partirse.
      className={cn(
        'px-3 py-2 font-label-xs font-semibold uppercase tracking-[0.04em] leading-tight text-on-surface-variant',
        className
      )}
      {...props}
    />
  );
}

export function TableCell({ className, ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td className={cn('px-3 py-2 align-middle font-body-sm text-on-surface', className)} {...props} />
  );
}

export function TableCaption({ className, ...props }: HTMLAttributes<HTMLTableCaptionElement>) {
  return (
    <caption className={cn('mt-2 font-label-xs text-on-surface-variant', className)} {...props} />
  );
}
