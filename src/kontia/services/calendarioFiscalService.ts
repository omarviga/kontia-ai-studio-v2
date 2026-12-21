// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Calendario fiscal
 * ---------------------------------------------------------------------------
 * ADVERTENCIA QUE VALE MÁS QUE EL FEATURE
 *
 * Una fecha mal calculada no se detecta hasta que llega el requerimiento del SAT. Por eso:
 *  · Los festivos son DATOS (`FESTIVOS_FEDERALES`, `FESTIVOS_SAT`), no constantes escondidas.
 *  · Cada fecha viaja con `ADVERTENCIA_VERIFICACION`: el calendario del SAT cambia por decretos,
 *    prórrogas y facilidades administrativas; KONTIA no puede saberlo todo.
 *  · La fecha se calcula por **régimen**, por **obligación** y por **día inhábil**, nunca con una
 *    fecha universal.
 *
 * FUENTES (ver `docs/CALENDARIO-FISCAL.md`):
 *  · CFF art. 12 (plazos: si el último día es inhábil se prorroga al siguiente día hábil).
 *  · LFT art. 74 (días de descanso obligatorio).
 *  · LISR art. 14 / LIVA art. 5-D (pagos provisionales mensuales).
 *  · CFF art. 28 (contabilidad electrónica).
 *  · Reglas de RESICO (LISR art. 113-E y siguientes).
 *
 * Puede haber errores u omisiones: por eso la UI muestra la advertencia y este archivo declara la
 * deuda de mantenimiento.
 */

export const ADVERTENCIA_VERIFICACION =
  'Verificar disposiciones vigentes antes de presentar: el calendario del SAT cambia por decretos, prórrogas y facilidades administrativas.';

export type Regimen = '601' | '612' | '626';

/**
 * Autoridad que cobra la obligación. El tablero SAT no es la única: la nómina se cumple ante el
 * IMSS, el INFONAVIT y la autoridad estatal del ISN.
 */
export type Autoridad = 'SAT' | 'IMSS' | 'INFONAVIT' | 'ESTATAL';

export const REGIMENES: Array<{ clave: Regimen; nombre: string }> = [
  { clave: '601', nombre: 'Persona moral — régimen general' },
  { clave: '612', nombre: 'Persona física — actividad empresarial' },
  { clave: '626', nombre: 'RESICO' },
];

export interface DiaFestivo {
  fecha: string; // AAAA-MM-DD
  motivo: string;
  fuente: string;
}

/**
 * Días de descanso obligatorio (LFT art. 74) para 2025–2027.
 * Se listan explícitamente porque son DATOS actualizables, no una regla inmutable.
 *  - Primer lunes de febrero (Constitución).
 *  - Tercer lunes de marzo (Natalicio de Juárez).
 *  - Tercer lunes de noviembre (Revolución).
 *  - 1 de enero, 1 de mayo, 16 de septiembre, 25 de diciembre.
 *  - Transmisión del Poder Ejecutivo: la reforma de 2024 la movió al 1 de octubre (cada 6 años).
 */
