// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cálculo sugerido de IVA e ISR desde la balanza
 * ---------------------------------------------------------------------------
 * FILOSOFÍA
 *
 *  · IVA: Opción C. Cálculo determinista desde los movimientos del período clasificados por
 *    papel fiscal (IVA trasladado/acreditable/retenido), con desglose completo, huella de los
 *    datos usados y evidencia en `audit_events`.
 *  · ISR: Opción A. KONTIA SUGIERE; el contador confirma o ajusta. La utilidad se estima con el
 *    coeficiente de utilidad del ejercicio anterior (LISR art. 14) y la tasa 30 % (601). La
 *    clasificación de ingresos/deducciones sólo alimenta ese coeficiente: no se "restan" dos
 *    veces ni se pretende sustituir el criterio contable.
 *
 * PRECISIÓN
 *
 * Todo el cálculo se hace en **centavos enteros** (nunca FLOAT). Las tasas y el coeficiente se
 * aplican con BigInt y redondeo mitad-arriba; el resultado se guarda como NUMERIC(19,4).
 *
 * Los importes son SUGERIDOS: la UI debe etiquetarlos así. La responsabilidad de la declaración
 * es del contador.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { GENESIS_HASH, persistAuditEvent } from '@/kontia/services/auditService';

export type Centavos = number;

export const TOLERANCIA_CALCULO_CENTAVOS = 1; // 0.01 MXN
export const TASA_ISR_601 = 0.3;

export const ROLES_FISCALES = [
  'iva_trasladado',
  'iva_acreditable',
  'iva_retenido',
  'ingreso_acumulable',
  'deduccion_autorizada',
] as const;
export type RolFiscal = (typeof ROLES_FISCALES)[number];

export const ETIQUETA_ROL: Record<RolFiscal, string> = {
  iva_trasladado: 'IVA trasladado',
  iva_acreditable: 'IVA acreditable',
  iva_retenido: 'IVA retenido',
  ingreso_acumulable: 'Ingreso acumulable',
  deduccion_autorizada: 'Deducción autorizada',
};

/**
 * Prefijos del código agrupador SAT → papel fiscal.
 * Incluye los códigos oficiales del Anexo 24 RMF (118 IVA acreditable pagado,
 * 208 IVA trasladado cobrado) además de los prefijos históricos del catálogo
 * semilla de KONTIA (106 / 203) para compatibilidad. Las cuentas pendientes
 * PPD (119 / 209) NO se incluyen intencionalmente: no causan ni acreditan IVA
 * hasta su cobro o pago efectivo.
 */
const AGRUPADOR_A_ROL: Array<{ prefijo: string; rol: RolFiscal }> = [
  { prefijo: '118', rol: 'iva_acreditable' },
  { prefijo: '106', rol: 'iva_acreditable' },
  { prefijo: '208', rol: 'iva_trasladado' },
  { prefijo: '203', rol: 'iva_trasladado' },
  { prefijo: '401', rol: 'ingreso_acumulable' },
  { prefijo: '402', rol: 'ingreso_acumulable' },
  { prefijo: '501', rol: 'deduccion_autorizada' },
  { prefijo: '601', rol: 'deduccion_autorizada' },
  { prefijo: '602', rol: 'deduccion_autorizada' },
  { prefijo: '603', rol: 'deduccion_autorizada' },
];

export interface CuentaFiscal {
  code: string;
  name?: string;
  accountType?: string | null;
  satGroupingCode?: string | null;
  taxRole?: string | null;
  /** Movimientos del período en la balanza de comprobación. */
  cargos?: number;
  abonos?: number;
  saldoFinal?: number;
}

export interface ClasificacionCuenta {
  rol: RolFiscal | null;
  origen: 'explicita' | 'agrupador' | 'tipo_cuenta' | null;
  advertencia?: string;
}

/**
 * Clasificación fiscal de una cuenta. Prioriza `tax_role` explícito; si no, el código agrupador
 * SAT; si tampoco hay, cae al tipo de cuenta con advertencia (el contador debe revisar).
 */
