// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Persistencia de Complementos de Pago (REP)
 * ---------------------------------------------------------------------------
 * QUÉ PROBLEMA RESUELVE
 *
 * Una factura PPD no se cobra al emitirse. Cada exhibición se reporta al SAT con un
 * Complemento de Pago que dice a qué factura se aplica, en qué parcialidad y cuánto
 * queda insoluto. Sin persistir eso, un pago en tres exhibiciones se lee como tres
 * pagos independientes y el saldo de la factura no cuadra nunca.
 *
 * MODELO
 *
 *   payment_complements           1 fila por complemento (UNIQUE uuid → idempotente)
 *   payment_complement_documents  1 fila por (complemento, factura relacionada, parcialidad)
 *
 * EL ORDEN NO ESTÁ GARANTIZADO
 *
 * El SAT puede entregar el complemento ANTES que la factura que paga. Por eso un
 * `DoctoRelacionado` cuyo UUID no exista en `cfdi_documents` **no es un error**: se
 * reporta como `sin_relacionar` y se resuelve en la siguiente importación. Insertarlo a
 * la fuerza chocaría con la llave foránea `cfdi_document_id`.
 *
 * VARIOS PAGOS EN UN COMPLEMENTO
 *
 * El esquema guarda un encabezado por complemento, pero el XML permite varios nodos
 * `Pago`. Se toma el PRIMERO como encabezado y se conservan TODOS en `raw_data.pagos`,
 * con una advertencia explícita. El detalle por documento (que es el que importa para
 * el saldo) se guarda completo.
 *
 * MISMA FACTURA Y PARCIALIDAD EN VARIOS PAGOS
 *
 * Un emisor puede partir un pago en varios nodos `Pago` sin incrementar
 * `NumParcialidad` (caso real: REP 00AE1100, dos `Pago` para la misma factura
 * con parcialidad 1). Dos filas con la misma (complemento, factura,
 * parcialidad) en un solo upsert hacen que Postgres rechace el guardado, así
 * que antes del upsert se fusionan (`fusionarAplicacionesPago` en
 * `./repAplicaciones`): pagado = suma, saldo anterior = primero, saldo
 * insoluto = último.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import type { CanonicalCfdi, CanonicalRep } from '@/kontia/types/importer';
import { parseREP } from './importer/parsers/rep';
import type { ImportContext } from './importService';
import { fusionarAplicacionesPago, type FilaAplicacionPago } from './repAplicaciones';
import { validarComplementoPago } from './validacionPago';
import { notificarActualizacionPpdRep } from '@/kontia/hooks/useRepRealtimeSync';

export interface RepBatchSummary {
  /** Complementos de pago persistidos (insertados o actualizados). */
  complementos: number;
  /** Documentos relacionados persistidos (aplicaciones de pago). */
  doctos: number;
  /** Referencias a facturas que aún no están importadas. */
  sin_relacionar: Array<{ complemento_uuid: string; factura_uuid: string }>;
  advertencias: string[];
}

export interface ResultadoImportRep {
  complemento_id: string;
  uuid: string;
  doctos_guardados: number;
  sin_relacionar: Array<{ complemento_uuid: string; factura_uuid: string }>;
  advertencias: string[];
}

/**
 * Persiste un Complemento de Pago ya parseado.
 */