export const FESTIVOS_FEDERALES: DiaFestivo[] = [
  // 2025
  { fecha: '2025-01-01', motivo: 'Año Nuevo', fuente: 'LFT art. 74' },
  { fecha: '2025-02-03', motivo: 'Primer lunes de febrero (Constitución)', fuente: 'LFT art. 74' },
  { fecha: '2025-03-17', motivo: 'Tercer lunes de marzo (Natalicio de Juárez)', fuente: 'LFT art. 74' },
  { fecha: '2025-05-01', motivo: 'Día del Trabajo', fuente: 'LFT art. 74' },
  { fecha: '2025-09-16', motivo: 'Independencia', fuente: 'LFT art. 74' },
  { fecha: '2025-11-17', motivo: 'Tercer lunes de noviembre (Revolución)', fuente: 'LFT art. 74' },
  { fecha: '2025-12-25', motivo: 'Navidad', fuente: 'LFT art. 74' },
  // 2026
  { fecha: '2026-01-01', motivo: 'Año Nuevo', fuente: 'LFT art. 74' },
  { fecha: '2026-02-02', motivo: 'Primer lunes de febrero (Constitución)', fuente: 'LFT art. 74' },
  { fecha: '2026-03-16', motivo: 'Tercer lunes de marzo (Natalicio de Juárez)', fuente: 'LFT art. 74' },
  { fecha: '2026-05-01', motivo: 'Día del Trabajo', fuente: 'LFT art. 74' },
  { fecha: '2026-09-16', motivo: 'Independencia', fuente: 'LFT art. 74' },
  { fecha: '2026-11-16', motivo: 'Tercer lunes de noviembre (Revolución)', fuente: 'LFT art. 74' },
  { fecha: '2026-12-25', motivo: 'Navidad', fuente: 'LFT art. 74' },
  // 2027
  { fecha: '2027-01-01', motivo: 'Año Nuevo', fuente: 'LFT art. 74' },
  { fecha: '2027-02-01', motivo: 'Primer lunes de febrero (Constitución)', fuente: 'LFT art. 74' },
  { fecha: '2027-03-15', motivo: 'Tercer lunes de marzo (Natalicio de Juárez)', fuente: 'LFT art. 74' },
  { fecha: '2027-05-01', motivo: 'Día del Trabajo', fuente: 'LFT art. 74' },
  { fecha: '2027-09-16', motivo: 'Independencia', fuente: 'LFT art. 74' },
  { fecha: '2027-11-15', motivo: 'Tercer lunes de noviembre (Revolución)', fuente: 'LFT art. 74' },
  { fecha: '2027-12-25', motivo: 'Navidad', fuente: 'LFT art. 74' },
  // Transmisión del Poder Ejecutivo (cada 6 años). Reforma 2024: 1 de octubre.
  { fecha: '2024-10-01', motivo: 'Transmisión del Poder Ejecutivo', fuente: 'CPEUM reforma 2024; LFT art. 74' },
  { fecha: '2030-10-01', motivo: 'Transmisión del Poder Ejecutivo', fuente: 'CPEUM reforma 2024; LFT art. 74' },
];

/**
 * Suspensiones de labores del SAT. **Deuda de mantenimiento:** se actualiza cada año con la
 * publicación oficial; si está vacía, el calendario NO supone que el SAT trabaja todos los días.
 */
export const FESTIVOS_SAT: DiaFestivo[] = [];

export interface EntradaCalendario {
  key: string;
  nombre: string;
  fundamento: string;
  dueDate: string;
  regla: string;
  advertirVerificacion: string;
  /** Autoridad que cobra la obligación; `SAT` por omisión. */
  autoridad?: Autoridad;
  /** Aviso propio de la regla (además de la advertencia general). */
  aviso?: string;
}

type ReglaTipo = 'mensual' | 'anual';

interface ReglaObligacion {
  key: string;
  nombre: string;
  fundamento: string;
  tipo: ReglaTipo;
  /** Día del mes de vencimiento para reglas mensuales; en la anual el día depende del régimen. */
  dia: number;
  /**
   * Desplazamiento en meses desde el período. 1 = mes siguiente (ISR, IVA, retenciones,
   * DIOT). 2 = segundo mes posterior (contabilidad electrónica de personas morales,
   * RMF 2.8.1.6).
   */
  mesesDespues?: number;
  /** Autoridad que cobra la obligación; `SAT` por omisión. */
  autoridad?: Autoridad;
  /** Meses del período que generan la obligación (por omisión, todos). */
  mesesDelPeriodo?: number[];
  /** Aviso propio de la regla (además de la advertencia general). */
  aviso?: string;
}

