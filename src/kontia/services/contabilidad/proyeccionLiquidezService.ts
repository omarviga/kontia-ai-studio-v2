/**
 * KONTIA — Proyección analítica de liquidez operativa a 30, 60 y 90 días
 * ---------------------------------------------------------------------------
 * Proyecta la liquidez operativa usando datos reales de:
 *   1. Saldo inicial de efectivo (contable o bancario conciliado, elegido explícitamente).
 *   2. Cartera pendiente de cobro (CxC) y pago (CxP) de CFDI tipo I método PPD sin pago vinculado,
 *      reutilizando `antiguedadSaldos` y `tiempoPago` de `informesCfdiService.ts`.
 *   3. Egreso operativo recurrente mensual opcional capturado por el usuario (por defecto $0,
 *      sin inventar gastos ficticios).
 *
 * Cada escenario declara explícitamente sus porcentajes de cobro/pago por bucket y horizonte
 * para que toda cifra sea auditable peso por peso.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  antiguedadSaldos,
  cfdiDesdeFila,
  tiempoPago,
  type BucketAntiguedad,
  type PagoInforme,
} from '@/kontia/services/informesCfdiService';

export type EscenarioLiquidez = 'conservador' | 'base' | 'optimista';
export type NivelLiquidez = 'holgado' | 'ajustado' | 'riesgo';
export type HorizonteDias = 30 | 60 | 90;

export const HORIZONTES_LIQUIDEZ: readonly HorizonteDias[] = [30, 60, 90] as const;

export type BucketsCartera = Record<BucketAntiguedad, number>;

export interface MatrizEscenario {
  id: EscenarioLiquidez;
  etiqueta: string;
  descripcion: string;
  /** Porcentaje [días 1-30, días 31-60, días 61-90] que se cobra de cada bucket CxC. */
  cobroPorBucket: Record<BucketAntiguedad, [number, number, number]>;
  /** Porcentaje [días 1-30, días 31-60, días 61-90] que se paga de cada bucket CxP. */
  pagoPorBucket: Record<BucketAntiguedad, [number, number, number]>;
}

/**
 * Supuestos explícitos por escenario.
 * La suma de cada arreglo [d30, d60, d90] es <= 1 (el resto queda como remanente > 90 días).
 */
export const ESCENARIOS_LIQUIDEZ: Record<EscenarioLiquidez, MatrizEscenario> = {
  conservador: {
    id: 'conservador',
    etiqueta: 'Conservador',
    descripcion: 'Cobranza más lenta con pagos prioritarios exigidos en el corto plazo.',
    cobroPorBucket: {
      '0_30': [0.35, 0.35, 0.2],
      '31_60': [0.25, 0.25, 0.15],
      '61_90': [0.15, 0.15, 0.1],
      '90_plus': [0.05, 0.05, 0.05],
    },
    pagoPorBucket: {
      '0_30': [0.7, 0.25, 0.05],
      '31_60': [0.9, 0.1, 0],
      '61_90': [1, 0, 0],
      '90_plus': [1, 0, 0],
    },
  },
  base: {
    id: 'base',
    etiqueta: 'Base',
    descripcion: 'Cobranza y pagos escalonados conforme a la antigüedad vigente de cartera.',
    cobroPorBucket: {
      '0_30': [0.5, 0.35, 0.15],
      '31_60': [0.45, 0.3, 0.1],
      '61_90': [0.25, 0.25, 0.15],
      '90_plus': [0.1, 0.1, 0.05],
    },
    pagoPorBucket: {
      '0_30': [0.5, 0.35, 0.15],
      '31_60': [0.75, 0.25, 0],
      '61_90': [0.9, 0.1, 0],
      '90_plus': [1, 0, 0],
    },
  },
  optimista: {
    id: 'optimista',
    etiqueta: 'Optimista',
    descripcion: 'Cobranza ágil y programación ordenada de pagos a proveedores.',
    cobroPorBucket: {
      '0_30': [0.7, 0.25, 0.05],
      '31_60': [0.6, 0.3, 0.1],
      '61_90': [0.4, 0.3, 0.15],
      '90_plus': [0.2, 0.15, 0.1],
    },
    pagoPorBucket: {
      '0_30': [0.35, 0.35, 0.3],
      '31_60': [0.5, 0.35, 0.15],
      '61_90': [0.65, 0.25, 0.1],
      '90_plus': [0.75, 0.15, 0.1],
    },
  },
};