export async function importarRep(
  rep: CanonicalRep,
  ctx: Pick<ImportContext, 'organizationId' | 'legalEntityId'>,
  xmlStoragePath?: string
): Promise<ResultadoImportRep> {
  const sb = getSupabase();
  const advertencias: string[] = [];
  const sinRelacionar: Array<{ complemento_uuid: string; factura_uuid: string }> = [];

  if (rep.pagos.length === 0) {
    throw new Error(`El complemento ${rep.uuid} no tiene pagos.`);
  }
  if (rep.pagos.length > 1) {
    advertencias.push(
      `El complemento ${rep.uuid} contiene ${rep.pagos.length} pagos. El encabezado ` +
        'refleja el primero; el detalle completo queda en raw_data.pagos.'
    );
  }
  const primero = rep.pagos[0];

  // --- 1. Encabezado versionado (mismo UUID + hash = idempotente) -------------
  const { data: versiones, error: errVersiones } = await sb
    .from('payment_complements')
    .select('id, version, xml_hash, is_current, status')
    .eq('organization_id', ctx.organizationId)
    .eq('legal_entity_id', ctx.legalEntityId)
    .eq('uuid', rep.uuid)
    .order('version', { ascending: false });
  if (errVersiones) {
    throw new Error(`Buscando versiones del complemento ${rep.uuid}: ${errVersiones.message}`);
  }
  const actual = (versiones ?? []).find((v) => v.is_current);
  const mismoHash = (versiones ?? []).find((v) => String(v.xml_hash) === rep.xml_hash);
  const fechaPagoRaw = primero.fecha_pago ? new Date(primero.fecha_pago) : null;
  const fechaPagoIso =
    fechaPagoRaw && !Number.isNaN(fechaPagoRaw.getTime())
      ? fechaPagoRaw.toISOString()
      : new Date().toISOString();
  if (primero.fecha_pago && (!fechaPagoRaw || Number.isNaN(fechaPagoRaw.getTime()))) {
    advertencias.push(
      `Fecha de pago inválida en ${rep.uuid} («${primero.fecha_pago}»); se usó la fecha de importación.`
    );
  }
  const base = {
    organization_id: ctx.organizationId,
    legal_entity_id: ctx.legalEntityId,
    uuid: rep.uuid,
    payment_date: fechaPagoIso,
    payment_form: primero.forma_pago || '99',
    amount: primero.monto,
    currency: primero.moneda,
    tipo_cambio: primero.tipo_cambio,
    num_operacion: primero.num_operacion ?? null,
    rfc_emisor_cta_ord: primero.rfc_emisor_cta_ord ?? null,
    nombre_banco_ord: primero.nombre_banco_ord ?? null,
    cta_ordenante: primero.cta_ordenante ?? null,
    rfc_emisor_cta_ben: primero.rfc_emisor_cta_ben ?? null,
    nombre_banco_ben: primero.nombre_banco_ben ?? null,
    cta_beneficiaria: primero.cta_beneficiaria ?? null,
    tipo_cadena_pago: primero.tipo_cadena_pago ?? null,
    xml_storage_path: xmlStoragePath ?? null,
    raw_data: {
      version_rep: rep.version_reP,
      emisor_rfc: rep.issuer_rfc,
      emisor_nombre: rep.issuer_name,
      receptor_rfc: rep.receiver_rfc,
      receptor_nombre: rep.receiver_name,
      pagos: rep.pagos,
      xml_hash: rep.xml_hash,
    },
  };

  let complementoId: string;
  if (mismoHash) {
    complementoId = String(mismoHash.id);
    advertencias.push(`Reimportación idempotente del complemento ${rep.uuid}: no se duplica.`);
  } else if (actual) {
    const { error: errSupersede } = await sb
      .from('payment_complements')
      .update({ is_current: false, status: 'superseded' })
      .eq('id', actual.id);
    if (errSupersede) {
      throw new Error(`Marcando la versión anterior de ${rep.uuid}: ${errSupersede.message}`);
    }
    const { data: nueva, error } = await sb
      .from('payment_complements')
      .insert({
        ...base,
        version: Number(actual.version) + 1,
        is_current: true,
        supersedes_id: actual.id,
        xml_hash: rep.xml_hash,
        status: 'imported',
        source: 'import',
      })
      .select('id')
      .single();
    if (error || !nueva) {
      await sb.from('payment_complements').update({ is_current: true, status: actual.status ?? 'imported' }).eq('id', actual.id);
      throw new Error(`Guardando la nueva versión de ${rep.uuid}: ${error?.message}`);
    }
    complementoId = String(nueva.id);
    advertencias.push(`Nueva versión ${Number(actual.version) + 1} del complemento ${rep.uuid}.`);
  } else {
    const { data: nueva, error } = await sb
      .from('payment_complements')
      .insert({
        ...base,
        version: 1,
        is_current: true,
        supersedes_id: null,
        xml_hash: rep.xml_hash,
        status: 'imported',
        source: 'import',
      })
      .select('id')
      .single();
    if (error || !nueva) {
      throw new Error(`Guardando el complemento ${rep.uuid}: ${error?.message}`);
    }
    complementoId = String(nueva.id);
  }

  // --- 2. Resolver las facturas relacionadas ----------------------------------
  const uuidsRelacionados = [
    ...new Set(rep.pagos.flatMap((p) => p.doctos.map((d) => d.id_documento)).filter(Boolean)),
  ];
  const idPorUuid = new Map<string, string>();
  if (uuidsRelacionados.length > 0) {
    for (let i = 0; i < uuidsRelacionados.length; i += 150) {
      const lote = uuidsRelacionados.slice(i, i + 150);
      const { data, error } = await sb
        .from('cfdi_documents')
        .select('id, uuid')
        .eq('organization_id', ctx.organizationId)
        .eq('legal_entity_id', ctx.legalEntityId)
        .in('uuid', lote);
      if (error) throw new Error(`Buscando las facturas relacionadas: ${error.message}`);
      for (const f of data ?? []) idPorUuid.set(String(f.uuid).toUpperCase(), String(f.id));
    }
  }

  // --- 3. Documentos relacionados ---------------------------------------------
  const filas: FilaAplicacionPago[] = [];
  for (const pago of rep.pagos) {
    for (const docto of pago.doctos) {
      const cfdiDocumentoId = idPorUuid.get(docto.id_documento.toUpperCase());
      if (!cfdiDocumentoId) {
        sinRelacionar.push({
          complemento_uuid: rep.uuid,
          factura_uuid: docto.id_documento,
        });
        continue;
      }
      filas.push({
        organization_id: ctx.organizationId,
        legal_entity_id: ctx.legalEntityId,
        payment_complement_id: complementoId,
        cfdi_document_id: cfdiDocumentoId,
        related_cfdi_uuid: docto.id_documento.toUpperCase(),
        partiality_number: docto.num_parcialidad,
        imp_saldo_ant: docto.imp_saldo_ant,
        imp_pagado: docto.imp_pagado,
        imp_saldo_insoluto: docto.imp_saldo_insoluto,
        moneda_dr: docto.moneda_dr,
        tipo_cambio_dr: pago.tipo_cambio || 1,
        equivalencia_dr: docto.equivalencia_dr ?? null,
      });
    }
  }

  // Un emisor puede repetir la misma (factura, parcialidad) en varios nodos
  // Pago (REP 00AE1100). Dos filas con la misma llave de conflicto en un solo
  // upsert hacen que Postgres rechace el guardado, así que se fusionan antes.
  const filasFusionadas = fusionarAplicacionesPago(filas);
  if (filasFusionadas.length < filas.length) {
    advertencias.push(
      `El complemento ${rep.uuid} repite ${filas.length - filasFusionadas.length} aplicacion(es) para la misma factura y parcialidad; se fusionaron en una sola (pagado = suma).`
    );
  }

  if (filasFusionadas.length > 0) {
    const hallazgosValidacion = validarComplementoPago(
      {
        payment_form: primero.forma_pago || '',
        currency: primero.moneda || 'MXN',
        tipo_cambio: Number(primero.tipo_cambio || 1),
        doctos: filasFusionadas.map((f) => ({
          id_documento: f.related_cfdi_uuid,
          num_parcialidad: f.partiality_number,
          imp_saldo_ant: f.imp_saldo_ant,
          imp_pagado: f.imp_pagado,
          imp_saldo_insoluto: f.imp_saldo_insoluto,
        })),
      },
      { formas: new Set(), metodos: new Set() }
    );
    for (const h of hallazgosValidacion) {
      advertencias.push(`${h.regla}: ${h.motivo}`);
    }

    const { data, error } = await sb
      .from('payment_complement_documents')
      .upsert(filasFusionadas, {
        onConflict: 'payment_complement_id,related_cfdi_uuid,partiality_number',
        ignoreDuplicates: false,
      })
      .select('id');
    if (error) throw new Error(`Guardando las aplicaciones de pago: ${error.message}`);
    if ((data ?? []).length !== filasFusionadas.length) {
      advertencias.push(
        `Se esperaban ${filasFusionadas.length} aplicaciones y se guardaron ${(data ?? []).length}.`
      );
    }
  }

  if (sinRelacionar.length > 0) {
    advertencias.push(
      `${sinRelacionar.length} factura(s) relacionada(s) aún no están importadas: ` +
        sinRelacionar.map((s) => s.factura_uuid.slice(0, 8) + '…').join(', ') +
        '. Se resolverán al importarlas.'
    );
  }

  notificarActualizacionPpdRep({
    organizationId: ctx.organizationId,
    legalEntityId: ctx.legalEntityId,
    motivo: 'rep_imported',
  });

  return {
    complemento_id: complementoId,
    uuid: rep.uuid,
    doctos_guardados: filasFusionadas.length,
    sin_relacionar: sinRelacionar,
    advertencias,
  };
}

