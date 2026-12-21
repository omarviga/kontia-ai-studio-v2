/**
 * KONTIA — Motor del Flujo de Efectivo V2 (Fase 2, puro)
 * ---------------------------------------------------------------------------
 * Construye el flujo de efectivo desde **contabilidad** (pólizas), no desde el extracto
 * bancario. Recibe información explícita y validada: pólizas del período, configuración de
 * efectivo/clasificación y saldos contables ya calculados.
 *
 * FUENTES DE SALDO (documentadas):
 *   - `efectivoInicial` / `efectivoFinal` provienen de la **balanza** (`calcularBalanza`),
 *     sumando `saldoInicial`/`saldoFinal` de las cuentas configuradas como efectivo.
 *   - El flujo (operación/inversión/financiamiento) proviene de las **pólizas** clasificadas.
 *   - El extracto bancario NO es fuente: sólo entra como `saldoBancarioFinal` de contraste.
 *
 * REGLAS:
 *   - Canceladas/revertidas se excluyen (sólo `posted`, vía `clasificarFlujo`).
 *   - Apertura (`A`) y cierre (`C`) se excluyen del flujo (son posición, no movimiento).
 *   - No se fuerzan cuadres: las diferencias se reportan en `validaciones`.
 *   - Transferencias internas (efectivo↔efectivo) conservan trazabilidad bilateral.
 *   - La transferencia es INTERNA sólo dentro de la MISMA entidad: el motor recibe pólizas
 *     de una sola entidad; una transferencia entre entidades no es interna (son pólizas
 *     separadas en cada entidad).
 */
import {
  clasificarFlujo,
  type ConfigClasificacionFlujo,
} from './clasificadorFlujoEfectivo';
import { redondear2, type CuentaContable, type PolizaContable } from './tipos';
import type { ResultadoConsistencia } from './auditoriaReporte';

const TOLERANCIA = 0.01;

export interface LineaDesglose {
  accountId: string;
  debe: number;
  haber: number;
  esEfectivo: boolean;
}

export type ClasificacionDesglose =
  | 'operacion' | 'inversion' | 'financiamiento'
  | 'transferencia_interna' | 'requiere_clasificacion';

export interface DesglosePoliza {
  polizaId: string;
  fecha: string;
  clasificacion: ClasificacionDesglose;
  montoNeto: number;
  lineas: LineaDesglose[];
}

export interface ResultadoFlujoEfectivoV2 {
  efectivoInicial: number;
  efectivoFinal: number;
  flujoNeto: number;
  actividades: { operacion: number; inversion: number; financiamiento: number };
  transferencias: Array<{ polizaId: string; fecha: string; monto: number; completo: boolean }>;
  pendientes: Array<{ polizaId: string; fecha: string; razon: string }>;
  desglose: DesglosePoliza[];
  validaciones: ResultadoConsistencia[];
  advertencias: string[];
}

