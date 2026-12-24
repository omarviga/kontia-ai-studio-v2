/** Auditoría de ISR retenido en CFDI de nómina (tipo N) por ejercicio fiscal (2026 y 2027). */
import {
  EJERCICIOS_FISCALES_SOPORTADOS,
  esEjercicioSoportado,
  extraerEjercicioDeFecha,
  obtenerParametrosEjercicio,
  resolverSubsidioParaFecha,
} from '../data/parametrosFiscales';
import { calcularDesgloseIsrAnexo8, TOLERANCIA_ISR_PESOS, type DesgloseIsrAnexo8 } from './validadorIsrNomina';
import type { CanonicalDocument } from './nomina/modeloCanonico';

const PERIODOS = { '02': ['semanal', 7], '04': ['quincenal', 15], '05': ['mensual', 30.4] } as const;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type EstadoAuditoria = 'correcto' | 'faltante' | 'exceso' | 'revisar';

export interface AuditoriaRecibo {
  estado: EstadoAuditoria;
  ejercicio: number | null;
  base: number;
  retenido: number;
  esperado: number | null;
  diferencia: number | null;
  subsidio: number;
  desglose: DesgloseIsrAnexo8 | null;
  notas: string[];
}

export function auditarRecibo(doc: CanonicalDocument): AuditoriaRecibo {
  const base = r2(doc.earnings.reduce((s, e) => s + e.taxableAmount, 0));
  const retenido = r2(doc.deductions.filter((d) => d.code === '002').reduce((s, d) => s + d.amount, 0));
  const fecha = doc.document.fechaPago || doc.document.fechaEmision || '';
  const anio = extraerEjercicioDeFecha(fecha);
  const periodo = PERIODOS[doc.accounting.periodicity as keyof typeof PERIODOS];
  const notas: string[] = [];
  const sinCalculo = (motivo: string): AuditoriaRecibo =>
    ({ estado: 'revisar', ejercicio: anio, base, retenido, esperado: null, diferencia: null, subsidio: 0, desglose: null, notas: [motivo] });

  if (anio === null || !esEjercicioSoportado(anio)) {
    return sinCalculo(
      `Solo hay parámetros cargados para pagos de ${EJERCICIOS_FISCALES_SOPORTADOS.join(' y ')}.`,
    );
  }
  if (!periodo) return sinCalculo(`Periodicidad ${doc.accounting.periodicity ?? 'sin dato'}: solo se auditan semanal, quincenal y mensual.`);
  // Aguinaldo, separación y jubilación tienen cálculo propio (no es la tarifa del periodo).
  const especiales = ['002', '022', '023', '025', '039', '044'];
  if (doc.earnings.some((e) => especiales.includes(e.code) && e.taxableAmount > 0))
    return sinCalculo('Incluye pagos con cálculo especial (aguinaldo, separación o jubilación).');

  const params = obtenerParametrosEjercicio(anio);
  if (params.tarifaIsrAnexo8.nota) {
    notas.push(params.tarifaIsrAnexo8.nota);
  }

  const [periodicidad, dias] = periodo;
  const desglose = calcularDesgloseIsrAnexo8(base, periodicidad, null, fecha);
  const subsidioInfo = resolverSubsidioParaFecha(anio, fecha);
  const mensualEquivalente = (base / dias) * 30.4;
  const reportaSubsidioCfdi = doc.otherPayments.some((o) => o.code === '002' && o.amount > 0);
  let subsidio = 0;

  if (subsidioInfo.configurado && subsidioInfo.montoMensual !== null) {
    if (mensualEquivalente <= subsidioInfo.limiteMensualReferencia) {
      subsidio = r2(Math.min(desglose.isrEsperado, (subsidioInfo.montoMensual / 30.4) * dias));
      notas.push('Subsidio estimado con el ingreso gravado de este recibo llevado a mes.');
    }
  } else if (mensualEquivalente <= subsidioInfo.limiteMensualReferencia || reportaSubsidioCfdi) {
    // No inventar subsidio mientras falte decreto DOF: evitar falsos "faltantes" o "excesos".
    notas.push(
      `${subsidioInfo.fuente} Verifica manualmente si este recibo tiene derecho a subsidio antes de dictaminar retención.`,
    );
    return {
      estado: 'revisar',
      ejercicio: anio,
      base,
      retenido,
      esperado: null,
      diferencia: null,
      subsidio: 0,
      desglose,
      notas,
    };
  }

  if (doc.deductions.some((d) => d.code === '101') || doc.otherPayments.some((o) => ['001', '004'].includes(o.code)))
    notas.push('Trae ajustes de ISR de otros periodos; revísalos aparte.');

  const esperado = r2(desglose.isrEsperado - subsidio);
  const diferencia = r2(retenido - esperado);
  const estado = Math.abs(diferencia) <= TOLERANCIA_ISR_PESOS ? 'correcto' : diferencia < 0 ? 'faltante' : 'exceso';
  return { estado, ejercicio: anio, base, retenido, esperado, diferencia, subsidio, desglose, notas };
}
