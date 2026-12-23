/** Auditoría de ISR retenido en CFDI de nómina (tipo N) contra el Anexo 8 RMF 2026 (DOF 28/12/2025). */
import { calcularDesgloseIsrAnexo8, TOLERANCIA_ISR_PESOS, type DesgloseIsrAnexo8 } from './validadorIsrNomina';
import type { CanonicalDocument } from './nomina/modeloCanonico';

// Decreto de subsidio para el empleo (DOF 31/12/2025): cuota mensual y tope de ingresos.
const SUBSIDIO_2026 = { enero: 536.21, resto: 535.65, tope: 11492.66 };
const PERIODOS = { '02': ['semanal', 7], '04': ['quincenal', 15], '05': ['mensual', 30.4] } as const;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type EstadoAuditoria = 'correcto' | 'faltante' | 'exceso' | 'revisar';

export interface AuditoriaRecibo {
  estado: EstadoAuditoria;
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
  const periodo = PERIODOS[doc.accounting.periodicity as keyof typeof PERIODOS];
  const notas: string[] = [];
  const sinCalculo = (motivo: string): AuditoriaRecibo =>
    ({ estado: 'revisar', base, retenido, esperado: null, diferencia: null, subsidio: 0, desglose: null, notas: [motivo] });

  if (!fecha.startsWith('2026')) return sinCalculo('Solo hay tarifas cargadas para pagos de 2026.');
  if (!periodo) return sinCalculo(`Periodicidad ${doc.accounting.periodicity ?? 'sin dato'}: solo se auditan semanal, quincenal y mensual.`);
  // Aguinaldo, separación y jubilación tienen cálculo propio (no es la tarifa del periodo).
  const especiales = ['002', '022', '023', '025', '039', '044'];
  if (doc.earnings.some((e) => especiales.includes(e.code) && e.taxableAmount > 0))
    return sinCalculo('Incluye pagos con cálculo especial (aguinaldo, separación o jubilación).');

  const [periodicidad, dias] = periodo;
  const desglose = calcularDesgloseIsrAnexo8(base, periodicidad);
  let subsidio = 0;
  if ((base / dias) * 30.4 <= SUBSIDIO_2026.tope) {
    const mensual = fecha.startsWith('2026-01') ? SUBSIDIO_2026.enero : SUBSIDIO_2026.resto;
    subsidio = r2(Math.min(desglose.isrEsperado, (mensual / 30.4) * dias));
    notas.push('Subsidio estimado con el ingreso gravado de este recibo llevado a mes.');
  }
  if (doc.deductions.some((d) => d.code === '101') || doc.otherPayments.some((o) => ['001', '004'].includes(o.code)))
    notas.push('Trae ajustes de ISR de otros periodos; revísalos aparte.');

  const esperado = r2(desglose.isrEsperado - subsidio);
  const diferencia = r2(retenido - esperado);
  const estado = Math.abs(diferencia) <= TOLERANCIA_ISR_PESOS ? 'correcto' : diferencia < 0 ? 'faltante' : 'exceso';
  return { estado, base, retenido, esperado, diferencia, subsidio, desglose, notas };
}
