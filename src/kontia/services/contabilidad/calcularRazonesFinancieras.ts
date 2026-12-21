// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { calcularBalanceGeneral, type ResultadoBalanceGeneral } from './calcularBalanceGeneral';
import { calcularEstadoResultados, type ResultadoEstadoResultados } from './calcularEstadoResultados';
import { redondear2, type DatosContables } from './tipos';

export type GrupoRazon = 'Liquidez' | 'Endeudamiento' | 'Rentabilidad' | 'Actividad';
export type UnidadRazon = 'veces' | '%' | 'días' | 'MXN';

export interface RazonFinanciera {
  clave: string;
  nombre: string;
  grupo: GrupoRazon;
  valor: number | null;
  unidad: UnidadRazon;
  formula: string;
  interpretacion: string;
  disponible: boolean;
  advertencia?: string;
}

export interface InsumosRazones {
  activoCorriente: number; pasivoCorriente: number; inventario: number; efectivo: number;
  cuentasPorCobrar: number; cuentasPorPagar: number; activoTotal: number; pasivoTotal: number;
  capitalTotal: number; ingresos: number; costos: number; gastos: number; utilidadBruta: number;
  utilidadOperativa: number; gastosFinancieros: number; promedioActivo: number; promedioCapital: number;
  promedioCxC: number; promedioInventario: number; promedioCxP: number;
}

export interface ResultadoRazonesFinancieras {
  desde: string | null; hasta: string; razones: RazonFinanciera[]; insumos: InsumosRazones;
  balance: ResultadoBalanceGeneral; estado: ResultadoEstadoResultados;
  polizasIncluidas: number; advertencias: string[];
}

const limpio = (v: unknown): string => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const tiene = (v: unknown, terminos: string[]): boolean => terminos.some((t) => limpio(v).includes(t));

/** Clasificación configurable de la posición de balance (migración 0168). */
export type ClasificacionBalance =
  | 'efectivo' | 'cxc' | 'inventario' | 'activo_corriente' | 'activo_no_corriente'
  | 'cxp' | 'pasivo_corriente' | 'pasivo_no_corriente';

type CuentaRazon = { accountId?: string; code: string; name: string; saldo?: number; importe?: number };

// --- Heurísticas de respaldo (sólo cuando la cuenta no tiene clasificación configurada) ---
function esActivoCorriente(c: { code: string; name: string }): boolean {
  const code = String(c.code);
  if (/^(12|13|14|15|16|17|18|19)/.test(code)) return false;
  if (tiene(c.name, ['fijo', 'intangible', 'maquinaria', 'equipo', 'edificio', 'terreno', 'depreciaci', 'amortizaci', 'inversion'])) return false;
  return code.startsWith('11') || tiene(c.name, ['bancos', 'caja', 'efectivo', 'clientes', 'cartera', 'deudor', 'inventario', 'almacen', 'iva', 'anticipo']);
}
function esPasivoCorriente(c: { code: string; name: string }): boolean {
  const code = String(c.code);
  if (/^(22|23|24|25|26|27|28|29)/.test(code)) return false;
  if (tiene(c.name, ['largo plazo', 'hipotec', 'diferid'])) return false;
  return code.startsWith('21') || tiene(c.name, ['proveedores', 'por pagar', 'iva', 'impuesto', 'sueldo', 'acreedor', 'anticipo']);
}
const esEfectivo = (c: { name: string }): boolean => tiene(c.name, ['bancos', 'caja', 'efectivo']);
const esCxC = (c: { name: string }): boolean => tiene(c.name, ['clientes', 'cartera', 'deudor']);
const esInventario = (c: { name: string }): boolean => tiene(c.name, ['inventario', 'almacen']);
const esCxP = (c: { name: string }): boolean => tiene(c.name, ['proveedores', 'por pagar']);
const esGastoFinanciero = (c: { name: string }): boolean => tiene(c.name, ['financier', 'interes', 'comision']);

