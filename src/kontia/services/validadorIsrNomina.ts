/**
 * KONTIA — Validación automatizada de retenciones de ISR de nómina frente al Anexo 8 de la RMF
 * -----------------------------------------------------------------------------------------
 * Compara el ISR retenido declarado en los recibos de nómina frente a las tarifas oficiales
 * vigentes del Anexo 8 de la RMF para periodicidad diaria, semanal, decenal, catorcenal, quincenal y mensual.
 */

import {
  esEjercicioSoportado,
  extraerEjercicioDeFecha,
  resolverSubsidioParaFecha,
} from '../data/parametrosFiscales';
import { PeriodicidadNomina } from './simuladorNomina';

const TASAS_ISR = [1.92, 6.4, 10.88, 16, 17.92, 21.36, 23.52, 30, 32, 34, 35];

// Anexo 8 RMF 2026 — Tarifas (Límite inferior y Cuota fija)
const TARIFAS_RMF: Record<PeriodicidadNomina, Array<[number, number]>> = {
  // Apartado B, Fracción I — 1 día (DOF 28/12/2025)
  diario: [
    [0.01, 0],
    [27.79, 0.53],
    [235.82, 13.85],
    [414.42, 33.28],
    [481.74, 44.05],
    [576.77, 61.08],
    [1163.26, 186.35],
    [1833.45, 343.98],
    [3500.36, 844.05],
    [4667.14, 1217.42],
    [14001.39, 4391.07],
  ],
  // Apartado B, Fracción II — 7 días (semanal)
  semanal: [
    [0.01, 0],
    [194.47, 3.71],
    [1650.68, 96.95],
    [2900.88, 232.96],
    [3372.12, 308.35],
    [4037.33, 427.56],
    [8142.76, 1304.45],
    [12834.09, 2407.86],
    [24502.46, 5908.35],
    [32669.92, 8521.94],
    [98009.67, 30737.49],
  ],
  // Apartado B, Fracción III — 10 días (decenal, DOF 28/12/2025)
  decenal: [
    [0.01, 0],
    [277.81, 5.30],
    [2358.11, 138.50],
    [4144.11, 332.80],
    [4817.31, 440.50],
    [5767.61, 610.80],
    [11632.51, 1863.50],
    [18334.41, 3439.80],
    [35003.51, 8440.50],
    [46671.31, 12174.20],
    [140013.81, 43910.70],
  ],
  // Tarifa catorcenal — 14 días (B.II × 2, conforme al Art. 96 LISR)
  catorcenal: [
    [0.01, 0],
    [388.93, 7.42],
    [3301.35, 193.90],
    [5801.75, 465.92],
    [6744.23, 616.70],
    [8074.65, 855.12],
    [16285.51, 2608.90],
    [25668.17, 4815.72],
    [49004.91, 11816.70],
    [65339.83, 17043.88],
    [196019.33, 61474.98],
  ],
  // Apartado B, Fracción IV — 15 días (quincenal)
  quincenal: [
    [0.01, 0],
    [416.71, 7.95],
    [3537.16, 207.75],
    [6216.16, 499.20],
    [7225.96, 660.75],
    [8651.41, 916.20],
    [17448.76, 2795.25],
    [27501.61, 5159.70],
    [52505.26, 12660.75],
    [70006.96, 18261.30],
    [210020.71, 65866.05],
  ],
  // Apartado B, Fracción V — mensual
  mensual: [
    [0.01, 0],
    [844.60, 16.22],
    [7168.52, 420.95],
    [12598.03, 1011.68],
    [14644.65, 1339.14],
    [17533.65, 1856.84],
    [35362.84, 5665.16],
    [55736.69, 10457.09],
    [106410.51, 25659.23],
    [141880.67, 37009.69],
    [425642, 133488.54],
  ],
};

export const SECCION_ANEXO8_RMF: Record<PeriodicidadNomina, string> = {
  diario: 'B.I (diaria, 1 día)',
  semanal: 'B.II (semanal, 7 días)',
  decenal: 'B.III (decenal, 10 días)',
  catorcenal: 'B.II × 2 (catorcenal, 14 días)',
  quincenal: 'B.IV (quincenal, 15 días)',
  mensual: 'B.V (mensual)',
};

/**
 * Decreto que otorga el subsidio para el empleo (DOF 31/12/2025, ejercicio 2026).
 * Tope mensual de ingresos gravables: $11,492.66 MXN.
 * Enero 2026 (transitorio): 15.59% de la UMA mensual vigente en 2025 ($3,439.46 → $536.21).
 * Feb–Dic 2026 (general): 15.02% de la UMA mensual 2026 ($3,566.22 → $535.65).
 */
export const SUBSIDIO_EMPLEO_2026 = {
  limiteMensualIngresos: 11492.66,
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
} as const;