export function clasificarCuenta(cuenta: CuentaFiscal): ClasificacionCuenta {
  const explicito = String(cuenta.taxRole ?? '').trim() as RolFiscal | '';
  if (explicito && (ROLES_FISCALES as readonly string[]).includes(explicito)) {
    return { rol: explicito as RolFiscal, origen: 'explicita' };
  }
  const grupo = String(cuenta.satGroupingCode ?? '').trim();
  if (grupo) {
    // Coincidencia por prefijo con separador o exacta ('106.01' y '106').
    const encontrado = AGRUPADOR_A_ROL.find(
      (m) => grupo === m.prefijo || grupo.startsWith(`${m.prefijo}.`)
    );
    if (encontrado) return { rol: encontrado.rol, origen: 'agrupador' };
  }
  const tipo = String(cuenta.accountType ?? '').toLowerCase();
  if (tipo === 'revenue') {
    return {
      rol: 'ingreso_acumulable',
      origen: 'tipo_cuenta',
      advertencia: `Cuenta ${cuenta.code} clasificada como ingreso sólo por su tipo: revisar.`,
    };
  }
  if (tipo === 'expense' || tipo === 'cost') {
    return {
      rol: 'deduccion_autorizada',
      origen: 'tipo_cuenta',
      advertencia: `Cuenta ${cuenta.code} clasificada como deducción sólo por su tipo: revisar deducibilidad.`,
    };
  }
  return { rol: null, origen: null };
}

// ---------------------------------------------------------------------------
// Dinero en centavos
// ---------------------------------------------------------------------------

/** Convierte un importe decimal a centavos con redondeo mitad-arriba. Sin aritmética float. */
export function aCentavos(valor: number | string | null | undefined): Centavos {
  if (valor === null || valor === undefined || valor === '') return 0;
  let texto = String(valor).trim().replace(/,/g, '');
  if (/^[+-]?\d+(?:\.\d+)?[eE][+-]?\d+$/.test(texto)) {
    const n = Number(texto);
    if (!Number.isFinite(n)) throw new Error(`Importe inválido: «${texto}».`);
    texto = n.toFixed(6);
  }
  const coincidencia = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(texto);
  if (!coincidencia) throw new Error(`Importe inválido: «${texto}».`);
  const signo = coincidencia[1] === '-' ? -1 : 1;
  const enteros = coincidencia[2];
  const fraccion = (coincidencia[3] ?? '').padEnd(3, '0');
  const centavosBase = BigInt(enteros) * 100n + BigInt(fraccion.slice(0, 2));
  const redondeo = Number(fraccion[2] ?? '0') >= 5 ? 1n : 0n;
  return signo * Number(centavosBase + redondeo);
}

export function sumarCentavos(...valores: Centavos[]): Centavos {
  return valores.reduce((acc, v) => acc + v, 0);
}

/** Multiplica centavos por una tasa decimal (p. ej. 0.3) con redondeo mitad-arriba. */
export function aplicarTasa(centavos: Centavos, tasa: number): Centavos {
  if (!Number.isFinite(tasa)) throw new Error(`Tasa inválida: ${tasa}.`);
  // tasa se convierte a fracción exacta con 6 decimales para usar BigInt.
  const escalada = BigInt(Math.round(tasa * 1_000_000));
  const producto = BigInt(centavos) * escalada;
  const divisor = 1_000_000n;
  const signo = producto < 0n ? -1n : 1n;
  const absoluto = producto < 0n ? -producto : producto;
  const cociente = absoluto / divisor;
  const resto = absoluto % divisor;
  const redondeado = resto * 2n >= divisor ? cociente + 1n : cociente;
  return Number(signo * redondeado);
}

/** Convierte centavos a string decimal con 4 decimales para NUMERIC(19,4). */
export function centavosANumeric(centavos: Centavos): string {
  const signo = centavos < 0 ? '-' : '';
  const absoluto = Math.abs(Math.trunc(centavos));
  return `${signo}${Math.trunc(absoluto / 100)}.${String(absoluto % 100).padStart(2, '0')}00`;
}

