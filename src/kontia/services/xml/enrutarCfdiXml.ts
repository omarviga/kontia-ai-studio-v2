// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { getSupabase } from '@/kontia/lib/supabase';
import { parseInvoicePaperXml } from '../invoicePaper';
import { prepareInvoiceXml, savePreparedInvoice } from '../invoiceImport';
import { esComplementoDePago, parseREP } from '../importer/parsers/rep';
import { importarRep } from '../repService';
import { parseCfdiXmlToDfn } from '../bandejaInteligente/parserDfn';
import { crearRepositorioSupabase, type SupabaseLike } from '../bandejaInteligente/dfnRepository';

export type TipoCfdiEnrutado = 'I' | 'E' | 'P' | 'N' | 'T';
export type DestinoEnrutado = 'facturas_dfn' | 'rep' | 'nomina_dfn' | 'traslado_dfn';

export interface EnrutamientoResultado {
  tipo: TipoCfdiEnrutado;
  destino: DestinoEnrutado;
  status: 'imported' | 'existing' | 'repaired' | 'imported_with_pending';
  uuid: string;
  dualProjected?: boolean;
  dfnWarning?: string;
  advertencias?: string[];
}

export interface ContextoEnrutamiento {
  organizationId: string;
  legalEntityId: string;
  userId: string;
  rfc: string;
  direction?: 'issued' | 'received' | 'auto';
}

/** Lightweight TipoDeComprobante detector that works across I, E, P, N, and T XMLs. */
export function detectarTipoCfdi(xml: string): TipoCfdiEnrutado {
  if (esComplementoDePago(xml)) return 'P';
  const match = xml.match(/\bTipoDeComprobante\s*=\s*["']([IEPNT])["']/i);
  if (match?.[1]) return match[1].toUpperCase() as TipoCfdiEnrutado;
  const paper = parseInvoicePaperXml(xml);
  const t = (paper.type || 'I').toUpperCase();
  if (t === 'I' || t === 'E' || t === 'P' || t === 'N' || t === 'T') return t;
  throw new Error(`TipoDeComprobante no soportado: ${t || 'vacío'}`);
}

export function etiquetaDestino(destino: DestinoEnrutado): string {
  switch (destino) {
    case 'facturas_dfn':
      return 'Facturas + DFN';
    case 'rep':
      return 'Complemento REP';
    case 'nomina_dfn':
      return 'Nómina (DFN)';
    case 'traslado_dfn':
      return 'Traslado / Carta Porte (DFN)';
  }
}

function detectarDireccionIngresoEgreso(xml: string, rfcEntidad: string): 'issued' | 'received' {
  const rfcNorm = rfcEntidad.trim().toUpperCase();
  const paper = parseInvoicePaperXml(xml);
  const emisor = paper.issuer.rfc.trim().toUpperCase();
  const receptor = paper.receiver.rfc.trim().toUpperCase();
  if (emisor === rfcNorm) return 'issued';
  if (receptor === rfcNorm) return 'received';
  throw new Error(`Ni el emisor (${emisor}) ni el receptor (${receptor}) coinciden con el RFC activo (${rfcNorm}).`);
}

/**
 * Single router entry point for CFDI XMLs by `TipoDeComprobante`:
 * - I / E -> canonical `cfdi_documents` + linked DFN projection (plus dual inter-company if applicable)
 * - P -> REP (`payment_complements` / `importarRep`)
 * - N -> Nomina DFN (`complements.nomina` via `parsearNomina12`)
 * - T -> Traslado / Carta Porte DFN
 */
export async function enrutarYGuardarCfdiXml(
  name: string,
  xml: string,
  ctx: ContextoEnrutamiento,
): Promise<EnrutamientoResultado> {
  const tipo = detectarTipoCfdi(xml);
  const rfcNorm = ctx.rfc.trim().toUpperCase();

  if (tipo === 'I' || tipo === 'E') {
    const dir =
      ctx.direction && ctx.direction !== 'auto'
        ? ctx.direction
        : detectarDireccionIngresoEgreso(xml, rfcNorm);
    const prepared = await prepareInvoiceXml(name, xml, rfcNorm, dir);
    const res = await savePreparedInvoice(prepared, {
      organizationId: ctx.organizationId,
      legalEntityId: ctx.legalEntityId,
      userId: ctx.userId,
      rfc: rfcNorm,
      direction: dir,
    });
    return {
      tipo,
      destino: 'facturas_dfn',
      status: res.status,
      uuid: prepared.cfdi.uuid.toUpperCase(),
      dualProjected: res.dualProjected,
      dfnWarning: res.dfnWarning,
      advertencias: prepared.advertencias,
    };
  }

  if (tipo === 'P') {
    const rep = await parseREP(xml);
    const emisor = rep.issuer_rfc.trim().toUpperCase();
    const receptor = rep.receiver_rfc.trim().toUpperCase();
    if (emisor !== rfcNorm && receptor !== rfcNorm) {
      throw new Error(`El REP (${rep.uuid}) no corresponde al RFC activo (${rfcNorm}).`);
    }
    const repRes = await importarRep(rep, {
      organizationId: ctx.organizationId,
      legalEntityId: ctx.legalEntityId,
    });
    const advertencias = [
      ...(repRes.advertencias ?? []),
      ...(repRes.sin_relacionar?.length
        ? [`Importado sin relacionar: ${repRes.sin_relacionar.length} factura(s) pendiente(s) de importar.`]
        : []),
    ];
    return {
      tipo: 'P',
      destino: 'rep',
      status: 'imported',
      uuid: rep.uuid.toUpperCase(),
      advertencias,
    };
  }

  // N (Nómina) and T (Traslado / Carta Porte) -> persisted DFN projection.
  const dfn = parseCfdiXmlToDfn(xml, {
    tenantId: ctx.organizationId,
    source: tipo === 'N' ? 'NOMINA_IMPORT' : 'TRASLADO_IMPORT',
    downloadSource: tipo === 'N' ? 'NOMINA_IMPORT' : 'TRASLADO_IMPORT',
  });
  if (!dfn.uuid) {
    throw new Error(`El XML tipo ${tipo} no contiene UUID de TimbreFiscalDigital.`);
  }
  const emisor = (dfn.issuer.rfc ?? '').trim().toUpperCase();
  const receptor = (dfn.receiver.rfc ?? '').trim().toUpperCase();
  if (rfcNorm && emisor !== rfcNorm && receptor !== rfcNorm) {
    throw new Error(`El comprobante tipo ${tipo} (${dfn.uuid}) no corresponde al RFC activo (${rfcNorm}).`);
  }

  const sb = getSupabase();
  const repo = crearRepositorioSupabase(sb as unknown as SupabaseLike);
  const res = await repo.guardarDfn(
    { ...dfn, legalEntityId: ctx.legalEntityId },
    {
      legalEntityId: ctx.legalEntityId,
      rawXmlPath: `${ctx.organizationId}/${ctx.legalEntityId}/${dfn.satMetadata.xmlHash || dfn.uuid}.xml`,
    },
  );
  return {
    tipo,
    destino: tipo === 'N' ? 'nomina_dfn' : 'traslado_dfn',
    status: res === 'actualizado' ? 'existing' : 'imported',
    uuid: dfn.uuid,
    advertencias:
      tipo === 'N' && !dfn.complements.nomina
        ? ['El XML tipo N se guardó como DFN sin complemento de Nómina 1.2 legible.']
        : undefined,
  };
}
