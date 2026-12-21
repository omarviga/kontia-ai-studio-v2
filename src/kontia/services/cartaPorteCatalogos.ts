// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Carta Porte 3.1: catálogos pequeños embebidos
 * ---------------------------------------------------------------------------
 * Snapshot: 2026-11-13 (catálogos SAT vigentes para el complemento Carta Porte
 * versión 3.1, obligatoria desde el 17-jul-2024).
 *
 * REGLA DE ORO: sólo se embeben los catálogos pequeños y estables. Lo que no
 * está aquí NO se inventa:
 *  · c_ClaveProdServCP: SÓLO se valida el formato (8 dígitos). Jamás se
 *    valida contra un catálogo inventado; la columna «Material Peligroso»
 *    (0/1/0,1) no se embebe en v1 porque no se dispone de su snapshot, así
 *    que V16 sólo verifica formato y V28 los datos de peligrosidad declarados.
 *  · c_TipoPermiso: el catálogo SICT es amplio (permisos por medio de
 *    transporte) y no se cierra en v1. Sólo se embebe la clave de referencia
 *    verificada TPAF01 y se valida el formato ^T[A-Z]{3}\d{2}$; una clave
 *    fuera de la referencia es ADVERTENCIA, no error.
 *  · c_SubTipoRem: sólo se valida presencia y formato ^CTR\d{3}$; la tabla
 *    completa de descripciones no se embebe en v1 (una clave con otro
 *    formato es advertencia, no error).
 *  · c_ConfigAutotransporte: lista de referencia (no cerrada) de las
 *    configuraciones habituales. La columna «Remolque» del catálogo SAT es
 *    0/1/0,1; en v1 la exigencia de remolque se deriva de la estructura de
 *    la clave (contiene «R» + eje de remolque). Una configuración fuera de
 *    la lista es ADVERTENCIA genérica (V22), no error.
 *  · Colonias, localidades, municipios y estaciones: fuera de la validación
 *    de catálogo en v1 (sólo se exige que el domicilio traiga Estado, País
 *    y Código Postal cuando existe).
 *
 * DISCREPANCIA DOCUMENTADA — c_CveTransporte: la especificación del módulo
 * fija el rango 01–05. Fuentes secundarias que reproducen el catálogo SAT
 * listan sólo 01 Autotransporte, 02 Marítimo, 03 Aéreo y 04 Ferroviario.
 * La clave 05 se embebe como «Multimodal» según la especificación; antes de
 * endurecerla hay que contrastarla contra el catálogo oficial vigente del
 * SAT (c_CveTransporte). Si el SAT no publica 05, la clave debe retirarse.
 */
export const SNAPSHOT_CATALOGOS_CARTA_PORTE = '2026-11-13';

/** c_FiguraTransporte (01–04). */
export const FIGURAS_TRANSPORTE: Record<string, string> = {
  '01': 'Operador',
  '02': 'Propietario',
  '03': 'Arrendador',
  '04': 'Notificado',
};

/** c_CveTransporte (01–05; ver la discrepancia documentada arriba). */
export const CVE_TRANSPORTE: Record<string, string> = {
  '01': 'Autotransporte',
  '02': 'Marítimo',
  '03': 'Aéreo',
  '04': 'Ferroviario',
  '05': 'Multimodal',
};

/** c_ClaveUnidadPeso: unidades de peso del complemento (5 claves). */
export const CLAVES_UNIDAD_PESO: Record<string, string> = {
  '01': 'Kilo',
  '02': 'Gramo',
  '03': 'Tonelada',
  '04': 'Libra',
  '05': 'Onza',
};

/**
 * c_ConfigAutotransporte: lista de referencia (no cerrada).
 * `remolque` indica si la configuración exige el nodo Remolques (la clave
 * contiene «R» seguida del eje del remolque/semirremolque).
 */