export function deCentavos(centavos: Centavos): number {
  return centavos / 100;
}

export function dineroCalculo(centavos: Centavos | null | undefined): string {
  if (centavos === null || centavos === undefined) return '—';
  return new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(
    deCentavos(centavos)
  );
}

// ---------------------------------------------------------------------------
// IVA (Opción C)
// ---------------------------------------------------------------------------

export interface DetalleCuentaFiscal {
  code: string;
  name: string;
  rol: RolFiscal;
  origen: ClasificacionCuenta['origen'];
  /** Movimiento del período aplicado al cálculo, en centavos, con el signo que corresponde. */
  aplicadoCentavos: Centavos;
}

export interface CalculoIva {
  tipo: 'iva';
  trasladadoCentavos: Centavos;
  acreditableCentavos: Centavos;
  retenidoCentavos: Centavos;
  /** Retención que viene de cuentas iva_retenido. */
  retenidoCuentasCentavos: Centavos;
  /** Retención capturada manualmente por el contador. */
  retenidoManualCentavos: Centavos;
  saldoAFavorAnteriorCentavos: Centavos;
  /** Positivo = a cargo; negativo = a favor. */
  aCargoCentavos: Centavos;
  aFavorCentavos: Centavos;
  detalles: DetalleCuentaFiscal[];
  advertencias: string[];
  /** Hash de los movimientos y parámetros usados (para detectar cálculo viejo). */
  hash: string;
}

/**
 * IVA mensual sugerido: movimientos del período de las cuentas clasificadas.
 *   trasladado neto = abonos − cargos
 *   acreditable neto = cargos − abonos
 *   a cargo = trasladado − acreditable − retenido
 */
export function calcularIvaSugerido(entrada: {
  filas: CuentaFiscal[];
  retenidoCentavos?: Centavos;
  /** Saldo a favor del IVA del mes anterior que se acredita en este mes. */
  saldoAFavorAnteriorCentavos?: Centavos;
}): CalculoIva {
  const advertencias: string[] = [];
  const detalles: DetalleCuentaFiscal[] = [];
  let trasladado = 0;
  let acreditable = 0;
  let retenidoCuentas = 0;
  let cuentasTrasladado = 0;
  let cuentasAcreditable = 0;

  for (const fila of entrada.filas) {
    const clasificacion = clasificarCuenta(fila);
    if (clasificacion.advertencia) advertencias.push(clasificacion.advertencia);
    if (!clasificacion.rol) continue;
    const cargos = aCentavos(fila.cargos ?? 0);
    const abonos = aCentavos(fila.abonos ?? 0);
    let aplicado = 0;
    if (clasificacion.rol === 'iva_trasladado') {
      aplicado = abonos - cargos;
      trasladado += aplicado;
      cuentasTrasladado++;
    } else if (clasificacion.rol === 'iva_acreditable') {
      aplicado = cargos - abonos;
      acreditable += aplicado;
      cuentasAcreditable++;
    } else if (clasificacion.rol === 'iva_retenido') {
      // IVA que le retuvieron a la empresa (activo): aumenta con cargos.
      aplicado = cargos - abonos;
      retenidoCuentas += aplicado;
    } else {
      continue;
    }
    if (aplicado !== 0) {
      detalles.push({
        code: String(fila.code),
        name: String(fila.name ?? fila.code),
        rol: clasificacion.rol,
        origen: clasificacion.origen,
        aplicadoCentavos: aplicado,
      });
    }
  }

  const retenidoManual = entrada.retenidoCentavos ?? 0;
  if (retenidoManual < 0) {
    throw new Error('La retención de IVA capturada no puede ser negativa.');
  }
  const retenido = sumarCentavos(retenidoCuentas, retenidoManual);
  const saldoAFavorAnterior = Math.max(0, entrada.saldoAFavorAnteriorCentavos ?? 0);
  const aCargo = trasladado - acreditable - retenido - saldoAFavorAnterior;
  if (saldoAFavorAnterior > 0) {
    advertencias.push('Se aplicó el saldo a favor de IVA del mes anterior; verifica que no se haya solicitado en devolución.');
  }

  if (cuentasTrasladado === 0) {
    advertencias.push('No hay cuentas de IVA trasladado con movimientos clasificados: revisa el catálogo.');
  }
  if (cuentasAcreditable === 0) {
    advertencias.push('No hay cuentas de IVA acreditable con movimientos clasificados: revisa el catálogo.');
  }
  if (retenido > trasladado) {
    advertencias.push('La retención de IVA supera el IVA trasladado: revisa la captura.');
  }
  if (aCargo < 0) {
    advertencias.push('El resultado es saldo a favor: no es importe a pagar.');
  }

  const hash = hashEntradasCalculo({
    tipo: 'iva',
    cuentas: detalles.map((d) => ({ code: d.code, rol: d.rol, cargos: d.aplicadoCentavos })),
    parametros: {
      retenidoCentavos: retenido,
      retenidoCuentasCentavos: retenidoCuentas,
      retenidoManualCentavos: retenidoManual,
      saldoAFavorAnteriorCentavos: saldoAFavorAnterior,
    },
  });

  return {
    tipo: 'iva',
    trasladadoCentavos: trasladado,
    acreditableCentavos: acreditable,
    retenidoCentavos: retenido,
    retenidoCuentasCentavos: retenidoCuentas,
    retenidoManualCentavos: retenidoManual,
    saldoAFavorAnteriorCentavos: saldoAFavorAnterior,
    aCargoCentavos: aCargo,
    aFavorCentavos: aCargo < 0 ? -aCargo : 0,
    detalles,
    advertencias,
    hash,
  };
}