export interface HorizonteProyeccion {
  dias: HorizonteDias;
  etiqueta: string;
  tramo: string;
  saldoInicialTramo: number;
  entradasTramo: number;
  salidasTramo: number;
  recurrenteTramo: number;
  flujoNetoTramo: number;
  entradasAcumuladas: number;
  salidasAcumuladas: number;
  recurrenteAcumulado: number;
  flujoNetoAcumulado: number;
  saldoFinal: number;
  /** (Saldo inicial + entradas acumuladas) / salidas totales acumuladas; null si no hay salidas. */
  indiceLiquidez: number | null;
  /** Días estimados de cobertura con el ritmo de salida del horizonte; null si salidas = 0. */
  diasCobertura: number | null;
  nivel: NivelLiquidez;
}

export interface TrazabilidadBucket {
  bucket: BucketAntiguedad;
  etiqueta: string;
  saldoTotal: number;
  tramo30: number;
  tramo60: number;
  tramo90: number;
  total90: number;
  remanentePost90: number;
}

export interface ResultadoProyeccionLiquidez {
  escenario: MatrizEscenario;
  saldoInicial: number;
  egresoOperativoMensual: number;
  cxcTotal: number;
  cxpTotal: number;
  factorCobroAjustado: number;
  diasPromedioCobro: number | null;
  horizontes: [HorizonteProyeccion, HorizonteProyeccion, HorizonteProyeccion];
  trazabilidadCxc: TrazabilidadBucket[];
  trazabilidadCxp: TrazabilidadBucket[];
  saldoMinimo: number;
  horizonteCritico: HorizonteDias | null;
  brechaEfectivo: number;
  nivelGlobal: NivelLiquidez;
  comparativoEscenarios: Record<
    EscenarioLiquidez,
    { saldo30: number; saldo60: number; saldo90: number; nivelGlobal: NivelLiquidez }
  >;
}

export interface CarteraLiquidezCargada {
  corte: string;
  cxc: { total: number; pendientes: number; buckets: BucketsCartera };
  cxp: { total: number; pendientes: number; buckets: BucketsCartera };
  diasPromedioCobro: number | null;
  facturasAnalizadas: number;
  pagosVinculados: number;
}

const BUCKETS_ORDEN: readonly { clave: BucketAntiguedad; etiqueta: string }[] = [
  { clave: '0_30', etiqueta: '0–30 días (vigente)' },
  { clave: '31_60', etiqueta: '31–60 días' },
  { clave: '61_90', etiqueta: '61–90 días' },
  { clave: '90_plus', etiqueta: '90+ días' },
];

const r2 = (n: number): number => Math.round(((Number.isFinite(n) ? n : 0) + Number.EPSILON) * 100) / 100;
const noNeg = (n: number): number => Math.max(0, Number.isFinite(n) ? n : 0);

function clasificarNivel(saldoFinal: number, egresosTotalesAcumulados: number): NivelLiquidez {
  if (saldoFinal < 0) return 'riesgo';
  if (egresosTotalesAcumulados > 0 && saldoFinal < egresosTotalesAcumulados * 0.25) {
    return 'ajustado';
  }
  return 'holgado';
}

