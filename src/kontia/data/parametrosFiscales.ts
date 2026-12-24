/**
 * KONTIA — Parámetros fiscales por ejercicio (2026 y 2027)
 * ---------------------------------------------------------------------------
 * Fuente única de verdad para tarifas ISR (Anexo 8 RMF), salarios mínimos
 * (CONASAMI/DOF), UMA (INEGI/DOF), subsidio para el empleo (DOF) y cuotas
 * patronales CEAV (reforma LSS DOF 16/12/2020).
 *
 * Política de transparencia:
 * - Ningún valor aún no publicado en el DOF se inventa.
 * - Cada bloque declara su estado real de publicación (`oficial`,
 *   `sin_cambio_art152` o `pendiente_dof`) para que las pantallas y auditorías
 *   informen al contador con precisión.
 */

export type EjercicioFiscalSoportado = 2026 | 2027;

export type EstadoPublicacionParametro =
  | "oficial"
  | "sin_cambio_art152"
  | "pendiente_dof";

export interface BloqueSalarioMinimo {
  general: number;
  zlfn: number;
  estado: EstadoPublicacionParametro;
  fuente: string;
}

export interface BloqueUmaEjercicio {
  /** Valor vigente durante enero (corresponde a la UMA del ejercicio previo). */
  eneroDiaria: number;
  eneroMensual: number;
  eneroFuente: string;
  /** Valor vigente de febrero a diciembre (null si INEGI aún no la publica). */
  generalDiaria: number | null;
  generalMensual: number | null;
  generalEstado: EstadoPublicacionParametro;
  generalFuente: string;
}

export interface BloqueSubsidioEjercicio {
  /** `false` mientras el decreto DOF del ejercicio esté pendiente de publicación. */
  configurado: boolean;
  estado: EstadoPublicacionParametro;
  fuente: string;
  /** Tope de referencia de ingresos mensuales gravables para el decreto vigente. */
  limiteMensualReferencia: number;
  enero: {
    umaMensual: number;
    porcentaje: number;
    montoMensual: number;
  } | null;
  general: {
    umaMensual: number;
    porcentaje: number;
    montoMensual: number;
  } | null;
}

export interface BloqueTarifaIsr {
  estado: EstadoPublicacionParametro;
  fuente: string;
  nota?: string;
}

export interface ParametrosFiscalesEjercicio {
  ejercicio: EjercicioFiscalSoportado;
  salariosMinimos: BloqueSalarioMinimo;
  uma: BloqueUmaEjercicio;
  subsidio: BloqueSubsidioEjercicio;
  tarifaIsrAnexo8: BloqueTarifaIsr;
  ceavPatronal: readonly [number, number, number, number, number, number, number, number];
  ceavEstado: EstadoPublicacionParametro;
  ceavFuente: string;
}

export const PARAMETROS_FISCALES_POR_EJERCICIO: Readonly<
  Record<EjercicioFiscalSoportado, ParametrosFiscalesEjercicio>
> = {
  2026: {
    ejercicio: 2026,
    salariosMinimos: {
      general: 315.04,
      zlfn: 440.87,
      estado: "oficial",
      fuente: "Resolución CONASAMI publicada en DOF el 09/12/2025.",
    },
    uma: {
      eneroDiaria: 113.14,
      eneroMensual: 3439.46,
      eneroFuente: "UMA 2025 INEGI (vigente hasta el 31 de enero de 2026).",
      generalDiaria: 117.31,
      generalMensual: 3566.22,
      generalEstado: "oficial",
      generalFuente: "UMA 2026 INEGI (vigente del 1 de febrero de 2026 al 31 de enero de 2027).",
    },
    subsidio: {
      configurado: true,
      estado: "oficial",
      fuente: "Decreto de subsidio para el empleo, DOF 31/12/2025.",
      limiteMensualReferencia: 11492.66,
      enero: {
        umaMensual: 3439.46,
        porcentaje: 0.1559,
        montoMensual: 536.21,
      },
      general: {
        umaMensual: 3566.22,
        porcentaje: 0.1502,
        montoMensual: 535.65,
      },
    },
    tarifaIsrAnexo8: {
      estado: "oficial",
      fuente: "Anexo 8 RMF 2026, DOF 28/12/2025.",
    },
    ceavPatronal: [3.15, 3.676, 4.851, 5.556, 6.026, 6.361, 6.613, 7.513],
    ceavEstado: "oficial",
    ceavFuente: "Reforma LSS (DOF 16/12/2020), escalón 2026.",
  },
  2027: {
    ejercicio: 2027,
    salariosMinimos: {
      general: 348.12,
      zlfn: 462.91,
      estado: "oficial",
      fuente: "Resolución CONASAMI 2027 (vigente desde el 1 de enero de 2027).",
    },
    uma: {
      eneroDiaria: 117.31,
      eneroMensual: 3566.22,
      eneroFuente: "UMA 2026 INEGI (legalmente vigente hasta el 31 de enero de 2027).",
      generalDiaria: null,
      generalMensual: null,
      generalEstado: "pendiente_dof",
      generalFuente:
        "UMA 2027 pendiente de publicación por INEGI (enero de 2027; entra en vigor el 1 de febrero de 2027).",
    },
    subsidio: {
      configurado: false,
      estado: "pendiente_dof",
      fuente: "Decreto de subsidio para el empleo 2027 pendiente de publicación en DOF.",
      limiteMensualReferencia: 11492.66,
      enero: null,
      general: null,
    },
    tarifaIsrAnexo8: {
      estado: "sin_cambio_art152",
      fuente:
        "Tarifa Art. 96 / Anexo 8 sin cambio respecto a 2026 (inflación acumulada < 10%, Art. 152 LISR); confirmar publicación final del Anexo 8 RMF 2027 en DOF.",
      nota: "Se aplica la tarifa 2026 porque la inflación acumulada no rebasó el 10% del Art. 152 LISR; confirma el Anexo 8 RMF 2027 cuando se publique en DOF.",
    },
    ceavPatronal: [3.15, 3.807, 5.276, 6.157, 6.745, 7.164, 7.479, 8.603],
    ceavEstado: "oficial",
    ceavFuente: "Reforma LSS (DOF 16/12/2020), escalón 2027.",
  },
};

