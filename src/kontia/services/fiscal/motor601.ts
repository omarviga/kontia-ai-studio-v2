// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Motor de cálculo 601 (Hito 4)
 * ---------------------------------------------------------------------------
 * Cálculo determinista en centavos, con cobertura, bloqueos explícitos y snapshot.
 *
 * LO QUE HACE
 *  · ISR anual PM 601: ingresos − deducciones autorizadas − pérdidas, tasa 30 %.
 *  · ISR provisional: coeficiente del ejercicio anterior × ingresos del período (Art. 14 LISR).
 *  · IVA mensual: trasladado − acreditable − retenido − saldo a favor anterior.
 *  · Retenciones enteradas y consolidado por actividad (solo partidas de resultado).
 *
 * LO QUE NO HACE
 *  · No inventa el coeficiente: sin coeficiente, el provisional queda bloqueado.
 *  · No usa 30 % mensual sobre ingresos: eso no es el cálculo legal del provisional.
 *  · No presenta declaraciones ni contabiliza. `listo_para_declarar` significa que el contador
 *    puede exportar/revisar, no que KONTIA haya presentado algo.
 *
 * Bloqueos: registro sin confirmar, cobertura incompleta, clasificaciones provisionales,
 * 69-B definitivo sin sentencia, coeficiente faltante, régimen no soportado.
 */
import {
  consolidarPorActividad,
  type LineaFiscal,
} from '@/kontia/services/fiscal/actividadAtribucion';

export const MOTOR_601_VERSION = '601.2026.1';
export const TASA_ISR_601 = 0.3;

export type EstadoCalculo = 'incompleto' | 'calculado' | 'unsupported' | 'listo_para_declarar';

export interface EntradaMotor601 {
  regimeCode: string;
  registroConfirmado: boolean;
  periodo: { year: number; month: number };
  lineas: LineaFiscal[];
  /** IVA trasladado cobrado del período, en centavos. */
  ivaTrasladadoCentavos: number;
  /** IVA acreditable pagado del período, en centavos. */
  ivaAcreditableCentavos: number;
  ivaRetenidoCentavos: number;
  saldoFavorIvaAnteriorCentavos?: number;
  retencionesIsrCentavos: number;
  retencionesIvaCentavos: number;
  /** Deducciones no deducibles aprobadas por el contador (clasificaciones aprobadas), centavos. */
  deduccionesNoDeduciblesCentavos?: number;
  /** IVA no acreditable aprobado, centavos. */
  ivaNoAcreditableCentavos?: number;
  /** CFDI con 69-B definitivo sin sentencia; se excluyen completos de deducciones. */
  monto69bDefinitivoCentavos?: number;
  /** IVA de los CFDI 69-B definitivos; se excluye del acreditable. */
  iva69bDefinitivoCentavos?: number;
  /** Coeficiente de utilidad del ejercicio anterior (0–1). Sin él no hay provisional. */
  coeficienteAnual?: number | null;
  perdidasFiscalesCentavos?: number;
  pagosProvisionalesCentavos?: number;
  /** Clasificaciones pendientes de aprobación (bloquean el cierre). */
  clasificacionesPendientes?: number;
  /** CFDI recibidos que nunca fueron clasificados (bloquean el cierre). */
  cfdisSinClasificar?: number;
}

export interface Totales601 {
  ingresosCentavos: number;
  gastosCentavos: number;
  deduccionesCentavos: number;
  baseIsrCentavos: number;
  isrAnualCentavos: number;
}