function calcularEscenario(opts: {
  saldoInicial: number;
  cxcBuckets: BucketsCartera;
  cxpBuckets: BucketsCartera;
  egresoOperativoMensual: number;
  diasPromedioCobro: number | null;
  escenario: EscenarioLiquidez;
}): Omit<ResultadoProyeccionLiquidez, 'comparativoEscenarios'> {
  const matriz = ESCENARIOS_LIQUIDEZ[opts.escenario];
  const saldoInicial = r2(opts.saldoInicial);
  const recurrenteMensual = r2(noNeg(opts.egresoOperativoMensual));

  // Ajuste ligero y acotado cuando hay historial real de días promedio de cobro (> 0):
  // acelera o retrasa únicamente la proporción del bucket 0–30 días hacia los primeros 30 días.
  const diasCobro =
    opts.diasPromedioCobro !== null && opts.diasPromedioCobro > 0
      ? opts.diasPromedioCobro
      : null;
  const factorCobroAjustado =
    diasCobro !== null ? r2(Math.min(1.2, Math.max(0.7, 30 / diasCobro))) : 1;

  const trazabilidadCxc: TrazabilidadBucket[] = BUCKETS_ORDEN.map(({ clave, etiqueta }) => {
    const saldo = r2(noNeg(opts.cxcBuckets[clave]));
    const [p30Base, p60Base, p90Base] = matriz.cobroPorBucket[clave];
    let p30 = p30Base;
    let p60 = p60Base;
    let p90 = p90Base;
    if (clave === '0_30' && diasCobro !== null) {
      const cap = Math.min(1, p30Base + p60Base + p90Base);
      p30 = Math.min(cap, p30Base * factorCobroAjustado);
      const restante = Math.max(0, cap - p30);
      const baseRestante = p60Base + p90Base;
      p60 = baseRestante > 0 ? restante * (p60Base / baseRestante) : restante;
      p90 = Math.max(0, restante - p60);
    }
    const tramo30 = r2(saldo * p30);
    const tramo60 = r2(saldo * p60);
    const tramo90 = r2(saldo * p90);
    const total90 = r2(Math.min(saldo, tramo30 + tramo60 + tramo90));
    const remanentePost90 = r2(Math.max(0, saldo - total90));
    return { bucket: clave, etiqueta, saldoTotal: saldo, tramo30, tramo60, tramo90, total90, remanentePost90 };
  });

  const trazabilidadCxp: TrazabilidadBucket[] = BUCKETS_ORDEN.map(({ clave, etiqueta }) => {
    const saldo = r2(noNeg(opts.cxpBuckets[clave]));
    const [p30, p60, p90] = matriz.pagoPorBucket[clave];
    const tramo30 = r2(saldo * p30);
    const tramo60 = r2(saldo * p60);
    const tramo90 = r2(saldo * p90);
    const total90 = r2(Math.min(saldo, tramo30 + tramo60 + tramo90));
    const remanentePost90 = r2(Math.max(0, saldo - total90));
    return { bucket: clave, etiqueta, saldoTotal: saldo, tramo30, tramo60, tramo90, total90, remanentePost90 };
  });

  const sumEntradasTramo: [number, number, number] = [
    r2(trazabilidadCxc.reduce((a, b) => a + b.tramo30, 0)),
    r2(trazabilidadCxc.reduce((a, b) => a + b.tramo60, 0)),
    r2(trazabilidadCxc.reduce((a, b) => a + b.tramo90, 0)),
  ];
  const sumSalidasTramo: [number, number, number] = [
    r2(trazabilidadCxp.reduce((a, b) => a + b.tramo30, 0)),
    r2(trazabilidadCxp.reduce((a, b) => a + b.tramo60, 0)),
    r2(trazabilidadCxp.reduce((a, b) => a + b.tramo90, 0)),
  ];

  const cxcTotal = r2(trazabilidadCxc.reduce((a, b) => a + b.saldoTotal, 0));
  const cxpTotal = r2(trazabilidadCxp.reduce((a, b) => a + b.saldoTotal, 0));

  let saldoPrevio = saldoInicial;
  let entAcum = 0;
  let salAcum = 0;
  let recAcum = 0;
  const etiquetasTramo: [string, string, string] = ['Días 1–30', 'Días 31–60', 'Días 61–90'];
  const listaHorizontes: HorizonteProyeccion[] = [];

  for (let i = 0; i < 3; i++) {
    const dias = HORIZONTES_LIQUIDEZ[i] ?? 30;
    const entradasTramo = sumEntradasTramo[i] ?? 0;
    const salidasTramo = sumSalidasTramo[i] ?? 0;
    const recurrenteTramo = recurrenteMensual;
    const flujoNetoTramo = r2(entradasTramo - salidasTramo - recurrenteTramo);
    entAcum = r2(entAcum + entradasTramo);
    salAcum = r2(salAcum + salidasTramo);
    recAcum = r2(recAcum + recurrenteTramo);
    const flujoNetoAcumulado = r2(entAcum - salAcum - recAcum);
    const saldoFinal = r2(saldoInicial + flujoNetoAcumulado);
    const egresosTotalesAcum = r2(salAcum + recAcum);
    const indiceLiquidez =
      egresosTotalesAcum > 0 ? r2((saldoInicial + entAcum) / egresosTotalesAcum) : null;
    const egresoDiario = egresosTotalesAcum > 0 ? egresosTotalesAcum / dias : 0;
    const diasCobertura =
      egresoDiario > 0 ? Math.max(0, Math.round((saldoInicial + entAcum) / egresoDiario)) : null;

    listaHorizontes.push({
      dias,
      etiqueta: `${dias} días`,
      tramo: etiquetasTramo[i] ?? '',
      saldoInicialTramo: saldoPrevio,
      entradasTramo,
      salidasTramo,
      recurrenteTramo,
      flujoNetoTramo,
      entradasAcumuladas: entAcum,
      salidasAcumuladas: salAcum,
      recurrenteAcumulado: recAcum,
      flujoNetoAcumulado,
      saldoFinal,
      indiceLiquidez,
      diasCobertura,
      nivel: clasificarNivel(saldoFinal, egresosTotalesAcum),
    });

    saldoPrevio = saldoFinal;
  }

  const h30 = listaHorizontes[0]!;
  const h60 = listaHorizontes[1]!;
  const h90 = listaHorizontes[2]!;
  const horizontes: [HorizonteProyeccion, HorizonteProyeccion, HorizonteProyeccion] = [h30, h60, h90];

  const minHorizonte = horizontes.reduce((min, h) => (h.saldoFinal < min.saldoFinal ? h : min), h30);
  const primeroNegativo = horizontes.find((h) => h.saldoFinal < 0) ?? null;
  const brechaEfectivo = minHorizonte.saldoFinal < 0 ? r2(Math.abs(minHorizonte.saldoFinal)) : 0;

  let nivelGlobal: NivelLiquidez = 'holgado';
  if (horizontes.some((h) => h.nivel === 'riesgo')) nivelGlobal = 'riesgo';
  else if (horizontes.some((h) => h.nivel === 'ajustado')) nivelGlobal = 'ajustado';

  return {
    escenario: matriz,
    saldoInicial,
    egresoOperativoMensual: recurrenteMensual,
    cxcTotal,
    cxpTotal,
    factorCobroAjustado,
    diasPromedioCobro: diasCobro,
    horizontes,
    trazabilidadCxc,
    trazabilidadCxp,
    saldoMinimo: minHorizonte.saldoFinal,
    horizonteCritico: primeroNegativo ? primeroNegativo.dias : null,
    brechaEfectivo,
    nivelGlobal,
  };
}

