// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Clasificador de actividades del Flujo de Efectivo (Fase 1, puro)
 * ---------------------------------------------------------------------------
 * Clasifica cada póliza que toca efectivo en una de cuatro actividades, con reglas
 * deterministas y un orden de precedencia explícito:
 *
 *   1. `actividadPorCuenta` (configuración del catálogo) — definitivo.
 *   2. Regla por tipo de póliza: apertura (`A`) y cierre (`C`) NO son flujo del período.
 *   3. Sugerencia del sistema (sólo por `account_type`, sin nombres):
 *        revenue/cost/expense → operación · equity → financiamiento.
 *        asset/liability → `requiere_clasificacion` (no se distingue corriente/no corriente
 *        sin configuración; no se usa el nombre como criterio definitivo).
 *   4. `requiere_clasificacion` cuando no hay evidencia suficiente.
 *
 * Las transferencias internas (efectivo en ambos lados de la póliza) se identifican de forma
 * bilateral y se verifica su cuadre; una transferencia incompleta NO se excluye en silencio.
 */
import {
  polizasContabilizadas,
  redondear2,
  type CuentaContable,
  type DatosContables,
  type PolizaContable,
} from './tipos';

export type ActividadFlujo = 'operacion' | 'inversion' | 'financiamiento' | 'transferencia_interna';
export type FuenteClasificacion = 'catalogo' | 'regla' | 'sugerencia';

/** Configuración del flujo: catálogo de efectivo y clasificación por cuenta. */
export interface ConfigClasificacionFlujo {
  /** Cuentas de efectivo y equivalentes (caja, bancos, equivalentes). */
  efectivo: ReadonlySet<string>;
  /** Clasificación explícita por cuenta (prioridad 1). */
  actividadPorCuenta: ReadonlyMap<string, ActividadFlujo>;
}

export type ClasificacionActividad =
  | { estado: 'clasificada'; actividad: ActividadFlujo; fuente: FuenteClasificacion }
  | { estado: 'requiere_clasificacion'; razon: string };

export type ClasificacionPoliza =
  | { tipo: 'sin_efectivo' }
  | { tipo: 'excluida'; razon: 'apertura' | 'cierre' }
  | { tipo: 'transferencia_interna'; completo: boolean; monto: number }
  | { tipo: 'flujo'; actividad: ActividadFlujo; fuente: FuenteClasificacion; montoNeto: number }
  | { tipo: 'requiere_clasificacion'; razon: string };

const TOLERANCIA = 0.01;

/** Clasifica la actividad de una cuenta contrapartida (prioridad 1 → 3 → 4). */
export function clasificarActividadContrapartida(
  cuenta: CuentaContable,
  config: ConfigClasificacionFlujo
): ClasificacionActividad {
  const configurada = config.actividadPorCuenta.get(cuenta.id);
  if (configurada) return { estado: 'clasificada', actividad: configurada, fuente: 'catalogo' };

  const t = String(cuenta.accountType ?? '').toLowerCase();
  if (t === 'revenue' || t === 'cost' || t === 'expense') {
    return { estado: 'clasificada', actividad: 'operacion', fuente: 'sugerencia' };
  }
  if (t === 'equity') {
    return { estado: 'clasificada', actividad: 'financiamiento', fuente: 'sugerencia' };
  }
  return {
    estado: 'requiere_clasificacion',
    razon: `Cuenta ${cuenta.code} (${cuenta.name}) tipo "${t || 'desconocido'}": requiere clasificación manual de actividad.`,
  };
}

