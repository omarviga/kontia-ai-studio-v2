/**
 * KONTIA — Validación automatizada de retenciones de ISR de nómina frente al Anexo 8 de la RMF
 * -----------------------------------------------------------------------------------------
 * Compara el ISR retenido declarado en los recibos de nómina frente a las tarifas oficiales
 * vigentes del Anexo 8 de la RMF para periodicidad semanal, quincenal y mensual.
 */

import { PeriodicidadNomina } from './simuladorNomina';

const TASAS_ISR = [1.92, 6.4, 10.88, 16, 17.92, 21.36, 23.52, 30, 32, 34, 35];

// Anexo 8 RMF — Tarifas (Límite inferior y Cuota fija)
const TARIFAS_RMF: Record<PeriodicidadNomina, Array<[number, number]>> = {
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

export type CodigoAlertaIsr =
  | 'cancelado'
  | 'periodicidad_aproximada'
  | 'base_inferida'
  | 'isr_respaldo'
  | 'descuadre_deducciones'
  | 'subsidio_aplicado'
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
  isrEsperado: number;
  diferencia: number; // declarado - esperado (+ excess, - deficit)
  subsidioEmpleo: number;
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
  sumaIsrEsperado: number;
  diferenciaNeta: number;
  sumaSubsidioEmpleo: number;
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
  isrEsperado: number;
  tasaEfectiva: number;
  isrDeclarado: number | null;
  diferencia: number | null;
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
 * Normaliza la periodicidad proveniente de CFDI Nómina 1.2 (clave SAT o etiqueta)
 * a una de las tarifas soportadas por el validador Anexo 8 RMF.
 */
export function mapearPeriodicidadNomina(valor: string | null | undefined): {
  periodicidad: PeriodicidadNomina;
  exacta: boolean;
} {
  const limpio = (valor ?? '').trim().toLowerCase();
  if (limpio === '02' || limpio.includes('seman')) {
    return { periodicidad: 'semanal', exacta: true };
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
 * Construye la auditoría detallada paso a paso del cálculo de ISR conforme al
 * Anexo 8 de la RMF 2026, incluyendo la conciliación opcional contra el ISR declarado.
 */
export function calcularDesgloseIsrAnexo8(
  baseGravada: number,
  periodicidad: PeriodicidadNomina,
  isrDeclarado?: number | null,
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
  const tasaEfectiva = base > 0 ? redondear2((isrEsperado / base) * 100) : 0;

  const tieneDeclarado = typeof isrDeclarado === 'number' && Number.isFinite(isrDeclarado);
  const declaradoNorm = tieneDeclarado ? redondear2(isrDeclarado) : null;
  const diferencia = declaradoNorm !== null ? redondear2(declaradoNorm - isrEsperado) : null;

  let estado: DesgloseIsrAnexo8['estado'] = null;
  if (diferencia !== null) {
    if (Math.abs(diferencia) <= TOLERANCIA_ISR_PESOS) estado = 'correcto';
    else if (diferencia < -TOLERANCIA_ISR_PESOS) estado = 'faltante';
    else estado = 'exceso';
  }

  const limSupTxt =
    renglon.limiteSuperior !== null ? fmtMxn(renglon.limiteSuperior) : 'En adelante';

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
      titulo: 'ISR determinado según tarifa (Anexo 8)',
      formula: 'ISR esperado = Cuota fija + Impuesto marginal',
      valores:
        base === 0
          ? `${fmtMxn(0)} (base en cero)`
          : `${fmtMxn(renglon.cuotaFija)} + ${fmtMxn(impuestoMarginal)}`,
      resultado: fmtMxn(isrEsperado),
      nota: `Tasa efectiva resultante: ${tasaEfectiva.toFixed(2)}%.`,
    },
  ];

  if (declaradoNorm !== null && diferencia !== null && estado !== null) {
    pasos.push({
      numero: 6,
      titulo: 'Conciliación contra ISR retenido declarado',
      formula: 'Diferencia = ISR declarado − ISR esperado',
      valores: `${fmtMxn(declaradoNorm)} − ${fmtMxn(isrEsperado)}`,
      resultado: `${diferencia > 0 ? '+' : ''}${fmtMxn(diferencia)}`,
      nota:
        estado === 'correcto'
          ? `Dentro de la tolerancia de redondeo (±${fmtMxn(TOLERANCIA_ISR_PESOS)}).`
          : estado === 'faltante'
            ? 'Retención inferior a la tarifa vigente del Anexo 8 RMF.'
            : 'Retención superior a la tarifa vigente del Anexo 8 RMF.',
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
    tasaEfectiva,
    isrDeclarado: declaradoNorm,
    diferencia,
    estado,
    tolerancia: TOLERANCIA_ISR_PESOS,
    fundamento: `Anexo 8 RMF 2026 (${periodicidad}) · Renglón ${renglon.rango} · Límite inf. ${fmtMxn(renglon.limiteInferior)} · Cuota fija ${fmtMxn(renglon.cuotaFija)} · Tasa ${renglon.tasaMarginal}%`,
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
    const diferencia = redondear2(declarado - calc.isrEsperado);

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
        mensaje: `Incluye subsidio para el empleo (${fmtMxn(subsidio)}) en Otros Pagos; puede explicar diferencias frente al ISR bruto de tarifa.`,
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
    if (!r.esManual && calc.isrEsperado > TOLERANCIA_ISR_PESOS && declarado === 0 && subsidio === 0) {
      alertas.push({
        codigo: 'sin_deduccion_isr',
        severidad: 'warning',
        mensaje: 'La base gravada genera ISR en Anexo 8, pero el CFDI no reporta retención 002 ni subsidio al empleo.',
      });
    }

    if (alertas.length > 0) totalConAlertas++;

    sumaIsrDeclarado = redondear2(sumaIsrDeclarado + declarado);
    sumaIsrEsperado = redondear2(sumaIsrEsperado + calc.isrEsperado);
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
      fundamento: `Anexo 8 RMF 2026 (${r.periodicidad}) · Límite inf. $${calc.limite.toFixed(2)} · Cuota fija $${calc.fija.toFixed(2)} · Tasa marginal ${calc.tasa}%`,
    });
  }

  const diferenciaNeta = redondear2(sumaIsrDeclarado - sumaIsrEsperado);

  return {
    totalEvaluados: recibos.length,
    totalCorrectos,
    totalConDiferencia,
    totalConAlertas,
    totalCancelados,
    totalDescuadresDeducciones,
    sumaIsrDeclarado,
    sumaIsrEsperado,
    diferenciaNeta,
    sumaSubsidioEmpleo,
    sumaImssObrero,
    sumaInfonavit,
    sumaOtrasDeducciones,
    sumaDeduccionesCfdi,
    detalles,
  };
}
