// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Servicio de importación (Fase 2)
 * ---------------------------------------------------------------------------
 * Persiste extractos bancarios y CFDI en Supabase.
 *
 * Requiere que la migración `supabase/migrations/0002_grants_and_rls.sql` esté
 * aplicada; sin ella, cualquier INSERT responde HTTP 401 con
 * `Proxy-Status: error=42501` (insufficient_privilege).
 *
 * Correcciones aplicadas respecto al boceto inicial:
 *  1. `file_hash` se calcula de verdad (SHA-256 del archivo). El boceto enviaba
 *     el literal 'hash-pending', que rompía la trazabilidad de P0-7.
 *  2. `rows_imported` / `rows_duplicated` se calculan con los ids devueltos por
 *     el upsert, no con `data.length` (que puede ser null).
 *  3. `balance_after` nunca va indefinido (la columna es NOT NULL).
 *  4. Se usa `.select('id')` sobre `bank_imports` sólo cuando la membresía ya
 *     existe; en el alta inicial basta con el id de la inserción.
 */
import { supabase } from '@/kontia/lib/supabase';
import type { CanonicalCfdi, CanonicalTransaction, ParseResult } from '@/kontia/types/importer';
import { computeContentHash, computeFileHash } from './normalization';
import { persistirReps, type RepBatchSummary } from './repService';
export interface ImportContext {
  organizationId: string;
  legalEntityId: string;
  bankAccountId: string;
  userId: string;
}

export interface BankImportSummary {
  importId: string;
  reusedImport: boolean;
  inserted: number;
  duplicated: number;
  failed: number;
  importedMonths?: string[];
}

function extraerMesesMovimientos(transactions: CanonicalTransaction[]): string[] {
  const set = new Set<string>();
  for (const tx of transactions) {
    const ym = String(tx.transaction_date ?? '').slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(ym)) set.add(ym);
  }
  return [...set].sort((a, b) => b.localeCompare(a));
}

async function asegurarPeriodosFiscalesDeMovimientos(
  ctx: ImportContext,
  months: string[]
): Promise<void> {
  if (months.length === 0 || typeof supabase.rpc !== 'function') return;
  await Promise.allSettled(
    months.map((ym) =>
      supabase.rpc('get_or_create_fiscal_period', {
        p_organization_id: ctx.organizationId,
        p_legal_entity_id: ctx.legalEntityId,
        p_fecha: `${ym}-01`,
      })
    )
  );
}

/** Traduce errores de PostgREST a mensajes accionables. */
function explain(error: { message: string; code?: string }, context: string): Error {
  if (error.code === '42501') {
    return new Error(
      `${context}: permisos insuficientes (42501). Aplica supabase/migrations/0002_grants_and_rls.sql ` +
        'para crear los GRANT y las políticas RLS.'
    );
  }
  if (error.code === 'PGRST205') {
    return new Error(`${context}: la tabla no existe en la base de datos (PGRST205).`);
  }
  return new Error(`${context}: ${error.message}${error.code ? ` [${error.code}]` : ''}`);
}

/**
 * Importa movimientos bancarios de un extracto.
 *
 * Idempotencia: la restricción `unique (bank_account_id, content_hash)` garantiza
 * que reimportar el mismo archivo no duplique movimientos.
 */