export const DIAS_POR_PERIODICIDAD: Record<PeriodicidadNomina, number> = {
  diario: 1,
  semanal: 7,
  decenal: 10,
  catorcenal: 14,
  quincenal: 15,
  mensual: 30,
};

export interface CalculoSubsidioEmpleo {
  aplica: boolean;
  esEnero: boolean;
  umaMensual: number;
  porcentajeUma: number;
  diasPeriodo: number;
  ingresoMensualEquivalente: number;
  limiteMensual: number;
  subsidioMensual: number;
  subsidioTeoricoPeriodo: number;
  subsidioAplicable: number;
  isrAntesSubsidio: number;
  isrNetoAPagar: number;
  fundamento: string;
}

export type CodigoAlertaIsr =
  | 'cancelado'
  | 'periodicidad_aproximada'
  | 'base_inferida'
  | 'isr_respaldo'
  | 'descuadre_deducciones'
  | 'subsidio_aplicado'
  | 'subsidio_omitido'
  | 'subsidio_excede_limite'
  | 'sin_deduccion_isr';

export interface AlertaValidacionIsr {
  codigo: CodigoAlertaIsr;
  severidad: 'info' | 'warning' | 'error';
  mensaje: string;
}

export interface DeduccionAsociadaValidacion {
  code: string;
  description: string;
  amount: number;
  category: 'ISR' | 'IMSS' | 'INFONAVIT' | 'OTRO';
}

export interface OtroPagoAsociadoValidacion {
  code: string;
  description: string;
  amount: number;
}

export interface ReciboParaValidacionIsr {
  id: string;
  uuid?: string;
  numEmpleado?: string;
  nombre: string;
  rfc?: string;
  baseGravada: number;
  periodicidad: PeriodicidadNomina;
  isrDeclarado: number;
  fechaPago?: string;
  periodicidadOriginal?: string | undefined;
  periodicidadExacta?: boolean | undefined;
  estatusSat?: string | undefined;
  exento?: number | undefined;
  imssObrero?: number | undefined;
  infonavit?: number | undefined;
  otrasDeducciones?: number | undefined;
  totalDeduccionesCfdi?: number | undefined;
  sumaDeduccionesDetalle?: number | undefined;
  subsidioEmpleo?: number | undefined;
  fuenteIsr?: 'deduccion_002' | 'respaldo_taxes_withheld' | 'ninguno' | undefined;
  fuenteGravado?: 'cfdi_total_gravado' | 'suma_percepciones' | 'fallback_percepciones' | 'cero' | undefined;
  deduccionesDetalle?: DeduccionAsociadaValidacion[] | undefined;
  otrosPagosDetalle?: OtroPagoAsociadoValidacion[] | undefined;
  esManual?: boolean | undefined;
}

export interface ResultadoValidacionIsrItem {
  id: string;
  uuid?: string | undefined;
  numEmpleado?: string | undefined;
  nombre: string;
  rfc?: string | undefined;
  fechaPago?: string | undefined;
  baseGravada: number;
  exento: number;
  periodicidad: PeriodicidadNomina;
  periodicidadOriginal?: string | undefined;
  periodicidadExacta: boolean;
  estatusSat: string;
  cancelado: boolean;
  isrDeclarado: number;
  isrEsperado: number; // ISR bruto conforme a tarifa Anexo 8 (antes de subsidio)
  subsidioTeorico: number;
  subsidioEsperado: number; // Subsidio al empleo UMA 2026 topado al ISR bruto
  subsidioAplica: boolean;
  ingresoMensualEquivalente: number;
  isrNetoEsperado: number; // max(0, isrEsperado - subsidioEsperado)
  diferencia: number; // declarado - isrNetoEsperado (+ exceso, - faltante)
  subsidioEmpleo: number; // Subsidio reportado en Otros Pagos del CFDI
  isrNetoTrasSubsidio: number;
  imssObrero: number;
  infonavit: number;
  otrasDeducciones: number;
  totalDeduccionesCfdi: number;
  sumaDeduccionesDetalle: number;
  diferenciaDeducciones: number;
  fuenteIsr: 'deduccion_002' | 'respaldo_taxes_withheld' | 'ninguno';
  fuenteGravado: 'cfdi_total_gravado' | 'suma_percepciones' | 'fallback_percepciones' | 'cero';
  deduccionesDetalle: DeduccionAsociadaValidacion[];
  otrosPagosDetalle: OtroPagoAsociadoValidacion[];
  alertas: AlertaValidacionIsr[];
  esManual: boolean;
  estado: 'correcto' | 'faltante' | 'exceso';
  tasaAplicada: number;
  limiteInferior: number;
  cuotaFija: number;
  fundamento: string;
}

