// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — DIOT (Declaración Informativa de Operaciones con Terceros)
 * ---------------------------------------------------------------------------
 * QUÉ GENERA
 *
 * El archivo de **carga masiva** de la DIOT: un registro por proveedor (RFC), 54 campos separados
 * por `|`, terminación CRLF. Catálogos y orden verificados contra el instructivo oficial
 * (feb 2025): `docs/diot/INSTRUCTIVO_PLANTILLA_DIOT.pdf`.
 *
 * REGLAS DEL GENERADOR
 *
 *  · Agrupa por RFC del emisor: 10 CFDI de 3 proveedores → 3 filas.
 *  · Neteo de notas de crédito (tipo E) **solo si tienen relación** con un CFDI del período. Sin
 *    relación se excluyen con advertencia: no se inventan relaciones.
 *  · Excluye CFDI cancelados (estatus distinto de vigente).
 *  · Tipo de operación por proveedor (default 85); se captura manualmente por ahora.
 *  · Campo 48 = IVA retenido por el contribuyente (`ret_iva`).
 *    **ISR retenido NO va en la DIOT**: se advierte y se excluye (va en la declaración de
 *    retenciones de ISR).
 *  · Importes en pesos enteros (el layout no admite decimales).
 *
 * LÍMITES DECLARADOS
 *
 *  1. El layout no distingue 0 % de exento: el parser no guarda TipoFactor; se informa 0 % y se
 *     advierte.
 *  2. Tasa 8 % (frontera): no se clasifica mal; se advierte para revisión.
 *  3. Complementos de pago (REP), devoluciones y descuentos no se netean (fase 2).
 *  4. CFDI E históricos sin relación: se excluyen con advertencia.
 *  5. La validación es estructural contra el layout documentado; el SAT no publica un XSD del TXT.
 *
 * El archivo se sube a la plataforma de DIOT del SAT. KONTIA no envía declaraciones.
 */

export const TIPOS_TERCERO = {
  proveedorNacional: '04',
  proveedorExtranjero: '05',
  proveedorGlobal: '15',
} as const;

export const TIPOS_OPERACION = {
  enajenacionBienes: '02',
  serviciosProfesionales: '03',
  usoGoceTemporal: '06',
  importacionBienesServicios: '07',
  importacionTransferenciaVirtual: '08',
  otros: '85',
  operacionesGlobales: '87',
} as const;

/** Catálogo de tipos de operación permitidos por tipo de tercero (instructivo DIOT). */
export const OPERACIONES_POR_TERCERO: Record<string, string[]> = {
  '04': ['02', '03', '06', '08', '85'],
  '05': ['02', '03', '07', '85'],
  '15': ['87'],
};

/** Número de campos del layout de carga masiva (constante verificable). */
export const CAMPOS_DIOT = 54;
const TIPOS_TERCERO_VALIDOS = ['04', '05', '15'];


/** Catálogo mínimo ISO-3166 alfa-3 usado por el instructivo DIOT. */
export const PAISES_DIOT: Record<string,string> = {
  MX:'MEX', US:'USA', CA:'CAN', ES:'ESP', DE:'DEU', FR:'FRA', GB:'GBR', IT:'ITA', JP:'JPN', CN:'CHN',
  BR:'BRA', AR:'ARG', CL:'CHL', CO:'COL', PE:'PER', UY:'URY', PY:'PRY', BO:'BOL', EC:'ECU', VE:'VEN',
  CR:'CRI', PA:'PAN', GT:'GTM', HN:'HND', SV:'SLV', NI:'NIC', DO:'DOM', PR:'PRI', CU:'CUB',
  NL:'NLD', BE:'BEL', CH:'CHE', AT:'AUT', SE:'SWE', NO:'NOR', DK:'DNK', FI:'FIN', IE:'IRL', PT:'PRT',
  PL:'POL', CZ:'CZE', SK:'SVK', HU:'HUN', RO:'ROU', GR:'GRC', TR:'TUR', RU:'RUS', UA:'UKR',
  IL:'ISR', SA:'SAU', AE:'ARE', IN:'IND', KR:'KOR', SG:'SGP', AU:'AUS', NZ:'NZL', ZA:'ZAF',
};
export function clavePaisDiot(pais: string | null | undefined): { clave: string; lugar: string; advertencia?: string } {
  const raw = String(pais ?? '').trim().toUpperCase();
  if (!raw) return { clave: 'ZZZ', lugar: '', advertencia: 'País extranjero vacío: se usa ZZZ; captura el lugar de jurisdicción fiscal.' };
  if (/^[A-Z]{3}$/.test(raw)) return { clave: raw, lugar: '' };
  const clave = PAISES_DIOT[raw];
  if (clave) return { clave, lugar: '' };
  return { clave: 'ZZZ', lugar: raw, advertencia: 'País fuera del catálogo ISO3: se usa ZZZ y se requiere lugar de jurisdicción fiscal.' };
}