export async function importBankTransactions(
  parseResult: ParseResult,
  ctx: ImportContext,
  fileName: string,
  fileSize: number,
  fileContent: string
): Promise<BankImportSummary> {
  const fileHash = computeFileHash(fileContent);

  const importedMonths = extraerMesesMovimientos(parseResult.transactions);

  // 1. ¿Ya se importó este mismo archivo antes? (trazabilidad P0-7)
  const existing = await supabase
    .from('bank_imports')
    .select('id')
    .eq('organization_id', ctx.organizationId)
    .eq('bank_account_id', ctx.bankAccountId)
    .eq('file_hash', fileHash)
    .eq('status', 'completed')
    .limit(1)
    .maybeSingle();

  if (existing.data?.id) {
    await asegurarPeriodosFiscalesDeMovimientos(ctx, importedMonths);
    return {
      importId: existing.data.id as string,
      reusedImport: true,
      inserted: 0,
      duplicated: parseResult.transactions.length,
      failed: parseResult.errors.length,
      importedMonths,
    };
  }

  // 2. Registrar la importación
  const { data: importRecord, error: importError } = await supabase
    .from('bank_imports')
    .insert({
      organization_id: ctx.organizationId,
      legal_entity_id: ctx.legalEntityId,
      bank_account_id: ctx.bankAccountId,
      file_name: fileName,
      file_hash: fileHash,
      file_size_bytes: fileSize,
      file_storage_path: `imports/${ctx.organizationId}/${fileHash.slice(0, 12)}-${fileName}`,
      imported_by: ctx.userId,
      row_count: parseResult.metadata.rows_read,
      rows_imported: 0,
      rows_duplicated: 0,
      rows_failed: 0,
      status: 'processing',
    })
    .select('id');

  const importId = Array.isArray(importRecord) ? importRecord[0]?.id : undefined;
  if (importError || !importId) {
    throw explain(
      importError ?? { message: 'no se devolvió id' },
      'Error creando el registro de importación'
    );
  }

  // 3. Preparar movimientos con hash de contenido
  const prepared = parseResult.transactions.map((tx: CanonicalTransaction) => ({
    organization_id: ctx.organizationId,
    legal_entity_id: ctx.legalEntityId,
    bank_account_id: ctx.bankAccountId,
    import_id: importId,
    transaction_date: tx.transaction_date,
    value_date: tx.value_date ?? null,
    description: tx.description,
    normalized_description: tx.normalized_description,
    reference: tx.reference ?? null,
    extracted_spei_reference: tx.extracted_spei_reference ?? null,
    operation_number: tx.operation_number ?? null,
    transaction_type: tx.transaction_type,
    amount: tx.amount,
    balance_after: tx.balance_after ?? 0,
    content_hash: computeContentHash({
      legal_entity_id: ctx.legalEntityId,
      bank_account_id: ctx.bankAccountId,
      transaction_date: tx.transaction_date,
      amount: tx.amount,
      reference: tx.reference ?? null,
      operation_number: tx.operation_number ?? null,
      balance_after: tx.balance_after ?? 0,
    }),
    raw_data: tx.raw_data,
    status: 'pending' as const,
  }));

  // 4. Upsert idempotente
  let insertedCount = 0;
  let insertError: { message: string; code?: string } | null = null;

  if (prepared.length > 0) {
    const { data: inserted, error } = await supabase
      .from('bank_transactions')
      .upsert(prepared, {
        onConflict: 'bank_account_id,content_hash',
        ignoreDuplicates: true,
      })
      .select('id');

    insertError = error;
    insertedCount = Array.isArray(inserted) ? inserted.length : 0;
  }

  if (insertError) {
    await supabase
      .from('bank_imports')
      .update({
        status: 'failed',
        error_details: { message: insertError.message, code: insertError.code ?? null },
      })
      .eq('id', importId);
    throw explain(insertError, 'Error insertando movimientos bancarios');
  }

  const duplicated = prepared.length - insertedCount;

  // 5. Cerrar métricas de la importación
  await supabase
    .from('bank_imports')
    .update({
      rows_imported: insertedCount,
      rows_duplicated: duplicated,
      rows_failed: parseResult.errors.length,
      row_count: parseResult.metadata.rows_read,
      status: parseResult.errors.length > 0 && insertedCount === 0 ? 'failed' : 'completed',
    })
    .eq('id', importId);

  // 6. Asegurar que exista el periodo fiscal en DB para cada mes importado (best-effort)
  await asegurarPeriodosFiscalesDeMovimientos(ctx, importedMonths);

  return {
    importId,
    reusedImport: false,
    inserted: insertedCount,
    duplicated,
    failed: parseResult.errors.length,
    importedMonths,
  };
}