export interface ReporteValidacionIsr {
  totalEvaluados: number;
  totalCorrectos: number;
  totalConDiferencia: number;
  totalConAlertas: number;
  totalCancelados: number;
  totalDescuadresDeducciones: number;
  sumaIsrDeclarado: number;
  sumaIsrEsperado: number; // Suma ISR bruto Anexo 8
  sumaSubsidioEsperado: number; // Suma Subsidio UMA 2026 aplicable
  sumaIsrNetoEsperado: number; // Suma ISR neto esperado tras subsidio
  diferenciaNeta: number; // sumaIsrDeclarado - sumaIsrNetoEsperado
  sumaSubsidioEmpleo: number; // Suma Subsidio declarado en CFDI
  sumaImssObrero: number;
  sumaInfonavit: number;
  sumaOtrasDeducciones: number;
  sumaDeduccionesCfdi: number;
  detalles: ResultadoValidacionIsrItem[];
}

export interface RenglonTarifaAnexo8 {
  rango: number;
  limiteInferior: number;
  limiteSuperior: number | null;
  cuotaFija: number;
  tasaMarginal: number;
}

export interface PasoAuditoriaIsr {
  numero: number;
  titulo: string;
  formula: string;
  valores: string;
  resultado: string;
  nota?: string;
}

export interface DesgloseIsrAnexo8 {
  periodicidad: PeriodicidadNomina;
  rangoIndex: number; // 1-indexed
  baseGravada: number;
  limiteInferior: number;
  limiteSuperior: number | null;
  excedente: number;
  tasaMarginal: number;
  impuestoMarginal: number;
  cuotaFija: number;
  isrEsperado: number; // ISR bruto de tarifa Anexo 8
  subsidio: CalculoSubsidioEmpleo;
  isrNetoEsperado: number; // ISR neto esperado tras subsidio UMA 2026
  tasaEfectiva: number; // Sobre ISR neto esperado
  isrDeclarado: number | null;
  diferencia: number | null; // isrDeclarado - isrNetoEsperado
  estado: 'correcto' | 'faltante' | 'exceso' | null;
  tolerancia: number;
  fundamento: string;
  pasos: PasoAuditoriaIsr[];
}

export const TOLERANCIA_ISR_PESOS = 0.5;

const fmtMxn = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 2 });

function redondear2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Devuelve la tabla completa del Anexo 8 RMF para la periodicidad indicada
 * con límites inferior/superior, cuota fija y tasa marginal.
 */
export function obtenerTablaIsrAnexo8(periodicidad: PeriodicidadNomina): RenglonTarifaAnexo8[] {
  const tabla = TARIFAS_RMF[periodicidad] ?? TARIFAS_RMF.mensual;
  return tabla.map(([limiteInferior, cuotaFija], idx) => {
    const siguiente = tabla[idx + 1];
    return {
      rango: idx + 1,
      limiteInferior,
      limiteSuperior: siguiente ? redondear2(siguiente[0] - 0.01) : null,
      cuotaFija,
      tasaMarginal: TASAS_ISR[idx] ?? 0,
    };
  });
}

/**
 * Tablas completas estructuradas del Anexo 8 RMF 2026 (DOF 28/12/2025)
 * para consulta directa por periodicidad (diario, semanal, decenal, catorcenal,
 * quincenal y mensual).
 */
export const TARIFAS_ISR_ANEXO8_2026: Readonly<Record<PeriodicidadNomina, ReadonlyArray<RenglonTarifaAnexo8>>> = {
  diario: obtenerTablaIsrAnexo8('diario'),
  semanal: obtenerTablaIsrAnexo8('semanal'),
  decenal: obtenerTablaIsrAnexo8('decenal'),
  catorcenal: obtenerTablaIsrAnexo8('catorcenal'),
  quincenal: obtenerTablaIsrAnexo8('quincenal'),
  mensual: obtenerTablaIsrAnexo8('mensual'),
};

/**
 * Normaliza la periodicidad proveniente de CFDI Nómina 1.2 (clave SAT o etiqueta)
 * a una de las tarifas soportadas por el validador Anexo 8 RMF.
 */
export function mapearPeriodicidadNomina(valor: string | null | undefined): {
  periodicidad: PeriodicidadNomina;
  exacta: boolean;
} {
  const limpio = (valor ?? '').trim().toLowerCase();
  if (limpio === '01' || limpio.includes('diari')) {
    return { periodicidad: 'diario', exacta: true };
  }
  if (limpio === '02' || limpio.includes('seman')) {
    return { periodicidad: 'semanal', exacta: true };
  }
  if (limpio === '10' || limpio.includes('decen')) {
    return { periodicidad: 'decenal', exacta: true };
  }
  if (limpio === '03' || limpio.includes('catorc')) {
    return { periodicidad: 'catorcenal', exacta: true };
  }
  if (limpio === '04' || limpio.includes('quinc')) {
    return { periodicidad: 'quincenal', exacta: true };
  }
  if (limpio === '05' || limpio.includes('mens')) {
    return { periodicidad: 'mensual', exacta: true };
  }
  return { periodicidad: 'quincenal', exacta: false };
}

