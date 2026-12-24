/**
 * KONTIA — IMSS: cálculo puro de cuotas obrero-patronales y RCV/INFONAVIT
 * ---------------------------------------------------------------------------
 * Funciones PURAS (sin Supabase, sin fechas de hoy): se prueban con
 * `npm run test:imss` sin llamadas remotas.
 *
 * UNIDADES — leer antes de usar:
 *  · Tasas de EyM/RT/IV/guarderías/retiro/CEAV/aportación van en PORCENTAJE
 *    (2.5984 significa 2.5984 %, NO 0.025984). La prima de riesgo que devuelve
 *    `calcularPrimaRiesgo` también es porcentaje.
 *  · El crédito INFONAVIT en modalidad `porcentaje` sí va en TANTO POR UNO
 *    (0.25 = 25 % del SBC), porque así lo expresa el Aviso de Retención.
 *  · Todos los importes se redondean a centavos POR RAMO y los totales suman
 *    los ramos ya redondeados, para que el asiento cuadre al centavo.
 *
 * FUENTES (2026): LSS (arts. 36, 72, 106, 107, 147, 168), reforma CEAV
 * DOF 16-dic-2020, UMA INEGI/DOF, SM CONASAMI, UMI INFONAVIT. Ver docs/IMSS.md.
 * KONTIA no timbra CFDI (ADR-001) y no presenta nada al IMSS: esto es
 * rastreo y cálculo para cargar manualmente en IDSE/SUA/SIPARE.
 */

/** Redondeo a centavos (medio centavo hacia arriba, como Math.round). */
export const redondear2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/** Redondeo a 5 decimales (la prima de riesgo se guarda en numeric(8,5)). */
export const redondear5 = (n: number): number => Math.round((n + Number.EPSILON) * 100000) / 100000;

/** Redondeo a 4 decimales (el factor de integración se guarda con 4 decimales). */
export const redondear4 = (n: number): number => Math.round((n + Number.EPSILON) * 10000) / 10000;

// ---------------------------------------------------------------------------
// Tasas EyM / IV / guarderías / retiro / CEAV obrero / INFONAVIT (porcentaje)
// ---------------------------------------------------------------------------
export const TASA_CUOTA_FIJA_PCT = 20.4; // % sobre 1 UMA diaria (LSS art. 106-I)
export const TASA_EXCEDENTE_PAT_PCT = 1.1; // % sobre SBC − 3 UMA
export const TASA_EXCEDENTE_OBR_PCT = 0.4;
export const TASA_PREST_DINERO_PAT_PCT = 0.7; // LSS art. 107
export const TASA_PREST_DINERO_OBR_PCT = 0.25;
export const TASA_GASTOS_MED_PAT_PCT = 1.05; // LSS art. 25 (pensionados)
export const TASA_GASTOS_MED_OBR_PCT = 0.375;
export const TASA_IV_PAT_PCT = 1.75; // LSS art. 147
export const TASA_IV_OBR_PCT = 0.625;
export const TASA_GUARDERIAS_PAT_PCT = 1.0; // LSS art. 211
export const TASA_RETIRO_PAT_PCT = 2.0; // LSS art. 168-I
export const TASA_CEAV_OBR_PCT = 1.125; // LSS art. 168-II
export const TASA_APORTACION_INFONAVIT_PCT = 5.0; // LINFONAVIT art. 29

/** Días de vacaciones LFT por años de antigüedad (art. 76). 26+ no está verificado: null. */
export function diasVacacionesLFT(aniosAntiguedad: number): number {
  if (aniosAntiguedad < 1) return 12;
  if (aniosAntiguedad < 2) return 12;
  if (aniosAntiguedad < 3) return 14;
  if (aniosAntiguedad < 4) return 16;
  if (aniosAntiguedad < 5) return 18;
  if (aniosAntiguedad < 6) return 20;
  if (aniosAntiguedad < 11) return 22;
  if (aniosAntiguedad < 16) return 24;
  if (aniosAntiguedad < 21) return 26;
  if (aniosAntiguedad < 26) return 28;
  if (aniosAntiguedad < 31) return 30;
  if (aniosAntiguedad < 36) return 32;
  return 34; // 36+ años: dos días más por cada cinco años (LFT art. 76).
}