/**
 * Importa un CFDI 4.0.
 *
 * Idempotencia: `cfdi_documents.uuid` es único. Se hace upsert por `uuid` para
 * que reimportar el mismo XML actualice el registro en lugar de fallar.
 *
 * CORRECCIÓN IMPORTANTE — campos que se perdían en silencio.
 *
 * La versión anterior enviaba `issuer_tax_regime`, `receiver_tax_regime`,
 * `receiver_uso_cfdi`, `lugar_expedicion`, `discount_amount`, `ieps_amount` y
 * `exportacion` dentro de `raw_data`, en lugar de a sus columnas. `raw_data` es
 * un JSONB de contexto, así que esos valores eran invisibles para consultas,
 * filtros e índices.
 *
 * Y no fallaba: `cfdi_documents` tiene DEFAULT en todas esas columnas, con
 * valores que casualmente coinciden con lo que produce el parser
 * (`version '4.0'`, `discount_amount 0`, `ieps_amount 0`, `exportacion '01'`).
 * Resultado: un CFDI con descuento real de 5 000 guardaba 0, y una exportación
 * distinta de '01' se guardaba como '01'. **Pérdida de datos silenciosa.**
 *
 * Ahora cada campo va a su columna. `raw_data` conserva sólo lo que no tiene
 * columna propia (sellos, números de certificado, serie/folio, timbrado), que es
 * información de trazabilidad y no de consulta.
 */
export async function importCfdi(
  cfdi: CanonicalCfdi,
  ctx: ImportContext,
  xmlStoragePath: string,
  options?: { insertOnly?: boolean; unverifiedSat?: boolean }
): Promise<string> {
  const table = supabase.from('cfdi_documents');
  const payload=filaCfdi(cfdi, ctx, xmlStoragePath);
  // Sin verificar contra el SAT: NO se toca `sat_status`. El CHECK
  // `cfdi_documents_sat_status_check` sólo admite 'vigente' | 'cancelado' y
  // `filaCfdi` ya puso 'vigente'; la procedencia queda en `sat_status_source`.
  // (Antes se ponía 'desconocido' aquí y el INSERT fallaba con 23514.)
  if(options?.unverifiedSat){payload.sat_status_source='xml_import_unverified';payload.sat_status_checked_at=null;}
  const write = options?.insertOnly
    ? table.insert(payload)
    : table.upsert(payload, { onConflict: 'uuid', ignoreDuplicates: false });
  const { data, error } = await write.select('id');

  if (error) throw explain(error, `Error importando el CFDI ${cfdi.uuid}`);

  const id = Array.isArray(data) ? data[0]?.id : undefined;
  if (!id) throw new Error(`El CFDI ${cfdi.uuid} se guardó pero no devolvió id.`);

  // El desglose por concepto se persiste aquí también: la ruta individual (la que
  // usa el modal de importación) debe dejar los datos completos. Si falla, el CFDI
  // ya está guardado y el error se reporta sin revertirlo, porque los conceptos son
  // un dato derivado y recalculable.
  const concepts = await persistirConceptos([cfdi], ctx);
  if (concepts.fallidos > 0) throw new Error(`El CFDI ${cfdi.uuid} se guardó, pero sus conceptos están pendientes: ${concepts.detalle.map(d=>d.mensaje).join("; ")}`);

  // CFDI RELACIONADOS: nota de crédito → facturas. Si falla, el CFDI ya está guardado pero la
  // relación fiscal se perdería en silencio; se reporta para que la importación no parezca limpia.
  const relaciones = await persistirRelacionesCfdi(
    [cfdi],
    ctx,
    new Map([[cfdi.uuid.toUpperCase(), String(id)]])
  );
  if (relaciones.fallidas > 0) {
    throw new Error(
      `El CFDI ${cfdi.uuid} se guardó, pero sus relaciones no: ${relaciones.error ?? 'error desconocido'}`
    );
  }

  return id as string;
}

