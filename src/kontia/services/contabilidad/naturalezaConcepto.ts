/**
 * KONTIA — Subtipo del concepto para retenciones (corrección 2026-12-13)
 * ---------------------------------------------------------------------------
 * HALLAZGO QUE ESTO CORRIGE: la versión anterior derivaba `bien`/`servicio` del
 * SEGMENTO del ClaveProdServ (10–69 bien, 70–99 servicio) y lo usaba como
 * autoridad. Eso convertía una señal débil en afirmación fiscal:
 *   · 612 no distingue actividad empresarial de profesional;
 *   · internet (81112100), mantenimiento (73152108), fumigación, monitoreo y
 *     envío en 612 NO disparan 10% de ISR ni 2/3 de IVA automáticamente;
 *   · el catálogo oficial catCFDI 4.0 (52,513 claves) NO trae naturaleza
 *     bien/servicio ni subtipo profesional.
 *
 * DISEÑO NUEVO: el segmento es SOLO una señal para pedir revisión. El subtipo
 * que puede alimentar un faltante viene de una fuente CONFIRMADA:
 *   1. `sat_clave_clasificacion` (consultarClasificaciones) — 149 claves curadas.
 *   2. `cfdi_conceptos.clasificacion_naturaleza` / `naturaleza_confirmada`.
 *   3. Override explícito del contador.
 *
 * Si no hay confirmación, el resultado es `indeterminado` y la UI pide al
 * contador que confirme. Nunca se afirma una retención sin evidencia.
 */

/**
 * Subtipo del concepto, el nivel que las reglas de retención necesitan.
 * `bien` cubre la actividad empresarial RESICO (que también retiene ISR).
 */
export type SubtipoConcepto =
  | 'profesional'
  | 'arrendamiento'
  | 'autotransporte'
  | 'comercial'
  | 'bien'
  | 'indeterminado';

/** Mapea la naturaleza confirmada de la BD al subtipo de retenciones. */
export function subtipoDesdeNaturalezaConfirmada(
  naturaleza: 'bien' | 'servicio' | 'indeterminado' | null | undefined,
): SubtipoConcepto {
  if (naturaleza === 'bien') return 'bien';
  // Un `servicio` confirmado sigue sin decir si es profesional, comercial,
  // arrendamiento o autotransporte: eso lo decide el contador.
  return 'indeterminado';
}

/**
 * Señal de revisión a partir del segmento del ClaveProdServ.
 *
 * IMPORTANTE: esto NO es naturaleza fiscal. Solo indica si vale la pena que el
 * contador revise si el concepto es un servicio. NO debe alimentar severidad
 * `error` en ningún hallazgo.
 */
export function senalRevisionPorSegmento(clave: string | null | undefined): {
  posibleServicio: boolean;
  motivo: string | null;
} {
  const code = String(clave ?? '').trim();
  if (!/^\d{8}$/.test(code)) return { posibleServicio: false, motivo: null };
  const segmento = Number(code.slice(0, 2));
  if (segmento >= 70 && segmento <= 99) {
    return {
      posibleServicio: true,
      motivo:
        'Posible servicio por la clave; confirma si es profesional, comercial, ' +
        'arrendamiento o autotransporte.',
    };
  }
  return { posibleServicio: false, motivo: null };
}

/**
 * Texto honesto para el aviso de revisión cuando el segmento sugiere servicio
 * pero no hay subtipo confirmado.
 */
export const AVISO_SUBTIPO_SIN_CONFIRMAR =
  'La clave sugiere un servicio, pero no hay subtipo confirmado (profesional, ' +
  'comercial, arrendamiento o autotransporte). Sin esa confirmación no se puede ' +
  'afirmar si corresponde retención.';

/** ¿El subtipo permite afirmar una retención de servicios? */
export function subtipoAfirmaRetencion(subtipo: SubtipoConcepto): boolean {
  return subtipo === 'profesional' || subtipo === 'arrendamiento' || subtipo === 'autotransporte';
}

/** ¿El subtipo es de un bien? (relevante para RESICO ISR, que sí retiene bienes) */
export function subtipoEsBien(subtipo: SubtipoConcepto): boolean {
  return subtipo === 'bien';
}