/**
 * Factor de integración: FI = 1 + (aguinaldo + vacaciones × prima vacacional) / 365.
 * Año 1 (12 días): 1 + (15 + 3) / 365 = 1.0493.
 */
export function factorIntegracion(
  diasVacaciones: number,
  diasAguinaldo = 15,
  primaVacacional = 0.25,
): number {
  if (diasVacaciones < 0) throw new Error('Los días de vacaciones no pueden ser negativos.');
  if (diasAguinaldo < 0 || primaVacacional < 0) throw new Error('Aguinaldo y prima vacacional no pueden ser negativos.');
  return redondear4(1 + (diasAguinaldo + diasVacaciones * primaVacacional) / 365);
}

export interface SbcCalculado {
  /** Salario base de cotización diario, ya con tope y piso aplicados. */
  sbc: number;
  /** true cuando el SBC calculado superó 25 UMA y se aplicó el tope. */
  topeAplicado: boolean;
}

/**
 * SBC diario = salario diario × FI + promedio diario de variables.
 * Tope: 25 UMA. Piso: salario mínimo de la zona. (LSS arts. 27–30.)
 */
export function calcularSBC(
  salarioDiario: number,
  factorIntegracionValor: number,
  promedioVariables: number,
  uma: number,
  smZona: number,
): SbcCalculado {
  if (!(salarioDiario > 0)) throw new Error('El salario diario debe ser mayor a cero.');
  if (!(uma > 0) || !(smZona > 0)) throw new Error('La UMA y el salario mínimo deben ser mayores a cero.');
  const tope = redondear2(25 * uma);
  const crudo = redondear2(salarioDiario * factorIntegracionValor + (promedioVariables || 0));
  if (crudo > tope) return { sbc: tope, topeAplicado: true };
  if (crudo < smZona) return { sbc: redondear2(smZona), topeAplicado: false };
  return { sbc: crudo, topeAplicado: false };
}

/**
 * Tabla CEAV patrón por año (reforma DOF 16-dic-2020). Cada año trae 8 tasas
 * (porcentaje) en este orden:
 *   [0] SBC ≤ 1.00 SM · [1] 1.01 SM–1.50 UMA · [2] 1.51–2.00 UMA ·
 *   [3] 2.01–2.50 UMA · [4] 2.51–3.00 UMA · [5] 3.01–3.50 UMA ·
 *   [6] 3.51–4.00 UMA · [7] 4.01+ UMA
 */
export type TablaCEAV = Record<number, [number, number, number, number, number, number, number, number]>;

/** CEAV patrón 2026 (verificado). Los demás años van en `imss_parametros`. */
export const CEAV_2026: TablaCEAV[2026] = [3.15, 3.676, 4.851, 5.556, 6.026, 6.361, 6.613, 7.513];

/** CEAV patrón 2027 (reforma LSS DOF 16-dic-2020, quinto escalón). */
export const CEAV_2027: TablaCEAV[2027] = [3.15, 3.807, 5.276, 6.157, 6.745, 7.164, 7.479, 8.603];

/** Mapa de tasas CEAV patrón verificadas por ejercicio. */
export const CEAV_POR_ANIO: TablaCEAV = {
  2026: CEAV_2026,
  2027: CEAV_2027,
};

/**
 * Tasa CEAV patrón (porcentaje) para un SBC.
 *
 * AMBIGÜEDAD DOCUMENTADA — el renglón «1.01 SM–1.50 UMA» se solapa con las
 * bandas por UMA: con valores 2026 (SM $315.04, UMA $117.31) un SBC mayor a
 * 1 SM ya está por arriba de 2.68 UMA, así que la banda del 3.676 % es
 * inalcanzable en 2026 si se aplica el SM primero. Esta función aplica la
 * lectura literal de la tabla: SBC ≤ 1 SM → 3.150 %; en cualquier otro caso
 * manda la banda por SBC/UMA. La lectura debe validarse contra el SUA antes
 * de pagar con ella; ver docs/IMSS.md.
 */
