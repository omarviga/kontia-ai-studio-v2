import type { CanonicalCfdi } from '../../types/importer';
import type { InvoicePaperData } from '../invoicePaper';
import type { DfnConcept, DfnTax, FiscalDocument } from '../bandejaInteligente/dfn';
import { sha256Hex } from '../bandejaInteligente/dfn';

export interface ProyeccionDfnOptions {
  tenantId: string;
  legalEntityId: string;
  cfdiDocumentId?: string | null;
  direction: 'issued' | 'received';
  source?: string;
  downloadSource?: string;
  paper?: InvoicePaperData;
  satStatus?: string;
  isCancelled?: boolean;
}

/**
 * Derives a canonical DFN (`FiscalDocument`) directly from an already-parsed
 * `CanonicalCfdi` without re-parsing XML. Guarantees Facturas and Buzón
 * Inteligente share identical totals, parties, concepts, and taxes.
 */
export function proyectarDfnDesdeCfdi(
  cfdi: CanonicalCfdi,
  opts: ProyeccionDfnOptions,
): FiscalDocument {
  const uuid = cfdi.uuid.trim().toUpperCase();
  const tipo = cfdi.cfdi_type || 'I';
  const docType =
    tipo === 'N'
      ? 'NOMINA'
      : tipo === 'P'
        ? 'PAGO'
        : tipo === 'T'
          ? 'TRASLADO'
          : tipo === 'E'
            ? 'EGRESO'
            : 'INGRESO';

  const conceptos: DfnConcept[] = (cfdi.conceptos ?? []).map((c) => {
    const quantity = Number(c.cantidad ?? 1);
    const amount = Number(c.importe ?? 0);
    const unitPrice = Number(c.valor_unitario ?? (quantity > 0 ? amount / quantity : amount));
    return {
      productServiceCode: String(c.clave_prodserv ?? '').trim(),
      description: String(c.descripcion ?? '').trim(),
      quantity: Number.isFinite(quantity) ? quantity : 1,
      unitPrice: Number.isFinite(unitPrice) ? unitPrice : 0,
      amount: Number.isFinite(amount) ? amount : 0,
      ...(c.clave_unidad ? { unitCode: c.clave_unidad } : {}),
    };
  });

  // Fallback to paper lines if canonical concepts were omitted by a caller.
  if (conceptos.length === 0 && opts.paper?.lines?.length) {
    for (const line of opts.paper.lines) {
      const quantity = Number(line.quantity ?? 1);
      const amount = Number(line.amount ?? 0);
      const unitPrice = Number(line.price ?? (quantity > 0 ? amount / quantity : amount));
      conceptos.push({
        productServiceCode: String(line.code ?? '').trim(),
        description: String(line.description ?? '').trim(),
        quantity: Number.isFinite(quantity) ? quantity : 1,
        unitPrice: Number.isFinite(unitPrice) ? unitPrice : 0,
        amount: Number.isFinite(amount) ? amount : 0,
      });
    }
  }

  const transferred: DfnTax[] = [];
  if (cfdi.iva_amount > 0) {
    const rate =
      cfdi.iva_base && cfdi.iva_base > 0
        ? Number((cfdi.iva_amount / cfdi.iva_base).toFixed(4))
        : 0.16;
    transferred.push({ tax: 'IVA', rate, amount: Number(cfdi.iva_amount) });
  }
  if (cfdi.ieps_amount > 0) {
    transferred.push({ tax: 'IEPS', rate: 0, amount: Number(cfdi.ieps_amount) });
  }

  const withheld: DfnTax[] = [];
  if (cfdi.ret_isr > 0) {
    withheld.push({ tax: 'ISR', rate: 0, amount: Number(cfdi.ret_isr) });
  }
  if (cfdi.ret_iva > 0) {
    withheld.push({ tax: 'IVA', rate: 0, amount: Number(cfdi.ret_iva) });
  }

  const taxesTransferred = Number(
    (transferred.reduce((sum, t) => sum + t.amount, 0)).toFixed(2),
  );
  const taxesWithheld = Number(
    (withheld.reduce((sum, t) => sum + t.amount, 0)).toFixed(2),
  );

  const now = new Date().toISOString();
  const xmlHash = cfdi.xml_hash || (cfdi.raw_xml ? sha256Hex(cfdi.raw_xml) : '');
  const shortUuid = uuid ? uuid.replace(/-/g, '').slice(0, 12).toLowerCase() : xmlHash.slice(0, 12);
  const shortEntity = opts.legalEntityId.replace(/-/g, '').slice(0, 8).toLowerCase();
  const isIngreso = opts.direction === 'issued';
  const isCancelled = Boolean(opts.isCancelled);
  const satStatus = isCancelled ? 'CANCELADO' : (opts.satStatus ?? 'VIGENTE');

  return {
    id: `dfn_${shortEntity}_${shortUuid}`,
    uuid,
    tenantId: opts.tenantId,
    legalEntityId: opts.legalEntityId,
    documentType: docType,
    cfdiType: tipo,
    source: opts.source ?? 'FACTURAS_IMPORT',
    createdAt: now,
    issueDate: cfdi.issue_date,
    issuer: {
      rfc: cfdi.issuer_rfc.trim().toUpperCase(),
      name: cfdi.issuer_name,
      taxRegime: cfdi.issuer_tax_regime ?? '',
    },
    receiver: {
      rfc: cfdi.receiver_rfc.trim().toUpperCase(),
      name: cfdi.receiver_name,
      zipCode: cfdi.receiver_domicilio_cp ?? '',
      cfdiUse: cfdi.receiver_uso_cfdi ?? '',
    },
    amounts: {
      subtotal: Number(cfdi.subtotal_amount ?? 0),
      discount: Number(cfdi.discount_amount ?? 0),
      taxesTransferred,
      taxesWithheld,
      total: Number(cfdi.total_amount ?? 0),
      currency: cfdi.currency || 'MXN',
      exchangeRate: Number(cfdi.exchange_rate ?? 1),
    },
    concepts: conceptos,
    taxes: { transferred, withheld },
    payment: {
      paymentMethod: cfdi.payment_method ?? '',
      paymentForm: cfdi.payment_form ?? '',
      paymentFormDescription: '',
      bankAccount: '',
    },
    classification: {
      perConcept: [],
      summary: {
        status: 'review',
        confidence: 0,
        satGroupingCode: null,
        businessContext: isIngreso ? 'ingreso' : null,
        targetSubmodule: isIngreso ? 'ventas' : null,
        reconciliationRoute: null,
        rulesApplied: [],
        reasons: [
          isIngreso
            ? 'Proyección DFN creada como ingreso para la empresa emisora.'
            : 'Proyección DFN creada como gasto/compra para la empresa receptora.',
        ],
        suggestedCategory: isIngreso ? 'VENTA' : null,
        confirmedByUser: false,
        confirmedSatGroupingCode: null,
      },
    },
    deductibility: {
      status: isIngreso ? 'NOT_APPLICABLE' : null,
      deductibleAmount: 0,
      nonDeductibleAmount: 0,
      ivaAccreditable: 0,
      ivaNonAccreditable: 0,
      rulesApplied: [],
      observations: [],
    },
    businessOrigin: {
      type: isIngreso ? 'VENTA' : null,
    },
    policyDraft: {
      status: null,
      templateCode: null,
      entries: [],
    },
    satMetadata: {
      satStatus,
      downloadSource: opts.downloadSource ?? 'FACTURAS_IMPORT',
      downloadDate: now,
      xmlHash,
      isCancelled,
      replacementUuid: null,
    },
    complements: {
      nomina: null,
      pagos: null,
      cartaPorte: null,
      comercioExterior: null,
    },
    workflow: {
      currentStatus: isCancelled ? 'REJECTED' : 'NEW',
      history: [
        {
          status: isCancelled ? 'REJECTED' : 'NEW',
          timestamp: now,
          by: 'unified-import',
          comments: isIngreso
            ? 'Proyección DFN desde importación unificada (empresa emisora).'
            : 'Proyección DFN desde importación unificada (empresa receptora).',
        },
      ],
    },
  };
}
