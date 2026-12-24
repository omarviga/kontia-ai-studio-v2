// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {
  calcularCuotasMensuales,
  calcularSBC,
  CEAV_POR_ANIO,
  diasVacacionesLFT,
  factorIntegracion,
  redondear2,
  tasaCEAV,
  TASA_APORTACION_INFONAVIT_PCT,
  TASA_CEAV_OBR_PCT,
  TASA_RETIRO_PAT_PCT,
} from './imssCalculo';
import {
  esEjercicioSoportado,
  extraerEjercicioDeFecha,
  obtenerParametrosEjercicio,
  resolverSubsidioParaFecha,
  resolverUmaParaFecha,
} from '../data/parametrosFiscales';
import { salariosMinimos2026 } from '../data/salariosMinimos2026';

const tasas = [1.92, 6.4, 10.88, 16, 17.92, 21.36, 23.52, 30, 32, 34, 35];
// Anexo 8 RMF 2026 (DOF 28/12/2025) — aplicable también en 2027 conforme a Art. 152 LISR
// mientras no se supere el 10% de inflación acumulada (sujeto a confirmación final DOF).
const tarifas = {
  diario: [[0.01,0],[27.79,0.53],[235.82,13.85],[414.42,33.28],[481.74,44.05],[576.77,61.08],[1163.26,186.35],[1833.45,343.98],[3500.36,844.05],[4667.14,1217.42],[14001.39,4391.07]],
  semanal: [[0.01,0],[194.47,3.71],[1650.68,96.95],[2900.88,232.96],[3372.12,308.35],[4037.33,427.56],[8142.76,1304.45],[12834.09,2407.86],[24502.46,5908.35],[32669.92,8521.94],[98009.67,30737.49]],
  decenal: [[0.01,0],[277.81,5.30],[2358.11,138.50],[4144.11,332.80],[4817.31,440.50],[5767.61,610.80],[11632.51,1863.50],[18334.41,3439.80],[35003.51,8440.50],[46671.31,12174.20],[140013.81,43910.70]],
  catorcenal: [[0.01,0],[388.93,7.42],[3301.35,193.90],[5801.75,465.92],[6744.23,616.70],[8074.65,855.12],[16285.51,2608.90],[25668.17,4815.72],[49004.91,11816.70],[65339.83,17043.88],[196019.33,61474.98]],
  quincenal: [[0.01,0],[416.71,7.95],[3537.16,207.75],[6216.16,499.20],[7225.96,660.75],[8651.41,916.20],[17448.76,2795.25],[27501.61,5159.70],[52505.26,12660.75],[70006.96,18261.30],[210020.71,65866.05]],
  mensual: [[0.01,0],[844.60,16.22],[7168.52,420.95],[12598.03,1011.68],[14644.65,1339.14],[17533.65,1856.84],[35362.84,5665.16],[55736.69,10457.09],[106410.51,25659.23],[141880.67,37009.69],[425642,133488.54]],
};

export type PeriodicidadNomina = keyof typeof tarifas;

function fechaValida(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const fecha = new Date(Date.UTC(y, mo - 1, d));
  return fecha.getUTCFullYear() === y && fecha.getUTCMonth() === mo - 1 && fecha.getUTCDate() === d;
}

export interface EntradaSimuladorNomina {
  salario: number;
  fecha: string;
  ingreso: string;
  periodicidad: PeriodicidadNomina;
  zona: 2 | 3;
  oficio: number;
  aguinaldo: number;
  primaVacacional: number;
  riesgo: number;
}

