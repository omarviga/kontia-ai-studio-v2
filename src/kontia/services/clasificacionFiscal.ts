/**
 * KONTIA — Clasificación fiscal de conceptos contra el catálogo oficial del SAT
 * ---------------------------------------------------------------------------
 * Separa DOS procesos que antes estaban mezclados:
 *
 *   A. CLASIFICACIÓN del concepto (¿qué dice el catálogo oficial?)
 *   B. VALIDACIÓN de la retención (¿qué regla fiscal aplica y con qué tasa?)
 *
 * POR QUÉ SE SEPARAN
 *
 * La versión anterior clasificaba por el prefijo numérico de la ClaveProdServ
 * (≥ 70 = servicio) o por palabras de la descripción. Produjo un falso positivo de
 * $2,298.85:
 *
 *   clave 26131507 · CFDI decía «SERVICIO DE MANTTO DE MODULOS SOLARES»
 *   catálogo oficial: «Centrales de energía solar»  → es un BIEN
 *
 * El prefijo 26 es de bienes y la palabra «SERVICIO» engañó a la heurística.
 * Ninguna de las dos señales es autoridad: la autoridad es el catálogo.
 *
 * LO QUE EL CATÁLOGO NO DA
 *
 * El XSD oficial del SAT (5,984,046 bytes, 52,747 claves) tiene las claves y, vía
 * fuente derivada, las descripciones. NO tiene ningún atributo que distinga bien de
 * servicio. Por eso `naturaleza` sólo puede venir de `sat_clave_clasificacion`, que
 * es una revisión documentada. Si no está, el estado es `classification_pending`:
 * no se inventa.
 *
 * TRES EJES INDEPENDIENTES
 *
 *   1. clasificación del concepto   (¿qué es?)
 *   2. estado de la retención       (¿hay obligación calculable?)
 *   3. corrección documental        (¿el CFDI debe corregirse y es viable?)
 *
 * Se mantienen separados a propósito: una factura puede tener la clasificación
 * resuelta y la retención pendiente, o al revés.
 */
import { getSupabase } from '@/kontia/lib/supabase';

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------
export type EstadoClasificacion =
  | 'catalog_match'
  | 'catalog_key_invalid'
  | 'classification_pending'
  | 'description_mismatch'
  | 'classification_confirmed';

export type Naturaleza = 'bien' | 'servicio' | 'indeterminado';

export type EstadoRetencion = 'pendiente' | 'calculada' | 'no_aplica' | 'requiere_revision';

export type ViabilidadCorreccion =
  | 'requiere_validacion'
  | 'viable'
  | 'no_viable'
  | 'no_procede'
  | 'requiere_receptor'
  | 'documentada';

export type AccionSugerida =
  | 'revision'
  | 'correccion_documental'
  | 'regularizacion_retencion'
  | 'sin_accion';

export interface ConceptoClasificado {
  clave: string;
  descripcion_cfdi: string;
  descripcion_catalogo: string | null;
  catalogo_version: string | null;
  estado: EstadoClasificacion;
  /** Sólo se llena si hay clasificación revisada de la clave, o confirmación humana. */
  naturaleza: Naturaleza;
  /** De dónde salió la naturaleza. */
  origen_naturaleza: 'catalogo_no_la_define' | 'clave_clasificada' | 'revision_documento';
  /** Subtipo confirmado del concepto, para que `profesional` no atrape `comercial`. */
  subtipo?: string | null;
  /** Jaccard entre descripción del CFDI y del catálogo. Métrica, no veredicto. */
  similitud: number;
  nota: string;
}

export interface ReglaRetencion {
  codigo: string;
  impuesto: 'ISR' | 'IVA';
  naturaleza_concepto: 'bien' | 'servicio' | 'cualquiera';
  /** Subclasificación (profesional, arrendamiento, autotransporte, comercial, bien). NULL = cualquiera. */
  subtipo_concepto?: string | null;
  regimen_emisor: string | null;
  tipo_persona_emisor: 'fisica' | 'moral' | 'cualquiera';
  tipo_persona_receptor: 'fisica' | 'moral' | 'cualquiera';
  base_calculo: 'importe_concepto' | 'iva_concepto';
  tasa: number;
  fundamento: string;
  vigencia_desde: string;
  vigencia_hasta: string | null;
  estado: 'borrador' | 'revisada' | 'aprobada' | 'retirada';
}

