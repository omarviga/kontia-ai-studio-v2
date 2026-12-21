/**
 * KONTIA — Cliente del motor de clasificación
 * ---------------------------------------------------------------------------
 * Habla con la Edge Function `classify-cfdi` (con respaldo local del motor
 * puro cuando no existe regla o la función remota no está disponible) y
 * persiste la decisión del contador, incluyendo aprendizaje por concepto para
 * CFDIs mixtos.
 */
import { supabase } from "@/kontia/lib/supabase";
import {
  clasificarConcepto,
  UMBRAL_SUGERIDO,
  type ClassificationContext,
  type ClassificationSuggestion,
  type NormalizedConcept,
  type SupplierClassificationHistory,
} from '@/kontia/services/motorClasificacion';
import type { ClassificationRule, MatchLevel } from '@/kontia/services/classificationRules';
import type { SatGroup, BusinessContext, TargetSubmodule } from '@/kontia/services/satGroupingCatalog';
import {
  decidirReglaAprendida,
  decidirReglasAprendidasMixtas,
  type ConceptoConfirmadoParaAprender,
} from './reglaAprendida';

export interface ConceptoClasificado {
  numero: number;
  code: string;
  description?: string;
  status: string;
  confidence: number;
  satGroup: string | null;
  satGroupName?: string | null;
  businessContext?: BusinessContext | null;
  targetSubmodule?: TargetSubmodule | null;
  suggestionOrigin?: ClassificationSuggestion['suggestionOrigin'];
  isShadow?: boolean;
  reasons?: string[];
  rulesApplied?: string[];
}

export interface ClassificationResponse {
  classification: ClassificationSuggestion;
  concepts?: ConceptoClasificado[];
}

export interface DecisionConceptoInput {
  numero: number;
  claveProdServ: string;
  satGroupingCode: string;
  businessContext: BusinessContext | null;
  targetSubmodule: TargetSubmodule | null;
}

/**
 * Clasifica localmente un CFDI usando el motor puro (`clasificarConcepto`),
 * reglas activas, memoria histórica del mismo emisor (`RFC + ClaveProdServ`) y
 * catálogo semilla SAT.
 */