const ISR_PROVISIONAL: ReglaObligacion = {
  key: 'isr_provisional',
  nombre: 'ISR — pago provisional',
  fundamento: 'LISR art. 14',
  tipo: 'mensual',
  dia: 17,
};
const IVA_MENSUAL: ReglaObligacion = {
  key: 'iva_mensual',
  nombre: 'IVA — declaración mensual',
  fundamento: 'LIVA art. 5-D',
  tipo: 'mensual',
  dia: 17,
};
const RETENCIONES_ISR: ReglaObligacion = {
  key: 'retenciones_isr',
  nombre: 'Retenciones de ISR a terceros',
  fundamento: 'LISR arts. 106 y 127',
  tipo: 'mensual',
  dia: 17,
};
const RETENCIONES_IVA: ReglaObligacion = {
  key: 'retenciones_iva',
  nombre: 'Retenciones de IVA',
  fundamento: 'LIVA art. 1-A',
  tipo: 'mensual',
  dia: 17,
};
const DIOT: ReglaObligacion = {
  key: 'diot',
  nombre: 'DIOT — operaciones con terceros',
  fundamento: 'LIVA art. 32',
  tipo: 'mensual',
  dia: 17,
};
const CONTABILIDAD: ReglaObligacion = {
  key: 'contabilidad_electronica',
  nombre: 'Contabilidad electrónica (Anexo 24)',
  fundamento: 'CFF art. 28; RMF 2.8.1.6',
  tipo: 'mensual',
  dia: 3,
  // Personas morales: primeros tres días del segundo mes posterior al período.
  mesesDespues: 2,
};
const ISR_RESICO: ReglaObligacion = {
  key: 'isr_resico',
  nombre: 'ISR RESICO — pago mensual',
  fundamento: 'LISR art. 113-E',
  tipo: 'mensual',
  dia: 17,
};
const ANUAL: ReglaObligacion = {
  key: 'declaracion_anual',
  nombre: 'Declaración anual del ejercicio',
  fundamento: 'LISR art. 76 / LIVA art. 32',
  tipo: 'anual',
  dia: 31,
};

// ---------------------------------------------------------------------------
// Obligaciones de nómina (fuera del SAT). No dependen del régimen del SAT: dependen de que la
// entidad tenga trabajadores. Por eso viven en un catálogo aparte y sólo se generan con
// `incluirNomina: true`.
// ---------------------------------------------------------------------------

const IMSS: ReglaObligacion = {
  key: 'imss',
  nombre: 'IMSS — cuotas obrero-patronales',
  fundamento: 'LSS art. 287; RMF 3.5.1',
  tipo: 'mensual',
  dia: 17,
  autoridad: 'IMSS',
};
const INFONAVIT: ReglaObligacion = {
  key: 'infonavit',
  nombre: 'INFONAVIT — aportaciones bimestrales',
  fundamento: 'LINFONAVIT art. 29',
  tipo: 'mensual',
  dia: 17,
  autoridad: 'INFONAVIT',
  // Bimestral: se declara en el mes par que cierra el bimestre y vence el 17 del mes siguiente.
  mesesDelPeriodo: [2, 4, 6, 8, 10, 12],
};
const ISN: ReglaObligacion = {
  key: 'isn_estatal',
  nombre: 'ISN — impuesto estatal sobre nóminas',
  fundamento: 'Ley estatal de hacienda (varía por entidad federativa)',
  tipo: 'mensual',
  dia: 17,
  autoridad: 'ESTATAL',
  aviso:
    'La periodicidad y la fecha del ISN cambian por entidad federativa: algunas son bimestrales o trimestrales. Verificar la ley estatal aplicable.',
};

/**
 * Catálogo ISN por entidad federativa.
 *
 * Sólo Guanajuato está confirmado (tasa 3 %, vencimiento el día 22 del mes siguiente,
 * Ley de Hacienda para el Estado de Guanajuato, art. 10). Los demás estados quedan
 * estructurados con `confirmado: false` y TODO explícito: KONTIA no debe inventar
 * tasas ni fechas estatales que el contador no haya confirmado.
 */
export interface IsnEstado {
  estado: string;
  /** Tasa en decimal (0.03 = 3 %). `null` = no confirmada. */
  tasa: number | null;
  diaVencimiento: number;
  fundamento: string;
  confirmado: boolean;
  nota: string;
}

const ISN_TODO =
  'TODO: confirmar tasa, periodicidad, día de vencimiento y fundamento vigente con el contador antes de calcular este ISN.';

const ESTADOS_ISN_SIN_CONFIRMAR = [
  'Aguascalientes',
  'Baja California',
  'Baja California Sur',
  'Campeche',
  'Coahuila',
  'Colima',
  'Chiapas',
  'Chihuahua',
  'Ciudad de México',
  'Durango',
  'Guerrero',
  'Hidalgo',
  'Jalisco',
  'Estado de México',
  'Michoacán',
  'Morelos',
  'Nayarit',
  'Nuevo León',
  'Oaxaca',
  'Puebla',
  'Querétaro',
  'Quintana Roo',
  'San Luis Potosí',
  'Sinaloa',
  'Sonora',
  'Tabasco',
  'Tamaulipas',
  'Tlaxcala',
  'Veracruz',
  'Yucatán',
  'Zacatecas',
];

