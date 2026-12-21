// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Memoria contable: reglas fijas e historial (Fase 1)
 * ---------------------------------------------------------------------------
 * El motor de clasificación asistida ya sabe usar `cuentaPorClave`, pero nadie
 * se lo entregaba. Este servicio conecta las dos fuentes de evidencia:
 *
 *  · REGLA FIJA (`cfdi_reglas_clasificacion`): el contador afirmó
 *    «este proveedor + esta clave van a esta cuenta». Manda sobre el historial.
 *  · HISTORIAL (`cfdi_historial_clasificacion`): última cuenta confirmada para
 *    la misma contraparte + clave, derivada de los conceptos ya aprobados.
 *
 * No aprueba ni contabiliza nada: solo resuelve qué cuenta proponer. La
 * aprobación sigue siendo humana y por concepto.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export type OrigenRegla = 'correccion_humana' | 'manual' | 'importacion';

export interface ReglaClasificacion {
  id: string;
  contraparteRfc: string;
  claveProdserv: string;
  cuentaId: string;
  origen: OrigenRegla;
  creadoEn: string;
}

export interface HistorialClasificacion {
  contraparteRfc: string;
  claveProdserv: string;
  cuentaId: string;
  usos: number;
  confirmadoEn: string | null;
}

const normalizarRfc = (rfc: string) => rfc.trim().toUpperCase();

/** Clave del mapa `contraparte + clave` usada por el motor puro. */
export function llaveProveedorClave(contraparteRfc: string, claveProdserv: string): string {
  return `${normalizarRfc(contraparteRfc)}|${claveProdserv}`;
}

/** Reglas fijas vigentes de la entidad (para mostrarlas y para proponer). */
export async function listarReglasClasificacion(
  organizationId: string,
  legalEntityId: string,
  filtros?: { claves?: string[]; contrapartes?: string[] },
): Promise<ReglaClasificacion[]> {
  const sb = getSupabase();
  let q = sb
    .from('cfdi_reglas_clasificacion')
    .select('id, contraparte_rfc, clave_prodserv, cuenta_id, origen, creado_en')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .eq('vigente', true);
  const claves = [...new Set(filtros?.claves ?? [])].filter((c) => /^\d{8}$/.test(c));
  if (claves.length > 0) q = q.in('clave_prodserv', claves);
  const contrapartes = [...new Set((filtros?.contrapartes ?? []).map(normalizarRfc))]
    .filter((r) => r.length >= 12 && r.length <= 13);
  if (contrapartes.length > 0) q = q.in('contraparte_rfc', contrapartes);
  const { data, error } = await q.order('creado_en', { ascending: false });
  if (error) throw new Error('Leyendo reglas de clasificación: ' + error.message);
  return (data ?? []).map((r) => ({
    id: String(r.id),
    contraparteRfc: String(r.contraparte_rfc),
    claveProdserv: String(r.clave_prodserv),
    cuentaId: String(r.cuenta_id),
    origen: r.origen as OrigenRegla,
    creadoEn: String(r.creado_en ?? ''),
  }));
}

/**
 * Crea o actualiza la regla `(entidad, contraparte, clave) → cuenta`.
 * Idempotente: corregir dos veces la misma combinación no duplica filas.
 */
export async function guardarReglaClasificacion(opts: {
  organizationId: string;
  legalEntityId: string;
  contraparteRfc: string;
  claveProdserv: string;
  cuentaId: string;
  origen?: OrigenRegla;
  creadoPor?: string | null;
}): Promise<{ id: string }> {
  const sb = getSupabase();
  const fila: Record<string, unknown> = {
    organization_id: opts.organizationId,
    legal_entity_id: opts.legalEntityId,
    contraparte_rfc: normalizarRfc(opts.contraparteRfc),
    clave_prodserv: opts.claveProdserv,
    cuenta_id: opts.cuentaId,
    origen: opts.origen ?? 'correccion_humana',
    vigente: true,
  };
  // No se pisa el autor original al re-guardar la misma regla.
  if (opts.creadoPor) fila.creado_por = opts.creadoPor;
  const { data, error } = await sb
    .from('cfdi_reglas_clasificacion')
    .upsert(fila, { onConflict: 'legal_entity_id,contraparte_rfc,clave_prodserv' })
    .select('id')
    .single();
  if (error) throw new Error('Guardando regla de clasificación: ' + error.message);
  return { id: String(data.id) };
}

/** Borra una regla (el historial ya confirmado no se toca). */
export async function eliminarReglaClasificacion(
  organizationId: string,
  id: string,
): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb
    .from('cfdi_reglas_clasificacion')
    .delete()
    .eq('organization_id', organizationId)
    .eq('id', id);
  if (error) throw new Error('Borrando regla de clasificación: ' + error.message);
}

/**
 * Historial de la última cuenta confirmada por contraparte + clave.
 * Se acota a las claves y contrapartes que interesan para no traer la tabla
 * completa. La vista ya respeta RLS (security_invoker).
 */
export async function consultarHistorialClasificacion(opts: {
  organizationId: string;
  legalEntityId: string;
  claves: string[];
  contrapartes: string[];
}): Promise<HistorialClasificacion[]> {
  const claves = [...new Set(opts.claves)].filter((c) => /^\d{8}$/.test(c));
  if (claves.length === 0) return [];
  const contrapartes = [...new Set(opts.contrapartes.map(normalizarRfc))]
    .filter((r) => r.length >= 12 && r.length <= 13);
  const sb = getSupabase();
  let q = sb
    .from('cfdi_historial_clasificacion')
    .select('contraparte_rfc, clave_prodserv, cuenta_id, usos, cuenta_confirmado_en')
    .eq('organization_id', opts.organizationId)
    .eq('legal_entity_id', opts.legalEntityId)
    .in('clave_prodserv', claves);
  if (contrapartes.length > 0) q = q.in('contraparte_rfc', contrapartes);
  const { data, error } = await q;
  if (error) throw new Error('Leyendo historial de clasificación: ' + error.message);
  return (data ?? []).map((h) => ({
    contraparteRfc: String(h.contraparte_rfc),
    claveProdserv: String(h.clave_prodserv),
    cuentaId: String(h.cuenta_id),
    usos: Number(h.usos ?? 0),
    confirmadoEn: h.cuenta_confirmado_en ? String(h.cuenta_confirmado_en) : null,
  }));
}