/**
 * Persiste `CfdiRelacionados` (N:M) de un lote de CFDI ya guardados.
 *
 * IDEMPOTENCIA: reimportar un CFDI reemplaza su conjunto de relaciones (borra las del `source`
 * y vuelve a insertar), igual que el upsert del comprobante. Un fallo no revierte el CFDI: la
 * relación es dato derivado del XML y se puede reconstruir reimportando.
 */
export async function persistirRelacionesCfdi(
  cfdis: CanonicalCfdi[],
  ctx: ImportContext,
  idsPorUuid: Map<string, string>
): Promise<{ guardadas: number; fallidas: number; error?: string }> {
  const filas = cfdis.flatMap((cfdi) => {
    const sourceId =
      idsPorUuid.get(cfdi.uuid) ?? idsPorUuid.get(cfdi.uuid.toUpperCase());
    if (!sourceId) return [];
    return (cfdi.relaciones ?? []).map((r) => ({
      organization_id: ctx.organizationId,
      legal_entity_id: ctx.legalEntityId,
      source_cfdi_id: sourceId,
      related_cfdi_uuid: r.uuid.toUpperCase(),
      relation_type: r.tipoRelacion,
    }));
  });

  if (filas.length === 0) return { guardadas: 0, fallidas: 0 };

  const sourceIds = [...new Set(filas.map((f) => f.source_cfdi_id))];
  const { error: errDelete } = await supabase
    .from('cfdi_relations')
    .delete()
    .in('source_cfdi_id', sourceIds);
  if (errDelete) {
    return { guardadas: 0, fallidas: filas.length, error: errDelete.message };
  }

  const { error } = await supabase.from('cfdi_relations').insert(filas);
  if (error) {
    return { guardadas: 0, fallidas: filas.length, error: error.message };
  }
  return { guardadas: filas.length, fallidas: 0 };
}

/** Resumen de una importación masiva de CFDI (paquete de descarga masiva). */
export interface CfdiBatchSummary {
  /** CFDIs insertados o actualizados correctamente. */
  guardados: number;
  /** CFDIs que fallaron, con su UUID y motivo. */
  fallidos: Array<{ uuid: string; mensaje: string }>;
  /** Total intentado. */
  total: number;
  /** Conceptos persistidos en cfdi_conceptos. */
  conceptos_guardados: number;
  /** Conceptos que no se pudieron persistir (no invalida el CFDI). */
  conceptos_fallidos: number;
  /** Claves del CFDI que no existen en el catálogo oficial del SAT. */
  claves_sin_catalogo: string[];
  /** Relaciones `CfdiRelacionados` persistidas en `cfdi_relations`. */
  relaciones_guardadas: number;
  /** Relaciones que no se pudieron persistir (no invalida el CFDI). */
  relaciones_fallidas: number;
  /**
   * Complementos de Pago (REP) procesados del lote. Sólo aparece si el lote traía
   * CFDI tipo 'P'. Sin esto, un pago PPD en tres exhibiciones se lee como tres pagos
   * distintos: el complemento es el único documento que dice a qué factura, en qué
   * parcialidad y con qué saldo insoluto se aplicó.
   */
  rep?: RepBatchSummary;
}

