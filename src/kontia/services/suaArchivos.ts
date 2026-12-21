// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — SUA/IDSE fase 1: archivos de importación SUA 3.7.1
 * ---------------------------------------------------------------------------
 * REGLA DE ESTE MÓDULO: ningún archivo SUA se genera con posiciones
 * inventadas. Lo que está verificado contra el Manual oficial del SUA
 * (v3.5.6/v3.7.1) se codifica; lo demás queda como BETA con mapeo confirmable
 * por el usuario (patrón del parser EMA/EBA: el despacho confirma las
 * posiciones contra el SUA 3.7.1 instalado — Utilerías → Exportar Datos a
 * TXT genera los 5 archivos de referencia — y KONTIA sólo aplica ese mapeo).
 *
 * VERIFICADO contra el manual oficial:
 *  - Orden de importación: primero Aseg, luego Afil, Movt, Cred, Incap.
 *  - Formato: sólo mayúsculas, Ñ → /, numéricos con ceros a la izquierda,
 *    nombre con $ como separador, SBC en 7 posiciones sin punto decimal,
 *    fecha de inicio de descuento anterior al 01/07/1997 → 30061997.
 *  - Movt.txt: longitud 49; tipos 02 Baja, 07 Modificación, 08 Reingreso,
 *    11 Ausentismo, 12 Incapacidad. (El 09 aportación voluntaria NO está
 *    verificado oficialmente: no se asume.)
 *  - Cred.txt: códigos 15 ICV, 16 FSD, 17 RD, 18 MTD, 19 MVD, 20 MNC;
 *    validaciones: crédito de 10 dígitos > 0, fecha DDMMAAAA con año > 1972,
 *    tipo de descuento 1–3, valor en 8 posiciones.
 *  - Tipos de descuento: 1 Porcentaje (00EEDD00), 2 Cuota fija monetaria
 *    (EEEEEDD0), 3 Cuota fija VSM (0EEEDDDD).
 *
 * NO VERIFICADO (posiciones campo por campo en imágenes del PDF o sólo en
 * fuentes secundarias): Aseg.txt (longitud en conflicto: 164 según el manual
 * oficial v3.5.6 vs 168 según fuente secundaria), Afil.txt (80), Incap.txt
 * (57), Movt.txt (posiciones), Cred.txt (longitud 52 y posiciones).
 *
 * Consecuencia: cada archivo SUA exige un mapeo confirmado por el usuario
 * (fuente → inicio + longitud) antes de generarse. Sin mapeo confirmado no
 * hay archivo: la pantalla lo marca BETA y explica el motivo.
 *
 * KONTIA no presenta nada al IMSS ni a ninguna autoridad (ADR-001): esto
 * sólo genera archivos para cargarlos a mano en el SUA. Los archivos usan
 * CRLF y contenido ASCII.
 */

export type ArchivoSua = 'aseg' | 'afil' | 'movt' | 'cred' | 'incap';

export interface InfoArchivoSua {
  archivo: ArchivoSua;
  nombre: string;
  /** Orden de importación en el SUA (primero Aseg, luego Afil, Movt, Cred, Incap). */
  orden: number;
  /** Longitud de línea declarada (sin verificar, salvo Movt). */
  longitudDeclarada: number;
  /** ¿La longitud está verificada contra el manual oficial? */
  longitudVerificada: boolean;
  estado: 'verificada' | 'en_conflicto' | 'no_verificada';
  nota: string;
}

