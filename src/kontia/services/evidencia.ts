/**
 * KONTIA — Expediente de evidencia (materialidad)
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * El CFDI prueba que una factura se EMITIÓ. No prueba que el servicio se PRESTÓ. El
 * Art. 27 LISR exige acreditar la materialidad de la operación: contrato, orden de
 * servicio, reporte, entregable, correo, acuse. Sin eso, la deducción es vulnerable.
 *
 * La tabla `cfdi_evidence` existía desde la migración 0020 con RLS completa y **cero
 * filas**: nadie podía capturar evidencia, así que `validarMaterialidad()` nunca tenía
 * qué evaluar y las reglas MAT-01/02/03 no se emitían.
 *
 * TIPOS VÁLIDOS (CHECK de la base): contrato · orden_servicio · reporte · entregable ·
 * foto · correo · acuse · otro.
 *
 * NOTA SOBRE `foto`
 *
 * Una fotografía es indicio, no prueba. `validarMaterialidad` la trata como evidencia
 * débil a propósito (MAT-02 en lugar de cerrar el expediente). El servicio no impide
 * capturarla, pero tampoco la presenta como suficiente.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from './auditDecision';

export const TIPOS_EVIDENCIA = [
  'contrato',
  'orden_servicio',
  'reporte',
  'entregable',
  'foto',
  'correo',
  'acuse',
  'otro',
] as const;

export type TipoEvidencia = (typeof TIPOS_EVIDENCIA)[number];

export interface Evidencia {
  id: string;
  cfdi_document_id: string;
  evidence_type: TipoEvidencia;
  description: string;
  storage_path: string | null;
  evidence_date: string | null;
  created_by: string;
  created_at: string;
}

/** Lista la evidencia de un CFDI, de la más reciente a la más antigua. */
export async function listarEvidencia(cfdiDocumentId: string): Promise<Evidencia[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('cfdi_evidence')
    .select('id, cfdi_document_id, evidence_type, description, storage_path, evidence_date, created_by, created_at')
    .eq('cfdi_document_id', cfdiDocumentId)
    .order('created_at', { ascending: false });
  if (error) throw new Error(`Leyendo la evidencia: ${error.message}`);
  return (data ?? []).map((e) => ({
    id: String(e.id),
    cfdi_document_id: String(e.cfdi_document_id),
    evidence_type: String(e.evidence_type) as TipoEvidencia,
    description: String(e.description),
    storage_path: (e.storage_path as string | null) ?? null,
    evidence_date: (e.evidence_date as string | null) ?? null,
    created_by: String(e.created_by),
    created_at: String(e.created_at),
  }));
}

/**
 * Registra una pieza de evidencia para un CFDI.
 *
 * La organización y la entidad legal se toman del CFDI, no del cliente: así una pieza
 * no puede quedar atribuida a otra organización por error del llamador (RLS lo
 * rechazaría, pero es mejor no construirlo mal).
 */