// ---------------------------------------------------------------------------
// ISR (Opción A — sugerencia con coeficiente del ejercicio anterior)
// ---------------------------------------------------------------------------

export interface CoeficienteUtilidad {
  ingresosCentavos: Centavos;
  deduccionesCentavos: Centavos;
  utilidadCentavos: Centavos;
  /** Utilidad / ingresos, con 6 decimales (para mostrar); null si no hay ingresos. */
  coeficiente: number | null;
  advertencias: string[];
}

export function calcularCoeficienteUtilidad(entrada: {
  ingresosCentavos: Centavos;
  deduccionesCentavos: Centavos;
}): CoeficienteUtilidad {
  const ingresos = entrada.ingresosCentavos;
  const deducciones = entrada.deduccionesCentavos;
  const utilidad = ingresos - deducciones;
  const advertencias: string[] = [];
  if (ingresos <= 0) {
    advertencias.push(
      'El ejercicio anterior no tiene ingresos acumulables: no se puede calcular coeficiente de utilidad.'
    );
    return { ingresosCentavos: ingresos, deduccionesCentavos: deducciones, utilidadCentavos: utilidad, coeficiente: null, advertencias };
  }
  if (utilidad < 0) {
    advertencias.push('El ejercicio anterior tuvo pérdida: el coeficiente se sugiere en 0; revisar.');
  }
  const coeficiente = Math.max(0, Math.round((utilidad / ingresos) * 1_000_000) / 1_000_000);
  return { ingresosCentavos: ingresos, deduccionesCentavos: deducciones, utilidadCentavos: utilidad, coeficiente, advertencias };
}

export interface CalculoIsr {
  tipo: 'isr';
  anioAnterior: CoeficienteUtilidad;
  ingresosMesCentavos: Centavos;
  coeficiente: number;
  utilidadEstimadaCentavos: Centavos;
  tasa: number;
  isrCentavos: Centavos;
  advertencias: string[];
  hash: string;
}

/**
 * ISR provisional sugerido (LISR art. 14): utilidad estimada = coeficiente del ejercicio anterior
 * × ingresos nominales del mes; ISR = 30 % × utilidad estimada.
 *
 * El coeficiente puede ajustarse manualmente (Opción A): si el contador lo cambia, ese valor es el
 * que queda en el desglose y en el hash.
 */