export const ARCHIVOS_SUA: InfoArchivoSua[] = [
  {
    archivo: 'aseg',
    nombre: 'Aseg.txt — Asegurados',
    orden: 1,
    longitudDeclarada: 164,
    longitudVerificada: false,
    estado: 'en_conflicto',
    nota:
      'Longitud en conflicto: 164 caracteres según el Manual rápido oficial v3.5.6 vs 168 según fuente ' +
      'secundaria. Posiciones campo por campo no verificadas (están en imágenes del PDF). Se genera sólo ' +
      'con mapeo confirmado y se marca BETA.',
  },
  {
    archivo: 'afil',
    nombre: 'Afil.txt — Afiliación',
    orden: 2,
    longitudDeclarada: 80,
    longitudVerificada: false,
    estado: 'no_verificada',
    nota:
      'Longitud 80 y posiciones sólo en fuentes secundarias. Se genera sólo con mapeo confirmado y se marca BETA.',
  },
  {
    archivo: 'movt',
    nombre: 'Movt.txt — Movimientos',
    orden: 3,
    longitudDeclarada: 49,
    longitudVerificada: true,
    estado: 'verificada',
    nota:
      'Longitud 49 verificada en el manual oficial; tipos 02, 07, 08, 11 y 12 verificados. Las posiciones ' +
      'campo por campo NO están verificadas: se genera sólo con mapeo confirmado y se marca BETA.',
  },
  {
    archivo: 'cred',
    nombre: 'Cred.txt — Créditos INFONAVIT',
    orden: 4,
    longitudDeclarada: 52,
    longitudVerificada: false,
    estado: 'no_verificada',
    nota:
      'Códigos 15–20 y validaciones (crédito 10 dígitos > 0, año > 1972, descuento 1–3, valor 8 posiciones) ' +
      'verificados en el manual oficial. Longitud 52 y posiciones NO verificadas: se genera sólo con mapeo ' +
      'confirmado y se marca BETA.',
  },
  {
    archivo: 'incap',
    nombre: 'Incap.txt — Incapacidades',
    orden: 5,
    longitudDeclarada: 57,
    longitudVerificada: false,
    estado: 'no_verificada',
    nota:
      'Longitud 57 y posiciones sólo en fuentes secundarias. Se genera sólo con mapeo confirmado y se marca BETA.',
  },
];

export function infoArchivoSua(archivo: ArchivoSua): InfoArchivoSua {
  const info = ARCHIVOS_SUA.find((a) => a.archivo === archivo);
  if (!info) throw new Error(`Archivo SUA desconocido: «${archivo}».`);
  return info;
}

/** Nombre de archivo SUA (el SUA los reconoce por nombre fijo). */
export function nombreArchivoSua(archivo: ArchivoSua): string {
  return `${archivo.toUpperCase()}.txt`;
}

// ---------------------------------------------------------------------------
// Catálogos verificados
// ---------------------------------------------------------------------------

export interface CatalogoSua {
  codigo: string;
  descripcion: string;
}

/** Tipos de movimiento SUA (Movt.txt) verificados en el manual oficial. */
export const TIPOS_MOVIMIENTO_SUA: CatalogoSua[] = [
  { codigo: '02', descripcion: 'Baja' },
  { codigo: '07', descripcion: 'Modificación de salario' },
  { codigo: '08', descripcion: 'Reingreso' },
  { codigo: '11', descripcion: 'Ausentismo' },
  { codigo: '12', descripcion: 'Incapacidad' },
];

export const NOTA_TIPO_09_SUA =
  'El tipo 09 (aportación voluntaria) NO está verificado oficialmente y no se genera: ' +
  'no se asume ningún código de movimiento fuera de los verificados.';

/** Códigos de crédito SUA (Cred.txt) verificados en el manual oficial. */
export const CODIGOS_CREDITO_SUA: CatalogoSua[] = [
  { codigo: '15', descripcion: 'ICV' },
  { codigo: '16', descripcion: 'FSD' },
  { codigo: '17', descripcion: 'RD' },
  { codigo: '18', descripcion: 'MTD' },
  { codigo: '19', descripcion: 'MVD' },
  { codigo: '20', descripcion: 'MNC' },
];

export const TIPOS_DESCUENTO_SUA: CatalogoSua[] = [
  { codigo: '1', descripcion: 'Porcentaje' },
  { codigo: '2', descripcion: 'Cuota fija monetaria' },
  { codigo: '3', descripcion: 'Cuota fija VSM' },
];

// ---------------------------------------------------------------------------
// Formato SUA (reglas verificadas)
// ---------------------------------------------------------------------------