export const EJERCICIOS_FISCALES_SOPORTADOS: readonly EjercicioFiscalSoportado[] = [2026, 2027];

export function esEjercicioSoportado(anio: number): anio is EjercicioFiscalSoportado {
  return anio === 2026 || anio === 2027;
}

export function extraerEjercicioDeFecha(fechaIso: string | null | undefined): number | null {
  const coincidencia = /^(\d{4})-(\d{2})/.exec((fechaIso ?? "").trim());
  if (!coincidencia) return null;
  const anio = Number(coincidencia[1]);
  return Number.isFinite(anio) ? anio : null;
}

export function obtenerParametrosEjercicio(
  anio: EjercicioFiscalSoportado,
): ParametrosFiscalesEjercicio {
  return PARAMETROS_FISCALES_POR_EJERCICIO[anio];
}

export interface UmaResuelta {
  diaria: number;
  mensual: number;
  provisional: boolean;
  estado: EstadoPublicacionParametro;
  nota: string;
}

/**
 * Resuelve la UMA aplicable a una fecha ISO (`YYYY-MM-DD`).
 * En enero de cada ejercicio aplica la UMA del año anterior (Art. 5 Ley UMA).
 * Si la UMA feb–dic aún no se publica en DOF (ej. 2027 antes de enero 2027),
 * conserva la última UMA oficial como referencia provisional y lo advierte.
 */
export function resolverUmaParaFecha(fechaIso: string): UmaResuelta {
  const coincidencia = /^(\d{4})-(\d{2})/.exec(fechaIso.trim());
  const anio = coincidencia ? Number(coincidencia[1]) : 2026;
  const mes = coincidencia ? coincidencia[2] : "01";
  const params = esEjercicioSoportado(anio)
    ? PARAMETROS_FISCALES_POR_EJERCICIO[anio]
    : PARAMETROS_FISCALES_POR_EJERCICIO[2026];

  if (mes === "01") {
    return {
      diaria: params.uma.eneroDiaria,
      mensual: params.uma.eneroMensual,
      provisional: false,
      estado: "oficial",
      nota: params.uma.eneroFuente,
    };
  }

  if (params.uma.generalDiaria !== null && params.uma.generalMensual !== null) {
    return {
      diaria: params.uma.generalDiaria,
      mensual: params.uma.generalMensual,
      provisional: false,
      estado: params.uma.generalEstado,
      nota: params.uma.generalFuente,
    };
  }

  return {
    diaria: params.uma.eneroDiaria,
    mensual: params.uma.eneroMensual,
    provisional: true,
    estado: "pendiente_dof",
    nota: `${params.uma.generalFuente} Se usa provisionalmente la UMA anterior ($${params.uma.eneroDiaria.toFixed(2)} diarios).`,
  };
}

export interface SubsidioResuelto {
  configurado: boolean;
  esEnero: boolean;
  umaMensual: number | null;
  porcentaje: number | null;
  montoMensual: number | null;
  limiteMensualReferencia: number;
  estado: EstadoPublicacionParametro;
  fuente: string;
}

export function resolverSubsidioParaFecha(
  anio: EjercicioFiscalSoportado,
  fechaIso?: string | null,
): SubsidioResuelto {
  const params = PARAMETROS_FISCALES_POR_EJERCICIO[anio];
  const mesMatch = /^\d{4}-(\d{2})/.exec((fechaIso ?? "").trim());
  const esEnero = mesMatch?.[1] === "01";

  if (!params.subsidio.configurado) {
    return {
      configurado: false,
      esEnero,
      umaMensual: null,
      porcentaje: null,
      montoMensual: null,
      limiteMensualReferencia: params.subsidio.limiteMensualReferencia,
      estado: params.subsidio.estado,
      fuente: params.subsidio.fuente,
    };
  }

  const tramo = esEnero ? params.subsidio.enero : params.subsidio.general;
  return {
    configurado: Boolean(tramo),
    esEnero,
    umaMensual: tramo?.umaMensual ?? null,
    porcentaje: tramo?.porcentaje ?? null,
    montoMensual: tramo?.montoMensual ?? null,
    limiteMensualReferencia: params.subsidio.limiteMensualReferencia,
    estado: params.subsidio.estado,
    fuente: params.subsidio.fuente,
  };
}