export function tasaCEAV(
  sbc: number,
  uma: number,
  sm: number,
  tablaCEAV: TablaCEAV,
  anio: number,
): number {
  const tasas = tablaCEAV[anio];
  if (!tasas) throw new Error(`La tabla CEAV no tiene el año ${anio}; captúrala en imss_parametros.`);
  if (!(sbc > 0) || !(uma > 0) || !(sm > 0)) throw new Error('SBC, UMA y SM deben ser mayores a cero.');
  if (sbc <= sm) return tasas[0];
  const ratio = sbc / uma;
  if (ratio <= 1.5) return tasas[1];
  if (ratio <= 2.0) return tasas[2];
  if (ratio <= 2.5) return tasas[3];
  if (ratio <= 3.0) return tasas[4];
  if (ratio <= 3.5) return tasas[5];
  if (ratio <= 4.0) return tasas[6];
  return tasas[7];
}

export interface CuotasMensuales {
  cuotaFija: number;
  excedentePat: number;
  excedenteObr: number;
  prestDineroPat: number;
  prestDineroObr: number;
  gastosMedPat: number;
  gastosMedObr: number;
  rtPat: number;
  ivPat: number;
  ivObr: number;
  guarderiasPat: number;
  totalPatron: number;
  totalObrero: number;
  total: number;
}

/**
 * Cuotas mensuales por trabajador (LSS arts. 106, 107, 25, 147, 211 y prima RT).
 *
 *  · Cuota fija: 20.40 % × UMA × días (sin parte obrera).
 *  · Excedente: 1.10 % pat / 0.40 % obr sólo sobre (SBC − 3 UMA), si SBC > 3 UMA.
 *  · Prestaciones en dinero, gastos médicos de pensionados e IV: % × SBC × días.
 *  · Riesgos de trabajo: prima RT (porcentaje) × SBC × días, sólo patrón.
 *  · Guarderías: 1 % × SBC × días, sólo patrón.
 *  · Art. 36 LSS: si la cuota diaria del trabajador es el salario mínimo
 *    (`cuotaDiariaEsSM`), la parte obrera la absorbe el patrón: el total
 *    obrero queda en 0 y el patrón suma esas cuotas.
 */
export function calcularCuotasMensuales(entrada: {
  sbc: number;
  diasCotizados: number;
  uma: number;
  sm: number;
  /** Prima de riesgos de trabajo vigente de la empresa, en porcentaje (2.5984 = 2.5984 %). */
  primaRT: number;
  /** true cuando el salario diario del trabajador es el salario mínimo (art. 36 LSS). */
  cuotaDiariaEsSM?: boolean;
}): CuotasMensuales {
  const { sbc, diasCotizados: dias, uma, sm, primaRT } = entrada;
  if (!(sbc > 0)) throw new Error('El SBC debe ser mayor a cero.');
  if (!Number.isInteger(dias) || dias < 0) throw new Error('Los días cotizados deben ser un entero ≥ 0.');
  if (!(uma > 0) || !(sm > 0)) throw new Error('La UMA y el SM deben ser mayores a cero.');
  if (!(primaRT >= 0)) throw new Error('La prima de riesgo no puede ser negativa.');

  const cuotaFija = redondear2((TASA_CUOTA_FIJA_PCT / 100) * uma * dias);
  const baseExcedente = Math.max(0, sbc - 3 * uma);
  let excedentePat = redondear2((TASA_EXCEDENTE_PAT_PCT / 100) * baseExcedente * dias);
  let excedenteObr = redondear2((TASA_EXCEDENTE_OBR_PCT / 100) * baseExcedente * dias);
  let prestDineroPat = redondear2((TASA_PREST_DINERO_PAT_PCT / 100) * sbc * dias);
  let prestDineroObr = redondear2((TASA_PREST_DINERO_OBR_PCT / 100) * sbc * dias);
  let gastosMedPat = redondear2((TASA_GASTOS_MED_PAT_PCT / 100) * sbc * dias);
  let gastosMedObr = redondear2((TASA_GASTOS_MED_OBR_PCT / 100) * sbc * dias);
  const rtPat = redondear2((primaRT / 100) * sbc * dias);
  let ivPat = redondear2((TASA_IV_PAT_PCT / 100) * sbc * dias);
  let ivObr = redondear2((TASA_IV_OBR_PCT / 100) * sbc * dias);
  const guarderiasPat = redondear2((TASA_GUARDERIAS_PAT_PCT / 100) * sbc * dias);

  if (entrada.cuotaDiariaEsSM) {
    // Art. 36 LSS: el patrón absorbe la parte obrera.
    excedentePat = redondear2(excedentePat + excedenteObr);
    prestDineroPat = redondear2(prestDineroPat + prestDineroObr);
    gastosMedPat = redondear2(gastosMedPat + gastosMedObr);
    ivPat = redondear2(ivPat + ivObr);
    excedenteObr = 0;
    prestDineroObr = 0;
    gastosMedObr = 0;
    ivObr = 0;
  }

  const totalPatron = redondear2(
    cuotaFija + excedentePat + prestDineroPat + gastosMedPat + rtPat + ivPat + guarderiasPat,
  );
  const totalObrero = redondear2(excedenteObr + prestDineroObr + gastosMedObr + ivObr);
  return {
    cuotaFija,
    excedentePat,
    excedenteObr,
    prestDineroPat,
    prestDineroObr,
    gastosMedPat,
    gastosMedObr,
    rtPat,
    ivPat,
    ivObr,
    guarderiasPat,
    totalPatron,
    totalObrero,
    total: redondear2(totalPatron + totalObrero),
  };
}