export const ISN_CATALOGO: IsnEstado[] = [
  {
    estado: 'Guanajuato',
    tasa: 0.03,
    diaVencimiento: 22,
    fundamento: 'Ley de Hacienda para el Estado de Guanajuato, art. 10',
    confirmado: true,
    nota: 'ISN 3 % sobre remuneraciones gravadas; vence el día 22 del mes siguiente al período.',
  },
  ...ESTADOS_ISN_SIN_CONFIRMAR.map(
    (estado): IsnEstado => ({
      estado,
      tasa: null,
      diaVencimiento: 17,
      fundamento: 'Ley estatal de hacienda (por confirmar)',
      confirmado: false,
      nota: ISN_TODO,
    })
  ),
];

const normalizarEstadoIsn = (texto: string): string =>
  texto
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const ALIAS_ESTADO_ISN: Record<string, string> = {
  gto: 'Guanajuato',
  guanajuato: 'Guanajuato',
  '11': 'Guanajuato',
  cdmx: 'Ciudad de México',
  'ciudad de mexico': 'Ciudad de México',
  'distrito federal': 'Ciudad de México',
  df: 'Ciudad de México',
  mexico: 'Estado de México',
  'estado de mexico': 'Estado de México',
  edomex: 'Estado de México',
  michoacan: 'Michoacán',
  'nuevo leon': 'Nuevo León',
  queretaro: 'Querétaro',
  'san luis potosi': 'San Luis Potosí',
  yucatan: 'Yucatán',
};

/** Ficha ISN del estado. Sin estado o desconocido: referencia genérica sin confirmar (día 17). */
export function catalogoIsn(estado?: string | null): IsnEstado {
  const crudo = String(estado ?? '').trim();
  if (!crudo) {
    return {
      estado: 'Sin estado',
      tasa: null,
      diaVencimiento: 17,
      fundamento: 'Ley estatal de hacienda (varía por entidad federativa)',
      confirmado: false,
      nota: ISN_TODO,
    };
  }
  const clave = normalizarEstadoIsn(crudo);
  const canonico = ALIAS_ESTADO_ISN[clave];
  const ficha =
    (canonico ? ISN_CATALOGO.find((e) => e.estado === canonico) : undefined) ??
    ISN_CATALOGO.find((e) => normalizarEstadoIsn(e.estado) === clave);
  if (ficha) return ficha;
  return {
    estado: crudo,
    tasa: null,
    diaVencimiento: 17,
    fundamento: 'Ley estatal de hacienda (por confirmar)',
    confirmado: false,
    nota: ISN_TODO,
  };
}

/** Día de vencimiento mensual del ISN para el estado (Guanajuato: 22; sin confirmar: 17 genérico). */
export function diaVencimientoIsn(estado?: string | null): number {
  return catalogoIsn(estado).diaVencimiento;
}

/** Regla de ISN ajustada al estado: día, fundamento y aviso salen del catálogo, no de una constante. */
export function reglaIsn(estado?: string | null): ReglaObligacion {
  const ficha = catalogoIsn(estado);
  return {
    ...ISN,
    dia: ficha.diaVencimiento,
    fundamento: ficha.fundamento,
    aviso: ficha.confirmado
      ? `${ficha.estado}: ISN ${(Number(ficha.tasa) * 100).toFixed(2)} %; vence el día ${ficha.diaVencimiento} del mes siguiente. ${ficha.nota}`
      : `${ISN.aviso} ${ficha.nota}`,
  };
}

/** Catálogo de obligaciones de nómina, independiente del régimen del SAT. */
export const NOMINA_OBLIGACIONES: ReglaObligacion[] = [IMSS, INFONAVIT, ISN];

/** Reglas de nómina que corresponden al período `mes` (1-12). El ISN se ajusta al `estado`. */
export function reglasNominaDelPeriodo(mes: number, estado?: string | null): ReglaObligacion[] {
  return NOMINA_OBLIGACIONES.filter(
    (r) => !r.mesesDelPeriodo || r.mesesDelPeriodo.includes(mes)
  ).map((r) => (r.key === 'isn_estatal' ? reglaIsn(estado) : r));
}