export interface CfdiParaDiot {
  uuid: string;
  tipo: string;
  estatusSat: string;
  fecha: string;
  emisorRfc: string;
  emisorNombre: string;
  subtotal: number;
  /** Descuento del CFDI (Anexo 20): se RESTA del subtotal para obtener la base gravable neta. */
  descuento?: number;
  /** IEPS trasladado: se suma a la base del IVA (base16 = subtotal + IEPS cuando aplica). */
  ieps?: number;
  /** Base del IVA trasladado (Traslado/002). Si está presente, es la base 16 % correcta
   *  (para gasolina/diésel con IEPS embebido o CFDI de tasa mixta, difiere del subtotal). */
  ivaBase?: number;
  iva: number;
  /** IVA retenido por el contribuyente (campo 48). */
  retencionIva?: number;
  /** ISR retenido: se extrae/perfila, pero NO se incluye en el layout de la DIOT. */
  retencionIsr?: number;
  /** UUIDs de los CFDI relacionados (CfdiRelacionados). Requerido para netear tipo E. */
  relacionados?: string[];
  /** Tipo de operación específico del proveedor; si falta se usa el default. */
  tipoOperacion?: string;
  /** PUE / PPD. En PPD la retención de la factura no se suma: se toma del REP. */
  metodoPago?: string | null;
}

/**
 * Retención de un pago PPD para la DIOT. No aporta base: la base ya se reportó
 * con el CFDI de ingreso en su propio período. Sólo suma al campo 48 (IVA) y al
 * control interno de ISR.
 */
export interface RetencionPagoPpdDiot {
  rfc: string;
  nombre?: string;
  retIva: number;
  retIsr: number;
  uuid?: string;
  fechaPago?: string;
}

export interface TerceroExtranjeroDiot {
  id: string;
  nombre: string;
  taxId?: string | null;
  pais?: string | null;
  baseMxn: number;
  ivaMxn?: number;
  /** Retención de IVA informativa; no se suma a la base. */
  retIvaMxn?: number;
  advertencias?: string[];
}

export interface FilaDiot {
  tipoTercero: string;
  tipoOperacion: string;
  rfc: string;
  nombre: string;
  /** Base a la tasa 16 %. */
  base16: number;
  /** IVA acreditable 16 %. */
  iva16Acreditable: number;
  /** Base a tasa 0 %. */
  base0: number;
  /** Base sin clasificar (advertencia). */
  baseNoClasificada: number;
  /** IVA retenido por el contribuyente (campo 48). */
  retIvaRetenido: number;
  /** ISR retenido detectado; se muestra/advierto pero NO se escribe en el layout. */
  retIsrRetenido: number;
  /** Base de importación de bienes/servicios 16 % (tercero extranjero). */
  baseImportacion16?: number;
  /** IVA acreditable de importación de bienes/servicios 16 % (tercero extranjero). */
  ivaImportacion16?: number;
  esExtranjero?: boolean;
  pais?: string | null;
  /** Cuántas notas de crédito se netearon para este RFC. */
  notasNetea: number;
  /** Pagos PPD del período que aportaron retención sin base. */
  pagosPpd?: number;
  advertencias: string[];
  /** Campos del layout ya materializados (54). */
  campos: string[];
}

/**
 * Ajuste a la unidad que exige el CFF art. 20 (instructivo DIOT REV-2 §3):
 * de .01 a .50 a la unidad inmediata anterior (1,450.50 → 1,450); de .51 a .99
 * a la inmediata superior (1,450.51 → 1,451). NO es Math.round (que sube el .50).
 */
export function entero(n: number): number {
  const valor = Number.isFinite(n) ? n : 0;
  const truncado = Math.trunc(valor);
  const fraccion = Math.abs(valor - truncado);
  return fraccion <= 0.5 + 1e-9 ? truncado : truncado + Math.sign(valor);
}

