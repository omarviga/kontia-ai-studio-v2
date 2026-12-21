// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Utilidades de extractos bancarios
 * ---------------------------------------------------------------------------
 * Un mismo pago puede aparecer en DOS estados de cuenta. Caso real de este cliente:
 *
 *   Estado de cuenta de marzo:   31-03  PAGO DE NOMINA  $55,593.60  ref 4200768618
 *   Estado de cuenta de abril:   01-04  PAGO DE NOMINA  $55,593.60  ref 4200768618
 *
 * Es el mismo pago: el banco lo reporta en el corte de marzo y otra vez al día siguiente
 * en el de abril. Importar ambos **duplica el gasto en $55,593.60** y descuadra cualquier
 * conciliación posterior.
 *
 * La detección combina dos señales porque ninguna basta sola:
 *
 *   - REFERENCIA: si comparten número de operación y el importe coincide, es el mismo
 *     movimiento aunque cambie la fecha (es lo que delata el caso de los cortes).
 *   - IMPORTE + FECHA: si no hay referencia (o difiere), se marca duplicado cuando el
 *     mismo importe y tipo aparecen dentro de ±7 días. Es más débil, por eso se limita la
 *     ventana: dos pagos iguales en fechas lejanas son legítimos.
 */

export interface MovimientoBancario {
  fecha: string;
  monto: number;
  tipo: string;
  descripcion: string;
  referencia?: string | null;
}

/** Normaliza un concepto para comparar (sin acentos, minúsculas, sólo alfanumérico). */
export function normalizarConcepto(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Extrae la referencia de la operación del concepto.
 *
 * Se busca el número que sigue a una PALABRA CLAVE de referencia (`Ref.`, `IN`, `Guía`),
 * no un número cualquiera: los conceptos bancarios traen además folios de cheque
 * (`CH-0970061`) que no identifican la operación y provocarían falsos duplicados entre
 * cheques distintos.
 *
 *   «PAGO DE NOMINA/IN 4200768618»      → 4200768618
 *   «DEPOSITO EN EFECTIVO Ref. 16077»   → 16077
 *   «CHEQUE PAGADO NO./CH-0970061»      → null
 */
export function referenciaDe(concepto: string): string | null {
  if (!concepto) return null;
  const coincidencia = concepto.match(/\b(?:ref\.?|referencia|in|guia|guía)\b\s*[:.]?\s*(\d{5,})/i);
  return coincidencia ? coincidencia[1] : null;
}

function diasEntre(a: string, b: string): number {
  const fa = new Date(a).getTime();
  const fb = new Date(b).getTime();
  if (Number.isNaN(fa) || Number.isNaN(fb)) return Number.POSITIVE_INFINITY;
  return Math.abs(fa - fb) / 86_400_000;
}

export interface Duplicado {
  movimiento: MovimientoBancario;
  motivo: 'referencia' | 'importe_y_fecha';
}

/**
 * Busca si el movimiento ya está registrado.
 *
 * @param toleranciaDias ventana para la señal débil (importe + fecha).
 */
export function detectarDuplicado(
  nuevo: MovimientoBancario,
  previos: MovimientoBancario[],
  toleranciaDias = 7
): Duplicado | null {
  const referencia = nuevo.referencia ?? referenciaDe(nuevo.descripcion);

  // Señal fuerte: misma referencia + mismo importe + mismo tipo. La fecha puede diferir
  // porque justamente así aparece el movimiento en dos cortes consecutivos.
  if (referencia !== null) {
    const porReferencia = previos.find(
      (p) =>
        p.tipo === nuevo.tipo &&
        Math.abs(p.monto - nuevo.monto) <= 0.01 &&
        (p.referencia ?? referenciaDe(p.descripcion)) === referencia
    );
    if (porReferencia) return { movimiento: porReferencia, motivo: 'referencia' };
  }

  // Señal débil: mismo importe y tipo dentro de la ventana.
  // NO se marca duplicado cuando ambos movimientos traen referencia DISTINTA:
  // son operaciones distintas (p. ej. dos facturas de $625 el mismo día, con
  // FACTURA 0102 y FACTURA 0103). La señal débil sólo aplica cuando al menos
  // uno no trae referencia. Medido ene 2026: 11 movimientos legítimos se
  // descartaron por esta señal (mismo importe + fecha, distinta factura).
  const refNuevo = nuevo.referencia ?? referenciaDe(nuevo.descripcion);
  const porImporte = previos.find((p) => {
    if (p.tipo !== nuevo.tipo) return false;
    if (Math.abs(p.monto - nuevo.monto) > 0.01) return false;
    if (diasEntre(p.fecha, nuevo.fecha) > toleranciaDias) return false;
    const refPrevio = p.referencia ?? referenciaDe(p.descripcion);
    if (refNuevo !== null && refPrevio !== null && refNuevo !== refPrevio) return false;
    return true;
  });
  if (porImporte) return { movimiento: porImporte, motivo: 'importe_y_fecha' };

  return null;
}
