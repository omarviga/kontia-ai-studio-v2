// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * Field / Input / Select — controles de formulario.
 *
 * Los formularios usaban etiquetas de 10px y alturas de 28 a 40px sin criterio.
 * Aquí la etiqueta es de 11px, el control de 34px y el mensaje de error comparte
 * el tono del token `error`.
 */
import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { useId } from 'react';
import { cn } from '@/kontia/lib/utils';

export function Field({
  label,
  htmlFor,
  hint,
  error,
  required,
  children,
  className,
}: {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-1', className)}>
      {label ? (
        <label
          htmlFor={htmlFor}
          className="font-label-xs font-medium text-on-surface-variant"
        >
          {label}
          {required ? <span className="ml-0.5 text-error">*</span> : null}
        </label>
      ) : null}
      {children}
      {error ? (
        <p className="font-label-xs text-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="font-label-xs text-on-surface-variant">{hint}</p>
      ) : null}
    </div>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        'h-[34px] w-full rounded-md border border-outline-variant bg-surface-container-lowest px-2.5 font-body-sm text-on-surface outline-none transition-colors placeholder:text-on-surface-variant/60 focus-visible:border-secondary focus-visible:ring-[3px] focus-visible:ring-secondary/15 disabled:opacity-50',
        className
      )}
      {...props}
    />
  );
}

export function Select({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'h-[34px] w-full rounded-md border border-outline-variant bg-surface-container-lowest px-2 font-body-sm text-on-surface outline-none transition-colors focus-visible:border-secondary focus-visible:ring-[3px] focus-visible:ring-secondary/15 disabled:opacity-50',
        className
      )}
      {...props}
    >
      {children}
    </select>
  );
}

/** Variante de campo con label incluido, para formularios nuevos. */
export function LabeledInput({
  label,
  hint,
  error,
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
}) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error} required={props.required}>
      <Input id={id} className={className} {...props} />
    </Field>
  );
}