export function calcularIsrSugerido(entrada: {
  anioAnterior: CoeficienteUtilidad;
  ingresosMesCentavos: Centavos;
  coeficienteAjustado?: number | null;
  tasa?: number;
}): CalculoIsr {
  const advertencias = [...entrada.anioAnterior.advertencias];
  const coeficiente =
    entrada.coeficienteAjustado !== undefined && entrada.coeficienteAjustado !== null
      ? entrada.coeficienteAjustado
      : (entrada.anioAnterior.coeficiente ?? 0);
  if (coeficiente < 0) throw new Error('El coeficiente de utilidad no puede ser negativo.');
  if (coeficiente > 1) {
    advertencias.push('El coeficiente de utilidad es mayor a 1: revisar el ejercicio anterior.');
  }
  if (entrada.coeficienteAjustado !== undefined && entrada.coeficienteAjustado !== null) {
    advertencias.push('Coeficiente ajustado manualmente: el cálculo deja de ser automático.');
  }
  const tasa = entrada.tasa ?? TASA_ISR_601;
  const utilidadEstimada = aplicarTasa(entrada.ingresosMesCentavos, coeficiente);
  const isr = aplicarTasa(utilidadEstimada, tasa);
  if (entrada.ingresosMesCentavos <= 0) {
    advertencias.push('El período no tiene ingresos acumulables: el ISR sugerido es cero.');
  }

  const hash = hashEntradasCalculo({
    tipo: 'isr',
    cuentas: [],
    parametros: {
      ingresosMesCentavos: entrada.ingresosMesCentavos,
      coeficiente,
      tasa,
      ingresosAnioAnteriorCentavos: entrada.anioAnterior.ingresosCentavos,
      deduccionesAnioAnteriorCentavos: entrada.anioAnterior.deduccionesCentavos,
    },
  });

  return {
    tipo: 'isr',
    anioAnterior: entrada.anioAnterior,
    ingresosMesCentavos: entrada.ingresosMesCentavos,
    coeficiente,
    utilidadEstimadaCentavos: utilidadEstimada,
    tasa,
    isrCentavos: isr,
    advertencias,
    hash,
  };
}

/** Ingresos/deducciones acumulados de un conjunto de filas de balanza (para el año anterior). */
export function acumularIngresosYDeducciones(filas: CuentaFiscal[]): {
  ingresosCentavos: Centavos;
  deduccionesCentavos: Centavos;
  advertencias: string[];
} {
  let ingresos = 0;
  let deducciones = 0;
  const advertencias: string[] = [];
  for (const fila of filas) {
    const clasificacion = clasificarCuenta(fila);
    if (clasificacion.advertencia) advertencias.push(clasificacion.advertencia);
    if (clasificacion.rol === 'ingreso_acumulable') {
      ingresos += aCentavos(fila.abonos ?? 0) - aCentavos(fila.cargos ?? 0);
    } else if (clasificacion.rol === 'deduccion_autorizada') {
      deducciones += aCentavos(fila.cargos ?? 0) - aCentavos(fila.abonos ?? 0);
    }
  }
  return { ingresosCentavos: ingresos, deduccionesCentavos: deducciones, advertencias };
}

// ---------------------------------------------------------------------------
// Huella del cálculo y detección de cálculo viejo
// ---------------------------------------------------------------------------

function hashTexto(texto: string): string {
  // FNV-1a 64 bits en hexadecimal. No es criptográfico: sólo detecta cambio de entradas.
  let hash = 0xcbf29ce484222325n;
  const primo = 0x100000001b3n;
  const mascara = 0xffffffffffffffffn;
  for (let i = 0; i < texto.length; i++) {
    hash ^= BigInt(texto.charCodeAt(i));
    hash = (hash * primo) & mascara;
  }
  return hash.toString(16).padStart(16, '0');
}

/** Huella canónica de las entradas del cálculo (cuentas ordenadas + parámetros). */
export function hashEntradasCalculo(entrada: {
  tipo: 'iva' | 'isr';
  cuentas: Array<{ code: string; rol: string; cargos: Centavos }>;
  parametros: Record<string, number | string | null>;
}): string {
  const cuentas = [...entrada.cuentas]
    .sort((a, b) => (a.code === b.code ? a.rol.localeCompare(b.rol) : a.code.localeCompare(b.code)))
    .map((c) => `${c.code}|${c.rol}|${c.cargos}`)
    .join(';');
  const parametros = Object.keys(entrada.parametros)
    .sort()
    .map((k) => `${k}=${entrada.parametros[k]}`)
    .join(';');
  return `ctl-v1:${hashTexto(`${entrada.tipo}|${cuentas}|${parametros}`)}`;
}