export async function clasificarCfdiLocal(
  uuid: string,
): Promise<{ classification: ClassificationSuggestion; concepts: ConceptoClasificado[] }> {
  const { data: doc, error: eDoc } = await supabase
    .from('cfdi_documents')
    .select(
      'id, uuid, organization_id, legal_entity_id, cfdi_type, issuer_rfc, receiver_rfc, receiver_uso_cfdi, payment_form, payment_method',
    )
    .eq('uuid', uuid)
    .limit(1)
    .maybeSingle();

  if (eDoc) throw new Error(eDoc.message);
  if (!doc) throw new Error(`No se encontró el CFDI ${uuid}.`);

  const orgId = String(doc.organization_id);
  const entityId = String(doc.legal_entity_id);
  const docId = String(doc.id);
  const issuerRfc = String(doc.issuer_rfc ?? '').trim().toUpperCase();
  const receiverRfc = String(doc.receiver_rfc ?? '').trim().toUpperCase();

  const [satGroups, rulesRes, entidadRes, conceptosRes, historialDocsRes] = await Promise.all([
    cargarSatGroups(false),
    supabase
      .from('classification_rules')
      .select('id, tenant_id, client_rfc, product_service_prefix, match_level, direccion, business_context, target_submodule, sat_grouping_code, priority, is_active')
      .eq('tenant_id', orgId)
      .eq('is_active', true),
    supabase
      .from('legal_entities')
      .select('rfc')
      .eq('id', entityId)
      .maybeSingle(),
    supabase
      .from('cfdi_conceptos')
      .select('numero, clave_prodserv, descripcion_cfdi, importe, iva_importe, cantidad, valor_unitario, objeto_imp')
      .eq('cfdi_document_id', docId)
      .order('numero'),
    issuerRfc
      ? supabase
          .from('cfdi_documents')
          .select('id, issuer_rfc, receiver_rfc, classification_sat_group, classification_context, submodule, classification_reasons, classified_at')
          .eq('organization_id', orgId)
          .eq('legal_entity_id', entityId)
          .eq('issuer_rfc', issuerRfc)
          .eq('classification_status', 'confirmed')
          .neq('id', docId)
          .order('classified_at', { ascending: false })
          .limit(25)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (rulesRes.error) throw new Error(rulesRes.error.message);
  if (entidadRes.error) throw new Error(entidadRes.error.message);
  if (conceptosRes.error) throw new Error(conceptosRes.error.message);

  const clientRfc = String(entidadRes.data?.rfc ?? '').trim().toUpperCase();
  const direccion: 'emitida' | 'recibida' | undefined =
    clientRfc && issuerRfc === clientRfc
      ? 'emitida'
      : clientRfc && receiverRfc === clientRfc && issuerRfc !== clientRfc
        ? 'recibida'
        : undefined;

  const rules: ClassificationRule[] = (rulesRes.data ?? []).map((r) => ({
    id: String(r.id),
    tenantId: String(r.tenant_id),
    clientRfc: String(r.client_rfc).trim().toUpperCase(),
    productServicePrefix: String(r.product_service_prefix),
    matchLevel: String(r.match_level) as MatchLevel,
    direccion: (String(r.direccion ?? 'recibida') === 'emitida' ? 'emitida' : 'recibida') as ClassificationRule['direccion'],
    businessContext: String(r.business_context) as BusinessContext,
    satGroupingCode: String(r.sat_grouping_code),
    targetSubmodule: String(r.target_submodule) as TargetSubmodule,
    priority: Number(r.priority ?? 100),
    isActive: r.is_active === true,
  }));

  // Construir memoria histórica del emisor (`RFC + ClaveProdServ`) a partir de CFDIs confirmados
  const supplierHistory: SupplierClassificationHistory[] = [];
  const histDocs = historialDocsRes.data ?? [];
  if (histDocs.length > 0 && clientRfc) {
    const histDocIds = histDocs.map((d) => String(d.id));
    const { data: histConceptos } = await supabase
      .from('cfdi_conceptos')
      .select('cfdi_document_id, numero, clave_prodserv')
      .in('cfdi_document_id', histDocIds);

    const docMap = new Map(histDocs.map((d) => [String(d.id), d]));
    const countMap = new Map<string, SupplierClassificationHistory>();

    for (const hc of histConceptos ?? []) {
      const parent = docMap.get(String(hc.cfdi_document_id));
      if (!parent) continue;
      const clave = String(hc.clave_prodserv ?? '').trim();
      if (!/^\d{6,}$/.test(clave)) continue;
      const pIssuer = String(parent.issuer_rfc ?? '').trim().toUpperCase();
      const pReceiver = String(parent.receiver_rfc ?? '').trim().toUpperCase();
      const pDir: 'emitida' | 'recibida' | undefined =
        pIssuer === clientRfc ? 'emitida' : pReceiver === clientRfc ? 'recibida' : undefined;
      if (!pDir) continue;

      // Si el CFDI previo guardó decisiones por concepto en classification_reasons, usarlas
      const reasonsObj = parent.classification_reasons as {
        perConcept?: Array<{
          numero?: number;
          satGroupingCode?: string;
          businessContext?: BusinessContext | null;
          targetSubmodule?: TargetSubmodule | null;
        }>;
      } | null;
      const perLine = reasonsObj?.perConcept?.find((x) => Number(x.numero) === Number(hc.numero));

      const satCode = perLine?.satGroupingCode ?? (parent.classification_sat_group ? String(parent.classification_sat_group) : '');
      const bCtx = perLine?.businessContext ?? (parent.classification_context as BusinessContext | null);
      const subMod = perLine?.targetSubmodule ?? (parent.submodule as TargetSubmodule | null);
      if (!satCode || !bCtx || !subMod) continue;

      const histKey = `${pIssuer}|${clave}|${pDir}|${satCode}|${bCtx}|${subMod}`;
      const prev = countMap.get(histKey);
      if (prev) {
        prev.confirmationsCount = (prev.confirmationsCount ?? 1) + 1;
      } else {
        countMap.set(histKey, {
          issuerRfc: pIssuer,
          productServiceCode: clave,
          direccion: pDir,
          satGroupingCode: satCode,
          businessContext: bCtx,
          targetSubmodule: subMod,
          confirmationsCount: 1,
        });
      }
    }
    supplierHistory.push(...countMap.values());
  }

  const context: ClassificationContext = {
    tenantId: orgId,
    clientRfc,
    satGroups,
    rules,
    defaultBusinessContext: 'gasto_general',
    activoFijoThreshold: 5000,
    supplierHistory,
    enableSeedFallback: true,
  };

  const conceptosRaw = conceptosRes.data ?? [];
  if (conceptosRaw.length === 0) {
    return {
      classification: {
        status: 'review',
        confidence: 0,
        code: '',
        hierarchy: { segment: '', family: '', class: '' },
        rulesApplied: [],
        reasons: ['El CFDI no tiene conceptos registrados para clasificar.'],
      },
      concepts: [],
    };
  }

  const decisiones = conceptosRaw.map((c) => {
    const importe = Number(c.importe ?? 0);
    const cantidad = Number(c.cantidad ?? 1) || 1;
    const valorUnitario =
      c.valor_unitario !== null && c.valor_unitario !== undefined
        ? Number(c.valor_unitario)
        : importe / cantidad;
    const ivaAmount = Number(c.iva_importe ?? 0);
    const objetoImpRaw = String(c.objeto_imp ?? '02');
    const objetoImp: NormalizedConcept['objetoImp'] =
      objetoImpRaw === '01' || objetoImpRaw === '03' ? objetoImpRaw : '02';

    const norm: NormalizedConcept = {
      productServiceCode: String(c.clave_prodserv ?? ''),
      description: String(c.descripcion_cfdi ?? ''),
      unitPrice: valorUnitario,
      lineTotal: importe,
      cfdiUse: String(doc.receiver_uso_cfdi ?? ''),
      paymentForm: String(doc.payment_form ?? ''),
      paymentMethod: String(doc.payment_method ?? 'PUE').toUpperCase() === 'PPD' ? 'PPD' : 'PUE',
      objetoImp,
      ivaAmount,
      ...(ivaAmount === 0 ? { ivaRate: 0 } : {}),
      cfdiType: String(doc.cfdi_type ?? ''),
      ...(direccion ? { direccion } : {}),
      issuerRfc,
    };
    const decision = clasificarConcepto(norm, context);
    return {
      numero: Number(c.numero ?? 1),
      description: String(c.descripcion_cfdi ?? ''),
      decision,
    };
  });

  const concepts: ConceptoClasificado[] = decisiones.map((d) => ({
    numero: d.numero,
    code: d.decision.code,
    description: d.description,
    status: d.decision.status,
    confidence: d.decision.confidence,
    satGroup: d.decision.satGroup?.code ?? null,
    satGroupName: d.decision.satGroup?.name ?? null,
    businessContext: d.decision.businessContext ?? null,
    targetSubmodule: d.decision.targetSubmodule ?? null,
    ...(d.decision.suggestionOrigin ? { suggestionOrigin: d.decision.suggestionOrigin } : {}),
    ...(d.decision.isShadow ? { isShadow: true } : {}),
    reasons: d.decision.reasons,
    rulesApplied: d.decision.rulesApplied,
  }));

  // Agregación restrictiva a nivel documento (misma regla que clasificacionCanonica)
  const ordenEstado: Record<string, number> = { suggested: 1, review: 2, ambiguous: 3 };
  const sortedByWorst = [...decisiones].sort((a, b) => {
    const byStatus = (ordenEstado[b.decision.status] ?? 2) - (ordenEstado[a.decision.status] ?? 2);
    if (byStatus !== 0) return byStatus;
    return a.decision.confidence - b.decision.confidence;
  });
  const worst = sortedByWorst[0]!.decision;
  const minConf = Math.min(...decisiones.map((d) => d.decision.confidence));
  const mergedRules = [...new Set(decisiones.flatMap((d) => d.decision.rulesApplied))];
  const mergedReasons =
    decisiones.length === 1
      ? worst.reasons
      : decisiones.flatMap((d) => d.decision.reasons.map((r) => `L${d.numero}: ${r}`));

  // Si es CFDI mixto con distintas cuentas sugeridas, avisar explícitamente
  const distinctGroups = new Set(
    decisiones.map((d) => d.decision.satGroup?.code).filter((x): x is string => Boolean(x)),
  );
  const mixedWarning =
    decisiones.length > 1 && distinctGroups.size > 1
      ? [`CFDI mixto con ${distinctGroups.size} cuentas SAT distintas por concepto.`]
      : [];

  const anyShadow = decisiones.some((d) => d.decision.isShadow === true);
  const classification: ClassificationSuggestion = {
    status:
      worst.status === 'suggested' && minConf >= UMBRAL_SUGERIDO ? 'suggested' : worst.status,
    confidence: Math.round(minConf * 100) / 100,
    code: worst.code,
    hierarchy: worst.hierarchy,
    ...(worst.satGroup ? { satGroup: worst.satGroup } : {}),
    ...(worst.businessContext ? { businessContext: worst.businessContext } : {}),
    ...(worst.targetSubmodule ? { targetSubmodule: worst.targetSubmodule } : {}),
    ...(worst.reconciliationRoute ? { reconciliationRoute: worst.reconciliationRoute } : {}),
    ...(worst.suggestionOrigin ? { suggestionOrigin: worst.suggestionOrigin } : {}),
    ...(worst.isShadow || anyShadow ? { isShadow: true } : {}),
    rulesApplied: mergedRules,
    reasons: [...mixedWarning, ...mergedReasons],
    ...(worst.ambiguousCandidates ? { ambiguousCandidates: worst.ambiguousCandidates } : {}),
  };

  return { classification, concepts };
}

/**
 * Llama al motor remoto (`classify-cfdi`) y utiliza el motor local enriquecido
 * como respaldo cuando la función remota no está disponible o devuelve `review`
 * sin reglas ni sugerencia asistida.
 */
export async function clasificarCfdi(
  uuid: string,
): Promise<{ classification: ClassificationSuggestion; concepts: ConceptoClasificado[] }> {
  try {
    const { data, error } = await supabase.functions.invoke<ClassificationResponse>(
      'classify-cfdi',
      { body: { uuid } },
    );
    if (!error && data?.classification) {
      const c = data.classification;
      const sinCoberturaRemota =
        c.status === 'review' &&
        c.confidence === 0 &&
        c.rulesApplied.length === 0 &&
        !c.satGroup;
      if (!sinCoberturaRemota) {
        return { classification: c, concepts: data.concepts ?? [] };
      }
      try {
        return await clasificarCfdiLocal(uuid);
      } catch {
        return { classification: c, concepts: data.concepts ?? [] };
      }
    }
  } catch {
    // Edge Function no disponible o sin conectividad: continuar con motor local
  }
  return clasificarCfdiLocal(uuid);
}

/** B12: clasifica varios CFDI en una sola llamada (máximo 100), con respaldo local. */
export async function clasificarCfdiLote(
  uuids: string[],
): Promise<Array<{ uuid: string; ok: boolean; error?: string }>> {
  try {
    const { data, error } = await supabase.functions.invoke<{ results: Array<{ uuid: string; ok: boolean; error?: string }> }>(
      'classify-cfdi',
      { body: { uuids } },
    );
    if (!error && data?.results) return data.results;
  } catch {
    // Fallback por elemento en motor local
  }
  const results: Array<{ uuid: string; ok: boolean; error?: string }> = [];
  for (const uuid of uuids) {
    try {
      await clasificarCfdiLocal(uuid);
      results.push({ uuid, ok: true });
    } catch (e) {
      results.push({ uuid, ok: false, error: e instanceof Error ? e.message : 'Error al clasificar' });
    }
  }
  return results;
}

/** Catálogo SAT (solo postables por default). Tabla real: sat_account_groups. */
export async function cargarSatGroups(soloPostables = true): Promise<SatGroup[]> {
  let q = supabase.from('sat_account_groups').select('code,name,level,parent_code,nature,is_postable').order('code');
  if (soloPostables) q = q.eq('is_postable', true);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => ({
    code: String(row.code),
    name: String(row.name),
    level: Number(row.level) === 2 ? 2 : 1,
    parentCode: row.parent_code === null ? null : String(row.parent_code),
    isPostable: row.is_postable === true,
    nature: String(row.nature ?? 'deudora') as SatGroup['nature'],
    releaseVersion: '2026-01',
  }));
}

/**
 * B4 (encargo 2026-12-12): resultado de aprender la corrección como regla.
 */
export interface ResultadoReglaAprendida {
  aprendida: boolean;
  /** Ej. "901015 → 601.50" o lista en CFDIs mixtos. */
  detalle?: string;
  /** Por qué no se aprendió (o advertencias parciales), para la UI. */
  motivo?: string;
}

export interface IdentidadCfdi {
  uuid: string;
  organizationId: string;
  legalEntityId: string;
  /** Id interno de `cfdi_documents` cuando el llamador ya lo conoce. */
  cfdiId?: string;
}

function validarIdentidad(identidad: IdentidadCfdi): void {
  if (!identidad.uuid?.trim() || !identidad.organizationId?.trim() || !identidad.legalEntityId?.trim()) {
    throw new Error(
      'Se requiere UUID, organización y contribuyente para clasificar: el UUID fiscal por sí solo no identifica un CFDI.',
    );
  }
}

export interface ResultadoConfirmacion extends ResultadoReglaAprendida {
  /** false = la identidad no alcanzó ninguna fila (no se tocó nada). */
  aplicado: boolean;
}

/**
 * Confirma la clasificación del CFDI (global o por concepto en CFDIs mixtos)
 * e intenta guardar las reglas de nivel `class` para los CFDI hermanos (B4).
 */
export async function confirmarClasificacion(
  params: IdentidadCfdi & {
    satGroupingCode: string;
    businessContext: BusinessContext | null;
    targetSubmodule: TargetSubmodule | null;
    userId: string;
    /** Decisiones individuales por concepto para CFDIs mixtos. */
    conceptDecisions?: DecisionConceptoInput[];
  },
): Promise<ResultadoConfirmacion> {
  validarIdentidad(params);
  const patch: Record<string, unknown> = {
    classification_sat_group: params.satGroupingCode,
    classification_status: 'confirmed',
    classification_context: params.businessContext,
    submodule: params.targetSubmodule,
    classified_at: new Date().toISOString(),
    classified_by: params.userId,
  };
  if (params.conceptDecisions && params.conceptDecisions.length > 0) {
    patch['classification_reasons'] = {
      source: 'human_confirmed',
      perConcept: params.conceptDecisions,
    };
  }

  const actualizacion = supabase
    .from('cfdi_documents')
    .update(patch)
    .eq('organization_id', params.organizationId)
    .eq('legal_entity_id', params.legalEntityId)
    .eq('uuid', params.uuid);
  const alcance = params.cfdiId ? actualizacion.eq('id', params.cfdiId) : actualizacion;
  const { data: actualizadas, error } = await alcance.select('id');
  if (error) throw new Error(error.message);
  if (!actualizadas || actualizadas.length === 0) {
    return {
      aplicado: false,
      aprendida: false,
      motivo: 'No se encontró el CFDI en la organización y contribuyente activos; no se actualizó ni se aprendió regla.',
    };
  }

  // ---- Aprendizaje (B4). A partir de aquí, nada lanza: solo se reporta.
  try {
    return { aplicado: true, ...(await aprenderReglaDeCfdi(params)) };
  } catch (e) {
    return {
      aplicado: true,
      aprendida: false,
      motivo: `La clasificación se guardó, pero no se pudo aprender la regla: ${e instanceof Error ? e.message : 'error desconocido'}`,
    };
  }
}

/** Resuelve los hechos del CFDI y aplica la decisión pura de aprendizaje. */
async function aprenderReglaDeCfdi(
  params: IdentidadCfdi & {
    satGroupingCode: string;
    businessContext: BusinessContext | null;
    targetSubmodule: TargetSubmodule | null;
    userId: string;
    conceptDecisions?: DecisionConceptoInput[];
  },
): Promise<ResultadoReglaAprendida> {
  const consultaDoc = supabase
    .from('cfdi_documents')
    .select('id,organization_id,legal_entity_id,issuer_rfc,receiver_rfc')
    .eq('organization_id', params.organizationId)
    .eq('legal_entity_id', params.legalEntityId)
    .eq('uuid', params.uuid);
  const { data: doc, error: eDoc } = await (params.cfdiId
    ? consultaDoc.eq('id', params.cfdiId)
    : consultaDoc
  ).maybeSingle();
  if (eDoc) throw new Error(eDoc.message);
  if (!doc) return { aprendida: false, motivo: 'No se encontró el CFDI para aprender la regla.' };

  const { data: entidad, error: eEnt } = await supabase
    .from('legal_entities')
    .select('rfc')
    .eq('id', String(doc.legal_entity_id))
    .maybeSingle();
  if (eEnt) throw new Error(eEnt.message);
  const clientRfc = String(entidad?.rfc ?? '').toUpperCase();
  if (!clientRfc) {
    return { aprendida: false, motivo: 'La empresa del CFDI no tiene RFC; no se aprende regla.' };
  }

  const emisorRfc = String(doc.issuer_rfc ?? '').toUpperCase();
  const receptorRfc = String(doc.receiver_rfc ?? '').toUpperCase();
  const direccion: 'emitida' | 'recibida' | null =
    emisorRfc === clientRfc ? 'emitida'
    : receptorRfc === clientRfc ? 'recibida'
    : null;

  // Ruta mixta / por concepto cuando el usuario confirmó decisiones por concepto
  if (params.conceptDecisions && params.conceptDecisions.length > 0) {
    const conceptosParaAprender: ConceptoConfirmadoParaAprender[] = params.conceptDecisions.map((c) => ({
      numero: c.numero,
      claveProdServ: c.claveProdServ,
      satGroupingCode: c.satGroupingCode,
      businessContext: c.businessContext,
      targetSubmodule: c.targetSubmodule,
      issuerRfc: emisorRfc || null,
    }));

    const resultadoMixto = decidirReglasAprendidasMixtas({
      conceptos: conceptosParaAprender,
      direccion,
    });

    // En tabla classification_rules de BD el UNIQUE es por (tenant_id, client_rfc, product_service_prefix, match_level, direccion);
    // solo persistimos reglas `class` (o reglas `key` no genéricas) compatibles con el esquema actual.
    const guardables = resultadoMixto.reglas.filter((r) => !r.productServicePrefix.startsWith('0101'));
    if (guardables.length === 0) {
      const primerMotivo = resultadoMixto.omitidas[0]?.motivo ?? 'No hubo reglas válidas que guardar.';
      return { aprendida: false, motivo: primerMotivo };
    }

    const ahora = new Date().toISOString();
    const detalles: string[] = [];
    for (const regla of guardables) {
      const { error: eUp } = await supabase.from('classification_rules').upsert(
        {
          tenant_id: String(doc.organization_id),
          client_rfc: clientRfc,
          product_service_prefix: regla.productServicePrefix,
          match_level: regla.matchLevel,
          direccion: regla.direccion,
          business_context: regla.businessContext,
          target_submodule: regla.targetSubmodule,
          sat_grouping_code: regla.satGroupingCode,
          priority: 100,
          is_active: true,
          source: 'aprendida',
          updated_by: params.userId,
          updated_at: ahora,
        },
        { onConflict: 'tenant_id,client_rfc,product_service_prefix,match_level,direccion' },
      );
      if (eUp) throw new Error(eUp.message);
      detalles.push(`${regla.productServicePrefix} → ${regla.satGroupingCode}`);
    }

    return {
      aprendida: true,
      detalle: `${detalles.join(' · ')} (${direccion === 'emitida' ? 'emitidas' : 'recibidas'})`,
      ...(resultadoMixto.omitidas.length > 0
        ? { motivo: `Omitidas: ${resultadoMixto.omitidas.map((o) => o.motivo).join(' ')}` }
        : {}),
    };
  }

  // Ruta clásica a nivel documento (unificada cuando todas las líneas comparten clase)
  const { data: conceptos, error: eCon } = await supabase
    .from('cfdi_conceptos')
    .select('clave_prodserv')
    .eq('cfdi_document_id', String(doc.id));
  if (eCon) throw new Error(eCon.message);

  const decision = decidirReglaAprendida({
    conceptos: (conceptos ?? []).map((c) => ({ claveProdServ: String(c.clave_prodserv ?? '') })),
    businessContext: params.businessContext,
    targetSubmodule: params.targetSubmodule,
    satGroupingCode: params.satGroupingCode,
    direccion,
  });

  if (decision.aprender === false) return { aprendida: false, motivo: decision.motivo };

  const { error: eUp } = await supabase.from('classification_rules').upsert(
    {
      tenant_id: String(doc.organization_id),
      client_rfc: clientRfc,
      product_service_prefix: decision.regla.productServicePrefix,
      match_level: decision.regla.matchLevel,
      direccion: decision.regla.direccion,
      business_context: decision.regla.businessContext,
      target_submodule: decision.regla.targetSubmodule,
      sat_grouping_code: decision.regla.satGroupingCode,
      priority: 100,
      is_active: true,
      source: 'aprendida',
      updated_by: params.userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'tenant_id,client_rfc,product_service_prefix,match_level,direccion' },
  );
  if (eUp) throw new Error(eUp.message);

  return {
    aprendida: true,
    detalle: `${decision.regla.productServicePrefix} → ${decision.regla.satGroupingCode} (${decision.regla.direccion === 'emitida' ? 'emitidas' : 'recibidas'})`,
  };
}

/**
 * Rechaza la clasificación del CFDI. Igual que confirmar, la fila se identifica
 * por organización + contribuyente + UUID (y el id interno si se conoce); un
 * UUID de otra entidad no se toca.
 */
export async function rechazarClasificacion(
  identidad: IdentidadCfdi,
  userId: string,
): Promise<{ aplicado: boolean }> {
  validarIdentidad(identidad);
  const actualizacion = supabase
    .from('cfdi_documents')
    .update({
      classification_status: 'rejected',
      classified_at: new Date().toISOString(),
      classified_by: userId,
    })
    .eq('organization_id', identidad.organizationId)
    .eq('legal_entity_id', identidad.legalEntityId)
    .eq('uuid', identidad.uuid);
  const alcance = identidad.cfdiId ? actualizacion.eq('id', identidad.cfdiId) : actualizacion;
  const { data: actualizadas, error } = await alcance.select('id');
  if (error) throw new Error(error.message);
  return { aplicado: Boolean(actualizadas && actualizadas.length > 0) };
}