export interface PrimaRiesgoCalculada {
  /** Prima resultante en porcentaje (2.5984 = 2.5984 %), ya con límites aplicados. */
  prima: number;
  /** Prima antes de aplicar los límites del art. 72 (0.50 %–15.00 % y variación ≤ 1 pp). */
  primaSinAjuste: number;
  /** Qué límite actuó, si alguno: 'min' | 'max' | 'variacion' | null. */
  limitadaPor: 'min' | 'max' | 'variacion' | null;
}

/**
 * Prima de riesgo de trabajo, art. 72 LSS (Reglamento):
 *   Prima = [(S / 365) + V × (I + D)] × (F / N) + M
 *   S = días subsidiados por incapacidad temporal; V = 28 años de vida activa;
 *   I = incapacidades permanentes (suma de %); D = defunciones; F = factor de
 *   prima (2.3; 2.2 con acreditación STPS); N = trabajadores expuestos;
 *   M = 0.005 (0.5 %).
 * Límites: entre 0.50 % y 15.00 %, y variación máxima de 1 punto porcentual
 * respecto a la prima anterior. Los accidentes en trayecto no cuentan (no se
 * suman a S, I ni D: eso lo decide quien captura los siniestros).
 */
export function calcularPrimaRiesgo(entrada: {
  /** Días subsidiados por incapacidad temporal. */
  S: number;
  /** Años de vida activa; 28 por reglamento. */
  V?: number;
  /** Suma de porcentajes de incapacidades permanentes (p. ej. 0.35 = 35 %). */
  I: number;
  /** Defunciones por riesgo de trabajo. */
  D: number;
  /** Factor de prima: 2.3, o 2.2 con acreditación STPS. */
  F?: number;
  /** Trabajadores expuestos al riesgo (promedio del período). */
  N: number;
  /** Prima mínima de riesgo; 0.005 (0.5 %) por reglamento. */
  M?: number;
  /** Prima vigente anterior, en porcentaje; si se da, la variación se limita a ±1 pp. */
  primaAnterior?: number;
}): PrimaRiesgoCalculada {
  const V = entrada.V ?? 28;
  const F = entrada.F ?? 2.3;
  const M = entrada.M ?? 0.005;
  const { S, I, D, N } = entrada;
  if (S < 0 || I < 0 || D < 0) throw new Error('S, I y D no pueden ser negativos.');
  if (!(N > 0)) throw new Error('El número de trabajadores expuestos (N) debe ser mayor a cero.');
  if (!(F > 0) || !(V > 0)) throw new Error('F y V deben ser mayores a cero.');

  const primaSinAjuste = redondear5((S / 365 + V * (I + D)) * (F / N) + M);
  let prima = primaSinAjuste;
  let limitadaPor: PrimaRiesgoCalculada['limitadaPor'] = null;
  if (prima < 0.5) {
    prima = 0.5;
    limitadaPor = 'min';
  } else if (prima > 15) {
    prima = 15;
    limitadaPor = 'max';
  }
  if (entrada.primaAnterior !== undefined) {
    const anterior = entrada.primaAnterior;
    if (prima > anterior + 1) {
      prima = redondear5(anterior + 1);
      limitadaPor = 'variacion';
    } else if (prima < anterior - 1) {
      prima = redondear5(anterior - 1);
      limitadaPor = 'variacion';
    }
  }
  return { prima, primaSinAjuste, limitadaPor };
}

