/**
 * Badge — estado semántico compacto.
 *
 * Conserva la escala `text-*-800` (contraste alto sobre fondos claros) que
 * valida `test:legibilidad`; sólo se suavizan borde, radio y densidad para que
 * conviva con el resto del sistema.
 *
 * Variantes: success · warning · danger · neutral · info · outline
 */
import type { HTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/kontia/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-[3px] font-label-xs font-semibold leading-none',
  {
    variants: {
      variant: {
        success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
        warning: 'border-amber-200 bg-amber-50 text-amber-800',
        danger: 'border-rose-200 bg-rose-50 text-rose-800',
        info: 'border-sky-200 bg-sky-50 text-sky-800',
        neutral: 'border-outline-variant bg-surface-container text-on-surface-variant',
        outline: 'border-outline-variant bg-transparent text-on-surface',
      },
      size: {
        sm: 'px-2 py-0.5 text-[10px]',
        default: 'px-2 py-[3px]',
      },
    },
    defaultVariants: { variant: 'neutral', size: 'default' },
  }
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, size, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, size }), className)} {...props} />;
}

export { badgeVariants };