/** Clasifica la tasa de un CFDI a partir de su IVA y su subtotal. */
export function clasificarTasa(
  subtotal: number,
  iva: number
): { tipo: '16' | '0' | 'no_clasificada'; advertencia?: string } {
  const base = Math.max(0, subtotal);
  const impuesto = Math.max(0, iva);
  if (base === 0 && impuesto === 0) return { tipo: '0' };
  if (impuesto === 0) return { tipo: '0' };
  const proporcion = impuesto / base;
  if (proporcion >= 0.155 && proporcion <= 0.1701) return { tipo: '16' };
  if (proporcion >= 0.075 && proporcion <= 0.085) {
    return {
      tipo: 'no_clasificada',
      advertencia: 'Tasa de 8 % (región fronteriza): el layout requiere marcar la región; revisar a mano.',
    };
  }
  return {
    tipo: 'no_clasificada',
    advertencia: `Tasa no reconocida (IVA/base = ${(proporcion * 100).toFixed(2)} %): revisar el CFDI.`,
  };
}

interface AcumuladoRfc {
  nombre: string;
  base16: number;
  iva16: number;
  base0: number;
  noClasificada: number;
  retIva: number;
  retIsr: number;
  notasNetea: number;
  pagosPpd: number;
  tipoOperacion: string;
  avisos: Set<string>;
}

/**
 * Construye las filas de DIOT a partir de CFDI recibidos.
 *
 * @param cfdis CFDI del período (ya filtrados por fecha y receptor).
 * @param opciones RFC propio, tipo de operación por defecto y por proveedor.
 */