/** Sólo mayúsculas, Ñ → /, sin acentos. Todo ASCII. */
export function normalizarTextoSua(texto: string): string {
  return texto
    // La Ñ se reemplaza ANTES de NFD: NFD la descompone en N + tilde y ya
    // no quedaría nada que reemplazar.
    .replace(/[Ññ]/g, '/')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Numérico con ceros a la izquierda. Lanza si no cabe en la longitud. */
export function formatearNumericoSua(valor: string | number, longitud: number): string {
  const digitos = String(valor).replace(/\D/g, '');
  if (digitos.length === 0) throw new Error(`Valor numérico vacío para ${longitud} posiciones.`);
  if (digitos.length > longitud) {
    throw new Error(`Valor «${valor}» no cabe en ${longitud} posiciones.`);
  }
  return digitos.padStart(longitud, '0');
}

/** Fecha YYYY-MM-DD → DDMMAAAA. Lanza si no es una fecha de calendario válida. */
export function formatearFechaSua(fecha: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha.trim());
  if (!m) throw new Error(`Fecha inválida (se esperaba AAAA-MM-DD): «${fecha}».`);
  const [, anio, mes, dia] = m;
  const d = new Date(Number(anio), Number(mes) - 1, Number(dia));
  if (d.getFullYear() !== Number(anio) || d.getMonth() !== Number(mes) - 1 || d.getDate() !== Number(dia)) {
    throw new Error(`Fecha inexistente: «${fecha}».`);
  }
  return `${dia}${mes}${anio}`;
}

/**
 * SBC en 7 posiciones sin punto decimal (524.65 → «0052465»).
 * Regla verificada del manual SUA.
 */
export function formatearSbcSua(sbc: number): string {
  if (!Number.isFinite(sbc) || sbc <= 0 || sbc > 99999.99) {
    throw new Error(`SBC fuera de rango para SUA (0 < SBC ≤ 99,999.99): «${sbc}».`);
  }
  return String(Math.round(sbc * 100)).padStart(7, '0');
}

/**
 * Fecha de inicio de descuento: si es anterior al 01/07/1997 se reporta
 * 30061997 (regla verificada del manual SUA). Devuelve DDMMAAAA.
 */
export function ajustarFechaDescuentoSua(fecha: string): string {
  if (fecha < '1997-07-01') return '30061997';
  return formatearFechaSua(fecha);
}

/**
 * Valor del descuento INFONAVIT en 8 posiciones (reglas verificadas):
 *  tipo 1 Porcentaje:          00EEDD00 (entero 0–99, decimales 0–99)
 *  tipo 2 Cuota fija ($):      EEEEEDD0 (entero 0–99999, decimales 0–99)
 *  tipo 3 Cuota fija (VSM):    0EEEDDDD (entero 0–999, decimales 0–9999)
 */
export function formatearValorDescuentoSua(
  tipo: string,
  entero: number,
  decimales: number,
): string {
  if (!Number.isInteger(entero) || entero < 0 || !Number.isInteger(decimales) || decimales < 0) {
    throw new Error('El valor del descuento debe llevar entero y decimales no negativos.');
  }
  if (tipo === '1') {
    if (entero > 99 || decimales > 99) throw new Error('Porcentaje fuera de rango (entero y decimales 0–99).');
    return `00${String(entero).padStart(2, '0')}${String(decimales).padStart(2, '0')}00`;
  }
  if (tipo === '2') {
    if (entero > 99999 || decimales > 99) {
      throw new Error('Cuota fija monetaria fuera de rango (entero 0–99999, decimales 0–99).');
    }
    return `${String(entero).padStart(5, '0')}${String(decimales).padStart(2, '0')}0`;
  }
  if (tipo === '3') {
    if (entero > 999 || decimales > 9999) {
      throw new Error('Cuota fija VSM fuera de rango (entero 0–999, decimales 0–9999).');
    }
    return `0${String(entero).padStart(3, '0')}${String(decimales).padStart(4, '0')}`;
  }
  throw new Error(`Tipo de descuento desconocido: «${tipo}» (válidos: 1, 2, 3).`);
}

export interface DatosCreditoSua {
  numeroCredito: string;
  codigoCredito: string;
  fechaInicio: string;
  tipoDescuento: string;
  valorDescuento8: string;
}

