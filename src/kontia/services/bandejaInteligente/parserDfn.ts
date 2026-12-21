// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import type { FiscalDocument } from './dfn';
import { sha256Hex } from './dfn';
import { parsearCfdiXml } from '../cfdiXml';
import { parsearNomina12 } from '../nomina/parserNomina12';
/**
 * Parser CFDI → DFN. ÚNICA frontera con XML de la Bandeja Inteligente:
 * ningún otro módulo consume XML CFDI directo, todos consumen DFN.
 * Reusa el parser verificado `parsearCfdiXml` (CFDI 4.0) para comprobante,
 * partes, montos y timbre; aquí solo se extrae el detalle de conceptos que
 * aquel conserva como conteo, y se normaliza al contrato FiscalDocument.
 */
function attr(tag: string, name: string): string { const m = tag.match(new RegExp(name + '="([^"]*)"')); return m ? m[1] : ''; }
function tags(xml: string, name: string): string[] { return [...xml.matchAll(new RegExp('<(?:[a-zA-Z]+:)?' + name + '\\b[^>]*>', 'g'))].map((m) => m[0]); }
const num = (v: string) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export function parseCfdiXmlToDfn(xml: string, opts: { tenantId: string; source?: string; downloadSource?: string }): FiscalDocument {
  const cfdi = parsearCfdiXml(xml);
  const tipo = cfdi.tipo || 'I';
  const conceptos: FiscalDocument['concepts'] = tags(xml, 'Concepto').map((t) => ({
    productServiceCode: attr(t, 'ClaveProdServ'), description: attr(t, 'Descripcion'),
    quantity: num(attr(t, 'Cantidad')), unitPrice: num(attr(t, 'ValorUnitario')), amount: num(attr(t, 'Importe')), unitCode: attr(t, 'ClaveUnidad') }));
  const trasladados: FiscalDocument['taxes']['transferred'] = [
    ...(cfdi.trasladosIva ? [{ tax: 'IVA' as const, rate: 0.16, amount: cfdi.trasladosIva }] : []),
    ...(cfdi.trasladosIeps ? [{ tax: 'IEPS' as const, rate: 0, amount: cfdi.trasladosIeps }] : []),
  ];
  const retenidos: FiscalDocument['taxes']['withheld'] = [
    ...(cfdi.retIsr ? [{ tax: 'ISR' as const, rate: 0, amount: cfdi.retIsr }] : []),
    ...(cfdi.retIva ? [{ tax: 'IVA' as const, rate: 0, amount: cfdi.retIva }] : []),
  ];
  // Respaldo DFN: si el comprobante no trae TotalImpuestos* (el parser base
  // solo suma el bloque global), normalizamos los nodos Traslado/Retencion.
  const TAX_POR_CODIGO: Record<string, 'IVA' | 'ISR' | 'IEPS'> = { '002': 'IVA', '001': 'ISR', '003': 'IEPS' };
  if (trasladados.length === 0) {
    for (const t of tags(xml, 'Traslado')) {
      const tax = TAX_POR_CODIGO[attr(t, 'Impuesto')];
      if (tax) trasladados.push({ tax, rate: num(attr(t, 'TasaOCuota')), amount: num(attr(t, 'Importe')) });
    }
  }
  if (retenidos.length === 0) {
    for (const t of tags(xml, 'Retencion')) {
      const tax = TAX_POR_CODIGO[attr(t, 'Impuesto')];
      if (tax) retenidos.push({ tax, rate: num(attr(t, 'TasaOCuota')), amount: num(attr(t, 'Importe')) });
    }
  }
  const docType = tipo === 'N' ? 'NOMINA' : tipo === 'P' ? 'PAGO' : tipo === 'T' ? 'TRASLADO' : tipo === 'E' ? 'EGRESO' : 'INGRESO';
  // Integración nómina: si el CFDI es tipo N, se reutiliza el parser de nómina
  // (modelo canónico con accountingEvents) para llenar complements.nomina.
  // Si el complemento no se puede leer, el DFN sigue como antes (sólo presencia).
  let complementoNomina: unknown = null;
  if (tipo === 'N') {
    try {
      complementoNomina = parsearNomina12(xml, { tenantId: opts.tenantId, estatusSAT: 'VIGENTE' });
    } catch {
      complementoNomina = null;
    }
  }
  const now = new Date().toISOString();
  const uuid = cfdi.uuid.toUpperCase();
  return {
    id: 'dfn_' + (uuid ? uuid.replace(/-/g, '').slice(0, 16).toLowerCase() : sha256Hex(xml).slice(0, 16)),
    uuid, tenantId: opts.tenantId, documentType: docType, cfdiType: tipo, source: opts.source ?? 'SAT', createdAt: now,
    issueDate: cfdi.fecha,
    issuer: { rfc: cfdi.emisorRfc, name: cfdi.emisorNombre, taxRegime: cfdi.emisorRegimen ?? '' },
    receiver: { rfc: cfdi.receptorRfc, name: cfdi.receptorNombre, zipCode: cfdi.receptorDomicilioCp ?? '', cfdiUse: cfdi.receptorUsoCfdi ?? '' },
    amounts: { subtotal: cfdi.subtotal, discount: cfdi.descuento, taxesTransferred: cfdi.totalImpuestosTrasladados || trasladados.reduce((a, t) => a + t.amount, 0), taxesWithheld: cfdi.totalImpuestosRetenidos || retenidos.reduce((a, t) => a + t.amount, 0), total: cfdi.total, currency: cfdi.moneda || 'MXN', exchangeRate: cfdi.tipoCambio ?? 1 },
    concepts: conceptos,
    taxes: { transferred: trasladados, withheld: retenidos },
    payment: { paymentMethod: cfdi.metodoPago ?? '', paymentForm: cfdi.formaPago ?? '', paymentFormDescription: '', bankAccount: '' },
    classification: {
      perConcept: [],
      summary: {
        status: 'review',
        confidence: 0,
        satGroupingCode: null,
        businessContext: null,
        targetSubmodule: null,
        reconciliationRoute: null,
        rulesApplied: [],
        reasons: ['Pendiente de clasificar con el motor único.'],
        suggestedCategory: null,
        confirmedByUser: false,
        confirmedSatGroupingCode: null,
      },
    },
    deductibility: { status: null, deductibleAmount: 0, nonDeductibleAmount: 0, ivaAccreditable: 0, ivaNonAccreditable: 0, rulesApplied: [], observations: [] },
    businessOrigin: { type: null },
    policyDraft: { status: null, templateCode: null, entries: [] },
    satMetadata: { satStatus: 'VIGENTE', downloadSource: opts.downloadSource ?? 'SAT', downloadDate: now, xmlHash: sha256Hex(xml), isCancelled: false, replacementUuid: null },
    complements: { nomina: complementoNomina ?? (/Nomina/i.test(xml) ? { present: true } : null), pagos: /Pagos/i.test(xml) ? { present: true } : null, cartaPorte: /CartaPorte/i.test(xml) ? { present: true } : null, comercioExterior: /ComercioExterior/i.test(xml) ? { present: true } : null },
    workflow: { currentStatus: 'NEW', history: [{ status: 'NEW', timestamp: now }] },
  };
}