function suma(cuentas: CuentaRazon[], filtro: (c: CuentaRazon) => boolean): number {
  return redondear2(cuentas.filter(filtro).reduce((a, c) => a + Number(c.saldo ?? c.importe ?? 0), 0));
}

function razon(clave: string, nombre: string, grupo: GrupoRazon, v: number | null, unidad: UnidadRazon, formula: string, interpretacion: string, advertencia?: string): RazonFinanciera {
  const valor = v === null || !Number.isFinite(v) ? null : redondear2(v);
  return { clave, nombre, grupo, valor, unidad, formula, interpretacion, disponible: valor !== null, advertencia: valor === null ? advertencia ?? 'No hay datos suficientes para calcularla.' : undefined };
}

export function calcularRazonesFinancieras(datos: DatosContables, periodo: { desde?: string; hasta: string }): ResultadoRazonesFinancieras {
  const { desde, hasta } = periodo;
  const balance = calcularBalanceGeneral(datos, { fecha: hasta });
  const estado = calcularEstadoResultados(datos, { desde, hasta });
  const diaAnterior = (fecha: string): string => { const d = new Date(fecha + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); };
  const balanceInicio = desde ? calcularBalanceGeneral(datos, { fecha: diaAnterior(desde) }) : null;
  const hayInicio = Boolean(balanceInicio && balanceInicio.polizasIncluidas > 0);
  const cuentasActivo = balance.grupos.activo.flatMap((g) => g.cuentas);
  const cuentasPasivo = balance.grupos.pasivo.flatMap((g) => g.cuentas);
  const cuentasActivoIni = balanceInicio?.grupos.activo.flatMap((g) => g.cuentas) ?? [];
  const cuentasPasivoIni = balanceInicio?.grupos.pasivo.flatMap((g) => g.cuentas) ?? [];

  // Clasificación configurada (migración 0168) con respaldo a la heurística cuando no hay config.
  const clasifMap = new Map(datos.cuentas.map((c) => [String(c.id), (c.clasificacionBalance ?? null) as ClasificacionBalance | null]));
  const cat = (c: CuentaRazon): ClasificacionBalance | null => clasifMap.get(String(c.accountId)) ?? null;
  const esEfectivoCfg = (c: CuentaRazon): boolean => cat(c) === 'efectivo' || (cat(c) === null && esEfectivo(c));
  const esCxCCfg = (c: CuentaRazon): boolean => cat(c) === 'cxc' || (cat(c) === null && esCxC(c));
  const esInventarioCfg = (c: CuentaRazon): boolean => cat(c) === 'inventario' || (cat(c) === null && esInventario(c));
  const esCxPCfg = (c: CuentaRazon): boolean => cat(c) === 'cxp' || (cat(c) === null && esCxP(c));
  const esActivoCorrienteCfg = (c: CuentaRazon): boolean => {
    const k = cat(c);
    if (k !== null) return ['efectivo', 'cxc', 'inventario', 'activo_corriente'].includes(k);
    return esActivoCorriente(c);
  };
  const esPasivoCorrienteCfg = (c: CuentaRazon): boolean => {
    const k = cat(c);
    if (k !== null) return ['cxp', 'pasivo_corriente'].includes(k);
    return esPasivoCorriente(c);
  };

  const activoCorriente = suma(cuentasActivo, esActivoCorrienteCfg);
  const pasivoCorriente = suma(cuentasPasivo, esPasivoCorrienteCfg);
  const inventario = suma(cuentasActivo, esInventarioCfg);
  const efectivo = suma(cuentasActivo, esEfectivoCfg);
  const cuentasPorCobrar = suma(cuentasActivo, esCxCCfg);
  const cuentasPorPagar = suma(cuentasPasivo, esCxPCfg);
  const activoTotal = redondear2(balance.activo);
  const pasivoTotal = redondear2(balance.pasivo);
  const capitalTotal = redondear2(balance.capitalTotal);
  const utilidadBruta = redondear2(estado.utilidadBruta);
  const utilidadOperativa = redondear2(estado.utilidadOperativa);
  const gastosFinancieros = redondear2(estado.detalle.gastos.filter(esGastoFinanciero).reduce((a, l) => a + l.importe, 0));
  const utilidadAntesIntereses = redondear2(utilidadOperativa + gastosFinancieros);
  const ingresos = redondear2(estado.ingresos);
  const costos = redondear2(estado.costos);
  const gastos = redondear2(estado.gastos);
  const promedio = (fin: number, ini: number | null): number => ini === null ? fin : redondear2((fin + ini) / 2);
  const promedioActivo = promedio(activoTotal, hayInicio ? balanceInicio!.activo : null);
  const promedioCapital = promedio(capitalTotal, hayInicio ? balanceInicio!.capitalTotal : null);
  const promedioCxC = promedio(cuentasPorCobrar, hayInicio ? suma(cuentasActivoIni, esCxCCfg) : null);
  const promedioInventario = promedio(inventario, hayInicio ? suma(cuentasActivoIni, esInventarioCfg) : null);
  const promedioCxP = promedio(cuentasPorPagar, hayInicio ? suma(cuentasPasivoIni, esCxPCfg) : null);
  const diasCartera = promedioCxC === 0 || ingresos === 0 ? null : (promedioCxC / ingresos) * 365;
  const diasInventario = promedioInventario === 0 || costos === 0 ? null : (promedioInventario / costos) * 365;
  const diasProveedores = promedioCxP === 0 || costos === 0 ? null : (promedioCxP / costos) * 365;
  const ciclo = diasCartera === null || diasInventario === null || diasProveedores === null ? null : diasCartera + diasInventario - diasProveedores;

  const razones: RazonFinanciera[] = [
    razon('liquidez_corriente', 'Liquidez corriente', 'Liquidez', pasivoCorriente === 0 ? null : activoCorriente / pasivoCorriente, 'veces', 'Activo corriente / Pasivo corriente', 'Pesos de activo corriente por cada peso de pasivo corriente. Referencia: > 1.5.', pasivoCorriente === 0 ? 'No hay pasivo corriente clasificado.' : undefined),
    razon('prueba_acida', 'Prueba ácida', 'Liquidez', pasivoCorriente === 0 ? null : (activoCorriente - inventario) / pasivoCorriente, 'veces', '(Activo corriente - Inventario) / Pasivo corriente', 'Liquidez sin depender de vender inventario. Referencia: > 1.0.'),
    razon('capital_trabajo', 'Capital de trabajo', 'Liquidez', activoCorriente - pasivoCorriente, 'MXN', 'Activo corriente - Pasivo corriente', 'Recursos de operación después del pasivo de corto plazo.'),
    razon('endeudamiento', 'Endeudamiento', 'Endeudamiento', activoTotal === 0 ? null : (pasivoTotal / activoTotal) * 100, '%', 'Pasivo total / Activo total', 'Porcentaje del activo financiado con deuda. Referencia: < 60%.'),
    razon('deuda_capital', 'Deuda / capital', 'Endeudamiento', capitalTotal === 0 ? null : pasivoTotal / capitalTotal, 'veces', 'Pasivo total / Capital total', 'Apalancamiento financiero. Referencia: < 1.0.'),
    razon('apalancamiento', 'Apalancamiento', 'Endeudamiento', capitalTotal === 0 ? null : activoTotal / capitalTotal, 'veces', 'Activo total / Capital total', 'Pesos de activo por cada peso de capital.'),
    razon('margen_bruto', 'Margen bruto', 'Rentabilidad', ingresos === 0 ? null : (utilidadBruta / ingresos) * 100, '%', 'Utilidad bruta / Ingresos', 'Rentabilidad después del costo de ventas.'),
    razon('margen_operativo', 'Margen operativo', 'Rentabilidad', ingresos === 0 ? null : (utilidadOperativa / ingresos) * 100, '%', 'Utilidad operativa / Ingresos', 'Rentabilidad antes de ISR, PTU y partidas no operativas.'),
    razon('roa', 'ROA operativo', 'Rentabilidad', promedioActivo === 0 ? null : (utilidadOperativa / promedioActivo) * 100, '%', 'Utilidad operativa / Activo promedio', 'Rendimiento del activo antes de intereses e impuestos.'),
    razon('roe', 'ROE operativo', 'Rentabilidad', promedioCapital === 0 ? null : (utilidadOperativa / promedioCapital) * 100, '%', 'Utilidad operativa / Capital promedio', 'Rendimiento del capital antes de intereses e impuestos.'),
    razon('rotacion_cartera', 'Rotación de cartera', 'Actividad', promedioCxC === 0 ? null : ingresos / promedioCxC, 'veces', 'Ingresos / Cuentas por cobrar promedio', 'Veces que se cobra la cartera en el período.'),
    razon('dias_cartera', 'Días de cartera', 'Actividad', diasCartera, 'días', 'Cuentas por cobrar promedio / Ingresos x 365', 'Días promedio para cobrar. Menor es mejor.'),
    razon('rotacion_inventario', 'Rotación de inventario', 'Actividad', promedioInventario === 0 ? null : costos / promedioInventario, 'veces', 'Costo de ventas / Inventario promedio', 'Veces que rota el inventario.'),
    razon('dias_inventario', 'Días de inventario', 'Actividad', diasInventario, 'días', 'Inventario promedio / Costo de ventas x 365', 'Días que tarda en venderse el inventario.'),
    razon('rotacion_proveedores', 'Rotación de proveedores', 'Actividad', promedioCxP === 0 ? null : costos / promedioCxP, 'veces', 'Costo de ventas / Cuentas por pagar promedio', 'Veces que se paga a proveedores en el período.'),
    razon('dias_proveedores', 'Días de proveedores', 'Actividad', diasProveedores, 'días', 'Cuentas por pagar promedio / Costo de ventas x 365', 'Días promedio de financiamiento de proveedores.'),
    razon('ciclo_efectivo', 'Ciclo de conversión de efectivo', 'Actividad', ciclo, 'días', 'Días de cartera + días de inventario - días de proveedores', 'Días entre pagar y cobrar. Menor es mejor.'),
    razon('cobertura_intereses', 'Cobertura de intereses', 'Rentabilidad', gastosFinancieros === 0 ? null : utilidadAntesIntereses / gastosFinancieros, 'veces', '(Utilidad operativa + Gastos financieros) / Gastos financieros', 'Capacidad de cubrir intereses con la operación. Referencia: > 2.0.'),
  ];

  const advertencias = [...balance.advertencias, ...estado.advertencias];
  if (balance.polizasIncluidas === 0) advertencias.push('No hay pólizas contabilizadas: las razones no se pueden calcular.');
  if (activoCorriente === 0) advertencias.push('No se identificaron cuentas de activo corriente; revisa la clasificación del catálogo.');
  if (pasivoCorriente === 0) advertencias.push('No se identificaron cuentas de pasivo corriente; revisa la clasificación del catálogo.');
  if (inventario === 0) advertencias.push('Sin inventario: la prueba ácida y las rotaciones de inventario no están disponibles.');
  if (ingresos === 0) advertencias.push('Sin ingresos en el período: márgenes y rotación de cartera no están disponibles.');

  return {
    desde: desde ?? null, hasta, razones,
    insumos: { activoCorriente, pasivoCorriente, inventario, efectivo, cuentasPorCobrar, cuentasPorPagar, activoTotal, pasivoTotal, capitalTotal, ingresos, costos, gastos, utilidadBruta, utilidadOperativa, gastosFinancieros, promedioActivo, promedioCapital, promedioCxC, promedioInventario, promedioCxP },
    balance, estado, polizasIncluidas: balance.polizasIncluidas, advertencias: [...new Set(advertencias)],
  };
}
