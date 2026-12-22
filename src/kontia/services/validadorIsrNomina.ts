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
}

export interface ResultadoValidacionIsrItem {
  id: string;
  uuid?: string;
  numEmpleado?: string;
  nombre: string;
  rfc?: string;
  baseGravada: number;
  periodicidad: PeriodicidadNomina;
  isrDeclarado: number;
  isrEsperado: number;
  diferencia: number; // declarado - esperado (+ excess, - deficit)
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
  sumaIsrDeclarado: number;
  sumaIsrEsperado: number;
  diferenciaNeta: number;
  detalles: ResultadoValidacionIsrItem[];
}

function redondear2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function calcularIsrAnexo8(baseGravada: number, periodicidad: PeriodicidadNomina): {
  isrEsperado: number;
  tasa: number;
  limite: number;
  fija: number;
} {
  const tabla = TARIFAS_RMF[periodicidad] ?? TARIFAS_RMF.mensual;
  const base = Math.max(0, baseGravada);
  const indice = tabla.reduce((ultimo, [limite], index) => base >= limite ? index : ultimo, 0);
  const [limite, fija] = tabla[indice];
  const tasa = TASAS_ISR[indice];
  const marginal = (base - limite) * (tasa / 100);
  const isrEsperado = redondear2(fija + marginal);
  return { isrEsperado, tasa, limite, fija };
}

export function validarRetencionesIsrNomina(recibos: ReciboParaValidacionIsr[]): ReporteValidacionIsr {
  const detalles: ResultadoValidacionIsrItem[] = [];
  let totalCorrectos = 0;
  let totalConDiferencia = 0;
  let sumaIsrDeclarado = 0;
  let sumaIsrEsperado = 0;

  for (const r of recibos) {
    const base = redondear2(r.baseGravada);
    const declarado = redondear2(r.isrDeclarado);
    const calc = calcularIsrAnexo8(base, r.periodicidad);
    const diferencia = redondear2(declarado - calc.isrEsperado);

    let estado: 'correcto' | 'faltante' | 'exceso' = 'correcto';
    if (Math.abs(diferencia) <= 0.50) {
      estado = 'correcto';
      totalCorrectos++;
    } else if (diferencia < -0.50) {
      estado = 'faltante';
      totalConDiferencia++;
    } else {
      estado = 'exceso';
      totalConDiferencia++;
    }

    sumaIsrDeclarado = redondear2(sumaIsrDeclarado + declarado);
    sumaIsrEsperado = redondear2(sumaIsrEsperado + calc.isrEsperado);

    detalles.push({
      id: r.id,
      uuid: r.uuid,
      numEmpleado: r.numEmpleado,
      nombre: r.nombre,
      rfc: r.rfc,
      baseGravada: base,
      periodicidad: r.periodicidad,
      isrDeclarado: declarado,
      isrEsperado: calc.isrEsperado,
      diferencia,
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
    sumaIsrDeclarado,
    sumaIsrEsperado,
    diferenciaNeta,
    detalles,
  };
}