export function construirDiot(
  cfdis: CfdiParaDiot[],
  opciones: {
    rfcReceptor: string;
    tipoOperacion?: string;
    tipoOperacionPorRfc?: Record<string, string>;
    tipoTercero?: string;
    /** Retenciones de pagos PPD del período; suman campo 48 sin sumar base. */
    retencionesPpd?: RetencionPagoPpdDiot[];
    tercerosExtranjeros?: TerceroExtranjeroDiot[];
  }
): { filas: FilaDiot[]; advertencias: string[] } {
  const tipoOperacionDefault = opciones.tipoOperacion ?? TIPOS_OPERACION.otros;
  const tipoTercero = opciones.tipoTercero ?? TIPOS_TERCERO.proveedorNacional;
  const tiposPorRfc = opciones.tipoOperacionPorRfc ?? {};
  const advertencias: string[] = [];
  const porRfc = new Map<string, AcumuladoRfc>();
  const nuevoAcumulado = (rfc: string): AcumuladoRfc => ({
    nombre: '',
    base16: 0,
    iva16: 0,
    base0: 0,
    noClasificada: 0,
    retIva: 0,
    retIsr: 0,
    notasNetea: 0,
    pagosPpd: 0,
    tipoOperacion: tiposPorRfc[rfc] ?? tipoOperacionDefault,
    avisos: new Set<string>(),
  });

  for (const cfdi of cfdis) {
    const rfc = String(cfdi.emisorRfc ?? '').trim().toUpperCase();
    if (!rfc) {
      advertencias.push(`CFDI ${cfdi.uuid} sin RFC de emisor: excluido.`);
      continue;
    }
    const acumulado = porRfc.get(rfc) ?? nuevoAcumulado(rfc);
    if (!acumulado.nombre) acumulado.nombre = String(cfdi.emisorNombre ?? '');

    const estatus = String(cfdi.estatusSat ?? '').toLowerCase();
    if (estatus !== 'vigente') {
      advertencias.push(`CFDI ${cfdi.uuid} no vigente (${cfdi.estatusSat}) excluido.`);
      continue;
    }

    const subtotalNeto = Math.max(0, cfdi.subtotal - (cfdi.descuento ?? 0));
    const tieneIvaBase = cfdi.ivaBase != null && cfdi.ivaBase > 0;
    const baseParaTasa = tieneIvaBase ? cfdi.ivaBase! : subtotalNeto + (cfdi.ieps ?? 0);
    const clasificacion = clasificarTasa(baseParaTasa, cfdi.iva);
    if (clasificacion.advertencia) acumulado.avisos.add(clasificacion.advertencia);
    const signo = cfdi.tipo === 'E' ? -1 : 1;

    if (cfdi.tipo === 'E') {
      const relacionados = cfdi.relacionados ?? [];
      if (relacionados.length === 0) {
        advertencias.push(
          `Nota de crédito ${cfdi.uuid} sin relación (CfdiRelacionados): excluida. Captura la relación o exclúyela manualmente.`
        );
        continue;
      }
      acumulado.notasNetea += 1;
    } else if (cfdi.tipo !== 'I') {
      // P (pago), N (nómina) y T (traslado) no forman parte de la DIOT de operaciones.
      continue;
    }

    if (clasificacion.tipo === '16') {
      const baseGravada = Math.max(0, tieneIvaBase ? cfdi.ivaBase! : subtotalNeto + (cfdi.ieps ?? 0));
      acumulado.base16 += signo * baseGravada;
      acumulado.iva16 += signo * Math.max(0, cfdi.iva);
      if (tieneIvaBase && subtotalNeto > cfdi.ivaBase! + 0.01) {
        acumulado.base0 += signo * (subtotalNeto - cfdi.ivaBase!);
        acumulado.avisos.add(
          'CFDI de tasa mixta: el remanente fuera de la base 16 % se clasificó como 0 %; verifica si corresponde a exento.'
        );
      }
    } else if (clasificacion.tipo === '0') {
      acumulado.base0 += signo * subtotalNeto;
    } else {
      acumulado.noClasificada += signo * subtotalNeto;
    }
    const esPpd = String(cfdi.metodoPago ?? '').trim().toUpperCase() === 'PPD';
    if (esPpd) {
      if (Number(cfdi.retencionIva ?? 0) > 0 || Number(cfdi.retencionIsr ?? 0) > 0) {
        acumulado.avisos.add(
          'CFDI PPD con retención a nivel factura: no se suma aquí para no duplicar el REP. ' +
            'La retención se toma de los pagos del período.'
        );
      }
    } else {
      acumulado.retIva += signo * Math.max(0, Number(cfdi.retencionIva ?? 0));
      acumulado.retIsr += signo * Math.max(0, Number(cfdi.retencionIsr ?? 0));
    }
    porRfc.set(rfc, acumulado);
  }

  // Retenciones de pagos PPD: no hay base nueva. Si el proveedor no tiene CFDI
  // en el período pero sí IVA retenido en un pago, se crea una fila con base 0
  // para que el campo 48 no se pierda. Si sólo hay ISR, no se crea fila DIOT:
  // el ISR se controla en su propia obligación.
  for (const pago of opciones.retencionesPpd ?? []) {
    const rfc = String(pago.rfc ?? '').trim().toUpperCase();
    if (!rfc) {
      advertencias.push('Pago PPD sin RFC de proveedor: retención excluida de la DIOT.');
      continue;
    }
    const retIvaPago = Math.max(0, Number(pago.retIva ?? 0));
    const retIsrPago = Math.max(0, Number(pago.retIsr ?? 0));
    if (!porRfc.has(rfc) && retIvaPago <= 0) continue;
    const acumulado = porRfc.get(rfc) ?? nuevoAcumulado(rfc);
    if (!acumulado.nombre) acumulado.nombre = String(pago.nombre ?? '');
    acumulado.retIva += retIvaPago;
    acumulado.retIsr += retIsrPago;
    acumulado.pagosPpd += 1;
    acumulado.avisos.add(
      `${retIvaPago > 0 ? 'Retención de IVA' : 'Retención de ISR'} de pagos PPD incluida ` +
        'sin sumar base: la base ya se reportó en el CFDI de ingreso.'
    );
    porRfc.set(rfc, acumulado);
  }

  const filas: FilaDiot[] = [];
  for (const [rfc, a] of porRfc) {
    const avisos = [...a.avisos];
    if (a.retIsr > 0) {
      avisos.push(
        `ISR retenido ${entero(a.retIsr)} MXN: no se incluye en la DIOT (va en la declaración de retenciones de ISR).`
      );
    }
    if (a.base16 < 0 || a.iva16 < 0) {
      avisos.push('Las notas de crédito superan las facturas del período: se reporta en cero; revisa el neteo.');
    }
    if (a.noClasificada !== 0) {
      avisos.push(`Base sin clasificar: ${entero(a.noClasificada)} MXN.`);
    }
    if (a.notasNetea > 0) {
      avisos.push(`${a.notasNetea} nota(s) de crédito neteadas.`);
    }
    if (a.pagosPpd > 0) {
      avisos.push(
        `${a.pagosPpd} pago(s) PPD aportaron retención en el período sin sumar base.`
      );
    }

    const base16 = Math.max(0, entero(a.base16));
    const iva16 = Math.max(0, entero(a.iva16));
    const base0 = Math.max(0, entero(a.base0));
    const retIva = Math.max(0, entero(a.retIva));
    const campos = construirCampos({
      tipoTercero,
      tipoOperacion: a.tipoOperacion,
      rfc,
      base16,
      iva16Acreditable: iva16,
      base0,
      retIvaRetenido: retIva,
    });
    filas.push({
      tipoTercero,
      tipoOperacion: a.tipoOperacion,
      rfc,
      nombre: a.nombre,
      base16,
      iva16Acreditable: iva16,
      base0,
      baseNoClasificada: Math.max(0, entero(a.noClasificada)),
      retIvaRetenido: retIva,
      retIsrRetenido: Math.max(0, entero(a.retIsr)),
      notasNetea: a.notasNetea,
      pagosPpd: a.pagosPpd,
      advertencias: avisos,
      campos,
    });
    for (const aviso of avisos) advertencias.push(`${rfc}: ${aviso}`);
  }

  for (const ext of opciones.tercerosExtranjeros ?? []) {
    const base = Math.max(0, entero(ext.baseMxn));
    if (base <= 0) continue;
    const iva = Math.max(0, entero(ext.ivaMxn ?? 0));
    const pais = clavePaisDiot(ext.pais);
    const avisos = [...(ext.advertencias ?? [])];
    if (pais.advertencia) avisos.push(pais.advertencia);
    if (iva > 0) avisos.push('IVA de importación incluido en campo 26; revisa si es acreditable.');
    const campos = construirCampos({
      tipoTercero: TIPOS_TERCERO.proveedorExtranjero,
      tipoOperacion: TIPOS_OPERACION.importacionBienesServicios,
      rfc: '',
      idFiscal: String(ext.taxId ?? ''),
      nombreExtranjero: ext.nombre,
      pais: pais.clave,
      lugarJurisdiccion: pais.lugar,
      base16: 0,
      iva16Acreditable: 0,
      base0: 0,
      retIvaRetenido: 0,
      baseImportacion16: base,
      ivaImportacion16: iva,
    });
    filas.push({
      tipoTercero: TIPOS_TERCERO.proveedorExtranjero,
      tipoOperacion: TIPOS_OPERACION.importacionBienesServicios,
      rfc: String(ext.taxId ?? '').trim().toUpperCase() || 'EXT:' + ext.id,
      nombre: ext.nombre,
      base16: 0,
      iva16Acreditable: 0,
      base0: 0,
      baseNoClasificada: 0,
      retIvaRetenido: Math.max(0, entero(ext.retIvaMxn ?? 0)),
      retIsrRetenido: 0,
      baseImportacion16: base,
      ivaImportacion16: iva,
      esExtranjero: true,
      pais: pais.clave,
      notasNetea: 0,
      pagosPpd: 0,
      advertencias: avisos,
      campos,
    });
    for (const aviso of avisos) advertencias.push(`${ext.nombre}: ${aviso}`);
  }

  filas.sort((a, b) => a.rfc.localeCompare(b.rfc));
  return { filas, advertencias };
}