export function calcularIsrAnexo8(baseGravada: number, periodicidad: PeriodicidadNomina): {
  isrEsperado: number;
  tasa: number;
  limite: number;
  fija: number;
} {
  const tabla = TARIFAS_RMF[periodicidad] ?? TARIFAS_RMF.mensual;
  const base = Math.max(0, baseGravada);
  const indice = tabla.reduce((ultimo, [limite], index) => (base >= limite ? index : ultimo), 0);
  const fila = tabla[indice] ?? tabla[0] ?? [0.01, 0];
  const [limite, fija] = fila;
  const tasa = TASAS_ISR[indice] ?? TASAS_ISR[0] ?? 0;
  const marginal = (base - limite) * (tasa / 100);
  const isrEsperado = redondear2(fija + marginal);
  return { isrEsperado, tasa, limite, fija };
}

/**
 * Calcula el Subsidio para el Empleo conforme al Decreto DOF 31/12/2025 (ejercicio 2026):
 * - Límite mensual de ingresos gravables: $11,492.66 MXN.
 * - Enero 2026 (transitorio): 15.59% UMA mensual 2025 ($3,439.46 → $536.21).
 * - Feb–Dic 2026 (general): 15.02% UMA mensual 2026 ($3,566.22 → $535.65).
 * - Periodicidades menores a mensual: proporción (días / 30.4).
 * - El beneficio se topa al ISR bruto del periodo (no se entrega efectivo).
 */
export function calcularSubsidioEmpleo2026(
  baseGravada: number,
  periodicidad: PeriodicidadNomina,
  isrAntesSubsidio: number,
  fechaPago?: string | null,
): CalculoSubsidioEmpleo {
  const base = redondear2(Math.max(0, baseGravada));
  const isrBruto = redondear2(Math.max(0, isrAntesSubsidio));
  const diasPeriodo = DIAS_POR_PERIODICIDAD[periodicidad] ?? 15;
  const anioDetectado = extraerEjercicioDeFecha(fechaPago);
  const ejercicio = anioDetectado !== null && esEjercicioSoportado(anioDetectado) ? anioDetectado : 2026;
  const subsidioInfo = resolverSubsidioParaFecha(ejercicio, fechaPago);
  const ingresoMensualEquivalente =
    periodicidad === 'mensual' ? base : redondear2((base / diasPeriodo) * 30.4);

  if (!subsidioInfo.configurado || subsidioInfo.umaMensual === null || subsidioInfo.porcentaje === null) {
    return {
      aplica: false,
      esEnero: subsidioInfo.esEnero,
      umaMensual: 0,
      porcentajeUma: 0,
      diasPeriodo,
      ingresoMensualEquivalente,
      limiteMensual: subsidioInfo.limiteMensualReferencia,
      subsidioMensual: 0,
      subsidioTeoricoPeriodo: 0,
      subsidioAplicable: 0,
      isrAntesSubsidio: isrBruto,
      isrNetoAPagar: isrBruto,
      fundamento: subsidioInfo.fuente,
    };
  }

  const esEnero = subsidioInfo.esEnero;
  const subsidioMensual = redondear2(subsidioInfo.umaMensual * subsidioInfo.porcentaje);
  const aplica =
    base > 0 && ingresoMensualEquivalente <= subsidioInfo.limiteMensualReferencia;
  const factorPeriodo = periodicidad === 'mensual' ? 1 : diasPeriodo / 30.4;
  const subsidioTeoricoPeriodo = aplica
    ? redondear2(subsidioInfo.umaMensual * subsidioInfo.porcentaje * factorPeriodo)
    : 0;
  const subsidioAplicable = aplica ? redondear2(Math.min(isrBruto, subsidioTeoricoPeriodo)) : 0;
  const isrNetoAPagar = redondear2(Math.max(0, isrBruto - subsidioAplicable));
  const pctLabel = `${(subsidioInfo.porcentaje * 100).toFixed(2)}%`;

  return {
    aplica,
    esEnero,
    umaMensual: subsidioInfo.umaMensual,
    porcentajeUma: subsidioInfo.porcentaje,
    diasPeriodo,
    ingresoMensualEquivalente,
    limiteMensual: subsidioInfo.limiteMensualReferencia,
    subsidioMensual,
    subsidioTeoricoPeriodo,
    subsidioAplicable,
    isrAntesSubsidio: isrBruto,
    isrNetoAPagar,
    fundamento: `Decreto Subsidio Empleo ${ejercicio} (${esEnero ? 'Ene transitorio' : 'Feb–Dic general'}) · ${pctLabel} × UMA ${fmtMxn(subsidioInfo.umaMensual)} = ${fmtMxn(subsidioMensual)}/mes · Tope ${fmtMxn(subsidioInfo.limiteMensualReferencia)}`,
  };
}

