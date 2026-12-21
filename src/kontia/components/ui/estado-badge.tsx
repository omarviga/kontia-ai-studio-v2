/**
 * EstadoBadge — un solo lugar para traducir estados técnicos y darles color semántico.
 * Verde = listo (validado/conciliado), ámbar = pendiente/borrador, rojo = rechazado, azul = en proceso, gris = cancelado.
 */
import { Badge } from './badge';

export type TonoEstado = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

interface DefinicionEstado {
  etiqueta: string;
  tono: TonoEstado;
}

const ESTADOS: Record<string, DefinicionEstado> = {
  confirmed: { etiqueta: 'Confirmado', tono: 'success' },
  validated: { etiqueta: 'Validado', tono: 'success' },
  reconciled: { etiqueta: 'Conciliado', tono: 'success' },
  ok: { etiqueta: 'Correcto', tono: 'success' },
  pending: { etiqueta: 'Pendiente', tono: 'warning' },
  draft: { etiqueta: 'Borrador', tono: 'warning' },
  provisional: { etiqueta: 'Provisional', tono: 'info' },
  matched: { etiqueta: 'Vinculado', tono: 'info' },
  exported: { etiqueta: 'Exportado', tono: 'info' },
  imported: { etiqueta: 'Importado', tono: 'info' },
  processing: { etiqueta: 'En proceso', tono: 'info' },
  rejected: { etiqueta: 'Rechazado', tono: 'danger' },
  discrepancy: { etiqueta: 'Requiere revisión', tono: 'danger' },
  exception_required: { etiqueta: 'Requiere excepción', tono: 'danger' },
  exception: { etiqueta: 'Con excepción', tono: 'warning' },
  missing: { etiqueta: 'Sin complemento', tono: 'warning' },
  cancelled: { etiqueta: 'Cancelado', tono: 'neutral' },
  canceled: { etiqueta: 'Cancelado', tono: 'neutral' },
  replaced: { etiqueta: 'Reemplazado', tono: 'neutral' },
  closed: { etiqueta: 'Cerrado', tono: 'neutral' },
};

const normalizar = (valor: string): string =>
  String(valor ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

/** Etiqueta humana en español para un estado técnico. */
export function etiquetaEstado(valor: string): string {
  const clave = normalizar(valor);
  if (ESTADOS[clave]) return ESTADOS[clave].etiqueta;
  if (!clave) return 'Sin estado';
  // Fallback legible: snake_case → Palabra(s), sin inventar semántica.
  return clave.split('_').filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}

export function tonoEstado(valor: string): TonoEstado {
  return ESTADOS[normalizar(valor)]?.tono ?? 'neutral';
}

export function EstadoBadge({
  estado,
  prefijo,
  size = 'sm',
  className,
}: {
  estado: string;
  prefijo?: string;
  size?: 'sm' | 'default';
  className?: string;
}) {
  return (
    <Badge variant={tonoEstado(estado)} size={size} className={className} title={String(estado ?? '')}>
      {prefijo ? `${prefijo}: ` : ''}{etiquetaEstado(estado)}
    </Badge>
  );
}