/**
 * Materializa los 54 campos del layout en el orden del instructivo DIOT.
 * Los importes van en pesos enteros (la DIOT no maneja centavos).
 */
function construirCampos(entrada: {
  tipoTercero: string;
  tipoOperacion: string;
  rfc: string;
  base16: number;
  iva16Acreditable: number;
  base0: number;
  retIvaRetenido: number;
  baseImportacion16?: number;
  ivaImportacion16?: number;
  idFiscal?: string;
  nombreExtranjero?: string;
  pais?: string;
  lugarJurisdiccion?: string;
}): string[] {
  const v = (n: number | ''): string => (n === '' ? '' : String(n));
  return [
    // 3.1 Datos del tercero
    entrada.tipoTercero,
    entrada.tipoOperacion,
    entrada.rfc,
    entrada.idFiscal ?? '', // 4 número de identificación fiscal
    entrada.nombreExtranjero ?? '', // 5 nombre del extranjero
    entrada.pais ?? '', // 6 país de residencia fiscal
    entrada.lugarJurisdiccion ?? '', // 7 lugar de jurisdicción fiscal
    // 3.2 Actos o actividades: región norte
    '', // total actos pagados (norte)
    '', // devoluciones/descuentos (norte)
    '', // total actos pagados (sur)
    '', // devoluciones/descuentos (sur)
    // tasa 16 %
    v(entrada.base16),
    '', // devoluciones/descuentos 16 %
    '', // importación bienes tangibles 16 %
    '', // devoluciones importación tangibles
    v(entrada.baseImportacion16 ?? ''), // 16 importación bienes y servicios 16 %
    '', // 17 devoluciones importación
    // 3.3 IVA acreditable: región norte
    '', // exclusivas norte
    '', // proporción norte
    '', // exclusivas sur
    '', // proporción sur
    // 16 %
    v(entrada.iva16Acreditable),
    '', // proporción 16 %
    '', // importación tangibles exclusivas
    '', // importación tangibles proporción
    v(entrada.ivaImportacion16 ?? ''), // 26 importación bienes y servicios 16 % (acreditable)
    '', // importación intangibles proporción
    // 3.4 IVA no acreditable: norte
    '', '', '', '',
    // sur
    '', '', '', '',
    // 16 %
    '', '', '', '',
    // importación tangibles
    '', '', '', '',
    // importación intangibles
    '', '', '', '',
    // 3.5 Datos adicionales
    v(entrada.retIvaRetenido), // 48 IVA retenido por el contribuyente
    '', // 49 exentos importación
    '', // 50 actos exentos
    v(entrada.base0), // 51 demás actos a la tasa del 0 %
    '', // 52 no objeto realizado en territorio nacional
    '', // 53 no objeto sin establecimiento
    '01', // 54 manifiesto que se dio efectos fiscales
  ];
}

