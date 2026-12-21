// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Carta Porte 3.1: orquestación con Supabase
 * ---------------------------------------------------------------------------
 * Rastreo y validación de los CFDI ya importados. NO timbra CFDI (ADR-001),
 * NO presenta nada al SAT y NO contabiliza nada: v1 sólo analiza y persiste
 * el resultado para no re-descargar el XML en cada listado.
 *
 * El XML completo vive en Storage (bucket privado `expense-documents`, ruta
 * `{organizationId}/{legalEntityId}/{xml_hash}.xml`, escrita por
 * `savePreparedInvoice`); `xml_storage_path` en `cfdi_documents` guarda esa
 * ruta. El análisis se persiste en `carta_porte_analisis` (+ detalle en
 * `carta_porte_hallazgos`) y se re-analiza cuando cambia el `xml_hash`.
 *
 * Hallazgo de la auditoría: el CFDI de traslado es tipo T y hoy está
 * excluido de la UI de facturas (FacturasEmitidasPage filtra I/E y
 * `prepareInvoiceXml` rechaza tipos distintos de I/E). Este módulo consulta
 * `cfdi_documents` DIRECTAMENTE para tipos I y T con su propia consulta y
 * NO modifica esos filtros. La importación de tipo T por UI queda fuera de
 * v1 (ver docs/CARTA-PORTE.md).
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { parseCartaPorteXml } from '@/kontia/services/cartaPorteParser';
import { validarCartaPorte, type EstadoCartaPorte, type HallazgoCartaPorte } from '@/kontia/services/cartaPorteValidacion';

// La página importa el tipo desde este servicio; se reexporta para no duplicarlo.
export type { EstadoCartaPorte } from '@/kontia/services/cartaPorteValidacion';

export interface CfdiCartaPorte {
  id: string;
  organizationId: string;
  legalEntityId: string;
  uuid: string;
  tipoCfdi: 'I' | 'T';
  issueDate: string;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  receiverName: string;
  total: number;
  currency: string;
  xmlStoragePath: string | null;
  xmlHash: string | null;
}

export interface AnalisisCartaPorte {
  id: string;
  cfdiDocumentId: string;
  cfdiUuid: string;
  tipoCfdi: 'I' | 'T';
  versionCartaPorte: string | null;
  idccp: string | null;
  transpInternac: string | null;
  estado: EstadoCartaPorte;
  errores: number;
  advertencias: number;
  pesoBrutoTotal: number | null;
  numMercancias: number | null;
  totalDistRec: number | null;
  medios: string[];
  xmlHash: string | null;
  analizadoEn: string;
  hallazgos: HallazgoCartaPorte[];
}

/** Fila lista para la pantalla: CFDI + su análisis (si ya se analizó). */
export interface FilaCartaPorte {
  cfdi: CfdiCartaPorte;
  analisis: AnalisisCartaPorte | null;
}

export interface FiltrosCartaPorte {
  legalEntityId?: string | null;
  desde?: string | null;
  hasta?: string | null;
  tipoCfdi?: 'I' | 'T' | null;
  estado?: EstadoCartaPorte | 'pendiente' | null;
}

function mapearCfdi(r: Record<string, unknown>): CfdiCartaPorte {
  return {
    id: String(r.id),
    organizationId: String(r.organization_id),
    legalEntityId: String(r.legal_entity_id),
    uuid: String(r.uuid),
    tipoCfdi: String(r.cfdi_type) as 'I' | 'T',
    issueDate: String(r.issue_date ?? ''),
    issuerRfc: String(r.issuer_rfc ?? ''),
    issuerName: String(r.issuer_name ?? ''),
    receiverRfc: String(r.receiver_rfc ?? ''),
    receiverName: String(r.receiver_name ?? ''),
    total: Number(r.total_amount ?? 0),
    currency: String(r.currency ?? ''),
    xmlStoragePath: r.xml_storage_path ? String(r.xml_storage_path) : null,
    xmlHash: r.xml_hash ? String(r.xml_hash) : null,
  };
}