/** Autoridad de una obligación por su clave; útil para etiquetas de UI. */
export function autoridadDeObligacion(key: string): Autoridad {
  const regla = [
    ...Object.values(OBLIGACIONES_POR_REGIMEN).flat(),
    ...NOMINA_OBLIGACIONES,
  ].find((r) => r.key === key);
  return regla?.autoridad ?? 'SAT';
}

/**
 * Obligaciones por régimen. La diferencia NO es cosmética: RESICO no presenta DIOT ni
 * contabilidad electrónica, y su ISR mensual es propio. Si esta tabla se ignorara y se usara una
 * lista universal, el calendario cobraría obligaciones inexistentes.
 */
const OBLIGACIONES_POR_REGIMEN: Record<Regimen, ReglaObligacion[]> = {
  '601': [ISR_PROVISIONAL, IVA_MENSUAL, RETENCIONES_ISR, RETENCIONES_IVA, DIOT, CONTABILIDAD, ANUAL],
  '612': [ISR_PROVISIONAL, IVA_MENSUAL, RETENCIONES_ISR, RETENCIONES_IVA, DIOT, CONTABILIDAD, ANUAL],
  '626': [ISR_RESICO, IVA_MENSUAL, ANUAL],
};

export interface ObligacionRegla {
  key: string;
  nombre: string;
  fundamento: string;
  dia: number;
  mesesDespues: number;
  autoridad: Autoridad;
  aviso?: string;
}

/**
 * Obligaciones mensuales del régimen, con su día y desplazamiento. Es la fuente única para
 * el calendario y para generar el tablero de obligaciones: si una regla cambia, cambia en los
 * dos lugares y no queda una lista paralela desactualizada.
 */
export function obligacionesDelRegimen(regimen: Regimen): ObligacionRegla[] {
  const reglas = OBLIGACIONES_POR_REGIMEN[regimen];
  if (!reglas) throw new Error(`Régimen desconocido: ${regimen}.`);
  return reglas
    .filter((r) => r.tipo === 'mensual')
    .map((r) => ({
      key: r.key,
      nombre: r.nombre,
      fundamento: r.fundamento,
      dia: r.dia,
      mesesDespues: r.mesesDespues ?? 1,
      autoridad: r.autoridad ?? 'SAT',
      aviso: r.aviso,
    }));
}

const aFechaUtc = (iso: string): Date => new Date(`${iso}T00:00:00Z`);
const aIso = (fecha: Date): string => fecha.toISOString().slice(0, 10);

/** Festivos federales + suspensiones SAT de un año (datos, no reglas). */
export function festivosDeAnio(
  anio: number,
  festivos: DiaFestivo[] = [...FESTIVOS_FEDERALES, ...FESTIVOS_SAT]
): DiaFestivo[] {
  return festivos.filter((f) => f.fecha.startsWith(`${anio}-`));
}

/** ¿Es día inhábil? Fin de semana o festivo publicado. Devuelve motivo y fuente. */
export function esDiaInhabil(
  fecha: string,
  festivos: DiaFestivo[] = [...FESTIVOS_FEDERALES, ...FESTIVOS_SAT]
): { inhabil: boolean; motivo?: string; fuente?: string } {
  const f = aFechaUtc(fecha.slice(0, 10));
  if (Number.isNaN(f.getTime())) throw new Error(`Fecha inválida: «${fecha}».`);
  const diaSemana = f.getUTCDay();
  if (diaSemana === 0) return { inhabil: true, motivo: 'Domingo', fuente: 'CFF art. 12' };
  if (diaSemana === 6) return { inhabil: true, motivo: 'Sábado', fuente: 'CFF art. 12' };
  const festivo = festivos.find((x) => x.fecha === fecha.slice(0, 10));
  if (festivo) return { inhabil: true, motivo: festivo.motivo, fuente: festivo.fuente };
  return { inhabil: false };
}