/**
 * Recorre un lote de CFDI ya importados y persiste los que sean Complementos de Pago.
 *
 * Se llama DESPUÉS del upsert de `cfdi_documents` para que la factura relacionada pueda
 * resolverse aunque el complemento y la factura vengan en el mismo lote (el SAT los
 * entrega juntos con frecuencia).
 *
 * Un fallo aquí NO invalida los CFDI del lote: se anota como advertencia. El
 * complemento es un dato derivado que se puede reintentar.
 */
export async function persistirReps(
  cfdis: CanonicalCfdi[],
  ctx: Pick<ImportContext, 'organizationId' | 'legalEntityId'>,
  xmlStoragePathBase?: string
): Promise<RepBatchSummary> {
  const resumen: RepBatchSummary = {
    complementos: 0,
    doctos: 0,
    sin_relacionar: [],
    advertencias: [],
  };

  const posibles = cfdis.filter((c) => String(c.cfdi_type).toUpperCase() === 'P' && c.raw_xml);
  for (const cfdi of posibles) {
    try {
      const rep = await parseREP(cfdi.raw_xml);
      const r = await importarRep(
        rep,
        ctx,
        xmlStoragePathBase ? `${xmlStoragePathBase}/${rep.uuid}.xml` : undefined
      );
      resumen.complementos++;
      resumen.doctos += r.doctos_guardados;
      resumen.sin_relacionar.push(...r.sin_relacionar);
      resumen.advertencias.push(...r.advertencias);
    } catch (e) {
      resumen.advertencias.push(
        `Complemento ${cfdi.uuid}: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  return resumen;
}
