/**
 * KONTIA — SUA/IDSE fase 1: generador DISPMAG (IDSE, movimientos afiliatorios)
 * ---------------------------------------------------------------------------
 * Genera los registros de detalle del archivo DISPMAG para cargar a mano en
 * IDSE (Guía oficial IMSS «Guía para la integración de movimientos
 * afiliatorios»: registros de 168 posiciones, terminador 9).
 *
 * Tipos verificados contra esa guía:
 *   08 Alta / Reingreso · 02 Baja · 07 Modificación de salario.
 * Los movimientos 54/55 son sólo para plataformas digitales: NO se generan.
 *
 * La LÍNEA SUMARIA existe pero su formato posicional NO se pudo verificar en
 * ninguna fuente (la guía oficial no la menciona): NO se inventa. El archivo
 * que genera KONTIA trae sólo los registros de detalle verificados y la
 * pantalla advierte que el despacho debe validar/completar la sumaria con un
 * archivo real aceptado por IDSE.
 *
 * Catálogos (tipo de trabajador, tipo de salario, jornada, causa de baja):
 * SÓLO fuentes secundarias coincidentes, no oficiales. Se implementan como
 * valores configurables/confirmables por el usuario y la pantalla advierte
 * que deben validarse contra un DISPMAG real aceptado.
 *
 * Formato: todo el contenido generado es ASCII (la Ñ se escribe N y los
 * acentos se eliminan) para que la posición de cada carácter sea también su
 * posición en bytes. Las líneas se unen con CRLF, como los archivos SUA.
 *
 * KONTIA no presenta nada al IMSS ni a ninguna autoridad (ADR-001): esto
 * sólo genera el archivo para cargarlo a mano en IDSE. Desde el 14/10/2026
 * la e.firma del SAT es el único certificado válido para movimientos en IDSE
 * (NPIE y certificado IMSS derogados); esta fase no autentica nada.
 */

export type TipoMovimientoDispmag = '08' | '02' | '07';

export const ETIQUETA_TIPO_DISPMAG: Record<TipoMovimientoDispmag, string> = {
  '08': 'Alta / Reingreso',
  '02': 'Baja',
  '07': 'Modificación de salario',
};

/** Nombre de archivo (convención KONTIA; IDSE valida el contenido). */
export function nombreArchivoDispmag(
  tipo: TipoMovimientoDispmag,
  registroPatronal: string,
  fecha: Date | string,
): string {
  const f = fecha instanceof Date ? fecha : new Date(`${fecha}T00:00:00`);
  const aaaammdd = `${f.getFullYear()}${String(f.getMonth() + 1).padStart(2, '0')}${String(
    f.getDate(),
  ).padStart(2, '0')}`;
  const rp = registroPatronal.replace(/[^A-Za-z0-9]/g, '').toUpperCase() || 'RP';
  return `DISPMAG_${tipo}_${rp}_${aaaammdd}.txt`;
}

export interface CatalogoDispmag {
  codigo: string;
  descripcion: string;
}

/**
 * Catálogos DISPMAG. FUENTE SECUNDARIA (no oficial): valores coincidentes en
 * varias fuentes secundarias; el despacho debe validarlos contra un DISPMAG
 * real aceptado por IDSE antes de endurecerlos.
 */
export const TIPOS_TRABAJADOR: CatalogoDispmag[] = [
  { codigo: '1', descripcion: 'Permanente' },
  { codigo: '2', descripcion: 'Eventual ciudad' },
  { codigo: '3', descripcion: 'Eventual construcción' },
  { codigo: '4', descripcion: 'Eventual campo' },
];
export const TIPOS_SALARIO: CatalogoDispmag[] = [
  { codigo: '0', descripcion: 'Fijo' },
  { codigo: '1', descripcion: 'Variable' },
  { codigo: '2', descripcion: 'Mixto' },
];
export const TIPOS_JORNADA: CatalogoDispmag[] = [
  { codigo: '0', descripcion: 'Normal' },
  { codigo: '1', descripcion: '1 día' },
  { codigo: '2', descripcion: '2 días' },
  { codigo: '3', descripcion: '3 días' },
  { codigo: '4', descripcion: '4 días' },
  { codigo: '5', descripcion: '5 días' },
  { codigo: '6', descripcion: 'Reducida' },
];
export const CAUSAS_BAJA: CatalogoDispmag[] = [
  { codigo: '1', descripcion: 'Término de contrato' },
  { codigo: '2', descripcion: 'Separación voluntaria' },
  { codigo: '3', descripcion: 'Abandono de empleo' },
  { codigo: '4', descripcion: 'Defunción' },
  { codigo: '5', descripcion: 'Clausura' },
  { codigo: '6', descripcion: 'Otras' },
  { codigo: '7', descripcion: 'Ausentismo' },
  { codigo: '8', descripcion: 'Rescisión de contrato' },
  { codigo: '9', descripcion: 'Jubilación' },
  { codigo: 'A', descripcion: 'Pensión' },
];