/**
 * Validaciones de Cred.txt verificadas en el manual oficial: crédito de 10
 * dígitos mayor que 0, fecha DDMMAAAA con año mayor que 1972, tipo de
 * descuento 1–3 y valor en 8 posiciones. El código de crédito debe ser
 * 15–20.
 */
export function validarCreditoSua(d: DatosCreditoSua): string[] {
  const errores: string[] = [];
  const numero = (d.numeroCredito ?? '').replace(/\D/g, '');
  if (!/^[0-9]{10}$/.test(numero)) errores.push('El número de crédito debe tener 10 dígitos.');
  else if (Number(numero) <= 0) errores.push('El número de crédito debe ser mayor que 0.');
  if (!CODIGOS_CREDITO_SUA.some((c) => c.codigo === d.codigoCredito)) {
    errores.push(`Código de crédito desconocido: «${d.codigoCredito}» (válidos: 15–20).`);
  }
  try {
    const f = formatearFechaSua(d.fechaInicio);
    if (Number(f.slice(4, 8)) <= 1972) errores.push('El año de la fecha de inicio debe ser mayor que 1972.');
  } catch (e) {
    errores.push((e as Error).message);
  }
  if (!['1', '2', '3'].includes(d.tipoDescuento)) {
    errores.push(`Tipo de descuento desconocido: «${d.tipoDescuento}» (válidos: 1, 2, 3).`);
  }
  if (!/^[0-9]{8}$/.test(d.valorDescuento8 ?? '')) {
    errores.push('El valor del descuento debe tener 8 posiciones numéricas (ver formatearValorDescuentoSua).');
  }
  return errores;
}

// ---------------------------------------------------------------------------
// Mapeo confirmable (patrón parser EMA/EBA)
// ---------------------------------------------------------------------------

export type TipoCampoSua = 'texto' | 'numerico' | 'fecha' | 'sbc';

/** Fuentes de datos conocidas para componer una línea SUA. */
export interface FuenteSua {
  fuente: string;
  etiqueta: string;
  tipo: TipoCampoSua;
}

export const FUENTES_SUA: FuenteSua[] = [
  { fuente: 'nss', etiqueta: 'NSS (11 dígitos)', tipo: 'numerico' },
  { fuente: 'rfc', etiqueta: 'RFC', tipo: 'texto' },
  { fuente: 'curp', etiqueta: 'CURP', tipo: 'texto' },
  { fuente: 'apellido_paterno', etiqueta: 'Apellido paterno', tipo: 'texto' },
  { fuente: 'apellido_materno', etiqueta: 'Apellido materno', tipo: 'texto' },
  { fuente: 'nombres', etiqueta: 'Nombre(s)', tipo: 'texto' },
  { fuente: 'nombre_sua', etiqueta: 'Nombre con $ como separador', tipo: 'texto' },
  { fuente: 'sbc', etiqueta: 'SBC (7 posiciones, sin punto)', tipo: 'sbc' },
  { fuente: 'tipo_movimiento', etiqueta: 'Tipo de movimiento (02/07/08/11/12)', tipo: 'numerico' },
  { fuente: 'fecha_movimiento', etiqueta: 'Fecha del movimiento (DDMMAAAA)', tipo: 'fecha' },
  { fuente: 'fecha_fin', etiqueta: 'Fecha fin (ausentismo/incapacidad)', tipo: 'fecha' },
  { fuente: 'dias', etiqueta: 'Días (ausentismo/incapacidad)', tipo: 'numerico' },
  { fuente: 'numero_credito', etiqueta: 'Número de crédito (10 dígitos)', tipo: 'numerico' },
  { fuente: 'codigo_credito', etiqueta: 'Código de crédito (15–20)', tipo: 'numerico' },
  { fuente: 'tipo_descuento', etiqueta: 'Tipo de descuento (1–3)', tipo: 'numerico' },
  { fuente: 'valor_descuento', etiqueta: 'Valor del descuento (8 posiciones)', tipo: 'numerico' },
  { fuente: 'fecha_inicio_descuento', etiqueta: 'Fecha de inicio del descuento', tipo: 'fecha' },
  { fuente: 'folio_incapacidad', etiqueta: 'Folio de incapacidad', tipo: 'texto' },
  { fuente: 'clave_trabajador', etiqueta: 'Clave del trabajador', tipo: 'texto' },
  { fuente: 'fijo', etiqueta: 'Valor fijo (lo escribe el despacho)', tipo: 'texto' },
  { fuente: 'vacio', etiqueta: 'Blancos', tipo: 'texto' },
];