export interface ResultadoRetencion {
  regla: string;
  impuesto: 'ISR' | 'IVA';
  estado: EstadoRetencion;
  /** Importe que el motor DETECTA. NO es una deuda determinada. */
  importe_observado: number;
  /** Importe exigible: sólo cuando una regla aprobada y vigente lo determinó. */
  importe_exigible: number | null;
  fundamento: string;
  motivo: string;
}

export interface HallazgoClasificacion {
  uuid: string;
  emisor_rfc: string;
  emisor_nombre: string;
  emisor_regimen?: string;
  concepto: ConceptoClasificado;
  resultado_retencion: ResultadoRetencion[];
  accion: AccionSugerida;
  viabilidad: ViabilidadCorreccion;
  motivo: string;
}

// ---------------------------------------------------------------------------
// A. CATÁLOGO
// ---------------------------------------------------------------------------
export interface EntradaCatalogo {
  clave: string;
  descripcion: string | null;
  catalogo_version: string;
}

/** Consulta el catálogo oficial para un conjunto de claves. */
export async function consultarCatalogo(claves: string[]): Promise<Map<string, EntradaCatalogo>> {
  const unicas = [...new Set(claves.filter((c) => /^\d{8}$/.test(c)))];
  const mapa = new Map<string, EntradaCatalogo>();
  if (unicas.length === 0) return mapa;

  const supabase = getSupabase();
  // Se consulta en lotes por si el `in` supera el límite práctico de la URL.
  const LOTE = 400;
  for (let i = 0; i < unicas.length; i += LOTE) {
    const lote = unicas.slice(i, i + LOTE);
    const { data, error } = await supabase
      .from('sat_clave_prodserv')
      .select('clave, descripcion, catalogo_version')
      .in('clave', lote);
    if (error) throw new Error(`Consultando el catálogo SAT: ${error.message}`);
    for (const fila of data ?? []) {
      mapa.set(String(fila.clave), {
        clave: String(fila.clave),
        descripcion: (fila.descripcion as string | null) ?? null,
        catalogo_version: String(fila.catalogo_version),
      });
    }
  }
  return mapa;
}

/** Clasificación complementaria revisada, por clave. */
export async function consultarClasificaciones(claves: string[]): Promise<Map<string, Naturaleza>> {
  const unicas = [...new Set(claves.filter((c) => /^\d{8}$/.test(c)))];
  const mapa = new Map<string, Naturaleza>();
  if (unicas.length === 0) return mapa;

  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('sat_clave_clasificacion')
    .select('clave, naturaleza, vigente_hasta')
    .in('clave', unicas);
  if (error) throw new Error(`Consultando la clasificación de claves: ${error.message}`);

  const hoy = new Date().toISOString().slice(0, 10);
  for (const fila of data ?? []) {
    const hasta = fila.vigente_hasta as string | null;
    // Una clasificación vencida no se aplica: quedaría como pending.
    if (hasta && hasta < hoy) continue;
    mapa.set(String(fila.clave), fila.naturaleza as Naturaleza);
  }
  return mapa;
}