function mapearAnalisis(r: Record<string, unknown>, hallazgos: HallazgoCartaPorte[]): AnalisisCartaPorte {
  return {
    id: String(r.id),
    cfdiDocumentId: String(r.cfdi_document_id),
    cfdiUuid: String(r.cfdi_uuid),
    tipoCfdi: String(r.tipo_cfdi) as 'I' | 'T',
    versionCartaPorte: r.version_carta_porte ? String(r.version_carta_porte) : null,
    idccp: r.idccp ? String(r.idccp) : null,
    transpInternac: r.transp_internac ? String(r.transp_internac) : null,
    estado: String(r.estado) as EstadoCartaPorte,
    errores: Number(r.errores ?? 0),
    advertencias: Number(r.advertencias ?? 0),
    pesoBrutoTotal: r.peso_bruto_total === null || r.peso_bruto_total === undefined ? null : Number(r.peso_bruto_total),
    numMercancias: r.num_mercancias === null || r.num_mercancias === undefined ? null : Number(r.num_mercancias),
    totalDistRec: r.total_dist_rec === null || r.total_dist_rec === undefined ? null : Number(r.total_dist_rec),
    medios: Array.isArray(r.medios) ? (r.medios as unknown[]).map(String) : [],
    xmlHash: r.xml_hash ? String(r.xml_hash) : null,
    analizadoEn: String(r.analizado_en ?? ''),
    hallazgos,
  };
}

async function listarAnalisisPorCfdi(
  organizationId: string,
  cfdiIds: string[],
): Promise<Map<string, AnalisisCartaPorte>> {
  const mapa = new Map<string, AnalisisCartaPorte>();
  if (cfdiIds.length === 0) return mapa;
  const sb = getSupabase();
  const { data, error } = await sb
    .from('carta_porte_analisis')
    .select('*')
    .eq('organization_id', organizationId)
    .in('cfdi_document_id', cfdiIds);
  if (error) throw new Error('Listando análisis de Carta Porte: ' + error.message);
  const analisis = data ?? [];
  const ids = analisis.map((a) => String((a as Record<string, unknown>).id));
  let hallazgosPorAnalisis = new Map<string, HallazgoCartaPorte[]>();
  if (ids.length > 0) {
    const { data: hall, error: hallError } = await sb
      .from('carta_porte_hallazgos')
      .select('analisis_id,codigo,severidad,mensaje,ruta')
      .in('analisis_id', ids)
      .order('codigo');
    if (hallError) throw new Error('Listando hallazgos de Carta Porte: ' + hallError.message);
    for (const h of hall ?? []) {
      const row = h as Record<string, unknown>;
      const lista = hallazgosPorAnalisis.get(String(row.analisis_id)) ?? [];
      lista.push({
        codigo: String(row.codigo),
        severidad: String(row.severidad) as HallazgoCartaPorte['severidad'],
        mensaje: String(row.mensaje),
        ruta: row.ruta ? String(row.ruta) : null,
      });
      hallazgosPorAnalisis.set(String(row.analisis_id), lista);
    }
  }
  for (const a of analisis) {
    const row = a as Record<string, unknown>;
    mapa.set(
      String(row.cfdi_document_id),
      mapearAnalisis(row, hallazgosPorAnalisis.get(String(row.id)) ?? []),
    );
  }
  return mapa;
}

/**
 * Lista CFDI de tipo I y T con su análisis (si existe). La consulta va
 * directa a `cfdi_documents`: la UI de facturas filtra I/E y no se toca.
 */