/**
 * Persiste el desglose de conceptos de los CFDI ya guardados.
 *
 * POR QUÉ ES UN PASO APARTE
 *
 * `cfdi_documents` guarda totales; el desglose por concepto necesita filas propias.
 * Se ejecuta DESPUÉS del upsert del comprobante y en su propia función para que un
 * fallo en los conceptos no revierta el comprobante ya guardado: el CFDI es la
 * fuente y el desglose es un dato derivado que se puede recalcular.
 *
 * IDEMPOTENCIA
 *
 * `cfdi_conceptos` tiene `unique (cfdi_document_id, numero)`. El upsert por esa
 * clave evita duplicados al reimportar. Si un CFDI llega con MENOS conceptos que
 * antes (el emisor reemitió), se borran las filas sobrantes del final para que el
 * desglose coincida con el XML actual.
 *
 * CATÁLOGO
 *
 * Se consulta `sat_clave_prodserv` para guardar la descripción OFICIAL y la versión
 * del catálogo junto al concepto. La descripción declarada en el CFDI se conserva
 * intacta en su propia columna: nunca se sobrescribe con la del catálogo.
 */
export async function persistirConceptos(
  cfdis: CanonicalCfdi[],
  ctx: ImportContext
): Promise<{
  guardados: number;
  fallidos: number;
  detalle: Array<{ uuid: string; mensaje: string }>;
  clavesSinCatalogo: string[];
}> {
  const resumen = {
    guardados: 0,
    fallidos: 0,
    detalle: [] as Array<{ uuid: string; mensaje: string }>,
    clavesSinCatalogo: [] as string[],
  };

  const conConceptos = cfdis.filter((c) => (c.conceptos?.length ?? 0) > 0);
  if (conConceptos.length === 0) return resumen;

  // 1. Resolver el id de cada cfdi_documents por uuid.
  const ids = new Map<string, string>();
  const uuids = conConceptos.map((c) => c.uuid);
  for (let i = 0; i < uuids.length; i += 200) {
    const lote = uuids.slice(i, i + 200);
    const { data, error } = await supabase
      .from('cfdi_documents')
      .select('id, uuid')
      .eq('organization_id', ctx.organizationId)
      .in('uuid', lote);
    if (error) {
      for (const u of lote) {
        resumen.detalle.push({ uuid: u, mensaje: `No se pudo leer el CFDI: ${error.message}` });
        resumen.fallidos++;
      }
      continue;
    }
    for (const fila of data ?? []) ids.set(String(fila.uuid), String(fila.id));
  }

  // 2. Catálogo oficial: descripción y versión por clave.
  const claves = [
    ...new Set(conConceptos.flatMap((c) => (c.conceptos ?? []).map((x) => x.clave_prodserv))),
  ].filter((c) => /^\d{8}$/.test(c));
  const catalogo = new Map<string, { descripcion: string | null; version: string }>();
  for (let i = 0; i < claves.length; i += 400) {
    const lote = claves.slice(i, i + 400);
    const { data, error } = await supabase
      .from('sat_clave_prodserv')
      .select('clave, descripcion, catalogo_version')
      .in('clave', lote);
    if (error) {
      // El catálogo no es imprescindible para guardar el concepto: se registra y se
      // continúa con descripciones en NULL en lugar de perder todo el desglose.
      resumen.detalle.push({ uuid: '-', mensaje: `Catálogo no consultado: ${error.message}` });
    }
    for (const fila of data ?? []) {
      catalogo.set(String(fila.clave), {
        descripcion: (fila.descripcion as string | null) ?? null,
        version: String(fila.catalogo_version),
      });
    }
  }
  resumen.clavesSinCatalogo = claves.filter((c) => !catalogo.has(c));

  // 3. Construir las filas.
  const filas: Array<Record<string, unknown>> = [];
  const totalesPorCfdi = new Map<string, number>();

  for (const cfdi of conConceptos) {
    const cfdiId = ids.get(cfdi.uuid);
    if (!cfdiId) {
      resumen.detalle.push({
        uuid: cfdi.uuid,
        mensaje: 'El CFDI no está en la base: no se pueden asociar sus conceptos.',
      });
      resumen.fallidos++;
      continue;
    }
    const conceptos = cfdi.conceptos ?? [];
    totalesPorCfdi.set(cfdiId, conceptos.length);
    conceptos.forEach((concepto, indice) => {
      const entrada = catalogo.get(concepto.clave_prodserv);
      filas.push({
        organization_id: ctx.organizationId,
        legal_entity_id: ctx.legalEntityId,
        cfdi_document_id: cfdiId,
        numero: indice + 1,
        clave_prodserv: concepto.clave_prodserv,
        // Descripción DECLARADA: se conserva tal cual, sin mezclarla con la oficial.
        descripcion_cfdi: concepto.descripcion ?? '',
        importe: concepto.importe,
        iva_importe: concepto.iva_importe,
        // ClaveUnidad declarada: insumo de la decisión gasto vs activo.
        clave_unidad: concepto.clave_unidad ?? null,
        // B3: señales reales para el motor de clasificación.
        cantidad: concepto.cantidad ?? null,
        valor_unitario: concepto.valor_unitario ?? null,
        objeto_imp: concepto.objeto_imp ?? null,
        // Referencia del catálogo, en columnas separadas.
        descripcion_catalogo: entrada?.descripcion ?? null,
        catalogo_version: entrada?.version ?? null,
      });
    });
  }

  if (filas.length === 0) return resumen;

  // 4. Upsert por (cfdi_document_id, numero): idempotente.
  for (let i = 0; i < filas.length; i += 500) {
    const lote = filas.slice(i, i + 500);
    const { error } = await supabase
      .from('cfdi_conceptos')
      .upsert(lote, { onConflict: 'cfdi_document_id,numero', ignoreDuplicates: false });
    if (error) {
      // Un lote fallido no invalida los anteriores. El fallo se acota a los CFDI de
      // ese lote en lugar de declarar toda la importación perdida.
      const cfdisDelLote = new Set(lote.map((f) => String(f.cfdi_document_id)));
      for (const cfdiId of cfdisDelLote) {
        resumen.fallidos++;
        resumen.detalle.push({
          uuid: [...ids.entries()].find(([, v]) => v === cfdiId)?.[0] ?? cfdiId,
          mensaje: `Conceptos no guardados: ${error.message}`,
        });
      }
      continue;
    }
    resumen.guardados += lote.length;
  }

  // 5. Coherencia: si el XML trae menos conceptos que antes, borrar la cola sobrante
  //    para que el desglose coincida con el comprobante actual.
  for (const [cfdiId, total] of totalesPorCfdi) {
    const { count } = await supabase
      .from('cfdi_conceptos')
      .select('id', { count: 'exact', head: true })
      .eq('cfdi_document_id', cfdiId);
    if (count !== null && count > total) {
      await supabase
        .from('cfdi_conceptos')
        .delete()
        .eq('cfdi_document_id', cfdiId)
        .gt('numero', total);
    }
  }

  return resumen;
}