export interface ResultadoMotor601 {
  version: string;
  status: EstadoCalculo;
  ruleSetVersion: string;
  coverage: {
    partidasResultado: number;
    asignadas: number;
    sinActividad: number;
    porcentaje: number;
    estado: string;
  };
  actividades: Record<string, Totales601>;
  consolidado: Totales601;
  iva: {
    trasladadoCentavos: number;
    acreditableCentavos: number;
    retenidoCentavos: number;
    saldoFavorAnteriorCentavos: number;
    aCargoCentavos: number;
    aFavorCentavos: number;
  };
  isr: {
    modo: 'anual' | 'provisional';
    coeficiente: number | null;
    utilidadProvisionalCentavos: number | null;
    isrProvisionalCentavos: number | null;
    pagosProvisionalesCentavos: number;
    isrNetoAnualCentavos: number;
  };
  retenciones: { isrCentavos: number; ivaCentavos: number };
  blockedReasons: string[];
  warnings: string[];
  listoParaDeclarar: boolean;
  inputHash: string;
}

type InputsHash = Omit<EntradaMotor601, 'lineas'> & { partidas: number; lineasHash: string; ruleSetVersion: string };

const cents = (n: number | null | undefined): number => Math.round(Number(n ?? 0));
const tasa30 = (base: number): number => Math.round(base * TASA_ISR_601);
const noNeg = (n: number): number => (n < 0 ? 0 : n);

function huellaLineas(lineas: EntradaMotor601['lineas']): string {
  const texto = [...lineas]
    .map((l) => `${l.id}|${l.entryId ?? ''}|${l.accountType}|${l.debit}|${l.credit}|${l.activityId ?? ''}`)
    .sort()
    .join(';');
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < texto.length; i++) { hash ^= BigInt(texto.charCodeAt(i)); hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn; }
  return hash.toString(16).padStart(16, '0');
}

function hashEntrada({ lineas, ...resto }: EntradaMotor601, partidas: number): string {
  const entrada: InputsHash = { ...resto, partidas, lineasHash: huellaLineas(lineas), ruleSetVersion: MOTOR_601_VERSION };
  const texto = JSON.stringify(entrada, Object.keys(entrada).sort());
  let hash = 0xcbf29ce484222325n;
  const primo = 0x100000001b3n;
  const mascara = 0xffffffffffffffffn;
  for (let i = 0; i < texto.length; i++) {
    hash ^= BigInt(texto.charCodeAt(i));
    hash = (hash * primo) & mascara;
  }
  return `601-v1:${hash.toString(16).padStart(16, '0')}`;
}