export const ADVERTENCIA_CATALOGOS_DISPMAG =
  'Los catálogos de tipo de trabajador, tipo de salario, jornada y causa de baja vienen de fuentes ' +
  'secundarias coincidentes, no de una fuente oficial: valídalos contra un DISPMAG real aceptado por IDSE.';

export const ADVERTENCIA_SUMARIA_DISPMAG =
  'Este archivo trae sólo los registros de detalle (168 posiciones). La línea sumaria NO se genera: ' +
  'su formato posicional no se pudo verificar en ninguna fuente y no se inventa. El despacho debe ' +
  'validarla/completarla con un archivo real aceptado por IDSE antes de cargar el archivo.';

export type ModalidadDispmag = 'general' | 'plataformas';

export interface DatosTrabajadorDispmag {
  registroPatronal: string;
  nss: string;
  apellidoPaterno: string;
  apellidoMaterno?: string | null;
  nombres: string;
  curp: string;
  /** SBC en pesos (2 decimales). Obligatorio en 08 y 07; no se usa en 02. */
  sbc?: number | null;
  /** '1'–'4'. Por omisión '1' (Permanente). Sólo en 08. */
  tipoTrabajador?: string | null;
  /** '0'–'2'. Por omisión '0' (Fijo). En 08 y 07. */
  tipoSalario?: string | null;
  /** '0'–'6'. Por omisión '0' (Normal). En 08 y 07. */
  jornada?: string | null;
  /** Fecha del movimiento, YYYY-MM-DD. */
  fecha: string;
  /** Unidad de Medicina Familiar, 3 dígitos (posiciones 127–129 en 08). */
  umf?: string | null;
  /** Clave del trabajador, hasta 10 caracteres (posiciones 139–148). */
  claveTrabajador?: string | null;
  /** Causa de baja '1'–'9' o 'A'. Sólo en 02. */
  causaBaja?: string | null;
  /** Guía de 5 posiciones asignada por la subdelegación (134–138). */
  guia?: string | null;
  /** General (régimen obligatorio) o plataformas digitales. */
  modalidad?: ModalidadDispmag;
}

const LONGITUD_REGISTRO = 168;

/** Mayúsculas, sin acentos, Ñ → N, sólo A-Z 0-9 y espacio. Todo ASCII. */
export function normalizarTextoDispmag(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[Ññ]/g, 'N')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function campoTexto(valor: string, longitud: number): string {
  const limpio = normalizarTextoDispmag(valor);
  return (limpio + ' '.repeat(longitud)).slice(0, longitud);
}

function campoBlancos(longitud: number): string {
  return ' '.repeat(longitud);
}

function campoNumerico(valor: string, longitud: number): string {
  const digitos = valor.replace(/\D/g, '');
  return digitos.padStart(longitud, '0').slice(-longitud);
}

/** Fecha YYYY-MM-DD → DDMMAAAA. Lanza si no es una fecha de calendario válida. */
export function fechaDispmag(fecha: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha.trim());
  if (!m) throw new Error(`Fecha inválida (se esperaba AAAA-MM-DD): «${fecha}».`);
  const [, anio, mes, dia] = m;
  const d = new Date(Number(anio), Number(mes) - 1, Number(dia));
  if (
    d.getFullYear() !== Number(anio) ||
    d.getMonth() !== Number(mes) - 1 ||
    d.getDate() !== Number(dia)
  ) {
    throw new Error(`Fecha inexistente: «${fecha}».`);
  }
  return `${dia}${mes}${anio}`;
}

/** SBC en pesos → 6 dígitos con 2 decimales implícitos (524.65 → «052465»). */
export function sbcDispmag(sbc: number): string {
  if (!Number.isFinite(sbc) || sbc <= 0 || sbc > 9999.99) {
    throw new Error(`SBC fuera de rango para DISPMAG (0 < SBC ≤ 9,999.99): «${sbc}».`);
  }
  const centavos = Math.round(sbc * 100);
  return String(centavos).padStart(6, '0');
}

function enCatalogo(valor: string | null | undefined, catalogo: CatalogoDispmag[]): boolean {
  return valor !== null && valor !== undefined && catalogo.some((c) => c.codigo === valor);
}

/**
 * Valida los datos de un registro. Los errores impiden generar el archivo;
 * las advertencias son huecos que el archivo tolera con blancos pero que el
 * despacho debe completar (UMF y clave del trabajador).
 */
