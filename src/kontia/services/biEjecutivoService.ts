// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Inteligencia de negocio (Fase 1: tablero ejecutivo)
 * ---------------------------------------------------------------------------
 * Lógica pura: convierte el pulso del negocio, la antigüedad de saldos y el tiempo de cobro en
 * tarjetas para el dueño. No consulta la base ni pinta: eso lo hace `InteligenciaPage`.
 *
 * Reglas y supuestos (declarados, no escondidos):
 *  · La proyección es una **heurística**, no un pronóstico: cobra la CxC a la velocidad histórica
 *    de cobro y supone que toda la CxP puede caer en la ventana. Si no hay historial, asume 50 %.
 *  · "Vencido" en cartera usa la **antigüedad desde la emisión** (el CFDI no guarda fecha de
 *    vencimiento); 0–30 días se considera vigente y 31+ como vencido.
 *  · El margen es el resultado del período del pulso (ventas − compras), no una utilidad contable
 *    auditada. El margen por línea/producto es Fase 2.
 */

export type NivelBI = 'holgado' | 'ajustado' | 'riesgo';
export type NivelCartera = 'bajo' | 'medio' | 'alto';

const redondear2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;
const redondear1 = (n: number): number => Math.round((Number(n) || 0) * 10) / 10;
const noNegativo = (n: number): number => Math.max(0, Number(n) || 0);

export interface ProyeccionFlujo {
  dias: number;
  saldoInicial: number;
  entradasProyectadas: number;
  salidasProyectadas: number;
  saldoProyectado: number;
  /** Porción de la CxC que se espera cobrar en la ventana (0–1). */
  factorCobro: number;
  nivel: NivelBI;
  mensaje: string;
}

/**
 * Flujo de efectivo proyectado a `dias` (30 por omisión).
 * Entradas = CxC × factor de cobro histórico; salidas = CxP completa (supuesto conservador).
 *
 * `saldoBancos` es la LIQUIDEZ DE ARRANQUE y debe ser el **saldo bancario conciliado (MXN)**
 * (`obtenerSaldoBancarioConciliado`), no la suma global bruta de `current_balance` ni un flujo
 * contable. Es una heurística de liquidez, no un estado financiero auditado.
 */
export function proyeccionFlujo(entrada: {
  saldoBancos: number;
  cxcTotal: number;
  cxpTotal: number;
  /** Días promedio de cobro (tiempoPago); 0 o null = sin historial. */
  tiempoPagoDias: number | null;
  dias?: number;
}): ProyeccionFlujo {
  const dias = Number.isFinite(entrada.dias) && (entrada.dias as number) > 0 ? (entrada.dias as number) : 30;
  const saldoInicial = redondear2(entrada.saldoBancos);
  const cxc = noNegativo(entrada.cxcTotal);
  const cxp = noNegativo(entrada.cxpTotal);
  const historial = Number(entrada.tiempoPagoDias);
  const factorCobro = historial > 0 ? Math.min(1, Math.max(0.25, dias / historial)) : 0.5;
  const entradasProyectadas = redondear2(cxc * factorCobro);
  const salidasProyectadas = redondear2(cxp);
  const saldoProyectado = redondear2(saldoInicial + entradasProyectadas - salidasProyectadas);

  let nivel: NivelBI;
  let mensaje: string;
  if (saldoProyectado < 0) {
    nivel = 'riesgo';
    const faltante = Math.abs(saldoProyectado);
    mensaje = `No alcanza: faltan ${faltante.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })} para cubrir la CxP en ${dias} días.`;
  } else if (saldoProyectado < salidasProyectadas * 0.25) {
    nivel = 'ajustado';
    mensaje = `Ajustado: el saldo proyectado cubre menos de una cuarta parte de la CxP de la ventana.`;
  } else {
    nivel = 'holgado';
    mensaje = `Holgado: el saldo proyectado cubre la CxP y deja un colchón de ${dias} días.`;
  }
  return { dias, saldoInicial, entradasProyectadas, salidasProyectadas, saldoProyectado, factorCobro: redondear2(factorCobro), nivel, mensaje };
}

export interface MargenReal {
  ventas: number;
  compras: number;
  utilidad: number;
  /** Margen sobre ventas en porcentaje; null si el período no tiene ventas. */
  margenPct: number | null;
  nivel: NivelBI;
  mensaje: string;
}

