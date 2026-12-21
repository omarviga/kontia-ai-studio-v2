// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Notificaciones de vencimientos fiscales
 * ---------------------------------------------------------------------------
 * Lógica pura: convierte obligaciones abiertas en notificaciones con severidad y texto, para
 * mostrarlas en el shell (campana) y en cualquier lista. No consulta la base ni presenta nada.
 *
 * Reglas:
 *  · una obligación presentada, pagada o no aplicable deja de notificar;
 *  · la severidad se decide por días respecto de `hoy` (sin horas): vencida, vence hoy o próxima;
 *  · `diasAviso` acota las próximas (por omisión 5 días, igual que el calendario);
 *  · el orden es estable: primero lo más urgente y, a igualdad, la fecha más antigua y la clave.
 */

export type SeveridadVencimiento = 'vencida' | 'vence_hoy' | 'proxima';

/** Estados que ya no requieren recordatorio. */
export const ESTADOS_CUMPLIDOS = ['presentada', 'pagada', 'no_aplica'] as const;

export interface ObligacionAbierta {
  /** Clave estable de la obligación (p. ej. `iva_mensual`). */
  key: string;
  nombre: string;
  /** Fecha ISO `YYYY-MM-DD`. */
  dueDate: string;
  estado?: string;
}

export interface NotificacionVencimiento {
  /** Identidad estable para marcar como vista: `<clave>@<fecha>`. */
  id: string;
  obligationKey: string;
  nombre: string;
  dueDate: string;
  /** Días entre hoy y el vencimiento. Negativo = vencida. */
  dias: number;
  severidad: SeveridadVencimiento;
  mensaje: string;
  /** Ruta interna sugerida para actuar. */
  ruta: string;
}

export interface ResumenVencimientos {
  total: number;
  vencidas: number;
  venceHoy: number;
  proximas: number;
}

export const DIAS_AVISO_POR_OMISION = 5;

/** Días completos entre dos fechas ISO (negativo si `hasta` ya pasó). */
export function diasEntre(desdeIso: string, hastaIso: string): number {
  const desde = aFechaUtc(desdeIso);
  const hasta = aFechaUtc(hastaIso);
  return Math.round((hasta - desde) / 86_400_000);
}

function aFechaUtc(iso: string): number {
  const [anio, mes, dia] = String(iso).slice(0, 10).split('-').map(Number);
  return Date.UTC(anio, mes - 1, dia);
}

function fechaValida(iso: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(iso).slice(0, 10)) && Number.isFinite(aFechaUtc(iso));
}

/** Texto humano de una notificación, sin depender del componente. */
export function mensajeVencimiento(n: {
  severidad: SeveridadVencimiento;
  dias: number;
  nombre: string;
  dueDate: string;
}): string {
  if (n.severidad === 'vencida') {
    const dias = Math.abs(n.dias);
    return `Vencida hace ${dias} día${dias === 1 ? '' : 's'}: ${n.nombre} (${n.dueDate}).`;
  }
  if (n.severidad === 'vence_hoy') return `Vence hoy: ${n.nombre} (${n.dueDate}).`;
  return `Vence en ${n.dias} día${n.dias === 1 ? '' : 's'}: ${n.nombre} (${n.dueDate}).`;
}

/**
 * Deriva las notificaciones de vencimiento.
 * No lanza: las fechas inválidas se descartan para no inventar recordatorios.
 */
export function construirNotificacionesVencimientos(entrada: {
  hoy: string;
  obligaciones: ObligacionAbierta[];
  diasAviso?: number;
}): NotificacionVencimiento[] {
  const aviso = entrada.diasAviso ?? DIAS_AVISO_POR_OMISION;
  const hoy = String(entrada.hoy).slice(0, 10);
  if (!fechaValida(hoy) || !Number.isFinite(aviso) || aviso < 0) return [];

  const resultado: NotificacionVencimiento[] = [];
  for (const o of entrada.obligaciones) {
    if (!o || !o.key || !o.dueDate) continue;
    if ((ESTADOS_CUMPLIDOS as readonly string[]).includes(String(o.estado ?? 'pendiente'))) continue;
    if (!fechaValida(o.dueDate)) continue;
    const dias = diasEntre(hoy, o.dueDate);
    let severidad: SeveridadVencimiento;
    if (dias < 0) severidad = 'vencida';
    else if (dias === 0) severidad = 'vence_hoy';
    else if (dias <= aviso) severidad = 'proxima';
    else continue;
    resultado.push({
      id: `${o.key}@${String(o.dueDate).slice(0, 10)}`,
      obligationKey: o.key,
      nombre: o.nombre,
      dueDate: String(o.dueDate).slice(0, 10),
      dias,
      severidad,
      mensaje: mensajeVencimiento({ severidad, dias, nombre: o.nombre, dueDate: String(o.dueDate).slice(0, 10) }),
      ruta: '/obligaciones',
    });
  }

  const orden: Record<SeveridadVencimiento, number> = { vencida: 0, vence_hoy: 1, proxima: 2 };
  return resultado.sort(
    (a, b) =>
      orden[a.severidad] - orden[b.severidad] ||
      a.dueDate.localeCompare(b.dueDate) ||
      a.obligationKey.localeCompare(b.obligationKey)
  );
}

/** Conteos por severidad para el badge y los encabezados. */
export function resumirVencimientos(
  notificaciones: NotificacionVencimiento[]
): ResumenVencimientos {
  return {
    total: notificaciones.length,
    vencidas: notificaciones.filter((n) => n.severidad === 'vencida').length,
    venceHoy: notificaciones.filter((n) => n.severidad === 'vence_hoy').length,
    proximas: notificaciones.filter((n) => n.severidad === 'proxima').length,
  };
}

/** Notificaciones que el usuario todavía no marcó como vistas. */
export function notificacionesNoVistas(
  notificaciones: NotificacionVencimiento[],
  vistas: string[]
): NotificacionVencimiento[] {
  const conjunto = new Set(vistas);
  return notificaciones.filter((n) => !conjunto.has(n.id));
}