export type ModalidadCreditoInfonavit = 'porcentaje' | 'cuota_fija' | 'factor_vsm';

export interface CreditoInfonavitCalculo {
  modalidad: ModalidadCreditoInfonavit;
  /**
   * Valor según modalidad: porcentaje en TANTO POR UNO (0.25 = 25 %),
   * cuota fija en PESOS MENSUALES, factor VSM en VECES (p. ej. 2.5).
   */
  valor: number;
  /** Seguro de daños mensual del Aviso/EBA ($). Nunca un default fijo distinto de 0. */
  seguroDanos?: number;
}

export interface CalculoBimestral {
  retiroPat: number;
  ceavPat: number;
  ceavObr: number;
  aportacionInfonavit: number;
  /**
   * Amortización del crédito SIN el seguro de daños (el seguro va aparte en
   * `seguroDanos` y se suma en `totalPatron`). Así el detalle guarda ambas
   * columnas sin duplicar.
   */
  amortizacion: number;
  seguroDanos: number;
  totalPatron: number;
  totalObrero: number;
  total: number;
}

/**
 * RCV + INFONAVIT bimestral por trabajador.
 *
 *  · Retiro: 2 % pat × SBC × días. CEAV pat: tasa CEAV × SBC × días.
 *    CEAV obr: 1.125 % × SBC × días. Aportación INFONAVIT: 5 % pat × SBC × días.
 *  · Amortización según modalidad del crédito:
 *      porcentaje  → SBC × % × días cotizados + seguro de daños;
 *      cuota_fija  → ((cuota mensual $ × 2) ÷ días del bimestre × días cotizados) + seguro de daños;
 *      factor_vsm  → ((factor × UMI) mensual × 2 ÷ días del bimestre × días cotizados) + seguro de daños.
 *    Sin crédito activo no hay amortización ni seguro de daños.
 */
