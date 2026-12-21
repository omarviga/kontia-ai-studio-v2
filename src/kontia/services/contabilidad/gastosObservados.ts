/**
 * KONTIA — Gastos observados (HU-007) y alertas de excepción
 * ---------------------------------------------------------------------------
 * El 5% excepcional de la operación (sin CFDI, CFDI cancelado, fuera de
 * política, no deducible, en revisión) genera ruido contable y fiscal. Este
 * módulo clasifica el gasto y decide sus líneas contables y su alerta.
 *
 * NO ejecuta la contabilización: devuelve las líneas para el flujo humano de
 * propuesta/aprobación. La deducibilidad base la calcula el motor existente;
 * aquí sólo se traduce a clasificación y asiento.
 */

import type { LineaAsiento } from './polizasViaticosCajaChica';

export type ClasificacionGasto =
  | 'deducible'
  | 'parcialmente_deducible'
  | 'no_deducible'
  | 'en_revision'
  | 'cfdi_cancelado'
  | 'sin_cfdi'
  | 'fuera_de_politica';

export interface GastoObservadoInput {
  tieneCfdi: boolean;
  /** Si tiene CFDI, si está vigente según el SAT. */
  cfdiVigente?: boolean;
  /** Deducibilidad calculada por el motor fiscal (CA-009). */
  deducible?: boolean;
  /** Porcentaje deducible 0–100 cuando es parcial. */
  porcentajeDeducible?: number;
  fueraDePolitica?: boolean;
  requiereRevision?: boolean;
}

/** Orden de prioridad: primero el defecto más grave (HU-007). */
export function clasificarGasto(g: GastoObservadoInput): ClasificacionGasto {
  if (!g.tieneCfdi) return 'sin_cfdi';
  if (g.cfdiVigente === false) return 'cfdi_cancelado';
  if (g.fueraDePolitica) return 'fuera_de_politica';
  if (g.requiereRevision) return 'en_revision';
  const pct = g.porcentajeDeducible ?? (g.deducible === false ? 0 : 100);
  if (pct <= 0) return 'no_deducible';
  if (pct < 100) return 'parcialmente_deducible';
  return 'deducible';
}

export interface CuentasGastoObservado {
  cajaChica: { cuenta: string; descripcion: string };
  gasto: { cuenta: string; descripcion: string };
  gastoNoDeducible: { cuenta: string; descripcion: string };
  cxcEmpleado: { cuenta: string; descripcion: string };
}

/**
 * Líneas contables según la clasificación del gasto observado.
 *  - sin CFDI / no deducible → Dr Gastos no deducibles / Cr Caja Chica.
 *  - fuera de política       → Dr CxC empleado / Cr Caja Chica.
 *  - CFDI cancelado          → Dr Caja Chica / Cr Gasto (reversa).
 *  - parcialmente deducible  → Dr Gasto (parte) + Dr No deducible (resto) / Cr Caja Chica.
 *  - deducible               → Dr Gasto / Cr Caja Chica.
 *  - en revisión             → sin póliza (queda pendiente de decisión humana).
 */
export function lineasGastoObservado(p: {
  clasificacion: ClasificacionGasto;
  monto: number;
  cuentas: CuentasGastoObservado;
  montoDeducible?: number;
  concepto?: string;
}): LineaAsiento[] {
  const c = p.cuentas;
  const m = p.monto;
  const cpt = p.concepto ?? 'Gasto de caja chica';
  const debeHaber = (cuenta: { cuenta: string; descripcion: string }, debe: number, haber: number, concepto: string): LineaAsiento => ({
    cuenta: cuenta.cuenta,
    descripcionCuenta: cuenta.descripcion,
    concepto,
    debe,
    haber,
  });

  switch (p.clasificacion) {
    case 'sin_cfdi':
    case 'no_deducible':
      return [
        debeHaber(c.gastoNoDeducible, m, 0, `${cpt} · no deducible`),
        debeHaber(c.cajaChica, 0, m, cpt),
      ];
    case 'fuera_de_politica':
      return [
        debeHaber(c.cxcEmpleado, m, 0, `${cpt} · fuera de política · CxC empleado`),
        debeHaber(c.cajaChica, 0, m, cpt),
      ];
    case 'cfdi_cancelado':
      return [
        debeHaber(c.cajaChica, m, 0, `${cpt} · reversa de CFDI cancelado`),
        debeHaber(c.gasto, 0, m, `${cpt} · reversa de CFDI cancelado`),
      ];
    case 'parcialmente_deducible': {
      const ded = Math.max(0, Math.min(m, p.montoDeducible ?? 0));
      const noDed = Math.round((m - ded) * 100) / 100;
      const lineas: LineaAsiento[] = [];
      if (ded > 0) lineas.push(debeHaber(c.gasto, ded, 0, `${cpt} · deducible`));
      if (noDed > 0) lineas.push(debeHaber(c.gastoNoDeducible, noDed, 0, `${cpt} · no deducible`));
      lineas.push(debeHaber(c.cajaChica, 0, m, cpt));
      return lineas;
    }
    case 'deducible':
      return [debeHaber(c.gasto, m, 0, `${cpt} · deducible`), debeHaber(c.cajaChica, 0, m, cpt)];
    case 'en_revision':
      return [];
  }
}

export type TipoAlerta =
  | 'cfdi_cancelado'
  | 'cfdi_inexistente'
  | 'gasto_sin_soporte'
  | 'gasto_no_deducible'
  | 'viatico_fuera_de_distancia'
  | 'iva_no_acreditable'
  | 'caja_chica_sobregirada';

export interface AlertaExcepcion {
  tipo: TipoAlerta;
  mensaje: string;
  severidad: 'alta' | 'media' | 'baja';
}

/** Alertas derivadas de la clasificación del gasto observado. */
export function alertasDeExcepcion(gastos: GastoObservadoInput[]): AlertaExcepcion[] {
  const alertas: AlertaExcepcion[] = [];
  const vistos = new Set<TipoAlerta>();
  const emitir = (a: AlertaExcepcion): void => {
    if (vistos.has(a.tipo)) return;
    vistos.add(a.tipo);
    alertas.push(a);
  };
  for (const g of gastos) {
    const clasificacion = clasificarGasto(g);
    if (clasificacion === 'cfdi_cancelado') {
      emitir({ tipo: 'cfdi_cancelado', mensaje: 'CFDI cancelado: el gasto debe revertirse o revisarse.', severidad: 'alta' });
    } else if (clasificacion === 'sin_cfdi') {
      emitir({ tipo: 'gasto_sin_soporte', mensaje: 'Gasto sin CFDI: no deducible; requiere soporte o reclasificación.', severidad: 'alta' });
    } else if (clasificacion === 'no_deducible') {
      emitir({ tipo: 'gasto_no_deducible', mensaje: 'Gasto no deducible: se contabiliza como no deducible.', severidad: 'media' });
    }
  }
  return alertas;
}