/** Genera el contenido del archivo de carga masiva (sin encabezado, CRLF). */
export function generarTxtDiot(filas: FilaDiot[]): string {
  return filas.map((f) => f.campos.join('|')).join('\r\n') + (filas.length > 0 ? '\r\n' : '');
}

/**
 * Valida el layout completo: 54 campos, catálogos, RFC, importes numéricos ≤14 dígitos sin
 * decimales, manifiesto 01/02 y ausencia de separadores dentro de los valores.
 */
export function validarArchivoDiot(filas: FilaDiot[]): { valido: boolean; errores: string[] } {
  const errores: string[] = [];

  filas.forEach((f, i) => {
    const fila = i + 1;
    const campos = f.campos;
    if (campos.length !== CAMPOS_DIOT) {
      errores.push(`Fila ${fila} (${f.rfc}): ${campos.length} campos, se esperan ${CAMPOS_DIOT}.`);
      return;
    }

    const [tipoTercero, tipoOperacion, rfc] = campos;
    if (!TIPOS_TERCERO_VALIDOS.includes(tipoTercero)) {
      errores.push(`Fila ${fila}: tipo de tercero inválido (${tipoTercero}).`);
    }
    const operacionesPermitidas = OPERACIONES_POR_TERCERO[tipoTercero] ?? [];
    if (!operacionesPermitidas.includes(tipoOperacion)) {
      errores.push(
        `Fila ${fila} (${rfc}): tipo de operación ${tipoOperacion} no válido para tercero ${tipoTercero}.`
      );
    }
    if (tipoTercero === '04' && !/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc)) {
      errores.push(`Fila ${fila}: RFC con formato inválido (${rfc}).`);
    }
    if (tipoTercero === '05' && (!campos[3] || !campos[4] || !campos[5])) {
      errores.push(`Fila ${fila}: extranjero requiere ID fiscal, nombre y país.`);
    }
    if (tipoTercero === '15' && rfc !== 'XAXX010101000') {
      errores.push(`Fila ${fila}: proveedor global debe llevar XAXX010101000.`);
    }
    // El SAT rechaza la línea si el IVA acreditable (campo 22) supera el 16 % de la
    // base del 16 % (campo 12): es la misma validación que aplica el portal. La
    // tolerancia es +1 peso, no centavos: el layout redondea a enteros (base hacia
    // abajo e IVA hacia arriba, CFF art. 20) y ese desfase llega a ~$0.58 por
    // línea. Un exceso mayor a $1 sí es un dato real (p. ej. un descuento no
    // capturado) y debe seguir saltando.
    const baseDieciseis = Number(campos[11] ?? 0);
    const ivaAcreditable = Number(campos[21] ?? 0);
    if (baseDieciseis > 0 && ivaAcreditable > baseDieciseis * 0.16 + 1) {
      errores.push(
        `Fila ${fila} (${rfc}): el IVA acreditable (${ivaAcreditable}) supera el 16 % de la base (${baseDieciseis} → máx ${(baseDieciseis * 0.16).toFixed(2)}). El SAT rechaza el archivo.`
      );
    }
    if (campos.some((c) => c.includes('|'))) {
      errores.push(`Fila ${fila} (${rfc}): un valor contiene el separador «|».`);
    }

    // Campos 8 a 53 (índices 7 a 52): vacío o entero de hasta 14 dígitos, sin decimales.
    for (let indice = 7; indice <= 52; indice++) {
      const valor = campos[indice];
      if (valor === '') continue;
      if (!/^\d{1,14}$/.test(valor)) {
        errores.push(
          `Fila ${fila} (${rfc}): campo ${indice + 1} debe ser entero sin decimales (valor «${valor}»).`
        );
      }
    }

    // Campo 54: manifiesto 01/02.
    if (!['01', '02'].includes(campos[53])) {
      errores.push(`Fila ${fila} (${rfc}): manifiesto inválido (${campos[53]}).`);
    }
  });

  return { valido: errores.length === 0, errores };
}


