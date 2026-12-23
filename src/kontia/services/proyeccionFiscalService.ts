/**
 * KONTIA — Proyección fiscal (Fase 3, "CFO virtual")
 * ---------------------------------------------------------------------------
 * Reutiliza el **motor 601** (cálculo sugerido de IVA/ISR sobre la balanza) para calcular los
 * impuestos **al corte** y proyectarlos al cierre del mes con el ritmo observado. No contabiliza
 * nada ni persiste la proyección: es una vista "what if".
 *
 * La proyección es lineal y sirve para anticipar el pago; el cálculo que el contador confirma en
 * `/obligaciones` sigue siendo el del motor al mes completo. Eso queda declarado en las
 * advertencias que devuelve el servicio.
 */
import {
  acumularIngresosYDeducciones,
  calcularCoeficienteUtilidad,
  calcularIsrSugerido,
  calcularIvaSugerido,
  obtenerSaldoAFavorIvaAnterior,
  type CalculoIva,
  type CalculoIsr,
} from '@/kontia/services/calculoImpuestosService';
import { calcularBalanza } from '@/kontia/services/contabilidad/calcularBalanza';
import { cargarDatosContables } from '@/kontia/services/contabilidad/cargarDatosContables';

const redondear = (n: number): number => Math.round(Number(n) || 0);

export interface ProyeccionAlCierre {
  diasTranscurridos: number;
  diasMes: number;
  /** Multiplicador lineal aplicado al corte (díasMes / díasTranscurridos). */
  factor: number;
  ivaCorteCentavos: number;
  isrCorteCentavos: number;
  ivaProyectadoCentavos: number;
  isrProyectadoCentavos: number;
  advertencias: string[];
}

/**
 * Proyecta IVA e ISR al cierre del mes con el ritmo diario observado:
 * `proyectado = corte / díasTranscurridos × díasMes`. Los importes negativos se conservan (saldo a
 * favor de IVA) para no ocultar el signo.
 */
export function proyectarAlCierre(entrada: {
  ivaCorteCentavos: number;
  isrCorteCentavos: number;
  diasTranscurridos: number;
  diasMes: number;
  /** Saldo a favor de IVA del mes anterior: se descuenta una sola vez, no se multiplica por el factor. */
  saldoAFavorAnteriorCentavos?: number;
}): ProyeccionAlCierre {
  const diasMes = Number.isInteger(entrada.diasMes) && entrada.diasMes >= 28 && entrada.diasMes <= 31
    ? entrada.diasMes
    : 30;
  const diasTranscurridos = Math.min(
    diasMes,
    Math.max(1, Math.floor(Number(entrada.diasTranscurridos) || 1))
  );
  const factor = diasMes / diasTranscurridos;
  const saldoFavorAnterior = Math.max(0, redondear(entrada.saldoAFavorAnteriorCentavos ?? 0));
  const flujoIvaMes = redondear(entrada.ivaCorteCentavos) + saldoFavorAnterior;
  const ivaProyectadoCentavos = redondear(flujoIvaMes * factor) - saldoFavorAnterior;
  const advertencias: string[] = [
    'Proyección lineal con el ritmo del corte: no sustituye el cálculo del motor al mes completo ni la declaración.',
  ];
  if (diasTranscurridos < 5) {
    advertencias.push('Muy pocos días transcurridos: la proyección es inestable y puede moverse mucho con la siguiente factura.');
  }
  if (ivaProyectadoCentavos < 0 || entrada.ivaCorteCentavos < 0) {
    advertencias.push('El IVA al corte o proyectado refleja saldo a favor; la proyección conserva el signo y no representa un pago.');
  }
  if (entrada.isrCorteCentavos === 0) {
    advertencias.push('El ISR al corte es cero: puede faltar el coeficiente del ejercicio anterior o los ingresos del período.');
  }
  return {
    diasTranscurridos,
    diasMes,
    factor: Math.round(factor * 1000) / 1000,
    ivaCorteCentavos: redondear(entrada.ivaCorteCentavos),
    isrCorteCentavos: redondear(entrada.isrCorteCentavos),
    ivaProyectadoCentavos,
    isrProyectadoCentavos: redondear(entrada.isrCorteCentavos * factor),
    advertencias,
  };
}

