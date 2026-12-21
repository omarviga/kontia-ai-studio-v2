// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Interpretación de los listados 69-B (Art. 69-B CFF)
 * ---------------------------------------------------------------------------
 * Lógica PURA y portable (sin Deno ni Node) para poder probarla localmente con
 * el archivo real del SAT antes de desplegarla.
 *
 * MODELO REAL DEL ARCHIVO (verificado el 2026-10-15)
 * El SAT publica UN archivo completo, no tres listados:
 *   http://omawww.sat.gob.mx/cifras_sat/Documents/Listado_Completo_69-B.csv
 * 4.5 MB · 14 247 filas · 14 054 RFCs · latin-1 (no UTF-8).
 *
 * La columna "Situación del contribuyente" toma estos valores (medidos):
 *     Definitivo          11 197
 *     Sentencia Favorable  1 635
 *     Presunto               970
 *     Desvirtuado            340
 *
 * CONSECUENCIA DE DISEÑO
 * El diseño original modelaba tres booleanos (definitivo/presunto/desvirtuado).
 * Con el archivo real eso es insuficiente por dos motivos:
 *   1. Faltan "Sentencia Favorable" y "Desvirtuado" como estados de cierre.
 *   2. Un RFC puede aparecer VARIAS veces con situaciones distintas a lo largo
 *      del tiempo (Presunto -> Definitivo, o Presunto -> Desvirtuado). Hay que
 *      resolver por la publicación MÁS RECIENTE, no por "¿aparece en alguna?".
 *      Marcar como 69-B a un contribuyente que desvirtuó la presunción es un
 *      falso positivo con consecuencias legales.
 */

/** Situaciones posibles, de peor a mejor. */
export type Situacion69B =
  | 'definitivo'
  | 'presunto'
  | 'desvirtuado'
  | 'sentencia_favorable';

export const SITUACIONES_CONOCIDAS: Record<string, Situacion69B> = {
  definitivo: 'definitivo',
  presunto: 'presunto',
  desvirtuado: 'desvirtuado',
  'sentencia favorable': 'sentencia_favorable',
};

/** Riesgo asociado a cada situación. Mayor = peor. */
export const RIESGO_POR_SITUACION: Record<Situacion69B, number> = {
  definitivo: 100,
  presunto: 70,
  desvirtuado: 0,
  sentencia_favorable: 0,
};

export interface Fila69B {
  rfc: string;
  nombre: string;
  situacion: Situacion69B;
  /** Texto original de la situación, sin normalizar. */
  situacionOriginal: string;
  fechaPublicacion: string | null;
  oficio: string | null;
}

export interface Resultado69B {
  rfc: string;
  /** true sólo si la situación VIGENTE es Definitivo. */
  definitivo: boolean;
  /** true sólo si la situación VIGENTE es Presunto. */
  presunto: boolean;
  /**
   * true si en algún momento estuvo en los listados, aunque ya haya desvirtuado
   * o ganado sentencia. Es información histórica: NO implica riesgo actual.
   */
  estuvoEnListados: boolean;
  /** Situación vigente (la de la publicación más reciente). null si no aparece. */
  situacionVigente: Situacion69B | null;
  /** Fecha de la publicación que fija la situación vigente. */
  fechaVigente: string | null;
  /** Todas las apariciones, de la más reciente a la más antigua. */
  historial: Fila69B[];
  /** Puntaje de riesgo 0-100 derivado de la situación vigente. */
  riesgo: number;
  /** Frase para mostrar al usuario, en lenguaje claro. */
  explicacion: string;
}

/**
 * Normaliza el texto de situación del SAT a un valor conocido.
 * Se normalizan acentos y mayúsculas porque el archivo viene en latin-1 y las
 * cabeceras/valores cambian de redacción entre publicaciones.
 */
export function normalizarSituacion(texto: string): Situacion69B | null {
  const limpio = texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  return SITUACIONES_CONOCIDAS[limpio] ?? null;
}

/**
 * Resuelve el estado vigente de un RFC a partir de sus apariciones.
 *
 * @param rfc RFC consultado (se normaliza a mayúsculas).
 * @param filas Todas las filas conocidas de ese RFC (cualquier orden).
 */
export function evaluar69B(rfc: string, filas: Fila69B[]): Resultado69B {
  const objetivo = rfc.trim().toUpperCase();
  const propias = filas.filter((f) => f.rfc.toUpperCase() === objetivo);

  if (propias.length === 0) {
    return {
      rfc: objetivo,
      definitivo: false,
      presunto: false,
      estuvoEnListados: false,
      situacionVigente: null,
      fechaVigente: null,
      historial: [],
      riesgo: 0,
      explicacion: 'Sin registro en los listados del Artículo 69-B del CFF.',
    };
  }

  // Orden por fecha de publicación descendente. Las filas sin fecha van al final
  // porque no permiten afirmar cuál es la más reciente.
  const ordenadas = [...propias].sort((a, b) => {
    if (a.fechaPublicacion === b.fechaPublicacion) return 0;
    if (a.fechaPublicacion === null) return 1;
    if (b.fechaPublicacion === null) return -1;
    return a.fechaPublicacion < b.fechaPublicacion ? 1 : -1;
  });

  const vigente = ordenadas[0];
  const riesgo = RIESGO_POR_SITUACION[vigente.situacion];

  const explicaciones: Record<Situacion69B, string> = {
    definitivo:
      'El contribuyente está en el listado DEFINITIVO del Artículo 69-B del CFF. ' +
      'Sus comprobantes fiscales no producen efecto fiscal alguno.',
    presunto:
      'El contribuyente está en el listado de PRESUNTOS del Artículo 69-B del CFF. ' +
      'Está dentro del plazo para desvirtuar la presunción; conviene revisar antes de operar.',
    desvirtuado:
      'El contribuyente DESVIRTUÓ la presunción del Artículo 69-B del CFF. ' +
      'Su situación actual es regular; la aparición histórica no implica riesgo.',
    sentencia_favorable:
      'El contribuyente obtuvo SENTENCIA FAVORABLE respecto del Artículo 69-B del CFF. ' +
      'Su situación actual es regular.',
  };

  return {
    rfc: objetivo,
    definitivo: vigente.situacion === 'definitivo',
    presunto: vigente.situacion === 'presunto',
    estuvoEnListados: true,
    situacionVigente: vigente.situacion,
    fechaVigente: vigente.fechaPublicacion,
    historial: ordenadas,
    riesgo,
    explicacion: explicaciones[vigente.situacion],
  };
}