export async function listarCfdisCartaPorte(
  organizationId: string,
  filtros: FiltrosCartaPorte = {},
): Promise<FilaCartaPorte[]> {
  const sb = getSupabase();
  let q = sb
    .from('cfdi_documents')
    .select(
      'id,organization_id,legal_entity_id,uuid,cfdi_type,issue_date,issuer_rfc,issuer_name,receiver_rfc,receiver_name,total_amount,currency,xml_storage_path,xml_hash',
    )
    .eq('organization_id', organizationId)
    .in('cfdi_type', ['I', 'T'])
    .order('issue_date', { ascending: false })
    .limit(500);
  if (filtros.legalEntityId) q = q.eq('legal_entity_id', filtros.legalEntityId);
  if (filtros.tipoCfdi) q = q.eq('cfdi_type', filtros.tipoCfdi);
  if (filtros.desde) q = q.gte('issue_date', filtros.desde);
  if (filtros.hasta) q = q.lte('issue_date', filtros.hasta + 'T23:59:59');
  const { data, error } = await q;
  if (error) throw new Error('Listando CFDI I/T: ' + error.message);
  const cfdis = (data ?? []).map((r) => mapearCfdi(r as Record<string, unknown>));
  const analisis = await listarAnalisisPorCfdi(
    organizationId,
    cfdis.map((c) => c.id),
  );
  let filas: FilaCartaPorte[] = cfdis.map((cfdi) => ({ cfdi, analisis: analisis.get(cfdi.id) ?? null }));
  if (filtros.estado === 'pendiente') {
    filas = filas.filter((f) => !f.analisis || f.analisis.xmlHash !== f.cfdi.xmlHash);
  } else if (filtros.estado) {
    filas = filas.filter((f) => f.analisis?.estado === filtros.estado);
  }
  return filas;
}

/** Descarga el XML completo desde el bucket privado `expense-documents`. */
export async function descargarXmlCfdi(xmlStoragePath: string): Promise<string> {
  const { data, error } = await getSupabase().storage.from('expense-documents').download(xmlStoragePath);
  if (error || !data) throw new Error('Descargando el XML del CFDI: ' + (error?.message ?? 'sin datos'));
  return await data.text();
}

async function usuarioActualId(): Promise<string> {
  const { data, error } = await getSupabase().auth.getUser();
  if (error || !data.user) throw new Error('No hay sesión activa para analizar el CFDI.');
  return data.user.id;
}

/**
 * Analiza un CFDI: descarga su XML, lo parsea, lo valida (V1–V30) y persiste
 * el resultado (upsert por cfdi_document_id; los hallazgos se reemplazan).
 * Si el CFDI no tiene XML en Storage, no se persiste nada y se informa.
 */
export async function analizarCfdi(cfdi: CfdiCartaPorte): Promise<AnalisisCartaPorte> {
  if (!cfdi.xmlStoragePath) {
    throw new Error(`El CFDI ${cfdi.uuid} no tiene XML en Storage (xml_storage_path vacío): no se puede analizar.`);
  }
  const xml = await descargarXmlCfdi(cfdi.xmlStoragePath);
  const parseo = parseCartaPorteXml(xml);
  const resultado = validarCartaPorte(parseo);
  const cp = parseo.cartaPorte;
  const sb = getSupabase();
  const usuarioId = await usuarioActualId();
  const fila = {
    organization_id: cfdi.organizationId,
    legal_entity_id: cfdi.legalEntityId,
    cfdi_document_id: cfdi.id,
    cfdi_uuid: cfdi.uuid,
    tipo_cfdi: cfdi.tipoCfdi,
    version_carta_porte: cp?.version ?? null,
    idccp: cp?.idccp ?? null,
    transp_internac: cp?.transpInternac ?? null,
    estado: resultado.estado,
    errores: resultado.errores,
    advertencias: resultado.advertencias,
    peso_bruto_total: cp?.pesoBrutoTotal ?? null,
    num_mercancias: cp ? cp.mercancias.length : null,
    total_dist_rec: cp?.totalDistRec ?? null,
    medios: cp ? cp.medios.map((m) => m.tipo) : [],
    xml_hash: cfdi.xmlHash,
    analizado_en: new Date().toISOString(),
    analizado_por: usuarioId,
  };
  const { data, error } = await sb
    .from('carta_porte_analisis')
    .upsert(fila, { onConflict: 'cfdi_document_id' })
    .select('id')
    .single();
  if (error || !data) throw new Error('Guardando el análisis de Carta Porte: ' + (error?.message ?? 'sin datos'));
  const analisisId = String((data as Record<string, unknown>).id);
  const { error: delError } = await sb.from('carta_porte_hallazgos').delete().eq('analisis_id', analisisId);
  if (delError) throw new Error('Limpiando hallazgos previos: ' + delError.message);
  if (resultado.hallazgos.length > 0) {
    const { error: insError } = await sb.from('carta_porte_hallazgos').insert(
      resultado.hallazgos.map((h) => ({
        analisis_id: analisisId,
        codigo: h.codigo,
        severidad: h.severidad,
        mensaje: h.mensaje,
        ruta: h.ruta,
      })),
    );
    if (insError) throw new Error('Guardando hallazgos de Carta Porte: ' + insError.message);
  }
  return {
    id: analisisId,
    cfdiDocumentId: cfdi.id,
    cfdiUuid: cfdi.uuid,
    tipoCfdi: cfdi.tipoCfdi,
    versionCartaPorte: fila.version_carta_porte,
    idccp: fila.idccp,
    transpInternac: fila.transp_internac,
    estado: resultado.estado,
    errores: resultado.errores,
    advertencias: resultado.advertencias,
    pesoBrutoTotal: fila.peso_bruto_total,
    numMercancias: fila.num_mercancias,
    totalDistRec: fila.total_dist_rec,
    medios: fila.medios,
    xmlHash: fila.xml_hash,
    analizadoEn: fila.analizado_en,
    hallazgos: resultado.hallazgos,
  };
}