/**
 * Convierte un CFDI canónico en la fila que espera `cfdi_documents`.
 *
 * Está extraído de `importCfdi` para que la ruta individual y la masiva no
 * diverjan: si mañana se añade un campo, se añade en un solo sitio.
 */
function filaCfdi(
  cfdi: CanonicalCfdi,
  ctx: ImportContext,
  xmlStoragePath: string
): Record<string, unknown> {
  return {
    organization_id: ctx.organizationId,
    legal_entity_id: ctx.legalEntityId,
    uuid: cfdi.uuid,
    series: cfdi.series??null,
    folio: cfdi.folio??null,
    cfdi_type: cfdi.cfdi_type,
    version: cfdi.version,
    issuer_rfc: cfdi.issuer_rfc,
    issuer_name: cfdi.issuer_name,
    issuer_tax_regime: cfdi.issuer_tax_regime ?? null,
    receiver_rfc: cfdi.receiver_rfc,
    receiver_name: cfdi.receiver_name,
    receiver_tax_regime: cfdi.receiver_tax_regime ?? null,
    receiver_uso_cfdi: cfdi.receiver_uso_cfdi ?? null,
    receiver_domicilio_cp: cfdi.receiver_domicilio_cp ?? null,
    issue_date: cfdi.issue_date,
    stamp_date: cfdi.stamp_date ?? null,
    total_amount: cfdi.total_amount,
    subtotal_amount: cfdi.subtotal_amount,
    discount_amount: cfdi.discount_amount,
    iva_amount: cfdi.iva_amount,
    ieps_amount: cfdi.ieps_amount,
    iva_base: cfdi.iva_base ?? null,
    ret_isr: cfdi.ret_isr,
    ret_iva: cfdi.ret_iva,
    impuestos_locales_trasladados: cfdi.impuestos_locales_trasladados ?? 0,
    impuestos_locales_retenidos: cfdi.impuestos_locales_retenidos ?? 0,
    impuestos_locales_detalle: cfdi.impuestos_locales_detalle ?? { traslados: [], retenciones: [] },
    ...(cfdi.payment_method ? { payment_method: cfdi.payment_method } : {}),
    payment_form: cfdi.payment_form ?? null,
    currency: cfdi.currency,
    exchange_rate: cfdi.exchange_rate,
    exportacion: cfdi.exportacion,
    lugar_expedicion: cfdi.lugar_expedicion ?? null,
    sello_cfd: cfdi.sello_cfd ?? null,
    sello_sat: cfdi.sello_sat ?? null,
    no_certificado_emisor: cfdi.no_certificado_emisor ?? null,
    no_certificado_sat: cfdi.no_certificado_sat ?? null,
    tfd_version: cfdi.tfd_version ?? null,
    rfc_prov_certif: cfdi.rfc_prov_certif ?? null,
    sat_status_source: 'import',
    sat_status_checked_at: new Date().toISOString(),
    xml_storage_path: xmlStoragePath,
    xml_hash: cfdi.xml_hash,
    // Estado inicial escrito EXPLÍCITAMENTE, no heredado de un DEFAULT.
    // Motivo: `sat_status`, `is_69b_risk`, `reconciled_amount` y `rep_status`
    // describen el estado de un CFDI recién importado, y ese estado es una
    // decisión de negocio (vigente / sin riesgo conocido / sin conciliar / sin
    // complemento de pago). Dejarlo en el DEFAULT del schema lo vuelve
    // invisible: si alguien cambia el default, el importador cambia de
    // comportamiento sin que ningún diff lo muestre.
    //
    // Los tres primeros los recalcula después el reconciliador, el cruce 69-B y
    // el motor de conciliación; aquí se fijan a su valor inicial.
    sat_status: 'vigente' as const,
    is_69b_risk: false,
    reconciled_amount: 0,
    rep_status: 'not_applicable' as const,
    raw_data: {
      ...(cfdi.invoice_presentation_v1?{invoice_presentation_v1:cfdi.invoice_presentation_v1}:{}),
      ...(cfdi.informacion_global!==undefined?{informacion_global:cfdi.informacion_global,informacion_global_revisada:true}:{}),
      series: cfdi.series ?? null,
      folio: cfdi.folio ?? null,
      sello_cfd: cfdi.sello_cfd ?? null,
      sello_sat: cfdi.sello_sat ?? null,
      no_certificado_emisor: cfdi.no_certificado_emisor ?? null,
      no_certificado_sat: cfdi.no_certificado_sat ?? null,
    },
  };
}