/** Calcula la proyección analítica de liquidez a 30, 60 y 90 días con comparativo de escenarios. */
export function calcularProyeccionLiquidez30_60_90(opts: {
  saldoInicial: number;
  cxcBuckets: BucketsCartera;
  cxpBuckets: BucketsCartera;
  egresoOperativoMensual?: number;
  diasPromedioCobro?: number | null;
  escenario?: EscenarioLiquidez;
}): ResultadoProyeccionLiquidez {
  const baseInput = {
    saldoInicial: opts.saldoInicial,
    cxcBuckets: opts.cxcBuckets,
    cxpBuckets: opts.cxpBuckets,
    egresoOperativoMensual: opts.egresoOperativoMensual ?? 0,
    diasPromedioCobro: opts.diasPromedioCobro ?? null,
  };
  const seleccionado = opts.escenario ?? 'base';
  const principal = calcularEscenario({ ...baseInput, escenario: seleccionado });
  const cons = calcularEscenario({ ...baseInput, escenario: 'conservador' });
  const bas = calcularEscenario({ ...baseInput, escenario: 'base' });
  const opt = calcularEscenario({ ...baseInput, escenario: 'optimista' });

  return {
    ...principal,
    comparativoEscenarios: {
      conservador: {
        saldo30: cons.horizontes[0].saldoFinal,
        saldo60: cons.horizontes[1].saldoFinal,
        saldo90: cons.horizontes[2].saldoFinal,
        nivelGlobal: cons.nivelGlobal,
      },
      base: {
        saldo30: bas.horizontes[0].saldoFinal,
        saldo60: bas.horizontes[1].saldoFinal,
        saldo90: bas.horizontes[2].saldoFinal,
        nivelGlobal: bas.nivelGlobal,
      },
      optimista: {
        saldo30: opt.horizontes[0].saldoFinal,
        saldo60: opt.horizontes[1].saldoFinal,
        saldo90: opt.horizontes[2].saldoFinal,
        nivelGlobal: opt.nivelGlobal,
      },
    },
  };
}