export function calcular601(entrada: EntradaMotor601): ResultadoMotor601 {
  const blocked: string[] = [];
  const warnings: string[] = [];
  const consolidado = consolidarPorActividad(entrada.lineas);
  const cobertura = consolidado.cobertura;

  if (entrada.regimeCode !== '601') {
    return {
      version: MOTOR_601_VERSION,
      status: 'unsupported',
      ruleSetVersion: MOTOR_601_VERSION,
      coverage: cobertura,
      actividades: {},
      consolidado: { ingresosCentavos: 0, gastosCentavos: 0, deduccionesCentavos: 0, baseIsrCentavos: 0, isrAnualCentavos: 0 },
      iva: { trasladadoCentavos: 0, acreditableCentavos: 0, retenidoCentavos: 0, saldoFavorAnteriorCentavos: 0, aCargoCentavos: 0, aFavorCentavos: 0 },
      isr: { modo: 'anual', coeficiente: null, utilidadProvisionalCentavos: null, isrProvisionalCentavos: null, pagosProvisionalesCentavos: 0, isrNetoAnualCentavos: 0 },
      retenciones: { isrCentavos: 0, ivaCentavos: 0 },
      blockedReasons: [`Régimen ${entrada.regimeCode} no soportado por el motor 601.`],
      warnings: [],
      listoParaDeclarar: false,
      inputHash: hashEntrada(entrada, 0),
    };
  }

  if (!entrada.registroConfirmado) blocked.push('Registro fiscal pendiente de confirmación del contador.');
  if (cobertura.estado !== 'completa') {
    blocked.push(`Cobertura incompleta: ${cobertura.sinActividad} partida(s) de resultado sin actividad.`);
  }
  if ((entrada.clasificacionesPendientes ?? 0) > 0) {
    blocked.push(`${entrada.clasificacionesPendientes} clasificación(es) de CFDI pendientes de aprobación.`);
  }
  if ((entrada.cfdisSinClasificar ?? 0) > 0) {
    blocked.push(`${entrada.cfdisSinClasificar} CFDI recibido(s) sin clasificar; no se pueden deducir como limpios.`);
  }
  if (cobertura.partidasResultado === 0) {
    warnings.push('El período no tiene partidas de resultado.');
    blocked.push('Sin partidas de resultado: no hay base para calcular el período.');
  }
  if (entrada.coeficienteAnual === null || entrada.coeficienteAnual === undefined) {
    blocked.push('Falta el coeficiente de utilidad del ejercicio anterior; el ISR provisional no se calcula.');
  } else if (entrada.coeficienteAnual < 0 || entrada.coeficienteAnual > 1) {
    blocked.push('El coeficiente de utilidad debe estar entre 0 y 1.');
  }

  const ingresos = cents(consolidado.consolidado.ingresos);
  const gastos = cents(consolidado.consolidado.gastos);
  if (gastos > ingresos + 1_000_000) warnings.push('Los gastos superan los ingresos del período; verifica la integración.');

  const noDeducibles = cents(entrada.deduccionesNoDeduciblesCentavos);
  const monto69b = cents(entrada.monto69bDefinitivoCentavos);
  const perdidas = noNeg(cents(entrada.perdidasFiscalesCentavos));
  const ajusteTotal = Math.min(gastos, Math.max(0, noDeducibles + monto69b));
  const deducciones = noNeg(gastos - ajusteTotal);
  const base = noNeg(ingresos - deducciones - perdidas);
  const isrAnual = tasa30(base);
  const pagos = noNeg(cents(entrada.pagosProvisionalesCentavos));
  const isrNeto = noNeg(isrAnual - pagos);

  // F-06: los ajustes globales se distribuyen por actividad para que la suma cuadre con el consolidado.
  const idsActividad = Object.keys(consolidado.actividades).sort();
  const pesosGasto = idsActividad.map((id) => cents(consolidado.actividades[id].gastos));
  const asignarPorGasto = (monto: number): number[] => {
    if (idsActividad.length === 0) return [];
    if (monto <= 0) return idsActividad.map(() => 0);
    const totalPesos = pesosGasto.reduce((a, b) => a + b, 0);
    if (totalPesos <= 0) return idsActividad.map((_, i) => (i === idsActividad.length - 1 ? monto : 0));
    let asignado = 0;
    return idsActividad.map((_, i) => {
      if (i === idsActividad.length - 1) return Math.max(0, monto - asignado);
      const parte = Math.round((monto * pesosGasto[i]) / totalPesos);
      asignado += parte;
      return parte;
    });
  };
  const ajustesPorActividad = asignarPorGasto(ajusteTotal);
  const borradores = idsActividad.map((id, i) => {
    const ing = cents(consolidado.actividades[id].ingresos);
    const gas = cents(consolidado.actividades[id].gastos);
    const ded = Math.max(0, gas - ajustesPorActividad[i]);
    return { id, ing, gas, ded, baseBruta: Math.max(0, ing - ded) };
  });
  const baseBrutaTotal = borradores.reduce((n, b) => n + b.baseBruta, 0);
  const perdidaAplicada = Math.min(perdidas, baseBrutaTotal);
  const pesosBase = borradores.map((b) => b.baseBruta);
  let perdidaAsignada = 0;
  const actividades: Record<string, Totales601> = {};
  borradores.forEach((b, i) => {
    const ultimo = i === borradores.length - 1;
    const perdidaParte = baseBrutaTotal <= 0
      ? 0
      : ultimo
        ? Math.max(0, perdidaAplicada - perdidaAsignada)
        : Math.round((perdidaAplicada * pesosBase[i]) / baseBrutaTotal);
    perdidaAsignada += perdidaParte;
    const baseActividad = Math.max(0, b.baseBruta - perdidaParte);
    actividades[b.id] = {
      ingresosCentavos: b.ing,
      gastosCentavos: b.gas,
      deduccionesCentavos: b.ded,
      baseIsrCentavos: baseActividad,
      isrAnualCentavos: tasa30(baseActividad),
    };
  });
  // Ajuste de centavos para que la suma de ISR por actividad sea exactamente el ISR consolidado.
  if (idsActividad.length > 0) {
    const sumaIsr = Object.values(actividades).reduce((n, a) => n + a.isrAnualCentavos, 0);
    const ultima = actividades[idsActividad[idsActividad.length - 1]];
    ultima.isrAnualCentavos = Math.max(0, ultima.isrAnualCentavos + (isrAnual - sumaIsr));
  }

  let utilidadProvisional: number | null = null;
  let isrProvisional: number | null = null;
  if (entrada.coeficienteAnual !== null && entrada.coeficienteAnual !== undefined && entrada.coeficienteAnual >= 0 && entrada.coeficienteAnual <= 1) {
    utilidadProvisional = Math.round(ingresos * entrada.coeficienteAnual);
    isrProvisional = tasa30(utilidadProvisional);
  }

  const ivaTrasladado = noNeg(cents(entrada.ivaTrasladadoCentavos));
  const ivaAcreditableBruto = noNeg(cents(entrada.ivaAcreditableCentavos));
  const ivaNoAcreditable = Math.min(ivaAcreditableBruto, noNeg(cents(entrada.ivaNoAcreditableCentavos)));
  const iva69b = Math.min(noNeg(ivaAcreditableBruto - ivaNoAcreditable), noNeg(cents(entrada.iva69bDefinitivoCentavos)));
  const ivaAcreditable = noNeg(ivaAcreditableBruto - ivaNoAcreditable - iva69b);
  const ivaRetenido = noNeg(cents(entrada.ivaRetenidoCentavos));
  const saldoFavor = noNeg(cents(entrada.saldoFavorIvaAnteriorCentavos));
  const ivaResultado = ivaTrasladado - ivaAcreditable - ivaRetenido - saldoFavor;
  const ivaACargo = noNeg(ivaResultado);
  const ivaAFavor = noNeg(-ivaResultado);
  if (ivaAFavor > 0) warnings.push('El IVA del período resulta en saldo a favor; no es importe a pagar.');

  const status: EstadoCalculo = blocked.length > 0 ? 'incompleto' : 'listo_para_declarar';
  const inputHash = hashEntrada(entrada, entrada.lineas.length);

  return {
    version: MOTOR_601_VERSION,
    status,
    ruleSetVersion: MOTOR_601_VERSION,
    coverage: cobertura,
    actividades,
    consolidado: {
      ingresosCentavos: ingresos,
      gastosCentavos: gastos,
      deduccionesCentavos: deducciones,
      baseIsrCentavos: base,
      isrAnualCentavos: isrAnual,
    },
    iva: {
      trasladadoCentavos: ivaTrasladado,
      acreditableCentavos: ivaAcreditable,
      retenidoCentavos: ivaRetenido,
      saldoFavorAnteriorCentavos: saldoFavor,
      aCargoCentavos: ivaACargo,
      aFavorCentavos: ivaAFavor,
    },
    isr: {
      modo: entrada.periodo.month >= 1 && entrada.periodo.month <= 11 && isrProvisional !== null
        ? 'provisional'
        : 'anual',
      coeficiente: entrada.coeficienteAnual ?? null,
      utilidadProvisionalCentavos: utilidadProvisional,
      isrProvisionalCentavos: isrProvisional,
      pagosProvisionalesCentavos: pagos,
      isrNetoAnualCentavos: isrNeto,
    },
    retenciones: {
      isrCentavos: noNeg(cents(entrada.retencionesIsrCentavos)),
      ivaCentavos: noNeg(cents(entrada.retencionesIvaCentavos)),
    },
    blockedReasons: blocked,
    warnings,
    listoParaDeclarar: status === 'listo_para_declarar',
    inputHash,
  };
}