export const CONFIG_AUTOTRANSPORTE: Record<string, { descripcion: string; remolque: boolean }> = {
  C2: { descripcion: 'Camión unitario de 2 ejes', remolque: false },
  C3: { descripcion: 'Camión unitario de 3 ejes', remolque: false },
  T2S1: { descripcion: 'Tractocamión con semirremolque de 1 eje', remolque: false },
  T2S2: { descripcion: 'Tractocamión con semirremolque de 2 ejes', remolque: false },
  T3S1: { descripcion: 'Tractocamión con semirremolque de 1 eje', remolque: false },
  T3S2: { descripcion: 'Tractocamión con semirremolque de 2 ejes', remolque: false },
  T3S3: { descripcion: 'Tractocamión con semirremolque de 3 ejes', remolque: false },
  C2R1: { descripcion: 'Camión unitario de 2 ejes con remolque de 1 eje', remolque: true },
  C2R2: { descripcion: 'Camión unitario de 2 ejes con remolque de 2 ejes', remolque: true },
  C2R3: { descripcion: 'Camión unitario de 2 ejes con remolque de 3 ejes', remolque: true },
  C3R2: { descripcion: 'Camión unitario de 3 ejes con remolque de 2 ejes', remolque: true },
  C3R3: { descripcion: 'Camión unitario de 3 ejes con remolque de 3 ejes', remolque: true },
  T2S1R2: { descripcion: 'Tractocamión, semirremolque de 1 eje y remolque de 2 ejes', remolque: true },
  T2S1R3: { descripcion: 'Tractocamión, semirremolque de 1 eje y remolque de 3 ejes', remolque: true },
  T3S2R2: { descripcion: 'Tractocamión, semirremolque de 2 ejes y remolque de 2 ejes', remolque: true },
  T3S2R3: { descripcion: 'Tractocamión, semirremolque de 2 ejes y remolque de 3 ejes', remolque: true },
  T3S2R4: { descripcion: 'Tractocamión, semirremolque de 2 ejes y remolque de 4 ejes', remolque: true },
};

/** c_TipoPermiso: sólo la clave de referencia verificada (ver el encabezado). */
export const TIPOS_PERMISO_REFERENCIA: Record<string, string> = {
  TPAF01: 'Autotransporte federal de carga general',
};

/** Formato de una clave c_TipoPermiso (T + 3 letras + 2 dígitos). */
export const PERMISO_SCT_FORMATO = /^T[A-Z]{3}\d{2}$/;

/** Formato de una clave c_SubTipoRem (CTR + 3 dígitos). */
export const SUBTIPO_REM_FORMATO = /^CTR\d{3}$/;

/**
 * Claves de servicio de transporte del CFDI tipo I (c_ClaveProdServ).
 * Lista NO cerrada: verificar contra el instructivo de llenado; un concepto
 * fuera de la lista es advertencia (V27), no error.
 */
export const CLAVES_SERVICIO_TRANSPORTE = ['78101801', '78101802', '78101806', '78102200'];

export function esFiguraValida(clave: string | null | undefined): boolean {
  return !!clave && clave in FIGURAS_TRANSPORTE;
}

export function esCveTransporteValido(clave: string | null | undefined): boolean {
  return !!clave && clave in CVE_TRANSPORTE;
}

export function esUnidadPesoValida(clave: string | null | undefined): boolean {
  return !!clave && clave in CLAVES_UNIDAD_PESO;
}

/** ¿La configuración está en la lista de referencia (no cerrada)? */
export function configConocida(clave: string | null | undefined): boolean {
  return !!clave && clave in CONFIG_AUTOTRANSPORTE;
}

/**
 * ¿La configuración exige remolque? Se deriva de la estructura de la clave
 * (contiene «R» de remolque). Para claves fuera de la lista de referencia se
 * aplica la misma regla estructural; si no se puede determinar, la
 * validación emite la advertencia genérica V22.
 */
export function configRequiereRemolque(clave: string | null | undefined): boolean | null {
  if (!clave) return null;
  if (clave in CONFIG_AUTOTRANSPORTE) return CONFIG_AUTOTRANSPORTE[clave].remolque;
  if (/R\d/.test(clave)) return true;
  if (/^(C|T)\d/.test(clave)) return false;
  return null;
}

export function esPermisoFormatoValido(clave: string | null | undefined): boolean {
  return !!clave && PERMISO_SCT_FORMATO.test(clave);
}

export function esSubTipoRemFormatoValido(clave: string | null | undefined): boolean {
  return !!clave && SUBTIPO_REM_FORMATO.test(clave);
}