/** Margen del período a partir del pulso (ventas − compras). No es utilidad contable auditada. */
export function margenReal(entrada: { ventas: number; compras: number; resultado: number }): MargenReal {
  const ventas = noNegativo(entrada.ventas);
  const compras = noNegativo(entrada.compras);
  const utilidad = redondear2(entrada.resultado);
  if (ventas === 0) {
    return { ventas, compras, utilidad, margenPct: null, nivel: 'ajustado', mensaje: 'El período no tiene ventas registradas: no hay margen que calcular.' };
  }
  const margenPct = redondear1((utilidad / ventas) * 100);
  let nivel: NivelBI;
  if (margenPct <= 0) nivel = 'riesgo';
  else if (margenPct < 15) nivel = 'ajustado';
  else nivel = 'holgado';
  const mensaje =
    margenPct <= 0
      ? 'Margen negativo: las compras superan las ventas del período.'
      : `Margen de utilidad de ${margenPct}% sobre las ventas del período.`;
  return { ventas, compras, utilidad, margenPct, nivel, mensaje };
}

export const BANDAS_CARTERA = ['0_30', '31_60', '61_90', '90_plus'] as const;
export type BandaCarteraClave = (typeof BANDAS_CARTERA)[number];

const ETIQUETA_BANDA: Record<BandaCarteraClave, string> = {
  '0_30': '0–30 días',
  '31_60': '31–60 días',
  '61_90': '61–90 días',
  '90_plus': '90+ días',
};

export interface BandaCartera {
  clave: BandaCarteraClave;
  etiqueta: string;
  monto: number;
  pct: number;
}

export interface RiesgoCartera {
  total: number;
  vencido: number;
  pctVencido: number;
  bandas: BandaCartera[];
  nivel: NivelCartera;
  mensaje: string;
}

/**
 * Riesgo de cartera por antigüedad desde la emisión. "Vencido" = 31+ días; 0–30 se considera
 * vigente porque el CFDI no guarda fecha de vencimiento.
 */
export function riesgoCartera(entrada: {
  buckets: Partial<Record<BandaCarteraClave, number>>;
  total?: number;
}): RiesgoCartera {
  const montos = BANDAS_CARTERA.map((clave) => redondear2(noNegativo(entrada.buckets?.[clave] ?? 0)));
  const total = entrada.total !== undefined ? redondear2(noNegativo(entrada.total)) : redondear2(montos.reduce((a, b) => a + b, 0));
  const base = total > 0 ? total : montos.reduce((a, b) => a + b, 0);
  const bandas: BandaCartera[] = BANDAS_CARTERA.map((clave, i) => ({
    clave,
    etiqueta: ETIQUETA_BANDA[clave],
    monto: montos[i],
    pct: base > 0 ? redondear1((montos[i] / base) * 100) : 0,
  }));
  const vencido = redondear2(montos[1] + montos[2] + montos[3]);
  const pctVencido = base > 0 ? redondear1((vencido / base) * 100) : 0;
  let nivel: NivelCartera;
  if (pctVencido >= 50) nivel = 'alto';
  else if (pctVencido >= 25) nivel = 'medio';
  else nivel = 'bajo';
  const mensaje =
    base === 0
      ? 'Sin cartera pendiente: no hay CFDI emitidos sin pago vinculado.'
      : `${pctVencido}% de la cartera tiene 31 días o más desde la emisión (${vencido.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })}).`;
  return { total: base, vencido, pctVencido, bandas, nivel, mensaje };
}

export interface ResumenIngresosGastos {
  meses: Array<{ mes: string; ingresos: number; gastos: number; neto: number }>;
  ingresos: number;
  gastos: number;
  neto: number;
}

/** Normaliza la serie mensual del pulso para el gráfico y calcula totales. */
export function resumenIngresosGastos(
  serie: Array<{ mes: string; entradas: number; salidas: number; neto?: number }>
): ResumenIngresosGastos {
  const meses = (serie ?? []).map((p) => {
    const ingresos = redondear2(p.entradas);
    const gastos = redondear2(p.salidas);
    return { mes: String(p.mes), ingresos, gastos, neto: redondear2(ingresos - gastos) };
  });
  const ingresos = redondear2(meses.reduce((a, m) => a + m.ingresos, 0));
  const gastos = redondear2(meses.reduce((a, m) => a + m.gastos, 0));
  return { meses, ingresos, gastos, neto: redondear2(ingresos - gastos) };
}
