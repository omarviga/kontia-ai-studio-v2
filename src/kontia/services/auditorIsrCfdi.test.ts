import { describe, expect, it } from 'vitest';
import { auditarRecibo } from './auditorIsrCfdi';

const recibo = (gravado: number, isr: number, periodicity = '04', fecha = '2026-11-30') => ({
  document: { fechaPago: fecha }, accounting: { periodicity },
  earnings: [{ code: '001', taxableAmount: gravado }], deductions: [{ code: '002', amount: isr }], otherPayments: [],
}) as any;

describe('auditarRecibo', () => {
  it('quincena de $8,000 retiene $799.46', () => expect(auditarRecibo(recibo(8000, 799.46)).estado).toBe('correcto'));
  it('detecta faltante', () => expect(auditarRecibo(recibo(8000, 700)).diferencia).toBe(-99.46));
  it('resta subsidio en ingresos bajos', () => expect(auditarRecibo(recibo(4000, 0)).subsidio).toBeGreaterThan(0));
  it('audita pagos de 2027 sin subsidio y pide revisión en rango de subsidio pendiente o 2028', () => {
    expect(auditarRecibo(recibo(8000, 799.46, '04', '2027-01-15')).estado).toBe('correcto');
    expect(auditarRecibo(recibo(4000, 0, '04', '2027-01-15')).estado).toBe('revisar');
    expect(auditarRecibo(recibo(8000, 0, '04', '2028-01-15')).estado).toBe('revisar');
    expect(auditarRecibo(recibo(8000, 0, '99')).estado).toBe('revisar');
  });
});