/** Totales para los indicadores de la pantalla. */
export function resumenDiot(filas: FilaDiot[]) {
  return {
    proveedores: filas.length,
    base16: filas.reduce((acc, f) => acc + f.base16, 0),
    iva16: filas.reduce((acc, f) => acc + f.iva16Acreditable, 0),
    retIva: filas.reduce((acc, f) => acc + f.retIvaRetenido, 0),
    retIsr: filas.reduce((acc, f) => acc + f.retIsrRetenido, 0),
    base0: filas.reduce((acc, f) => acc + f.base0, 0),
    baseImportacion16: filas.reduce((acc, f) => acc + (f.baseImportacion16 ?? 0), 0),
    ivaImportacion16: filas.reduce((acc, f) => acc + (f.ivaImportacion16 ?? 0), 0),
    sinClasificar: filas.reduce((acc, f) => acc + f.baseNoClasificada, 0),
    notasNetea: filas.reduce((acc, f) => acc + f.notasNetea, 0),
    pagosPpd: filas.reduce((acc, f) => acc + (f.pagosPpd ?? 0), 0),
    conAdvertencias: filas.filter((f) => f.advertencias.length > 0).length,
  };
}

/** Nombres de campos en orden, para mostrar el mapeo en la pantalla. */
export const NOMBRES_CAMPOS = [
  'Tipo de tercero', 'Tipo de operación', 'RFC', 'ID fiscal extranjero', 'Nombre extranjero',
  'País', 'Lugar de jurisdicción', 'Actos pagados norte', 'Devoluciones norte', 'Actos pagados sur',
  'Devoluciones sur', 'Base 16 %', 'Descuentos 16 %', 'Importación tangibles 16 %',
  'Devoluciones importación tangibles', 'Importación intangibles 16 %',
  'Devoluciones importación intangibles', 'IVA acreditable norte (exclusivas)',
  'IVA acreditable norte (proporción)', 'IVA acreditable sur (exclusivas)',
  'IVA acreditable sur (proporción)', 'IVA acreditable 16 %', 'IVA acreditable 16 % (proporción)',
  'IVA acreditable importación tangibles (exclusivas)', 'IVA acreditable importación tangibles (proporción)',
  'IVA acreditable importación intangibles (exclusivas)', 'IVA acreditable importación intangibles (proporción)',
  'IVA no acreditable norte (proporción)', 'IVA no acreditable norte (requisitos)',
  'IVA no acreditable norte (exentas)', 'IVA no acreditable norte (no objeto)',
  'IVA no acreditable sur (proporción)', 'IVA no acreditable sur (requisitos)',
  'IVA no acreditable sur (exentas)', 'IVA no acreditable sur (no objeto)',
  'IVA no acreditable 16 % (proporción)', 'IVA no acreditable 16 % (requisitos)',
  'IVA no acreditable 16 % (exentas)', 'IVA no acreditable 16 % (no objeto)',
  'IVA no acreditable importación tangibles (proporción)', 'IVA no acreditable importación tangibles (requisitos)',
  'IVA no acreditable importación tangibles (exentas)', 'IVA no acreditable importación tangibles (no objeto)',
  'IVA no acreditable importación intangibles (proporción)', 'IVA no acreditable importación intangibles (requisitos)',
  'IVA no acreditable importación intangibles (exentas)', 'IVA no acreditable importación intangibles (no objeto)',
  'IVA retenido por el contribuyente', 'Exentos importación', 'Actos exentos',
  'Demás actos a la tasa del 0 %', 'No objeto en territorio nacional',
  'No objeto sin establecimiento', 'Manifiesto',
] as const;