/**
 * Analiza los CFDI I/T sin análisis o con XML cambiado (xml_hash distinto
 * del persistido). Devuelve cuántos se analizaron y cuántos fallaron.
 */
export async function analizarPendientes(
  organizationId: string,
  filtros: FiltrosCartaPorte = {},
): Promise<{ analizados: number; fallidos: Array<{ uuid: string; error: string }> }> {
  const filas = await listarCfdisCartaPorte(organizationId, { ...filtros, estado: 'pendiente' });
  let analizados = 0;
  const fallidos: Array<{ uuid: string; error: string }> = [];
  for (const fila of filas) {
    try {
      await analizarCfdi(fila.cfdi);
      analizados++;
    } catch (e) {
      fallidos.push({ uuid: fila.cfdi.uuid, error: (e as Error).message });
    }
  }
  return { analizados, fallidos };
}

// ---------------------------------------------------------------------------
// Filas de reporte (CSV con exportarReporte)
// ---------------------------------------------------------------------------
export function filasReporteCartaPorte(filas: FilaCartaPorte[]): Array<Array<string | number>> {
  const encabezado = [
    'UUID',
    'Tipo',
    'Fecha emisión',
    'Emisor RFC',
    'Receptor RFC',
    'Total',
    'Moneda',
    'Estado',
    'Errores',
    'Advertencias',
    'IdCCP',
    'Transp. internac.',
    'Peso bruto total',
    'Núm. mercancías',
    'Dist. total rec.',
    'Medios',
    'Analizado en',
  ];
  const cuerpo: Array<Array<string | number>> = [encabezado];
  for (const f of filas) {
    const a = f.analisis;
    cuerpo.push([
      f.cfdi.uuid,
      f.cfdi.tipoCfdi,
      f.cfdi.issueDate.slice(0, 10),
      f.cfdi.issuerRfc,
      f.cfdi.receiverRfc,
      f.cfdi.total,
      f.cfdi.currency,
      a ? a.estado : 'pendiente',
      a ? a.errores : '',
      a ? a.advertencias : '',
      a?.idccp ?? '',
      a?.transpInternac ?? '',
      a?.pesoBrutoTotal ?? '',
      a?.numMercancias ?? '',
      a?.totalDistRec ?? '',
      a ? a.medios.join(' + ') : '',
      a ? a.analizadoEn.slice(0, 19).replace('T', ' ') : '',
    ]);
  }
  return cuerpo;
}