export function validarDatosDispmag(
  d: DatosTrabajadorDispmag,
  tipo: TipoMovimientoDispmag,
): { errores: string[]; advertencias: string[] } {
  const errores: string[] = [];
  const advertencias: string[] = [];
  const rp = (d.registroPatronal ?? '').trim();
  if (!rp) errores.push('Falta el número de registro patronal.');
  else if (rp.length > 11) errores.push(`El registro patronal tiene ${rp.length} caracteres (máximo 11).`);
  const nss = (d.nss ?? '').replace(/\D/g, '');
  if (nss.length !== 11) errores.push(`El NSS debe tener 11 dígitos (tiene ${nss.length}).`);
  if (!d.apellidoPaterno?.trim()) errores.push('Falta el apellido paterno.');
  if (!d.nombres?.trim()) errores.push('Falta el nombre(s).');
  const plataforma = d.modalidad === 'plataformas';
  const curp = (d.curp ?? '').trim().toUpperCase();
  if ((tipo !== '02' || plataforma) && !/^[A-Z0-9]{18}$/.test(curp)) {
    errores.push('La CURP debe tener 18 caracteres alfanuméricos.');
  }
  try {
    fechaDispmag(d.fecha);
  } catch (e) {
    errores.push((e as Error).message);
  }
  if (tipo === '08' || tipo === '07') {
    if (d.sbc === null || d.sbc === undefined) {
      errores.push('Falta el SBC para este tipo de movimiento.');
    } else {
      try {
        sbcDispmag(d.sbc);
      } catch (e) {
        errores.push((e as Error).message);
      }
    }
    if (!enCatalogo(d.tipoSalario ?? '0', TIPOS_SALARIO)) {
      errores.push(`Tipo de salario desconocido: «${d.tipoSalario ?? ''}» (válidos: 0, 1, 2).`);
    }
    if (!enCatalogo(d.jornada ?? '0', TIPOS_JORNADA)) {
      errores.push(`Jornada desconocida: «${d.jornada ?? ''}» (válidos: 0–6).`);
    }
  }
  if (tipo === '08') {
    if (!enCatalogo(d.tipoTrabajador ?? '1', TIPOS_TRABAJADOR)) {
      errores.push(`Tipo de trabajador desconocido: «${d.tipoTrabajador ?? ''}» (válidos: 1–4).`);
    }
    const umf = (d.umf ?? '').replace(/\D/g, '');
    if (!umf) advertencias.push('Sin UMF: el registro sale con blancos en las posiciones 127–129; complétala antes de cargar el archivo en IDSE.');
    else if (umf.length !== 3) errores.push(`La UMF debe tener 3 dígitos (tiene ${umf.length}).`);
  }
  if (tipo === '02') {
    if (!enCatalogo(d.causaBaja ?? null, CAUSAS_BAJA)) {
      errores.push('Falta la causa de baja (1–9 o A).');
    }
  }
  const guia = (d.guia ?? '').trim();
  if (plataforma) {
    if (guia) errores.push('En plataformas digitales la guía de las posiciones 134–138 debe ir en blanco.');
  } else if (!guia) {
    advertencias.push('Sin guía DISPMAG: el registro sale con blancos en las posiciones 134–138; captura la guía asignada por la subdelegación antes de cargar en IDSE.');
  } else if (!/^[A-Za-z0-9]{5}$/.test(guia)) {
    errores.push('La guía DISPMAG debe tener 5 caracteres alfanuméricos.');
  }
  const clave = (d.claveTrabajador ?? '').trim();
  if (!clave) {
    advertencias.push('Sin clave de trabajador: el registro sale con blancos en las posiciones 139–148; si el despacho usa clave interna, captúrala antes de cargar el archivo en IDSE.');
  } else if (clave.length > 10) {
    errores.push(`La clave del trabajador tiene ${clave.length} caracteres (máximo 10).`);
  }
  return { errores, advertencias };
}

function segmentoComun(d: DatosTrabajadorDispmag): string {
  // Posiciones 1–103: registro patronal, NSS, apellidos y nombre(s).
  return (
    campoTexto(d.registroPatronal, 11) +
    campoNumerico(d.nss, 11) +
    campoTexto(d.apellidoPaterno, 27) +
    campoTexto(d.apellidoMaterno ?? '', 27) +
    campoTexto(d.nombres, 27)
  );
}

function terminar(linea: string, tipo: TipoMovimientoDispmag): string {
  if (linea.length !== LONGITUD_REGISTRO) {
    throw new Error(`Error interno: el registro ${tipo} quedó en ${linea.length} posiciones (se esperaban 168).`);
  }
  return linea;
}