/** Versión del layout oficial usada por el generador. */
export const VERSION_LAYOUT_DIOT = 'Instructivo DIOT · febrero 2025 · 54 campos';

export interface CampoLayoutDiot {
  numero: number;
  nombre: string;
  tipo: string;
  obligatorio: string;
}

const TIPOS_CAMPO_DIOT: string[] = Array.from({ length: 54 }, (_, i) => {
  const n = i + 1;
  if (n === 1 || n === 2 || n === 54) return 'Numérico 2';
  if (n === 3) return 'Alfanumérico 12/13';
  if (n === 4) return 'Alfanumérico 40';
  if (n === 5 || n === 7) return 'Alfanumérico 300';
  if (n === 6) return 'Alfabético 3';
  return 'Numérico 14';
});

const OBLIGATORIEDAD_CAMPO_DIOT: string[] = Array.from({ length: 54 }, (_, i) => {
  const n = i + 1;
  if (n <= 3 || n === 54) return 'Obligatorio';
  if (n === 4 || n === 5 || n === 6) return 'Obligatorio extranjero';
  if (n === 7) return 'Condicionado extranjero';
  return 'Opcional';
});

export const LAYOUT_DIOT: CampoLayoutDiot[] = NOMBRES_CAMPOS.map((nombre, i) => ({
  numero: i + 1,
  nombre,
  tipo: TIPOS_CAMPO_DIOT[i],
  obligatorio: OBLIGATORIEDAD_CAMPO_DIOT[i],
}));

export interface ResultadoValidacionTxt {
  valido: boolean;
  registros: number;
  errores: string[];
}

/**
 * Valida un TXT ya generado (o editado) contra el layout oficial de 54 campos.
 * Sirve para revisar el archivo antes de subirlo a la plataforma DIOT del SAT.
 */
export function validarTxtDiot(contenido: string): ResultadoValidacionTxt {
  const errores: string[] = [];
  const sinBom = contenido.replace(/^\uFEFF/, '');
  const lineas = sinBom.split(/\r?\n/);
  while (lineas.length > 0 && lineas[lineas.length - 1] === '') lineas.pop();
  if (lineas.length === 0) return { valido: false, registros: 0, errores: ['El archivo está vacío.'] };

  lineas.forEach((linea, i) => {
    const fila = i + 1;
    const campos = linea.split('|');
    if (campos.length !== CAMPOS_DIOT) {
      errores.push(`Fila ${fila}: ${campos.length} campos, se esperan ${CAMPOS_DIOT}.`);
      return;
    }
    const [tipoTercero, tipoOperacion, rfc] = campos;
    if (!TIPOS_TERCERO_VALIDOS.includes(tipoTercero)) errores.push(`Fila ${fila}: tipo de tercero inválido.`);
    if (!(OPERACIONES_POR_TERCERO[tipoTercero] ?? []).includes(tipoOperacion)) errores.push(`Fila ${fila}: tipo de operación inválido para el tercero.`);
    if (tipoTercero === '04' && !/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc)) errores.push(`Fila ${fila}: RFC inválido.`);
    if (tipoTercero === '15' && rfc !== 'XAXX010101000') errores.push(`Fila ${fila}: proveedor global debe llevar XAXX010101000.`);
    if (tipoTercero === '05' && (!campos[3] || !campos[4] || !campos[5])) errores.push(`Fila ${fila}: extranjero requiere ID fiscal, nombre y país.`);
    for (let n = 8; n <= 53; n++) {
      const valor = campos[n - 1];
      if (valor !== '' && !/^\d{1,14}$/.test(valor)) errores.push(`Fila ${fila}: campo ${n} no es entero/de 14 posiciones.`);
    }
    if (!['01', '02'].includes(campos[53])) errores.push(`Fila ${fila}: manifiesto inválido.`);
  });

  return { valido: errores.length === 0, registros: Math.max(0, lineas.length), errores };
}


