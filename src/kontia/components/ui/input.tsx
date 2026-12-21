import type { InputHTMLAttributes, SelectHTMLAttributes } from 'react';
import { cn } from '@/kontia/lib/utils';

const BASE =
  'rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

/** Clase compartida para controles que aún no migran al componente. */
export const inputClassName = BASE;

/** Input único del sistema de diseño (sustituye constantes INPUT locales por página). */
export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(BASE, className)} {...props} />;
}

/** Select único del sistema de diseño. */
export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(BASE, className)} {...props}>
      {children}
    </select>
  );
}