/**
 * Construye la auditoría detallada paso a paso del cálculo de ISR conforme al
 * Anexo 8 de la RMF 2026 y el Subsidio para el Empleo UMA 2026 (DOF 31/12/2025),
 * incluyendo la conciliación opcional contra el ISR retenido declarado.
 */
export function calcularDesgloseIsrAnexo8(
  baseGravada: number,
  periodicidad: PeriodicidadNomina,
  isrDeclarado?: number | null,
  fechaPago?: string | null,
): DesgloseIsrAnexo8 {
  const base = redondear2(Math.max(0, baseGravada));
  const renglones = obtenerTablaIsrAnexo8(periodicidad);
  const primerRenglon: RenglonTarifaAnexo8 = renglones[0] ?? {
    rango: 1,
    limiteInferior: 0.01,
    limiteSuperior: null,
    cuotaFija: 0,
    tasaMarginal: 0,
  };
  const renglon = renglones.reduce(
    (actual, r) => (base >= r.limiteInferior ? r : actual),
    primerRenglon,
  );
  const excedente = base > 0 ? redondear2(Math.max(0, base - renglon.limiteInferior)) : 0;
  const impuestoMarginal = redondear2(excedente * (renglon.tasaMarginal / 100));
  const isrEsperado = base > 0 ? redondear2(renglon.cuotaFija + impuestoMarginal) : 0;
  const subsidio = calcularSubsidioEmpleo2026(base, periodicidad, isrEsperado, fechaPago);
  const isrNetoEsperado = subsidio.isrNetoAPagar;
  const tasaEfectiva = base > 0 ? redondear2((isrNetoEsperado / base) * 100) : 0;

  const tieneDeclarado = typeof isrDeclarado === 'number' && Number.isFinite(isrDeclarado);
  const declaradoNorm = tieneDeclarado ? redondear2(isrDeclarado) : null;
  const diferencia = declaradoNorm !== null ? redondear2(declaradoNorm - isrNetoEsperado) : null;

  let estado: DesgloseIsrAnexo8['estado'] = null;
  if (diferencia !== null) {
    if (Math.abs(diferencia) <= TOLERANCIA_ISR_PESOS) estado = 'correcto';
    else if (diferencia < -TOLERANCIA_ISR_PESOS) estado = 'faltante';
    else estado = 'exceso';
  }

  const limSupTxt =
    renglon.limiteSuperior !== null ? fmtMxn(renglon.limiteSuperior) : 'En adelante';
  const pctUmaTxt = `${(subsidio.porcentajeUma * 100).toFixed(2)}%`;

  const pasos: PasoAuditoriaIsr[] = [
    {
      numero: 1,
      titulo: 'Base gravada del periodo',
      formula: 'Base gravada = Percepciones gravadas',
      valores: `Periodicidad: ${periodicidad}`,
      resultado: fmtMxn(base),
      nota:
        base === 0
          ? 'Base gravada en cero: no se genera impuesto a cargo conforme a tarifa.'
          : 'Solo las percepciones gravadas integran la base del Art. 96 LISR.',
    },
    {
      numero: 2,
      titulo: 'Ubicación del renglón en Anexo 8 RMF',
      formula: 'Límite inferior ≤ Base gravada ≤ Límite superior',
      valores: `Renglón ${renglon.rango}: ${fmtMxn(renglon.limiteInferior)} a ${limSupTxt}`,
      resultado: `Tasa ${renglon.tasaMarginal}%`,
      nota: `Cuota fija asignada al renglón: ${fmtMxn(renglon.cuotaFija)}.`,
    },
    {
      numero: 3,
      titulo: 'Excedente sobre el límite inferior',
      formula: 'Excedente = Base gravada − Límite inferior',
      valores:
        base === 0
          ? `${fmtMxn(0)} (base en cero)`
          : `${fmtMxn(base)} − ${fmtMxn(renglon.limiteInferior)}`,
      resultado: fmtMxn(excedente),
    },
    {
      numero: 4,
      titulo: 'Impuesto marginal',
      formula: 'Impuesto marginal = Excedente × (% sobre excedente)',
      valores: `${fmtMxn(excedente)} × ${renglon.tasaMarginal}%`,
      resultado: fmtMxn(impuestoMarginal),
    },
    {
      numero: 5,
      titulo: 'ISR determinado según tarifa (antes de subsidio)',
      formula: 'ISR bruto = Cuota fija + Impuesto marginal',
      valores:
        base === 0
          ? `${fmtMxn(0)} (base en cero)`
          : `${fmtMxn(renglon.cuotaFija)} + ${fmtMxn(impuestoMarginal)}`,
      resultado: fmtMxn(isrEsperado),
      nota:
        subsidio.aplica && subsidio.subsidioAplicable > 0
          ? 'Se descontará el subsidio para el empleo aplicable en el siguiente paso.'
          : `Tasa efectiva resultante: ${tasaEfectiva.toFixed(2)}%.`,
    },
    {
      numero: 6,
      titulo: 'Subsidio para el empleo (UMA 2026) e ISR neto',
      formula: 'ISR neto = máx(0, ISR bruto − mín(ISR bruto, Subsidio proporcional))',
      valores:
        base === 0
          ? 'Base gravada en cero (no aplica subsidio).'
          : subsidio.aplica
            ? `Ingreso mens. equiv. ${fmtMxn(subsidio.ingresoMensualEquivalente)} ≤ ${fmtMxn(subsidio.limiteMensual)} · ${pctUmaTxt} UMA ${fmtMxn(subsidio.umaMensual)}${periodicidad === 'mensual' ? '' : ` × (${subsidio.diasPeriodo}/30.4)`} = ${fmtMxn(subsidio.subsidioTeoricoPeriodo)}`
            : `Ingreso mens. equiv. ${fmtMxn(subsidio.ingresoMensualEquivalente)} > ${fmtMxn(subsidio.limiteMensual)} (no aplica)`,
      resultado:
        subsidio.subsidioAplicable > 0
          ? `${fmtMxn(isrNetoEsperado)} (Sub. −${fmtMxn(subsidio.subsidioAplicable)})`
          : fmtMxn(isrNetoEsperado),
      nota: subsidio.aplica
        ? subsidio.subsidioTeoricoPeriodo > isrEsperado
          ? `Beneficio topado al ISR bruto (${fmtMxn(isrEsperado)}); el remanente no se entrega en efectivo. Tasa efectiva neta: ${tasaEfectiva.toFixed(2)}%.`
          : `Tasa efectiva neta tras subsidio (${subsidio.esEnero ? 'enero transitorio' : 'feb–dic 2026'}): ${tasaEfectiva.toFixed(2)}%.`
        : subsidio.fundamento,
    },
  ];

  if (declaradoNorm !== null && diferencia !== null && estado !== null) {
    pasos.push({
      numero: 7,
      titulo: 'Conciliación contra ISR retenido declarado',
      formula: 'Diferencia = ISR declarado − ISR neto esperado',
      valores: `${fmtMxn(declaradoNorm)} − ${fmtMxn(isrNetoEsperado)}`,
      resultado: `${diferencia > 0 ? '+' : ''}${fmtMxn(diferencia)}`,
      nota:
        estado === 'correcto'
          ? `Dentro de la tolerancia de redondeo (±${fmtMxn(TOLERANCIA_ISR_PESOS)}).`
          : estado === 'faltante'
            ? 'Retención inferior al ISR neto determinado (Anexo 8 − Subsidio UMA 2026).'
            : 'Retención superior al ISR neto determinado (Anexo 8 − Subsidio UMA 2026).',
    });
  }

  return {
    periodicidad,
    rangoIndex: renglon.rango,
    baseGravada: base,
    limiteInferior: renglon.limiteInferior,
    limiteSuperior: renglon.limiteSuperior,
    excedente,
    tasaMarginal: renglon.tasaMarginal,
    impuestoMarginal,
    cuotaFija: renglon.cuotaFija,
    isrEsperado,
    subsidio,
    isrNetoEsperado,
    tasaEfectiva,
    isrDeclarado: declaradoNorm,
    diferencia,
    estado,
    tolerancia: TOLERANCIA_ISR_PESOS,
    fundamento: `Anexo 8 RMF 2026 ${SECCION_ANEXO8_RMF[periodicidad]} · Renglón ${renglon.rango} · Límite inf. ${fmtMxn(renglon.limiteInferior)} · Cuota fija ${fmtMxn(renglon.cuotaFija)} · Tasa ${renglon.tasaMarginal}% · ${subsidio.esEnero ? 'Subsidio Ene 15.59% UMA' : 'Subsidio Feb–Dic 15.02% UMA'}`,
    pasos,
  };
}