/** Fuentes obligatorias por archivo (sin ellas el mapeo no se puede guardar). */
export const CAMPOS_REQUERIDOS_SUA: Record<ArchivoSua, string[]> = {
  aseg: ['nss'],
  afil: ['nss'],
  movt: ['tipo_movimiento', 'nss', 'fecha_movimiento'],
  cred: ['numero_credito', 'tipo_descuento', 'valor_descuento', 'fecha_inicio_descuento'],
  incap: ['nss', 'fecha_movimiento'],
};

export interface CampoMapeoSua {
  /** Clave de FUENTES_SUA ('fijo' exige valorFijo; 'vacio' deja blancos). */
  fuente: string;
  /** Posición inicial, 1-based. */
  inicio: number;
  longitud: number;
  valorFijo?: string;
}

export type FilaSua = Record<string, string | number | null | undefined>;

export function validarMapeoSua(
  archivo: ArchivoSua,
  campos: CampoMapeoSua[],
): { errores: string[]; advertencias: string[] } {
  const errores: string[] = [];
  const advertencias: string[] = [];
  const info = infoArchivoSua(archivo);
  if (campos.length === 0) {
    errores.push('El mapeo está vacío: agrega al menos los campos obligatorios del archivo.');
    return { errores, advertencias };
  }
  const fuentesConocidas = new Set(FUENTES_SUA.map((f) => f.fuente));
  const vistos = new Set<string>();
  for (const c of campos) {
    if (!fuentesConocidas.has(c.fuente)) errores.push(`Fuente desconocida: «${c.fuente}».`);
    if (vistos.has(c.fuente) && c.fuente !== 'fijo' && c.fuente !== 'vacio') {
      errores.push(`La fuente «${c.fuente}» está repetida en el mapeo.`);
    }
    vistos.add(c.fuente);
    if (!Number.isInteger(c.inicio) || c.inicio < 1) {
      errores.push(`La posición inicial de «${c.fuente}» debe ser un entero ≥ 1.`);
    }
    if (!Number.isInteger(c.longitud) || c.longitud < 1) {
      errores.push(`La longitud de «${c.fuente}» debe ser un entero ≥ 1.`);
    }
    if (c.fuente === 'fijo' && !(c.valorFijo ?? '').trim()) {
      errores.push('El campo de valor fijo necesita un valor.');
    }
  }
  for (const req of CAMPOS_REQUERIDOS_SUA[archivo]) {
    if (!campos.some((c) => c.fuente === req)) {
      errores.push(`Falta el campo obligatorio «${req}» en el mapeo de ${info.nombre}.`);
    }
  }
  const ordenados = [...campos]
    .filter((c) => Number.isInteger(c.inicio) && Number.isInteger(c.longitud))
    .sort((a, b) => a.inicio - b.inicio);
  let finAnterior = 0;
  for (const c of ordenados) {
    if (c.inicio <= finAnterior) {
      errores.push(`El campo «${c.fuente}» (inicio ${c.inicio}) se solapa con el campo anterior (termina en ${finAnterior}).`);
    }
    if (c.inicio > finAnterior + 1) {
      advertencias.push(
        `Hay un hueco entre la posición ${finAnterior + 1} y la ${c.inicio - 1}: se rellena con blancos.`,
      );
    }
    finAnterior = Math.max(finAnterior, c.inicio + c.longitud - 1);
  }
  if (finAnterior !== info.longitudDeclarada) {
    const mensaje =
      `El mapeo cubre hasta la posición ${finAnterior} y la longitud declarada de ${info.nombre} ` +
      `es ${info.longitudDeclarada}.`;
    if (info.longitudVerificada) errores.push(mensaje + ' (longitud verificada en el manual oficial).');
    else advertencias.push(mensaje + ' (longitud NO verificada: contrástala con el SUA 3.7.1 del despacho).');
  }
  if (info.estado !== 'verificada') {
    advertencias.push(
      `${info.nombre}: longitud declarada NO verificada — contrástala con el SUA 3.7.1 del despacho.`,
    );
  }
  // En fase 1 ningún layout posicional SUA está verificado contra una fuente
  // oficial: el mapeo siempre es «confirmado contra el SUA del despacho».
  advertencias.push(
    `${info.nombre}: layout BETA — las posiciones se confirmaron contra el SUA del despacho, no contra ` +
      'un layout oficial público. La verificación definitiva es cargar el archivo en el SUA y revisar que lo acepte.',
  );
  return { errores, advertencias };
}