// ---------------------------------------------------------------------------
// A-bis. Clasificar un concepto
// ---------------------------------------------------------------------------
/** Normaliza para comparar descripciones: minúsculas, sin acentos ni signos. */
export function normalizarTexto(texto: string): string {
  return (texto ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Similitud de Jaccard entre dos descripciones, en [0, 1].
 *
 * Se normaliza (minúsculas, sin acentos ni signos), se tokeniza y se calcula
 * `|intersección| / |unión|`.
 *
 * ⚠️ ES UNA MÉTRICA, NO UN VEREDICTO. Medido sobre los 278 conceptos reales:
 *
 *     Jaccard < 0.30 → 273 de 278 (98.2 %)   ·   Jaccard = 0 → 260 (93.5 %)
 *
 * El catálogo describe CATEGORÍAS («Filtros»), el CFDI describe ARTÍCULOS
 * («FILTRO DESHIDRATADOR VAL-22 1/4" SOLDAR CA»). Su vocabulario casi nunca coincide
 * y eso es lo normal. Usar el umbral como veredicto marcaría el 98 % del padrón.
 *
 * Tampoco se arregla con stemming: «solar»/«solares» comparten raíz, así que un
 * detector por raíces CONSISTENTARÍA el caso real de Cynthia (falso negativo) y
 * seguiría marcando «GAS ERKA» (falso positivo). La similitud léxica no separa el
 * caso verdadero de los falsos.
 *
 * Sirve para PRIORIZAR la revisión (ordenar por esta columna), no para decidir.
 */
export function similitudDescripcion(descripcionA: string, descripcionB: string | null): number {
  if (!descripcionB) return 1;
  const a = normalizarTexto(descripcionA);
  const b = normalizarTexto(descripcionB);
  if (!a || !b) return 1;
  if (a === b) return 1;

  const tokensA = new Set(a.split(' ').filter((p) => p.length >= 3));
  const tokensB = new Set(b.split(' ').filter((p) => p.length >= 3));
  if (tokensA.size === 0 || tokensB.size === 0) return 1;

  let interseccion = 0;
  for (const t of tokensA) if (tokensB.has(t)) interseccion++;
  const union = tokensA.size + tokensB.size - interseccion;
  return union === 0 ? 1 : interseccion / union;
}

/**
 * ¿La descripción del CFDI contradice la del catálogo?
 *
 * @deprecated Por sí sola NO es un criterio fiscal: marca el 98 % de los conceptos
 * reales. Usar `similitudDescripcion` como métrica de priorización y exigir además
 * evidencia revisada antes de declarar `description_mismatch`.
 */
export function descripcionDiscrepante(
  descripcionCfdi: string,
  descripcionCatalogo: string | null
): boolean {
  return similitudDescripcion(descripcionCfdi, descripcionCatalogo) < 0.3;
}

/**
 * Clasifica un concepto.
 *
 * @param naturalezaConfirmada Confirmación HUMANA de la operación real para este
 *   documento. No reclasifica la clave para todos; sólo documenta este comprobante.
 */
export function clasificarConcepto(
  concepto: { clave_prodserv: string; descripcion: string },
  catalogo: Map<string, EntradaCatalogo>,
  clasificaciones: Map<string, Naturaleza>,
  naturalezaConfirmada?: Naturaleza
): ConceptoClasificado {
  const clave = (concepto.clave_prodserv ?? '').trim();
  const entrada = catalogo.get(clave);

  const base = {
    clave,
    descripcion_cfdi: concepto.descripcion ?? '',
    descripcion_catalogo: entrada?.descripcion ?? null,
    catalogo_version: entrada?.catalogo_version ?? null,
  };

  if (!entrada) {
    return {
      ...base,
      // Sin entrada en el catálogo no hay descripción oficial con qué comparar.
      similitud: 1,
      estado: 'catalog_key_invalid',
      naturaleza: 'indeterminado',
      origen_naturaleza: 'catalogo_no_la_define',
      nota:
        'La clave NO existe en el catálogo oficial del SAT. Puede ser un error de ' +
        'captura del emisor: no se deduce nada sobre la naturaleza de la operación.',
    };
  }

  const similitud = similitudDescripcion(base.descripcion_cfdi, base.descripcion_catalogo);
  // La similitud baja sólo cuenta como discrepancia SI hay evidencia revisada.
  // Sin ella, 98 % de los conceptos reales darían «mismatch» (medido), y una alarma
  // que salta siempre no es una alarma.
  const discrepanteConEvidencia = similitud < 0.3;

  // La naturaleza sólo puede venir de: revisión del documento (humana) o
  // clasificación revisada de la clave. NUNCA del prefijo ni de palabras.
  if (naturalezaConfirmada) {
    return {
      ...base,
      similitud,
      estado: discrepanteConEvidencia ? 'description_mismatch' : 'classification_confirmed',
      naturaleza: naturalezaConfirmada,
      origen_naturaleza: 'revision_documento',
      nota: discrepanteConEvidencia
        ? `La operación se confirmó como ${naturalezaConfirmada} por revisión, pero la ` +
          'clave declarada describe otra cosa. Se conserva la clave original.'
        : `Operación confirmada como ${naturalezaConfirmada} por revisión documentada.`,
    };
  }

  const naturalezaClave = clasificaciones.get(clave);
  if (naturalezaClave) {
    return {
      ...base,
      similitud,
      estado: discrepanteConEvidencia ? 'description_mismatch' : 'classification_confirmed',
      naturaleza: naturalezaClave,
      origen_naturaleza: 'clave_clasificada',
      nota: discrepanteConEvidencia
        ? `La clave está clasificada como ${naturalezaClave}, pero la descripción del ` +
          'CFDI no se parece a la del catálogo: revisar.'
        : `Clave clasificada como ${naturalezaClave} por revisión documentada.`,
    };
  }

  // Sin evidencia revisada, la única conclusión honesta es «pendiente». No se
  // declara discrepancia basándose sólo en vocabulario.
  return {
    ...base,
    similitud,
    estado: 'classification_pending',
    naturaleza: 'indeterminado',
    origen_naturaleza: 'catalogo_no_la_define',
    nota:
      'El catálogo no distingue bien de servicio y la clave no tiene clasificación ' +
      'revisada. Pendiente de clasificación: no se calcula retención. ' +
      `(Similitud de descripciones: ${similitud.toFixed(2)} — métrica de priorización, ` +
      'no un veredicto.)',
  };
}

// ---------------------------------------------------------------------------
// B. VALIDACIÓN DE RETENCIONES con reglas aprobadas
// ---------------------------------------------------------------------------
/** ¿La regla está vigente en una fecha? */
export function reglaVigente(regla: ReglaRetencion, fecha: string): boolean {
  const f = fecha.slice(0, 10);
  if (f < regla.vigencia_desde) return false;
  if (regla.vigencia_hasta && f > regla.vigencia_hasta) return false;
  return true;
}

export function tipoPersona(rfc: string): 'fisica' | 'moral' {
  return (rfc ?? '').trim().length === 13 ? 'fisica' : 'moral';
}

/**
 * Evalúa las retenciones aplicables a un concepto ya clasificado.
 *
 * REGLA DE ORO: sólo se calcula con reglas en estado `aprobada` y vigentes. Si no
 * hay regla aprobada para la combinación, el estado es `requiere_revision` y
 * `importe_exigible` queda en NULL. Nunca se inventa una tasa.
 */
export function evaluarRetencionesConcepto(params: {
  concepto: ConceptoClasificado;
  importe: number;
  ivaImporte: number;
  emisorRfc: string;
  emisorRegimen?: string;
  receptorRfc: string;
  fecha: string;
  reglas: ReglaRetencion[];
}): ResultadoRetencion[] {
  const { concepto, importe, ivaImporte, emisorRfc, emisorRegimen, receptorRfc, fecha, reglas } =
    params;
  const resultados: ResultadoRetencion[] = [];

  // Sin naturaleza confirmada no se evalúa ninguna retención.
  if (concepto.naturaleza === 'indeterminado') {
    return [
      {
        regla: 'SIN-CLASIFICACION',
        impuesto: 'IVA',
        estado: 'pendiente',
        importe_observado: 0,
        importe_exigible: null,
        fundamento: '',
        motivo:
          'La naturaleza del concepto no está determinada. No se calcula retención: ' +
          'afirmarla o descartarla sin clasificación sería inventar una obligación.',
      },
    ];
  }

  const tipoEmisor = tipoPersona(emisorRfc);
  const tipoReceptor = tipoPersona(receptorRfc);

  // Candidatas: misma naturaleza (o `cualquiera`, que cubre RESICO ISR sobre
  // bienes), misma base disponible y tipo de persona. Si la regla declara un
  // `subtipo_concepto`, debe coincidir con el subtipo del concepto: así una
  // regla `profesional` no atrapa un servicio `comercial`.
  const candidatas = reglas.filter(
    (r) =>
      (r.naturaleza_concepto === concepto.naturaleza || r.naturaleza_concepto === 'cualquiera') &&
      r.tipo_persona_emisor === tipoEmisor &&
      r.tipo_persona_receptor === tipoReceptor &&
      (!r.regimen_emisor || r.regimen_emisor === (emisorRegimen ?? '')) &&
      (!r.subtipo_concepto || r.subtipo_concepto === (concepto.subtipo ?? null))
  );

  for (const regla of candidatas) {
    const baseCalculo = regla.base_calculo === 'iva_concepto' ? ivaImporte : importe;

    // Sin base, no hay importe ni evaluación posible.
    if (baseCalculo <= 0) continue;

    const aprobada = regla.estado === 'aprobada';
    const vigente = reglaVigente(regla, fecha);

    if (aprobada && vigente) {
      const exigible = Math.round(baseCalculo * regla.tasa * 100) / 100;
      resultados.push({
        regla: regla.codigo,
        impuesto: regla.impuesto,
        estado: 'calculada',
        importe_observado: exigible,
        importe_exigible: exigible,
        fundamento: regla.fundamento,
        motivo: `Regla aprobada y vigente: ${(regla.tasa * 100).toFixed(2)} % sobre $${baseCalculo.toFixed(2)}.`,
      });
    } else {
      resultados.push({
        regla: regla.codigo,
        impuesto: regla.impuesto,
        estado: 'requiere_revision',
        importe_observado: Math.round(baseCalculo * regla.tasa * 100) / 100,
        importe_exigible: null,
        fundamento: regla.fundamento,
        motivo: !aprobada
          ? `La regla ${regla.codigo} está en estado «${regla.estado}»: no está aprobada. ` +
            'Se informa el importe observado, pero no se determina obligación.'
          : `La regla ${regla.codigo} no está vigente en la fecha ${fecha.slice(0, 10)}.`,
      });
    }
  }

  // Naturaleza resuelta pero ninguna regla aprobada: se dice, no se calla.
  if (resultados.length === 0) {
    resultados.push({
      regla: 'SIN-REGLA',
      impuesto: 'IVA',
      estado: 'requiere_revision',
      importe_observado: 0,
      importe_exigible: null,
      fundamento: '',
      motivo:
        `No hay regla aprobada para ${concepto.naturaleza} con emisor ${tipoEmisor} ` +
        `(régimen ${emisorRegimen ?? '?'}) y receptor ${tipoReceptor}. Requiere criterio fiscal.`,
    });
  }

  return resultados;
}

// ---------------------------------------------------------------------------
// Corrección documental
// ---------------------------------------------------------------------------
/**
 * Determina la acción sugerida y su viabilidad.
 *
 * LA VIABILIDAD NO SE DEDUCE DEL EJERCICIO FISCAL. Depende de la fecha, del estado
 * del CFDI, de si la declaración está presentada y de las reglas de cancelación.
 * El punto de partida es siempre `requiere_validacion`: sólo una evaluación
 * documentada lo convierte en `viable`, `no_viable` o `no_procede`.
 */
export function determinarAccion(params: {
  concepto: ConceptoClasificado;
  hayRetencionCalculada: boolean;
}): { accion: AccionSugerida; viabilidad: ViabilidadCorreccion; motivo: string } {
  const { concepto, hayRetencionCalculada } = params;

  // Clave inexistente o descripción contradictoria: el documento debe revisarse.
  if (concepto.estado === 'catalog_key_invalid') {
    return {
      accion: 'revision',
      viabilidad: 'requiere_validacion',
      motivo:
        'La clave declarada no existe en el catálogo oficial. Antes de concluir nada, ' +
        'verificar si fue un error de captura del emisor.',
    };
  }

  if (concepto.estado === 'description_mismatch') {
    return {
      accion: 'correccion_documental',
      viabilidad: 'requiere_validacion',
      motivo:
        'La descripción del CFDI no corresponde a la clave del catálogo. Evaluar si debe ' +
        'corregirse el documento. La viabilidad depende de la fecha, del estado del CFDI y ' +
        'de las reglas de cancelación aplicables: no se deduce por el ejercicio fiscal.',
    };
  }

  if (hayRetencionCalculada) {
    return {
      accion: 'revision',
      viabilidad: 'requiere_validacion',
      motivo: 'Hay una retención determinada por regla aprobada; revisar que se haya aplicado.',
    };
  }

  return {
    accion: 'sin_accion',
    viabilidad: 'no_procede',
    motivo: 'Sin hallazgos que requieran acción.',
  };
}
