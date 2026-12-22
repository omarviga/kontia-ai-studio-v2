/**
 * KONTIA — Traducción de errores técnicos a mensajes amigables (encargo 2026-12-22)
 * ---------------------------------------------------------------------------
 * Regla: el usuario nunca ve «column … does not exist», códigos PostgREST ni
 * detalles de esquema. Eso va al registro (console.error + telemetría); en
 * pantalla solo aparece un mensaje corto en español y la opción de reintentar.
 */
import { reportLovableError } from '@/lib/lovable-error-reporting';

export interface ErrorAmigable {
  /** Mensaje para mostrar al usuario (nunca contiene detalle técnico). */
  mensaje: string;
  /** Detalle técnico para el registro. */
  tecnico: string;
}

const RE_PATTERNS: Array<[RegExp, string]> = [
  // column x.y of relation z does not exist / field x does not exist / 'x' is not recognized
  [/[\s,'"`].*(does not exist|is not recognized|relation .* does not exist)/i,
   'La base de datos no tiene alguna columna o tabla esperada.'],
  [/permission denied/i, 'Sin permisos para leer estos datos.'],
  [/row-level security|RLS/i, 'Las reglas de seguridad bloquearon la consulta.'],
  [/Could not find the (table|view|function)/i, 'La tabla o función no está en el esquema expuesto por la API.'],
  [/PGRST\d+/, 'Respuesta inesperada de la API (PostgREST).'],
  [/\b(42[Pp]\d{3}|23[Pp]\d{3})\b/, 'Error de base de datos (código SQLSTATE).'],
  [/JWT expired|invalid claim|token/i, 'Token de sesión inválido o expirado.'],
  [/Failed to fetch|NetworkError|ERR_NETWORK|timeout|timed out/i, 'Fallo de red o tiempo de espera agotado.'],
];

/** Extrae un resumen técnico legible de un error de Supabase/fetch/Error. */
export function detalleTecnico(e: unknown): string {
  if (e == null) return '';
  if (typeof e === 'string') return e;
  const anyErr = e as { message?: string; code?: string; details?: string; hint?: string };
  const partes = [anyErr.message, anyErr.code && `code ${anyErr.code}`, anyErr.details, anyErr.hint]
    .filter(Boolean)
    .join(' · ');
  return partes || String(e);
}

/**
 * Convierte cualquier error en un mensaje apto para el usuario. Si el texto
 * parece técnico (esquema, PostgREST, red), devuelve `mensajeGenerico` y deja
 * el original solo para el registro.
 */
export function errorParaUsuario(e: unknown, mensajeGenerico: string): ErrorAmigable {
  const tecnico = detalleTecnico(e);
  for (const [re, descripcion] of RE_PATTERNS) {
    if (re.test(tecnico)) return { mensaje: mensajeGenerico, tecnico };
  }
  // Errores de validación propios (p. ej. «Código y nombre son obligatorios.»)
  // sí son útiles para el usuario: se muestran tal cual, sin exponer el stack.
  return { mensaje: tecnico || mensajeGenerico, tecnico };
}

/**
 * Registro del fallo: consola + telemetría (si hay ventana). Nunca lanza.
 */
export function registrarError(contexto: string, e: unknown) {
  try {
    console.error(`[KONTIA][${contexto}]`, detalleTecnico(e), e instanceof Error ? e : undefined);
    reportLovableError(e, { context: contexto });
  } catch {
    /* el registro no puede romper la UI */
  }
}