export function calcularFlujoEfectivoV2(opts: {
  cuentas: CuentaContable[];
  polizas: PolizaContable[];
  config: ConfigClasificacionFlujo;
  efectivoInicial: number;
  efectivoFinal: number;
  /** Saldo bancario del extracto para el CONTRASTE (no es fuente del flujo). */
  saldoBancarioFinal?: number;
}): ResultadoFlujoEfectivoV2 {
  const polizasPorId = new Map(opts.polizas.map((p) => [p.id, p]));
  const clasificacion = clasificarFlujo({ cuentas: opts.cuentas, polizas: opts.polizas }, opts.config);

  let operacion = 0;
  let inversion = 0;
  let financiamiento = 0;
  const transferencias: ResultadoFlujoEfectivoV2['transferencias'] = [];
  const pendientes: ResultadoFlujoEfectivoV2['pendientes'] = [];
  const desglose: DesglosePoliza[] = [];

  for (const { polizaId, fecha, clasificacion: c } of clasificacion.polizas) {
    const poliza = polizasPorId.get(polizaId);
    const lineas: LineaDesglose[] = (poliza?.lines ?? []).map((l) => ({
      accountId: l.accountId,
      debe: redondear2(Number(l.debit ?? 0)),
      haber: redondear2(Number(l.credit ?? 0)),
      esEfectivo: opts.config.efectivo.has(l.accountId),
    }));

    if (c.tipo === 'flujo') {
      if (c.actividad === 'operacion') operacion = redondear2(operacion + c.montoNeto);
      else if (c.actividad === 'inversion') inversion = redondear2(inversion + c.montoNeto);
      else if (c.actividad === 'financiamiento') financiamiento = redondear2(financiamiento + c.montoNeto);
      desglose.push({ polizaId, fecha, clasificacion: c.actividad, montoNeto: c.montoNeto, lineas });
    } else if (c.tipo === 'transferencia_interna') {
      transferencias.push({ polizaId, fecha, monto: c.monto, completo: c.completo });
      desglose.push({ polizaId, fecha, clasificacion: 'transferencia_interna', montoNeto: 0, lineas });
    } else if (c.tipo === 'requiere_clasificacion') {
      pendientes.push({ polizaId, fecha, razon: c.razon });
      desglose.push({ polizaId, fecha, clasificacion: 'requiere_clasificacion', montoNeto: 0, lineas });
    }
    // 'sin_efectivo' y 'excluida' no entran al flujo ni al desglose (no mueven efectivo).
  }

  const flujoNeto = redondear2(operacion + inversion + financiamiento);
  const difEcuacion = redondear2(opts.efectivoFinal - (opts.efectivoInicial + flujoNeto));

  const validaciones: ResultadoConsistencia[] = [
    {
      metodo: 'ecuacion_flujo',
      consistente: Math.abs(difEcuacion) <= TOLERANCIA,
      diferencia: difEcuacion,
      tolerancia: TOLERANCIA,
      detalle:
        Math.abs(difEcuacion) <= TOLERANCIA
          ? 'Efectivo inicial + flujo neto = efectivo final.'
          : `Diferencia ${difEcuacion.toFixed(2)}: efectivo inicial ${opts.efectivoInicial.toFixed(2)} + flujo neto ${flujoNeto.toFixed(2)} ≠ efectivo final ${opts.efectivoFinal.toFixed(2)}.`,
    },
    {
      metodo: 'clasificacion_incompleta',
      consistente: pendientes.length === 0,
      diferencia: pendientes.length,
      tolerancia: 0,
      detalle:
        pendientes.length === 0
          ? 'Todas las pólizas de efectivo están clasificadas.'
          : `${pendientes.length} póliza(s) requieren clasificación manual.`,
    },
    {
      metodo: 'transferencia_incompleta',
      consistente: transferencias.every((t) => t.completo),
      diferencia: transferencias.filter((t) => !t.completo).length,
      tolerancia: 0,
      detalle:
        transferencias.every((t) => t.completo)
          ? 'Todas las transferencias internas cuadran.'
          : `${transferencias.filter((t) => !t.completo).length} transferencia(s) interna(s) incompleta(s).`,
    },
  ];

  if (opts.saldoBancarioFinal !== undefined) {
    const difBanco = redondear2(opts.efectivoFinal - opts.saldoBancarioFinal);
    validaciones.push({
      metodo: 'reconciliacion_bancaria',
      consistente: Math.abs(difBanco) <= TOLERANCIA,
      diferencia: difBanco,
      tolerancia: TOLERANCIA,
      detalle:
        Math.abs(difBanco) <= TOLERANCIA
          ? 'Saldo contable de efectivo coincide con el saldo bancario.'
          : `Diferencia ${difBanco.toFixed(2)}: contable ${opts.efectivoFinal.toFixed(2)} vs bancario ${opts.saldoBancarioFinal.toFixed(2)}.`,
    });
  }

  const advertencias: string[] = [];
  if (pendientes.length > 0) advertencias.push(`${pendientes.length} póliza(s) pendiente(s) de clasificación.`);
  if (transferencias.some((t) => !t.completo)) advertencias.push('Hay transferencias internas incompletas.');
  if (Math.abs(difEcuacion) > TOLERANCIA) advertencias.push(`La ecuación del flujo no cuadra (diferencia ${difEcuacion.toFixed(2)}).`);

  return {
    efectivoInicial: opts.efectivoInicial,
    efectivoFinal: opts.efectivoFinal,
    flujoNeto,
    actividades: { operacion, inversion, financiamiento },
    transferencias,
    pendientes,
    desglose,
    validaciones,
    advertencias,
  };
}