/** Carga la cartera real PPD (CxC y CxP) y los pagos conciliados desde Supabase. */
export async function cargarCarteraProyeccionLiquidez(opts: {
  organizationId: string;
  legalEntityId: string;
  rfcPropio: string;
  corte?: string | undefined;
}): Promise<CarteraLiquidezCargada> {
  const sb = getSupabase();
  const corte =
    opts.corte ||
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Mexico_City',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

  const { data: filas, error: errCfdi } = await sb
    .from('cfdi_documents')
    .select(
      'id, uuid, cfdi_type, series, folio, issue_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, subtotal_amount, iva_amount, total_amount, ret_isr, ret_iva, payment_method, payment_form, sat_status, sello_sat_status, sello_sat_reason',
    )
    .eq('organization_id', opts.organizationId)
    .eq('legal_entity_id', opts.legalEntityId)
    .eq('cfdi_type', 'I')
    .eq('payment_method', 'PPD')
    .order('issue_date', { ascending: false })
    .limit(2000);

  if (errCfdi) throw new Error(errCfdi.message);

  const lista = (filas ?? [])
    .map((f) => cfdiDesdeFila(f as Record<string, unknown>))
    .filter((c) => !String(c.estatusSat).toLowerCase().includes('cancelad'));

  const { data: matches } = await sb
    .from('reconciliation_matches')
    .select('id, bank_transaction_id')
    .eq('organization_id', opts.organizationId)
    .eq('legal_entity_id', opts.legalEntityId);

  const matchIds = (matches ?? []).map((m) => String(m.id));
  const txIds = (matches ?? []).map((m) => String(m.bank_transaction_id)).filter(Boolean);
  const pagos: PagoInforme[] = [];

  if (matchIds.length > 0 && txIds.length > 0) {
    const [{ data: links }, { data: txs }] = await Promise.all([
      sb.from('match_cfdi_links').select('match_id, cfdi_document_id').in('match_id', matchIds),
      sb.from('bank_transactions').select('id, transaction_date').in('id', txIds),
    ]);
    const fechaTx = new Map((txs ?? []).map((t) => [String(t.id), String(t.transaction_date)]));
    const cfdiPorId = new Map(lista.map((c) => [String(c.id ?? ''), c.uuid]));
    const matchTx = new Map((matches ?? []).map((m) => [String(m.id), String(m.bank_transaction_id)]));
    for (const link of links ?? []) {
      const uuid = cfdiPorId.get(String(link.cfdi_document_id));
      const fecha = fechaTx.get(matchTx.get(String(link.match_id)) ?? '');
      if (uuid && fecha) pagos.push({ cfdiUuid: uuid, fechaPago: fecha, monto: 0 });
    }
  }

  const antiguedad = antiguedadSaldos(lista, pagos, { corte, rfcPropio: opts.rfcPropio });
  const emitidas = lista.filter(
    (c) => c.issuerRfc.toUpperCase() === opts.rfcPropio.toUpperCase(),
  );
  const tiempo = tiempoPago(emitidas, pagos);

  return {
    corte: antiguedad.corte,
    cxc: antiguedad.cxc,
    cxp: antiguedad.cxp,
    diasPromedioCobro: tiempo.pagados > 0 ? tiempo.promedioDias : null,
    facturasAnalizadas: lista.length,
    pagosVinculados: pagos.length,
  };
}