export interface ProyeccionFiscalCargada extends ProyeccionAlCierre {
  anio: number;
  mes: number;
  corte: string;
  iva: Pick<CalculoIva, 'trasladadoCentavos' | 'acreditableCentavos' | 'retenidoCentavos' | 'aCargoCentavos' | 'aFavorCentavos' | 'saldoAFavorAnteriorCentavos'>;
  isr: Pick<CalculoIsr, 'isrCentavos' | 'utilidadEstimadaCentavos' | 'ingresosMesCentavos' | 'coeficiente'>;
  advertencias: string[];
}

/**
 * Carga la balanza hasta `corte`, corre el motor 601 para IVA e ISR y proyecta al cierre del mes.
 * Devuelve las advertencias del motor (catálogo incompleto, coeficiente faltante, etc.) sumadas a
 * las de la proyección.
 */
export async function cargarProyeccionFiscal(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  mes: number;
  /** Fecha ISO del corte (dentro del mes); por omisión, hoy. */
  corte?: string;
}): Promise<ProyeccionFiscalCargada> {
  const { anio, mes } = entrada;
  if (!Number.isInteger(anio) || !Number.isInteger(mes) || mes < 1 || mes > 12) {
    throw new Error('Período inválido para la proyección fiscal.');
  }
  const diasMes = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const hoy = new Date().toISOString().slice(0, 10);
  const corte = (entrada.corte ?? hoy).slice(0, 10);
  const enMes = corte.startsWith(`${anio}-${String(mes).padStart(2, '0')}`);
  const corteEfectivo = enMes ? corte : `${anio}-${String(mes).padStart(2, '0')}-${String(diasMes).padStart(2, '0')}`;
  const diasTranscurridos = Math.max(1, Number(corteEfectivo.slice(8, 10)) || diasMes);

  const datos = await cargarDatosContables(entrada.legalEntityId);
  const desde = `${anio}-${String(mes).padStart(2, '0')}-01`;
  const filasMes = calcularBalanza(datos, { desde, hasta: corteEfectivo }).filas;
  const saldoAFavorAnterior = await obtenerSaldoAFavorIvaAnterior({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    anio,
    mes,
  });
  const iva = calcularIvaSugerido({ filas: filasMes, saldoAFavorAnteriorCentavos: saldoAFavorAnterior });

  const filasAnterior = calcularBalanza(datos, {
    desde: `${anio - 1}-01-01`,
    hasta: `${anio - 1}-12-31`,
  }).filas;
  const coeficiente = calcularCoeficienteUtilidad(acumularIngresosYDeducciones(filasAnterior));
  const ingresosMes = acumularIngresosYDeducciones(filasMes).ingresosCentavos;
  const isr = calcularIsrSugerido({ anioAnterior: coeficiente, ingresosMesCentavos: ingresosMes });

  const proyeccion = proyectarAlCierre({
    ivaCorteCentavos: iva.aCargoCentavos,
    isrCorteCentavos: isr.isrCentavos,
    diasTranscurridos,
    diasMes,
    saldoAFavorAnteriorCentavos: saldoAFavorAnterior,
  });

  return {
    ...proyeccion,
    anio,
    mes,
    corte: corteEfectivo,
    iva: {
      trasladadoCentavos: iva.trasladadoCentavos,
      acreditableCentavos: iva.acreditableCentavos,
      retenidoCentavos: iva.retenidoCentavos,
      aCargoCentavos: iva.aCargoCentavos,
      aFavorCentavos: iva.aFavorCentavos,
      saldoAFavorAnteriorCentavos: iva.saldoAFavorAnteriorCentavos,
    },
    isr: {
      isrCentavos: isr.isrCentavos,
      utilidadEstimadaCentavos: isr.utilidadEstimadaCentavos,
      ingresosMesCentavos: isr.ingresosMesCentavos,
      coeficiente: isr.coeficiente,
    },
    advertencias: [...iva.advertencias, ...isr.advertencias, ...proyeccion.advertencias],
  };
}