/** El cálculo está viejo si hay hash guardado y ya no coincide con el de la balanza actual. */
export function calculoDesactualizado(
  hashGuardado: string | null | undefined,
  hashActual: string
): boolean {
  return Boolean(hashGuardado) && hashGuardado !== hashActual;
}

// ---------------------------------------------------------------------------
// Evidencia en auditoría + persistencia
// ---------------------------------------------------------------------------

export interface PayloadCalculo {
  tipo: 'iva' | 'isr';
  version: 'calculo-v1';
  obligacion_id: string;
  obligation_key: string;
  periodo: string;
  importe_centavos: Centavos;
  importe: string;
  hash: string;
  componentes: Record<string, unknown>;
  advertencias: string[];
  ajustado_por_contador: boolean;
}

export function construirPayloadAuditoriaCalculo(entrada: {
  tipo: 'iva' | 'isr';
  obligacionId: string;
  obligationKey: string;
  periodo: string;
  calculo: CalculoIva | CalculoIsr;
  importeCentavos: Centavos;
  ajustadoPorContador?: boolean;
}): PayloadCalculo {
  const componentes =
    entrada.calculo.tipo === 'iva'
      ? {
          trasladado_centavos: entrada.calculo.trasladadoCentavos,
          acreditable_centavos: entrada.calculo.acreditableCentavos,
          retenido_centavos: entrada.calculo.retenidoCentavos,
          retenido_cuentas_centavos: entrada.calculo.retenidoCuentasCentavos,
          retenido_manual_centavos: entrada.calculo.retenidoManualCentavos,
          saldo_favor_anterior_centavos: entrada.calculo.saldoAFavorAnteriorCentavos,
          a_cargo_centavos: entrada.calculo.aCargoCentavos,
          a_favor_centavos: entrada.calculo.aFavorCentavos,
          cuentas: entrada.calculo.detalles,
        }
      : {
          ingresos_mes_centavos: entrada.calculo.ingresosMesCentavos,
          ingresos_anio_anterior_centavos: entrada.calculo.anioAnterior.ingresosCentavos,
          deducciones_anio_anterior_centavos: entrada.calculo.anioAnterior.deduccionesCentavos,
          utilidad_anio_anterior_centavos: entrada.calculo.anioAnterior.utilidadCentavos,
          coeficiente: entrada.calculo.coeficiente,
          utilidad_estimada_centavos: entrada.calculo.utilidadEstimadaCentavos,
          tasa: entrada.calculo.tasa,
        };
  return {
    tipo: entrada.tipo,
    version: 'calculo-v1',
    obligacion_id: entrada.obligacionId,
    obligation_key: entrada.obligationKey,
    periodo: entrada.periodo,
    importe_centavos: entrada.importeCentavos,
    importe: centavosANumeric(entrada.importeCentavos),
    hash: entrada.calculo.hash,
    componentes,
    advertencias: entrada.calculo.advertencias,
    ajustado_por_contador: Boolean(entrada.ajustadoPorContador),
  };
}

/**
 * Saldo a favor de IVA del mes anterior que puede acreditarse en el mes actual.
 *
 * Sólo se arrastra desde una obligación **presentada o pagada**: si la declaración anterior sigue
 * en cálculo/revisión, el saldo a favor todavía no está aplicado ni reconocido por el SAT.
 */