/** Siguiente día hábil (incluye el propio día si es hábil). */
export function siguienteDiaHabil(
  fecha: string,
  festivos: DiaFestivo[] = [...FESTIVOS_FEDERALES, ...FESTIVOS_SAT]
): string {
  let actual = fecha.slice(0, 10);
  let guarda = 0;
  while (esDiaInhabil(actual, festivos).inhabil) {
    const f = aFechaUtc(actual);
    f.setUTCDate(f.getUTCDate() + 1);
    actual = aIso(f);
    if (++guarda > 60) throw new Error('No se encontró día hábil en 60 días.');
  }
  return actual;
}

/**
 * Vencimiento mensual: día `dia` del mes que resulte de avanzar `mesesDespues` meses desde el
 * período (1 = mes siguiente; 2 = segundo mes posterior), recorrido a día hábil si cae inhábil.
 */
export function fechaVencimientoMensual(entrada: {
  anio: number;
  mes: number;
  dia: number;
  mesesDespues?: number;
  festivos?: DiaFestivo[];
}): string {
  if (entrada.mes < 1 || entrada.mes > 12) throw new Error(`Mes inválido: ${entrada.mes}.`);
  const mesesDespues = entrada.mesesDespues ?? 1;
  if (!Number.isInteger(mesesDespues) || mesesDespues < 1 || mesesDespues > 12) {
    throw new Error(`Desplazamiento de meses inválido: ${mesesDespues}.`);
  }
  // `mes` es 1-based: para el mes siguiente se usa el mismo número como índice 0-based de Date.
  const base = new Date(Date.UTC(entrada.anio, entrada.mes + (mesesDespues - 1), entrada.dia));
  return siguienteDiaHabil(aIso(base), entrada.festivos);
}

/**
 * Declaración anual: personas morales (601) el 31 de marzo del año siguiente; personas físicas
 * (612 y 626 RESICO) el 30 de abril (LISR arts. 76 y 150). Se recorre a día hábil.
 */
export function fechaDeclaracionAnual(entrada: {
  anio: number;
  regimen?: Regimen;
  festivos?: DiaFestivo[];
}): string {
  const regimen = entrada.regimen ?? '601';
  const mesDia = regimen === '601' ? '03-31' : '04-30';
  return siguienteDiaHabil(`${entrada.anio + 1}-${mesDia}`, entrada.festivos);
}

function aEntrada(regla: ReglaObligacion, dueDate: string): EntradaCalendario {
  return {
    key: regla.key,
    nombre: regla.nombre,
    fundamento: regla.fundamento,
    dueDate,
    regla: regla.tipo,
    advertirVerificacion: ADVERTENCIA_VERIFICACION,
    autoridad: regla.autoridad ?? 'SAT',
    aviso: regla.aviso,
  };
}

/** Calendario mensual del régimen (cada obligación con su propia fecha). */
export function calendarioMensual(entrada: {
  anio: number;
  mes: number;
  regimen: Regimen;
  festivos?: DiaFestivo[];
  /** Agrega IMSS, INFONAVIT (bimestral) e ISN estatal. Por omisión, sólo SAT. */
  incluirNomina?: boolean;
  /** Estado del domicilio fiscal: ajusta el ISN (Guanajuato vence el día 22, no el 17). */
  estado?: string | null;
}): EntradaCalendario[] {
  const reglas = OBLIGACIONES_POR_REGIMEN[entrada.regimen];
  if (!reglas) throw new Error(`Régimen desconocido: ${entrada.regimen}.`);
  const delRegimen = reglas.filter((r) => r.tipo === 'mensual');
  const deNomina = entrada.incluirNomina ? reglasNominaDelPeriodo(entrada.mes, entrada.estado) : [];
  return [...delRegimen, ...deNomina].map((r) =>
    aEntrada(
      r,
      fechaVencimientoMensual({
        anio: entrada.anio,
        mes: entrada.mes,
        dia: r.dia,
        mesesDespues: r.mesesDespues ?? 1,
        festivos: entrada.festivos,
      })
    )
  );
}