export async function registrarEvidencia(entrada: {
  cfdiDocumentId: string;
  tipo: TipoEvidencia;
  descripcion: string;
  fecha?: string | null;
  storagePath?: string | null;
}): Promise<Evidencia> {
  const descripcion = entrada.descripcion.trim();
  if (!descripcion) {
    throw new Error('La descripción es obligatoria: es lo que acredita qué se revisó.');
  }
  if (!TIPOS_EVIDENCIA.includes(entrada.tipo)) {
    throw new Error(`Tipo de evidencia inválido: ${entrada.tipo}`);
  }

  const sb = getSupabase();
  const userId = (await sb.auth.getUser()).data.user?.id ?? '';
  if (!userId) throw new Error('Sin sesión para registrar evidencia.');

  const { data: cfdi, error: errCfdi } = await sb
    .from('cfdi_documents')
    .select('id, organization_id, legal_entity_id, uuid')
    .eq('id', entrada.cfdiDocumentId)
    .single();
  if (errCfdi || !cfdi) {
    throw new Error(`No se encontró el CFDI: ${errCfdi?.message ?? 'sin datos'}`);
  }

  const { data, error } = await sb
    .from('cfdi_evidence')
    .insert({
      organization_id: String(cfdi.organization_id),
      legal_entity_id: String(cfdi.legal_entity_id),
      cfdi_document_id: entrada.cfdiDocumentId,
      evidence_type: entrada.tipo,
      description: descripcion,
      storage_path: entrada.storagePath ?? null,
      evidence_date: entrada.fecha ?? null,
      created_by: userId,
    })
    .select('id, cfdi_document_id, evidence_type, description, storage_path, evidence_date, created_by, created_at')
    .single();
  if (error || !data) throw new Error(`No se pudo registrar la evidencia: ${error?.message}`);

  await registrarDecisionAudit({
    organizationId: String(cfdi.organization_id),
    legalEntityId: String(cfdi.legal_entity_id),
    eventType: 'evidence_recorded',
    entityType: 'cfdi_evidence',
    entityId: String(data.id),
    payload: {
      cfdi_document_id: entrada.cfdiDocumentId,
      uuid: String(cfdi.uuid),
      evidence_type: entrada.tipo,
      descripcion,
      evidence_date: entrada.fecha ?? null,
    },
  });

  return {
    id: String(data.id),
    cfdi_document_id: String(data.cfdi_document_id),
    evidence_type: String(data.evidence_type) as TipoEvidencia,
    description: String(data.description),
    storage_path: (data.storage_path as string | null) ?? null,
    evidence_date: (data.evidence_date as string | null) ?? null,
    created_by: String(data.created_by),
    created_at: String(data.created_at),
  };
}

/**
 * Elimina una pieza de evidencia mal capturada.
 *
 * Se audita: borrar evidencia de materialidad es una acción con consecuencias fiscales
 * y debe quedar registrada aunque el registro desaparezca.
 */
export async function eliminarEvidencia(evidenciaId: string): Promise<void> {
  const sb = getSupabase();
  const { data: prev, error: errPrev } = await sb
    .from('cfdi_evidence')
    .select('id, organization_id, legal_entity_id, cfdi_document_id, evidence_type, description')
    .eq('id', evidenciaId)
    .single();
  if (errPrev || !prev) {
    throw new Error(`No se encontró la evidencia: ${errPrev?.message ?? 'sin datos'}`);
  }

  const { error } = await sb.from('cfdi_evidence').delete().eq('id', evidenciaId);
  if (error) throw new Error(`No se pudo eliminar la evidencia: ${error.message}`);

  await registrarDecisionAudit({
    organizationId: String(prev.organization_id),
    legalEntityId: String(prev.legal_entity_id),
    eventType: 'evidence_deleted',
    entityType: 'cfdi_evidence',
    entityId: evidenciaId,
    payload: {
      cfdi_document_id: String(prev.cfdi_document_id),
      evidence_type: String(prev.evidence_type),
      descripcion: String(prev.description),
    },
  });
}

export interface EstadoExpediente {
  cfdi_document_id: string;
  piezas: number;
  tipos: string[];
  /** true si la evidencia alcanza para acreditar la materialidad de un servicio. */
  suficiente: boolean;
}

/**
 * Estado del expediente por CFDI, para una entidad legal completa.
 *
 * Usa la RPC `cfdi_evidence_status`, que agrega en la base en lugar de traer todas las
 * piezas al cliente.
 *
 * `suficiente` replica la regla de `validarMaterialidad`: una sola foto NO basta
 * (MAT-02). Se calcula aquí para que la UI pueda mostrar el estado sin duplicar la
 * lógica del motor de forma divergente.
 */
export async function estadoExpedientes(legalEntityId: string): Promise<Map<string, EstadoExpediente>> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('cfdi_evidence_status', {
    p_legal_entity_id: legalEntityId,
  });
  if (error) throw new Error(`Leyendo el estado del expediente: ${error.message}`);

  const mapa = new Map<string, EstadoExpediente>();
  for (const fila of data ?? []) {
    const piezas = Number(fila.piezas ?? 0);
    const tipos = Array.isArray(fila.tipos) ? fila.tipos.map(String) : [];
    mapa.set(String(fila.cfdi_document_id), {
      cfdi_document_id: String(fila.cfdi_document_id),
      piezas,
      tipos,
      suficiente: piezas > 0 && !(piezas === 1 && tipos.includes('foto')),
    });
  }
  return mapa;
}
