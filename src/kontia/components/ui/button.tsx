/**
 * Button — primitiva estilo shadcn/ui sobre los tokens de KONTIA.
 *
 * Un solo juego de alturas (28 / 32 / 36 / 40) y un foco visible consistente.
 * Las variantes conservan los nombres que ya usan las pantallas para no tocar
 * su lógica; sólo cambia la presentación.
 */
import type { ButtonHTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/kontia/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-label-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-secondary/30 focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        primary: 'bg-primary text-on-primary hover:bg-[#123347]',
        secondary:
          'border border-outline-variant bg-surface-container-lowest text-on-surface hover:bg-surface-container-low',
        outline:
          'border border-outline-variant bg-transparent text-on-surface hover:border-outline/50 hover:bg-surface-container-low',
        ghost: 'text-on-surface-variant hover:bg-surface-container hover:text-on-surface',
        danger: 'bg-error text-on-error hover:bg-[#951c12]',
      },
      size: {
        xs: 'h-7 px-2 text-[11px]',
        sm: 'h-8 px-2.5 text-[11.5px]',
        default: 'h-8 px-3 text-[12px]',
        lg: 'h-9 px-4 text-[12.5px]',
        icon: 'size-8 p-0',
        'icon-sm': 'size-7 p-0',
      },
    },
    defaultVariants: { variant: 'secondary', size: 'default' },
  }
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, type = 'button', ...props }: ButtonProps) {
  return (
    <button type={type} className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}

export { buttonVariants };