/**
 * Importa CFDI en lote (paquetes de descarga masiva).
 *
 * Por qué en lote y no llamando a `importCfdi` en bucle: un paquete del SAT puede
 * traer miles de CFDI. Una petición HTTP por CFDI son miles de viajes de ida y
 * vuelta. Aquí se agrupan en lotes con un solo upsert por lote.
 *
 * Idempotencia: se hace upsert por `uuid`, así que reimportar el mismo paquete
 * actualiza en lugar de duplicar. Eso es intencional: si un CFDI se cancela, el
 * XML reimportado debe actualizar el estado, no crear un segundo registro.
 *
 * Si un lote falla, **no se aborta el paquete completo**: se registran los UUID
 * de ese lote como fallidos y se continúa. Un paquete de 5 000 CFDI no debe
 * perderse entero porque uno tenga un dato fuera de rango.
 */
export async function importCfdiBatch(
  cfdis: CanonicalCfdi[],
  ctx: ImportContext,
  xmlStoragePathBase: string,
  tamanoLote = 200
): Promise<CfdiBatchSummary> {
  const resumen: CfdiBatchSummary = {
    guardados: 0,
    fallidos: [],
    total: cfdis.length,
    conceptos_guardados: 0,
    conceptos_fallidos: 0,
    claves_sin_catalogo: [],
    relaciones_guardadas: 0,
    relaciones_fallidas: 0,
  };
  if (cfdis.length === 0) return resumen;

  for (let i = 0; i < cfdis.length; i += tamanoLote) {
    const lote = cfdis.slice(i, i + tamanoLote);
    const filas = lote.map((c) =>
      filaCfdi(c, ctx, `${xmlStoragePathBase}/${c.uuid}.xml`)
    );

    const { data, error } = await supabase
      .from('cfdi_documents')
      .upsert(filas, { onConflict: 'uuid', ignoreDuplicates: false })
      .select('id, uuid');

    if (error) {
      // El fallo de un lote se acota a los UUID de ese lote.
      for (const c of lote) {
        resumen.fallidos.push({ uuid: c.uuid, mensaje: error.message });
      }
      continue;
    }

    resumen.guardados += Array.isArray(data) ? data.length : 0;

    // RELACIONES CFDI: después del upsert (ya existen los ids). Un fallo se reporta pero no
    // invalida el comprobante: la relación se puede reconstruir reimportando el XML.
    const idsPorUuid = new Map<string, string>();
    for (const fila of (data ?? []) as Array<{ id?: string; uuid?: string }>) {
      if (fila?.uuid && fila?.id) {
        idsPorUuid.set(String(fila.uuid), String(fila.id));
        idsPorUuid.set(String(fila.uuid).toUpperCase(), String(fila.id));
      }
    }
    const relaciones = await persistirRelacionesCfdi(lote, ctx, idsPorUuid);
    resumen.relaciones_guardadas += relaciones.guardadas;
    resumen.relaciones_fallidas += relaciones.fallidas;
    if (relaciones.fallidas > 0) {
      console.warn(
        `[importCfdiBatch] ${relaciones.fallidas} relación(es) no persistidas: ${relaciones.error ?? 'sin detalle'}`
      );
    }

    // CONCEPTOS: paso separado y posterior. Si falla, el CFDI ya quedó guardado;
    // se reporta sin revertir el comprobante.
    const conceptos = await persistirConceptos(lote, ctx);
    resumen.conceptos_guardados += conceptos.guardados;
    resumen.conceptos_fallidos += conceptos.fallidos;
    if (conceptos.clavesSinCatalogo.length > 0) {
      resumen.claves_sin_catalogo.push(...conceptos.clavesSinCatalogo);
    }

    // COMPLEMENTOS DE PAGO (REP). Va DESPUÉS del upsert para que la factura relacionada
    // pueda resolverse aunque venga en el mismo lote. Un fallo aquí no invalida los CFDI.
    const rep = await persistirReps(lote, ctx, xmlStoragePathBase);
    if (rep.complementos > 0 || rep.advertencias.length > 0) {
      const acumulado = resumen.rep ?? {
        complementos: 0,
        doctos: 0,
        sin_relacionar: [],
        advertencias: [],
      };
      acumulado.complementos += rep.complementos;
      acumulado.doctos += rep.doctos;
      acumulado.sin_relacionar.push(...rep.sin_relacionar);
      acumulado.advertencias.push(...rep.advertencias);
      resumen.rep = acumulado;
    }
  }

  resumen.claves_sin_catalogo = [...new Set(resumen.claves_sin_catalogo)];
  return resumen;
}