function formatearCampoSua(campo: CampoMapeoSua, fila: FilaSua): string {
  const { fuente, longitud } = campo;
  if (fuente === 'vacio') return ' '.repeat(longitud);
  if (fuente === 'fijo') {
    return (normalizarTextoSua(campo.valorFijo ?? '') + ' '.repeat(longitud)).slice(0, longitud);
  }
  const def = FUENTES_SUA.find((f) => f.fuente === fuente);
  const valor = fila[fuente];
  if (valor === null || valor === undefined || String(valor).trim() === '') {
    return ' '.repeat(longitud);
  }
  switch (def?.tipo ?? 'texto') {
    case 'numerico':
      return formatearNumericoSua(valor, longitud);
    case 'fecha':
      return formatearFechaSua(String(valor));
    case 'sbc':
      return formatearSbcSua(Number(valor));
    default: {
      const texto = fuente === 'nombre_sua' ? String(valor).toUpperCase() : normalizarTextoSua(String(valor));
      return (texto + ' '.repeat(longitud)).slice(0, longitud);
    }
  }
}

/**
 * Construye una línea SUA a partir del mapeo confirmado por el usuario.
 * Lanza si un campo no cabe o si la fila trae un dato inválido. Los huecos
 * del mapeo quedan en blanco; la longitud total es la mayor posición cubierta
 * por el mapeo (validarMapeoSua exige que coincida con la declarada).
 */
export function construirLineaSua(campos: CampoMapeoSua[], fila: FilaSua): string {
  if (campos.length === 0) throw new Error('El mapeo está vacío: confirma las posiciones antes de generar el archivo.');
  const ordenados = [...campos].sort((a, b) => a.inicio - b.inicio);
  const fin = Math.max(...ordenados.map((c) => c.inicio + c.longitud - 1));
  const chars = new Array<string>(fin).fill(' ');
  for (const campo of ordenados) {
    const texto = formatearCampoSua(campo, fila);
    if (texto.length !== campo.longitud) {
      throw new Error(`El campo «${campo.fuente}» quedó en ${texto.length} posiciones (se esperaban ${campo.longitud}).`);
    }
    for (let i = 0; i < campo.longitud; i++) chars[campo.inicio - 1 + i] = texto[i];
  }
  const linea = chars.join('');
  if (!/^[\x20-\x7E]*$/.test(linea)) {
    throw new Error('La línea contiene caracteres fuera del rango ASCII imprimible.');
  }
  return linea;
}

/** Genera el contenido completo de un archivo SUA (CRLF + CRLF final). */
export function generarContenidoSua(campos: CampoMapeoSua[], filas: FilaSua[]): string {
  if (filas.length === 0) throw new Error('No hay filas para generar el archivo SUA.');
  return filas.map((f) => construirLineaSua(campos, f)).join('\r\n') + '\r\n';
}

/**
 * Compone el nombre con $ como separador, regla verificada del SUA
 * (apellido paterno $ apellido materno $ nombre(s)).
 */
export function nombreConSeparadorSua(
  apellidoPaterno: string,
  apellidoMaterno: string | null | undefined,
  nombres: string,
): string {
  return [apellidoPaterno, apellidoMaterno ?? '', nombres]
    .map((p) => normalizarTextoSua(p))
    .join('$');
}