/** Clasifica una póliza según su movimiento de efectivo. */
export function clasificarPoliza(
  poliza: PolizaContable,
  cuentasPorId: ReadonlyMap<string, CuentaContable>,
  config: ConfigClasificacionFlujo
): ClasificacionPoliza {
  // Regla (prioridad 2): apertura y cierre no son flujo del período.
  const tipoSat = String(poliza.satPolizaType ?? '').toUpperCase();
  if (tipoSat === 'A' || tipoSat === 'C') {
    return { tipo: 'excluida', razon: tipoSat === 'A' ? 'apertura' : 'cierre' };
  }

  const lineasEfectivo = poliza.lines.filter((l) => config.efectivo.has(l.accountId));
  if (lineasEfectivo.length === 0) return { tipo: 'sin_efectivo' };

  const debitoEfectivo = redondear2(lineasEfectivo.reduce((a, l) => a + Number(l.debit ?? 0), 0));
  const creditoEfectivo = redondear2(lineasEfectivo.reduce((a, l) => a + Number(l.credit ?? 0), 0));

  const contrapartidas = poliza.lines.filter((l) => !config.efectivo.has(l.accountId));
  if (contrapartidas.length === 0) {
    // Efectivo en ambos lados → transferencia interna. Verificar cuadre bilateral.
    return {
      tipo: 'transferencia_interna',
      completo: Math.abs(debitoEfectivo - creditoEfectivo) <= TOLERANCIA,
      monto: debitoEfectivo,
    };
  }

  const clasificaciones = contrapartidas.map((l) => {
    const cuenta = cuentasPorId.get(l.accountId);
    return cuenta
      ? clasificarActividadContrapartida(cuenta, config)
      : ({ estado: 'requiere_clasificacion', razon: `Cuenta ${l.accountId} no existe en el catálogo.` } as ClasificacionActividad);
  });

  const requiere = clasificaciones.find((c) => c.estado === 'requiere_clasificacion');
  if (requiere && requiere.estado === 'requiere_clasificacion') {
    return { tipo: 'requiere_clasificacion', razon: requiere.razon };
  }

  const actividades = new Set(
    clasificaciones
      .filter((c): c is Extract<ClasificacionActividad, { estado: 'clasificada' }> => c.estado === 'clasificada')
      .map((c) => c.actividad)
  );
  if (actividades.size !== 1) {
    return {
      tipo: 'requiere_clasificacion',
      razon: `Contrapartidas con actividades distintas (${[...actividades].join(', ') || 'ninguna'}): requiere clasificación manual.`,
    };
  }
  const actividad = [...actividades][0];
  const fuente: FuenteClasificacion = clasificaciones.some(
    (c) => c.estado === 'clasificada' && c.fuente === 'catalogo'
  )
    ? 'catalogo'
    : 'sugerencia';

  return {
    tipo: 'flujo',
    actividad,
    fuente,
    montoNeto: redondear2(debitoEfectivo - creditoEfectivo),
  };
}

export interface ResumenClasificacionFlujo {
  polizas: Array<{ polizaId: string; fecha: string; clasificacion: ClasificacionPoliza }>;
  conteo: {
    flujo: number;
    operacion: number;
    inversion: number;
    financiamiento: number;
    transferencia_interna: number;
    transferencia_incompleta: number;
    requiere_clasificacion: number;
    sin_efectivo: number;
    excluida: number;
  };
}

/** Clasifica todas las pólizas contabilizadas y resume el resultado. */
export function clasificarFlujo(
  datos: DatosContables,
  config: ConfigClasificacionFlujo
): ResumenClasificacionFlujo {
  const cuentasPorId = new Map(datos.cuentas.map((c) => [c.id, c]));
  const conteo: ResumenClasificacionFlujo['conteo'] = {
    flujo: 0, operacion: 0, inversion: 0, financiamiento: 0,
    transferencia_interna: 0, transferencia_incompleta: 0,
    requiere_clasificacion: 0, sin_efectivo: 0, excluida: 0,
  };
  const polizas = polizasContabilizadas(datos.polizas).map((p) => {
    const clasificacion = clasificarPoliza(p, cuentasPorId, config);
    if (clasificacion.tipo === 'flujo') {
      conteo.flujo += 1;
      if (clasificacion.actividad === 'operacion') conteo.operacion += 1;
      else if (clasificacion.actividad === 'inversion') conteo.inversion += 1;
      else if (clasificacion.actividad === 'financiamiento') conteo.financiamiento += 1;
    } else if (clasificacion.tipo === 'transferencia_interna') {
      conteo.transferencia_interna += 1;
      if (!clasificacion.completo) conteo.transferencia_incompleta += 1;
    } else if (clasificacion.tipo === 'requiere_clasificacion') {
      conteo.requiere_clasificacion += 1;
    } else if (clasificacion.tipo === 'sin_efectivo') {
      conteo.sin_efectivo += 1;
    } else {
      conteo.excluida += 1;
    }
    return { polizaId: p.id, fecha: p.date, clasificacion };
  });
  return { polizas, conteo };
}

/** Deriva la configuración del flujo desde el catálogo cargado (esEfectivo + actividadFlujo). */
export function construirConfigFlujo(datos: DatosContables): ConfigClasificacionFlujo {
  const efectivo = new Set<string>();
  const actividadPorCuenta = new Map<string, ActividadFlujo>();
  for (const cuenta of datos.cuentas) {
    // Unifica el concepto de "efectivo": esEfectivo (flujo) o clasificacion_balance='efectivo' (razones).
    if (cuenta.esEfectivo || cuenta.clasificacionBalance === 'efectivo') efectivo.add(cuenta.id);
    const a = cuenta.actividadFlujo;
    if (a === 'operacion' || a === 'inversion' || a === 'financiamiento') {
      actividadPorCuenta.set(cuenta.id, a);
    }
  }
  return { efectivo, actividadPorCuenta };
}
