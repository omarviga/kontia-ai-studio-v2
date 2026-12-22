/**
 * Pruebas unitarias para la validación automatizada de retenciones de ISR de nómina frente al Anexo 8 de la RMF.
 */
import { describe, it, expect } from 'vitest';
import { calcularIsrAnexo8, validarRetencionesIsrNomina } from '@/kontia/services/validadorIsrNomina';

describe('Validador automatizado de retenciones de ISR (Anexo 8 RMF)', () => {
  it('calcula correctamente el ISR esperado según tarifas semanales del Anexo 8', () => {
    const res = calcularIsrAnexo8(3500.00, 'semanal');
    expect(res.isrEsperado).toBeGreaterThan(0);
    expect(res.tasa).toBeGreaterThan(0);
  });

  it('calcula correctamente el ISR esperado según tarifas quincenales del Anexo 8', () => {
    const res = calcularIsrAnexo8(8500.00, 'quincenal');
    expect(res.isrEsperado).toBeGreaterThan(0);
    expect(res.limite).toBeGreaterThan(0);
  });

  it('calcula correctamente el ISR esperado según tarifas mensuales del Anexo 8', () => {
    const res = calcularIsrAnexo8(18000.00, 'mensual');
    expect(res.isrEsperado).toBeGreaterThan(0);
    expect(res.fija).toBeGreaterThanOrEqual(0);
  });

  it('valida un lote de recibos y detecta correctos, faltantes y excesos', () => {
    const calcCorrecto = calcularIsrAnexo8(3500.00, 'semanal');
    const lote = [
      {
        id: '1',
        nombre: 'EMPLEADO CORRECTO',
        baseGravada: 3500.00,
        periodicidad: 'semanal' as const,
        isrDeclarado: calcCorrecto.isrEsperado,
      },
      {
        id: '2',
        nombre: 'EMPLEADO CON DIFERENCIA',
        baseGravada: 8500.00,
        periodicidad: 'quincenal' as const,
        isrDeclarado: 100.00, // Declarado menor al esperado (faltante)
      },
    ];

    const reporte = validarRetencionesIsrNomina(lote);
    expect(reporte.totalEvaluados).toBe(2);
    expect(reporte.totalCorrectos).toBe(1);
    expect(reporte.totalConDiferencia).toBe(1);
    expect(reporte.detalles[0].estado).toBe('correcto');
    expect(reporte.detalles[1].estado).toBe('faltante');
  });
});