export async function obtenerSaldoAFavorIvaAnterior(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  mes: number;
}): Promise<Centavos> {
  const sb = getSupabase();
  const anioAnterior = entrada.mes === 1 ? entrada.anio - 1 : entrada.anio;
  const mesAnterior = entrada.mes === 1 ? 12 : entrada.mes - 1;
  const { data, error } = await sb
    .from('tax_obligations')
    .select('status, calculation_inputs')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('obligation_key', 'iva_mensual')
    .eq('period_year', anioAnterior)
    .eq('period_month', mesAnterior)
    .maybeSingle();
  if (error || !data) return 0;
  if (!['presentada', 'pagada'].includes(String(data.status))) return 0;
  const componentes = (data.calculation_inputs ?? {}) as {
    componentes?: { a_favor_centavos?: number | string };
  };
  const favor = Number(componentes.componentes?.a_favor_centavos ?? 0);
  return Number.isFinite(favor) && favor > 0 ? Math.round(favor) : 0;
}

/**
 * Persiste el cálculo: escribe la evidencia en la cadena de auditoría y actualiza la obligación
 * con importe sugerido, hash y desglose. Si la auditoría falla, NO se actualiza la obligación:
 * no debe existir un importe sin evidencia.
 */
export async function persistirCalculoSugerido(entrada: {
  organizationId: string;
  legalEntityId: string;
  obligationId: string;
  actorId: string;
  tipo: 'iva' | 'isr';
  calculo: CalculoIva | CalculoIsr;
  importeCentavos: Centavos;
  ajustadoPorContador?: boolean;
}): Promise<{ ok: true; currentHash: string; importe: string }> {
  const sb = getSupabase();
  const { data: obligacion, error: errObligacion } = await sb
    .from('tax_obligations')
    .select('id, obligation_key, period_year, period_month, status, organization_id, legal_entity_id')
    .eq('id', entrada.obligationId)
    .eq('organization_id', entrada.organizationId)
    .maybeSingle();
  if (errObligacion) throw new Error(`Leyendo la obligación: ${errObligacion.message}`);
  if (!obligacion) throw new Error('La obligación no existe o no pertenece a la empresa activa.');
  const status = String(obligacion.status);
  if (status !== 'pendiente' && status !== 'calculada') {
    throw new Error(
      `La obligación está en «${status}»: reábrela para recalcular con evidencia nueva.`
    );
  }

  const periodo = `${obligacion.period_year}-${String(obligacion.period_month).padStart(2, '0')}`;
  const payload = construirPayloadAuditoriaCalculo({
    tipo: entrada.tipo,
    obligacionId: entrada.obligationId,
    obligationKey: String(obligacion.obligation_key),
    periodo,
    calculo: entrada.calculo,
    importeCentavos: entrada.importeCentavos,
    ajustadoPorContador: entrada.ajustadoPorContador,
  });

  // Último eslabón de la cadena para ESTA organización y entidad.
  const { data: ultimo, error: errUltimo } = await sb
    .from('audit_events')
    .select('current_hash')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1);
  if (errUltimo) throw new Error(`Leyendo la cadena de auditoría: ${errUltimo.message}`);
  const previousHash = String(ultimo?.[0]?.current_hash ?? GENESIS_HASH);

  const eventType = status === 'calculada' ? 'tax_calculation_recalculated' : 'tax_calculation_registered';
  const auditoria = await persistAuditEvent({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType,
    actorId: entrada.actorId,
    previousHash,
    payload: payload as unknown as Record<string, unknown>,
    entityType: 'tax_obligation',
    entityId: entrada.obligationId,
  });
  if (!auditoria.ok) {
    throw new Error(`No se pudo registrar la evidencia del cálculo: ${auditoria.error ?? 'error desconocido'}`);
  }

  const importe = centavosANumeric(entrada.importeCentavos);
  const { error: errUpdate } = await sb
    .from('tax_obligations')
    .update({
      status: 'calculada',
      calculated_amount: importe,
      calculation_hash: entrada.calculo.hash,
      calculation_inputs: payload,
      calculated_at: new Date().toISOString(),
      calculation_stale: false,
    })
    .eq('id', entrada.obligationId)
    .eq('organization_id', entrada.organizationId);
  if (errUpdate) throw new Error(`Actualizando la obligación: ${errUpdate.message}`);

  return { ok: true, currentHash: String(auditoria.currentHash ?? ''), importe };
}