/**
 * Genera un registro DISPMAG de 168 posiciones. Lanza Error con el primer
 * problema si los datos no son válidos (ver validarDatosDispmag).
 */
export function generarRegistroDispmag(
  d: DatosTrabajadorDispmag,
  tipo: TipoMovimientoDispmag,
): string {
  const { errores } = validarDatosDispmag(d, tipo);
  if (errores.length > 0) throw new Error(errores[0]);
  const comun = segmentoComun(d);
  const fecha = fechaDispmag(d.fecha);
  const clave = campoTexto(d.claveTrabajador ?? '', 10);
  const plataforma = d.modalidad === 'plataformas';
  const curp = campoTexto(d.curp, 18);
  const guiaCampo = plataforma ? campoBlancos(5) : campoTexto(d.guia ?? '', 5);
  const curpBaja = plataforma ? curp : campoBlancos(18);
  const umf = (d.umf ?? '').replace(/\D/g, '');
  const campoUmf = umf ? umf.padStart(3, '0').slice(-3) : campoBlancos(3);
  if (tipo === '08') {
    return terminar(
      comun +
        sbcDispmag(d.sbc as number) +
        campoBlancos(6) +
        (d.tipoTrabajador ?? '1') +
        (d.tipoSalario ?? '0') +
        (d.jornada ?? '0') +
        fecha +
        campoUmf +
        campoBlancos(2) +
        '08' +
        guiaCampo +
        clave +
        campoBlancos(1) +
        curp +
        '9',
      tipo,
    );
  }
  if (tipo === '02') {
    return terminar(
      comun +
        campoBlancos(15) +
        fecha +
        campoBlancos(5) +
        '02' +
        guiaCampo +
        clave +
        (d.causaBaja as string) +
        curpBaja +
        '9',
      tipo,
    );
  }
  return terminar(
    comun +
      sbcDispmag(d.sbc as number) +
      campoBlancos(7) +
      (d.tipoSalario ?? '0') +
      (d.jornada ?? '0') +
      fecha +
      campoBlancos(5) +
      '07' +
      guiaCampo +
      clave +
      campoBlancos(1) +
      curp +
      '9',
    tipo,
  );
}

/**
 * Validación estructural de una línea ya generada (lo que el despacho puede
 * re-comprobar antes de cargar el archivo): longitud, terminador, tipo de
 * movimiento, NSS numérico y CURP de 18 posiciones.
 */
export function validarLineaDispmag(linea: string, tipo: TipoMovimientoDispmag, modalidad: ModalidadDispmag = 'general'): string[] {
  const errores: string[] = [];
  if (linea.length !== LONGITUD_REGISTRO) {
    errores.push(`Longitud ${linea.length} (se esperaban 168 posiciones).`);
    return errores;
  }
  if (linea[167] !== '9') errores.push('El terminador de la posición 168 debe ser 9.');
  if (linea.slice(131, 133) !== tipo) {
    errores.push(`El tipo de movimiento de las posiciones 132–133 es «${linea.slice(131, 133)}» (se esperaba ${tipo}).`);
  }
  if (!/^[0-9]{11}$/.test(linea.slice(11, 22))) errores.push('El NSS de las posiciones 12–22 debe tener 11 dígitos.');
  if (tipo === '02' && modalidad === 'general') {
    if (linea.slice(149, 167).trim() !== '') errores.push('Las posiciones 150–167 de una Baja 02 general deben ser FILLER en blanco.');
  } else if (!/^[A-Z0-9 ]{18}$/.test(linea.slice(149, 167))) {
    errores.push('La CURP de las posiciones 150–167 debe tener 18 caracteres alfanuméricos.');
  }
  if ((tipo === '08' || tipo === '07') && !/^[0-9]{6}$/.test(linea.slice(103, 109))) {
    errores.push('El SBC de las posiciones 104–109 debe tener 6 dígitos.');
  }
  if (!/^[\x20-\x7E\r\n]*$/.test(linea)) {
    errores.push('La línea contiene caracteres fuera del rango ASCII imprimible.');
  }
  return errores;
}

/** Une los registros de detalle con CRLF (sin línea sumaria: ver arriba). */
export function generarContenidoDispmag(registros: string[]): string {
  if (registros.length === 0) throw new Error('No hay movimientos para generar el archivo DISPMAG.');
  for (const r of registros) {
    if (r.length !== LONGITUD_REGISTRO) {
      throw new Error(`Un registro tiene ${r.length} posiciones (se esperaban 168).`);
    }
  }
  return registros.join('\r\n') + '\r\n';
}