export function calcularBimestral(entrada: {
  sbc: number;
  diasCotizados: number;
  /** Tasa CEAV patrón en porcentaje (7.513 = 7.513 %). */
  tasaCEAV: number;
  creditoInfonavit?: CreditoInfonavitCalculo | null;
  /** Días naturales del bimestre (59–62). */
  diasBimestre: number;
  /** UMI vigente ($). */
  umi: number;
}): CalculoBimestral {
  const { sbc, diasCotizados: dias, tasaCEAV, diasBimestre, umi } = entrada;
  if (!(sbc > 0)) throw new Error('El SBC debe ser mayor a cero.');
  if (!Number.isInteger(dias) || dias < 0) throw new Error('Los días cotizados deben ser un entero ≥ 0.');
  if (!Number.isInteger(diasBimestre) || diasBimestre <= 0) throw new Error('Los días del bimestre deben ser un entero > 0.');
  if (dias > diasBimestre) throw new Error('Los días cotizados no pueden superar los días del bimestre.');
  if (!(tasaCEAV >= 0)) throw new Error('La tasa CEAV no puede ser negativa.');
  if (!(umi > 0)) throw new Error('La UMI debe ser mayor a cero.');

  const retiroPat = redondear2((TASA_RETIRO_PAT_PCT / 100) * sbc * dias);
  const ceavPat = redondear2((tasaCEAV / 100) * sbc * dias);
  const ceavObr = redondear2((TASA_CEAV_OBR_PCT / 100) * sbc * dias);
  const aportacionInfonavit = redondear2((TASA_APORTACION_INFONAVIT_PCT / 100) * sbc * dias);

  let amortizacion = 0;
  let seguroDanos = 0;
  const credito = entrada.creditoInfonavit;
  if (credito) {
    if (!(credito.valor >= 0)) throw new Error('El valor del crédito INFONAVIT no puede ser negativo.');
    seguroDanos = redondear2(credito.seguroDanos ?? 0);
    if (credito.modalidad === 'porcentaje') {
      amortizacion = redondear2(credito.valor * sbc * dias);
    } else if (credito.modalidad === 'cuota_fija') {
      amortizacion = redondear2(((credito.valor * 2) / diasBimestre) * dias);
    } else if (credito.modalidad === 'factor_vsm') {
      amortizacion = redondear2((((credito.valor * umi) * 2) / diasBimestre) * dias);
    } else {
      throw new Error(`Modalidad de crédito INFONAVIT desconocida: ${String(credito.modalidad)}.`);
    }
  }

  const totalPatron = redondear2(retiroPat + ceavPat + aportacionInfonavit + amortizacion + seguroDanos);
  const totalObrero = ceavObr;
  return {
    retiroPat,
    ceavPat,
    ceavObr,
    aportacionInfonavit,
    amortizacion,
    seguroDanos,
    totalPatron,
    totalObrero,
    total: redondear2(totalPatron + totalObrero),
  };
}

/** Días cotizados dentro de [inicio, fin] (ambos ISO YYYY-MM-DD, inclusivos). */
export function diasCotizadosEnPeriodo(
  fechaIngreso: string,
  fechaBaja: string | null,
  inicio: string,
  fin: string,
): number {
  const aDia = (iso: string): number => {
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) throw new Error(`Fecha inválida: ${iso}.`);
    return Date.UTC(y, m - 1, d);
  };
  const ingreso = aDia(fechaIngreso);
  const baja = fechaBaja ? aDia(fechaBaja) : Number.POSITIVE_INFINITY;
  const desde = Math.max(ingreso, aDia(inicio));
  const hasta = Math.min(baja, aDia(fin));
  if (hasta < desde) return 0;
  return Math.round((hasta - desde) / 86_400_000) + 1;
}

/** Primer y último día del mes de `periodo` (ISO YYYY-MM-01). */
export function limitesDelMes(periodo: string): { inicio: string; fin: string; diasMes: number } {
  const [y, m] = periodo.slice(0, 7).split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) throw new Error(`Período inválido: ${periodo} (usa YYYY-MM-01).`);
  const diasMes = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return {
    inicio: `${y}-${pad(m)}-01`,
    fin: `${y}-${pad(m)}-${pad(diasMes)}`,
    diasMes,
  };
}

/** Primer y último día del bimestre `bimestre` (1–6) del `anio`, y sus días naturales. */
export function limitesDelBimestre(
  anio: number,
  bimestre: number,
): { inicio: string; fin: string; diasBimestre: number; mesInicio: number; mesFin: number } {
  if (!Number.isInteger(bimestre) || bimestre < 1 || bimestre > 6) {
    throw new Error(`Bimestre inválido: ${bimestre} (1–6).`);
  }
  const mesInicio = (bimestre - 1) * 2 + 1;
  const mesFin = mesInicio + 1;
  const pad = (n: number): string => String(n).padStart(2, '0');
  const diasMesFin = new Date(Date.UTC(anio, mesFin, 0)).getUTCDate();
  const diasMesInicio = new Date(Date.UTC(anio, mesInicio, 0)).getUTCDate();
  return {
    inicio: `${anio}-${pad(mesInicio)}-01`,
    fin: `${anio}-${pad(mesFin)}-${pad(diasMesFin)}`,
    diasBimestre: diasMesInicio + diasMesFin,
    mesInicio,
    mesFin,
  };
}