export function validarRetencionesIsrNomina(recibos: ReciboParaValidacionIsr[]): ReporteValidacionIsr {
  const detalles: ResultadoValidacionIsrItem[] = [];
  let totalCorrectos = 0;
  let totalConDiferencia = 0;
  let totalConAlertas = 0;
  let totalCancelados = 0;
  let totalDescuadresDeducciones = 0;
  let sumaIsrDeclarado = 0;
  let sumaIsrEsperado = 0;
  let sumaSubsidioEsperado = 0;
  let sumaIsrNetoEsperado = 0;
  let sumaSubsidioEmpleo = 0;
  let sumaImssObrero = 0;
  let sumaInfonavit = 0;
  let sumaOtrasDeducciones = 0;
  let sumaDeduccionesCfdi = 0;

  for (const r of recibos) {
    const base = redondear2(r.baseGravada);
    const exento = redondear2(r.exento ?? 0);
    const declarado = redondear2(r.isrDeclarado);
    const subsidio = redondear2(r.subsidioEmpleo ?? 0);
    const imssObrero = redondear2(r.imssObrero ?? 0);
    const infonavit = redondear2(r.infonavit ?? 0);
    const otrasDeducciones = redondear2(r.otrasDeducciones ?? 0);
    const deduccionesDetalle = r.deduccionesDetalle ?? [];
    const otrosPagosDetalle = r.otrosPagosDetalle ?? [];
    const sumaDetalle =
      r.sumaDeduccionesDetalle !== undefined
        ? redondear2(r.sumaDeduccionesDetalle)
        : redondear2(deduccionesDetalle.reduce((acc, d) => acc + d.amount, 0));
    const totalDedCfdi =
      r.totalDeduccionesCfdi !== undefined
        ? redondear2(r.totalDeduccionesCfdi)
        : redondear2(declarado + imssObrero + infonavit + otrasDeducciones);
    const diferenciaDeducciones =
      deduccionesDetalle.length > 0 ? redondear2(totalDedCfdi - sumaDetalle) : 0;

    const estatusSat = (r.estatusSat ?? (r.esManual ? 'MANUAL' : 'VIGENTE')).toUpperCase();
    const cancelado = estatusSat.includes('CANCEL');
    const periodicidadExacta = r.periodicidadExacta ?? true;
    const fuenteIsr = r.fuenteIsr ?? (r.esManual ? 'deduccion_002' : declarado > 0 ? 'deduccion_002' : 'ninguno');
    const fuenteGravado = r.fuenteGravado ?? (base > 0 ? 'cfdi_total_gravado' : 'cero');

    const calc = calcularIsrAnexo8(base, r.periodicidad);
    const subsidioCalc = calcularSubsidioEmpleo2026(base, r.periodicidad, calc.isrEsperado, r.fechaPago);
    const isrNetoEsperado = subsidioCalc.isrNetoAPagar;
    const diferencia = redondear2(declarado - isrNetoEsperado);

    let estado: 'correcto' | 'faltante' | 'exceso' = 'correcto';
    if (Math.abs(diferencia) <= TOLERANCIA_ISR_PESOS) {
      estado = 'correcto';
      totalCorrectos++;
    } else if (diferencia < -TOLERANCIA_ISR_PESOS) {
      estado = 'faltante';
      totalConDiferencia++;
    } else {
      estado = 'exceso';
      totalConDiferencia++;
    }

    const alertas: AlertaValidacionIsr[] = [];
    if (cancelado) {
      totalCancelados++;
      alertas.push({
        codigo: 'cancelado',
        severidad: 'error',
        mensaje: 'CFDI cancelado ante el SAT: excluido del cálculo operativo si filtras solo vigentes.',
      });
    }
    if (!periodicidadExacta) {
      alertas.push({
        codigo: 'periodicidad_aproximada',
        severidad: 'warning',
        mensaje: `Periodicidad «${r.periodicidadOriginal ?? 'desconocida'}» sin tarifa exacta en Anexo 8; evaluado con tarifa ${r.periodicidad}.`,
      });
    }
    if (fuenteGravado === 'fallback_percepciones') {
      alertas.push({
        codigo: 'base_inferida',
        severidad: 'warning',
        mensaje: 'Sin TotalGravado explícito en el CFDI; se usó el total de percepciones como base gravada.',
      });
    }
    if (fuenteIsr === 'respaldo_taxes_withheld') {
      alertas.push({
        codigo: 'isr_respaldo',
        severidad: 'warning',
        mensaje: 'No hubo partida de deducción clave 002 (ISR); se tomó el respaldo taxes_withheld del comprobante.',
      });
    }
    if (subsidio > 0) {
      alertas.push({
        codigo: 'subsidio_aplicado',
        severidad: 'info',
        mensaje: `Incluye subsidio para el empleo (${fmtMxn(subsidio)}) en Otros Pagos; subsidio UMA 2026 calculado: ${fmtMxn(subsidioCalc.subsidioAplicable)}.`,
      });
      if (!subsidioCalc.aplica) {
        alertas.push({
          codigo: 'subsidio_excede_limite',
          severidad: 'warning',
          mensaje: `El CFDI reporta subsidio (${fmtMxn(subsidio)}), pero el ingreso mensual equiv. (${fmtMxn(subsidioCalc.ingresoMensualEquivalente)}) supera el tope de ${fmtMxn(subsidioCalc.limiteMensual)}.`,
        });
      }
    }
    if (
      subsidioCalc.subsidioAplicable > TOLERANCIA_ISR_PESOS &&
      subsidio === 0 &&
      declarado > isrNetoEsperado + TOLERANCIA_ISR_PESOS
    ) {
      alertas.push({
        codigo: 'subsidio_omitido',
        severidad: 'warning',
        mensaje: `Elegible a subsidio UMA 2026 de ${fmtMxn(subsidioCalc.subsidioAplicable)} (ISR neto esperado ${fmtMxn(isrNetoEsperado)}), pero se retuvo sin acreditar subsidio.`,
      });
    }
    if (Math.abs(diferenciaDeducciones) > TOLERANCIA_ISR_PESOS) {
      totalDescuadresDeducciones++;
      alertas.push({
        codigo: 'descuadre_deducciones',
        severidad: 'warning',
        mensaje: `Descuadre entre TotalDeducciones del CFDI (${fmtMxn(totalDedCfdi)}) y la suma de partidas (${fmtMxn(sumaDetalle)}): ${diferenciaDeducciones > 0 ? '+' : ''}${fmtMxn(diferenciaDeducciones)}.`,
      });
    }
    if (!r.esManual && isrNetoEsperado > TOLERANCIA_ISR_PESOS && declarado === 0 && subsidio === 0) {
      alertas.push({
        codigo: 'sin_deduccion_isr',
        severidad: 'warning',
        mensaje: 'El ISR neto esperado supera la tolerancia, pero el CFDI no reporta retención 002 ni subsidio al empleo.',
      });
    }

    if (alertas.length > 0) totalConAlertas++;

    sumaIsrDeclarado = redondear2(sumaIsrDeclarado + declarado);
    sumaIsrEsperado = redondear2(sumaIsrEsperado + calc.isrEsperado);
    sumaSubsidioEsperado = redondear2(sumaSubsidioEsperado + subsidioCalc.subsidioAplicable);
    sumaIsrNetoEsperado = redondear2(sumaIsrNetoEsperado + isrNetoEsperado);
    sumaSubsidioEmpleo = redondear2(sumaSubsidioEmpleo + subsidio);
    sumaImssObrero = redondear2(sumaImssObrero + imssObrero);
    sumaInfonavit = redondear2(sumaInfonavit + infonavit);
    sumaOtrasDeducciones = redondear2(sumaOtrasDeducciones + otrasDeducciones);
    sumaDeduccionesCfdi = redondear2(sumaDeduccionesCfdi + totalDedCfdi);

    detalles.push({
      id: r.id,
      uuid: r.uuid,
      numEmpleado: r.numEmpleado,
      nombre: r.nombre,
      rfc: r.rfc,
      fechaPago: r.fechaPago,
      baseGravada: base,
      exento,
      periodicidad: r.periodicidad,
      periodicidadOriginal: r.periodicidadOriginal,
      periodicidadExacta,
      estatusSat,
      cancelado,
      isrDeclarado: declarado,
      isrEsperado: calc.isrEsperado,
      subsidioTeorico: subsidioCalc.subsidioTeoricoPeriodo,
      subsidioEsperado: subsidioCalc.subsidioAplicable,
      subsidioAplica: subsidioCalc.aplica,
      ingresoMensualEquivalente: subsidioCalc.ingresoMensualEquivalente,
      isrNetoEsperado,
      diferencia,
      subsidioEmpleo: subsidio,
      isrNetoTrasSubsidio: redondear2(declarado - subsidio),
      imssObrero,
      infonavit,
      otrasDeducciones,
      totalDeduccionesCfdi: totalDedCfdi,
      sumaDeduccionesDetalle: sumaDetalle,
      diferenciaDeducciones,
      fuenteIsr,
      fuenteGravado,
      deduccionesDetalle,
      otrosPagosDetalle,
      alertas,
      esManual: Boolean(r.esManual),
      estado,
      tasaAplicada: calc.tasa,
      limiteInferior: calc.limite,
      cuotaFija: calc.fija,
      fundamento: `Anexo 8 RMF 2026 ${SECCION_ANEXO8_RMF[r.periodicidad]} · Límite inf. $${calc.limite.toFixed(2)} · Cuota fija $${calc.fija.toFixed(2)} · Tasa marginal ${calc.tasa}% · Subsidio UMA ${subsidioCalc.subsidioAplicable.toFixed(2)}`,
    });
  }

  const diferenciaNeta = redondear2(sumaIsrDeclarado - sumaIsrNetoEsperado);

  return {
    totalEvaluados: recibos.length,
    totalCorrectos,
    totalConDiferencia,
    totalConAlertas,
    totalCancelados,
    totalDescuadresDeducciones,
    sumaIsrDeclarado,
    sumaIsrEsperado,
    sumaSubsidioEsperado,
    sumaIsrNetoEsperado,
    diferenciaNeta,
    sumaSubsidioEmpleo,
    sumaImssObrero,
    sumaInfonavit,
    sumaOtrasDeducciones,
    sumaDeduccionesCfdi,
    detalles,
  };
}