/** Calendario anual: 12 meses + declaración anual. */
export function calendarioAnual(entrada: {
  anio: number;
  regimen: Regimen;
  festivos?: DiaFestivo[];
  incluirNomina?: boolean;
  estado?: string | null;
}): { meses: Array<{ mes: number; entradas: EntradaCalendario[] }>; anual: EntradaCalendario } {
  const reglas = OBLIGACIONES_POR_REGIMEN[entrada.regimen];
  if (!reglas) throw new Error(`Régimen desconocido: ${entrada.regimen}.`);
  const meses = Array.from({ length: 12 }, (_, i) => ({
    mes: i + 1,
    entradas: calendarioMensual({
      anio: entrada.anio,
      mes: i + 1,
      regimen: entrada.regimen,
      festivos: entrada.festivos,
      incluirNomina: entrada.incluirNomina,
      estado: entrada.estado,
    }),
  }));
  const reglaAnual = reglas.find((r) => r.tipo === 'anual') ?? ANUAL;
  return {
    meses,
    anual: aEntrada(
      reglaAnual,
      fechaDeclaracionAnual({
        anio: entrada.anio,
        regimen: entrada.regimen,
        festivos: entrada.festivos,
      })
    ),
  };
}

/** Razón social de la dependencia entre obligaciones (candado 5). */
export const DEPENDENCIAS: Record<string, { requiere: string[]; descripcion: string }> = {
  diot: {
    requiere: ['retenciones_isr', 'retenciones_iva'],
    descripcion: 'DIOT requiere que las retenciones del período estén presentadas.',
  },
  contabilidad_electronica: {
    requiere: ['cierre_contable'],
    descripcion: 'Contabilidad electrónica requiere que el cierre contable del período esté completo.',
  },
  declaracion_anual: {
    requiere: ['doce_meses_cerrados'],
    descripcion: 'La declaración anual requiere que los 12 meses del ejercicio estén cerrados.',
  },
};

/**
 * Bloqueos de una obligación según el estado de las demás. Devuelve mensajes legibles
 * (vacío = sin bloqueos).
 */
export function evaluarDependencias(entrada: {
  key: string;
  /** Estado por key de obligación (pendiente/calculada/revisada/presentada/pagada/no_aplica). */
  estados: Record<string, string | undefined>;
  cierreContableCompleto?: boolean;
  mesesCerrados?: number;
}): string[] {
  const bloqueos: string[] = [];
  if (entrada.key === 'diot') {
    const faltan = DEPENDENCIAS.diot.requiere.filter(
      (k) => !['presentada', 'pagada', 'no_aplica'].includes(String(entrada.estados[k] ?? 'pendiente'))
    );
    if (faltan.length > 0) {
      bloqueos.push(`DIOT pendiente — requiere retenciones presentadas (falta: ${faltan.join(', ')}).`);
    }
  }
  if (entrada.key === 'contabilidad_electronica' && !entrada.cierreContableCompleto) {
    bloqueos.push('Contabilidad electrónica pendiente — requiere cierre contable completo.');
  }
  if (entrada.key === 'declaracion_anual' && (entrada.mesesCerrados ?? 0) < 12) {
    bloqueos.push(
      `Declaración anual pendiente — faltan ${12 - (entrada.mesesCerrados ?? 0)} mes(es) por cerrar.`
    );
  }
  return bloqueos;
}

/** Recordatorios en UI: vencidas o próximas (≤ `diasAviso`) entre las obligaciones abiertas. */
export function recordatoriosDeCalendario(entrada: {
  hoy: string;
  entradas: Array<{ key: string; nombre: string; dueDate: string; estado?: string }>;
  diasAviso?: number;
}): Array<{ key: string; nombre: string; dueDate: string; dias: number; tipo: 'vencida' | 'proxima' }> {
  const aviso = entrada.diasAviso ?? 5;
  const hoyMs = aFechaUtc(entrada.hoy).getTime();
  const resultado: Array<{ key: string; nombre: string; dueDate: string; dias: number; tipo: 'vencida' | 'proxima' }> = [];
  for (const e of entrada.entradas) {
    if (['presentada', 'pagada', 'no_aplica'].includes(String(e.estado ?? 'pendiente'))) continue;
    const dias = Math.round((aFechaUtc(e.dueDate).getTime() - hoyMs) / 86_400_000);
    if (dias < 0) {
      resultado.push({ key: e.key, nombre: e.nombre, dueDate: e.dueDate, dias, tipo: 'vencida' });
    } else if (dias <= aviso) {
      resultado.push({ key: e.key, nombre: e.nombre, dueDate: e.dueDate, dias, tipo: 'proxima' });
    }
  }
  return resultado.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}