export function simularNomina(input: EntradaSimuladorNomina) {
  const { salario, fecha, ingreso, periodicidad, zona, oficio, aguinaldo, primaVacacional, riesgo } = input;
  if (!Object.hasOwn(tarifas, periodicidad)) {
    throw new Error('Selecciona una periodicidad válida: diario, semanal, decenal, catorcenal, quincenal o mensual.');
  }
  if (![salario, aguinaldo, primaVacacional, riesgo].every(Number.isFinite) ||
      salario < 0.01 || aguinaldo < 15 || primaVacacional < 25 || riesgo < 0.5 || riesgo > 15) {
    throw new Error('Revisa el salario, el aguinaldo, la prima vacacional y la prima de riesgo.');
  }
  if (!fechaValida(fecha) || !fechaValida(ingreso) || ingreso > fecha) {
    throw new Error('Selecciona una fecha de pago válida y una fecha de ingreso real anterior o igual.');
  }
  const ejercicio = extraerEjercicioDeFecha(fecha);
  if (ejercicio === null || !esEjercicioSoportado(ejercicio)) {
    throw new Error('Solo hay parámetros cargados para fechas de pago de 2026 o 2027.');
  }

  const params = obtenerParametrosEjercicio(ejercicio);
  const advertencias: string[] = [];

  let minimo: number;
  if (ejercicio === 2026) {
    minimo = (salariosMinimos2026.find(([id]) => oficio === id) ?? salariosMinimos2026[0])[zona];
  } else {
    minimo = zona === 3 ? params.salariosMinimos.zlfn : params.salariosMinimos.general;
    if (oficio !== 0) {
      advertencias.push(
        'La tabla de salarios mínimos profesionales 2027 aún no está cargada; se validó contra el salario mínimo general/ZLFN oficial 2027.',
      );
    }
  }

  if (salario < minimo) {
    throw new Error(
      `El salario diario no puede ser menor al mínimo ${ejercicio} de la zona y ocupación seleccionadas (${minimo.toFixed(2)}).`,
    );
  }

  const diasPago =
    periodicidad === 'diario'
      ? 1
      : periodicidad === 'semanal'
        ? 7
        : periodicidad === 'decenal'
          ? 10
          : periodicidad === 'catorcenal'
            ? 14
            : periodicidad === 'quincenal'
              ? 15
              : 30;

  const umaInfo = resolverUmaParaFecha(fecha);
  const uma = umaInfo.diaria;
  if (umaInfo.provisional) {
    advertencias.push(umaInfo.nota);
  }
  if (params.tarifaIsrAnexo8.nota) {
    advertencias.push(params.tarifaIsrAnexo8.nota);
  }

  const antiguedad = Number(fecha.slice(0, 4)) - Number(ingreso.slice(0, 4))
    - Number(fecha.slice(5) < ingreso.slice(5));
  const vacaciones = diasVacacionesLFT(Math.max(1, antiguedad));
  const factor = factorIntegracion(vacaciones, aguinaldo, primaVacacional / 100);
  const integrado = redondear2(salario * factor);
  const { sbc } = calcularSBC(salario, factor, 0, uma, minimo);
  const bruto = redondear2(salario * diasPago);
  const tabla = tarifas[periodicidad];
  const indice = tabla.reduce((ultimo, [limite], index) => bruto >= limite ? index : ultimo, 0);
  const [limite, fija] = tabla[indice];
  const tasa = tasas[indice];
  const marginal = redondear2((bruto - limite) * tasa / 100);
  const isrTarifa = redondear2(fija + marginal);

  const mensualEstimado = salario * (periodicidad === 'mensual' ? 30 : 30.4);
  const subsidioInfo = resolverSubsidioParaFecha(ejercicio, fecha);
  let subsidioTeorico = 0;
  if (subsidioInfo.configurado && subsidioInfo.umaMensual !== null && subsidioInfo.porcentaje !== null) {
    subsidioTeorico = mensualEstimado <= subsidioInfo.limiteMensualReferencia
      ? redondear2(
          subsidioInfo.umaMensual *
            subsidioInfo.porcentaje *
            (periodicidad === 'mensual' ? 1 : diasPago / 30.4),
        )
      : 0;
  } else if (mensualEstimado <= subsidioInfo.limiteMensualReferencia) {
    advertencias.push(
      `${subsidioInfo.fuente} No se descontó subsidio automáticamente en este estimado.`,
    );
  }

  const cuotaDiariaEsSM = redondear2(salario) === redondear2(minimo);
  const subsidioAplicado = cuotaDiariaEsSM ? 0 : Math.min(isrTarifa, subsidioTeorico);
  const isr = cuotaDiariaEsSM ? 0 : redondear2(isrTarifa - subsidioAplicado);
  const cuotas = calcularCuotasMensuales({
    sbc,
    diasCotizados: diasPago,
    uma,
    sm: minimo,
    primaRT: riesgo,
    cuotaDiariaEsSM,
  });
  const retiro = redondear2(sbc * diasPago * TASA_RETIRO_PAT_PCT / 100);
  const cesantiaObrera = redondear2(sbc * diasPago * TASA_CEAV_OBR_PCT / 100);
  const tasaCeavAplicada = tasaCEAV(sbc, uma, minimo, CEAV_POR_ANIO, ejercicio);
  const cesantiaPatronal = redondear2(
    sbc * diasPago * tasaCeavAplicada / 100 + (cuotaDiariaEsSM ? cesantiaObrera : 0),
  );
  const infonavit = redondear2(sbc * diasPago * TASA_APORTACION_INFONAVIT_PCT / 100);
  const obrero = redondear2(cuotas.totalObrero + (cuotaDiariaEsSM ? 0 : cesantiaObrera));
  const patronal = redondear2(cuotas.totalPatron + retiro + cesantiaPatronal + infonavit);
  return {
    ejercicio,
    uma,
    tasaCeavPatronal: tasaCeavAplicada,
    advertencias,
    minimo,
    vacaciones,
    factor,
    integrado,
    sbc,
    bruto,
    limite,
    fija,
    tasa,
    marginal,
    isrTarifa,
    subsidioAplicado,
    isr,
    cuotas,
    retiro,
    cesantiaPatronal,
    infonavit,
    obrero,
    patronal,
    neto: redondear2(bruto - isr - obrero),
    costo: redondear2(bruto + patronal),
  };
}

/** Alias retrocompatible para llamadas existentes a simularNomina2026. */
export function simularNomina2026(input: EntradaSimuladorNomina) {
  return simularNomina(input);
}
