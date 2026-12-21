import type { DocumentoExtranjero } from './documentosExtranjerosService';
import type { TratamientoFiscalExtranjero } from './fiscalExtranjeroService';
export interface ResumenImpuestosExtranjeros {
  documentos: number;
  baseMxn: number;
  ivaMxn: number;
  isrMxn: number;
  porTratamiento: Array<{ tratamiento: TratamientoFiscalExtranjero; documentos: number; baseMxn: number; ivaMxn: number; isrMxn: number }>;
  porMoneda: Array<{ moneda: string; documentos: number; ivaMxn: number; isrMxn: number }>;
}
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100 + 0;
export function resumenImpuestosExtranjeros(documentos: DocumentoExtranjero[], desde?: string, hasta?: string): ResumenImpuestosExtranjeros {
  const filas = documentos.filter((d) => d.taxTreatment !== 'none' && (!desde || d.issueDate >= desde) && (!hasta || d.issueDate <= hasta));
  const porTratamiento = new Map<string, { tratamiento: TratamientoFiscalExtranjero; documentos: number; baseMxn: number; ivaMxn: number; isrMxn: number }>();
  const porMoneda = new Map<string, { moneda: string; documentos: number; ivaMxn: number; isrMxn: number }>();
  let baseMxn = 0, ivaMxn = 0, isrMxn = 0;
  for (const d of filas) {
    baseMxn = r2(baseMxn + d.taxBaseMxn); ivaMxn = r2(ivaMxn + d.ivaAmountMxn); isrMxn = r2(isrMxn + d.isrWithheldMxn);
    const t = porTratamiento.get(d.taxTreatment) ?? { tratamiento: d.taxTreatment, documentos: 0, baseMxn: 0, ivaMxn: 0, isrMxn: 0 };
    t.documentos++; t.baseMxn = r2(t.baseMxn + d.taxBaseMxn); t.ivaMxn = r2(t.ivaMxn + d.ivaAmountMxn); t.isrMxn = r2(t.isrMxn + d.isrWithheldMxn); porTratamiento.set(d.taxTreatment, t);
    const m = porMoneda.get(d.currency) ?? { moneda: d.currency, documentos: 0, ivaMxn: 0, isrMxn: 0 };
    m.documentos++; m.ivaMxn = r2(m.ivaMxn + d.ivaAmountMxn); m.isrMxn = r2(m.isrMxn + d.isrWithheldMxn); porMoneda.set(d.currency, m);
  }
  return { documentos: filas.length, baseMxn, ivaMxn, isrMxn, porTratamiento: [...porTratamiento.values()], porMoneda: [...porMoneda.values()] };
}

export interface FilaIsrRetenido {
  documentoId: string; contraparte: string; calculado: number; retenido: number; pendiente: number; pagos: number;
}
export interface ResumenIsrRetenido {
  calculado: number; retenido: number; pendiente: number; filas: FilaIsrRetenido[];
}
export function resumenIsrRetenido(documentos: DocumentoExtranjero[], pagos: Array<{ foreignDocumentId: string; isrWithheldMxn: number; approvedAt: string | null; reversedAt: string | null }>): ResumenIsrRetenido {
  const aprobados = pagos.filter((p) => p.approvedAt && !p.reversedAt);
  const porDoc = new Map<string, { retenido: number; pagos: number }>();
  for (const p of aprobados) {
    const x = porDoc.get(p.foreignDocumentId) ?? { retenido: 0, pagos: 0 };
    x.retenido = Math.round((x.retenido + Number(p.isrWithheldMxn)) * 100) / 100; x.pagos++;
    porDoc.set(p.foreignDocumentId, x);
  }
  const filas: FilaIsrRetenido[] = documentos.filter((d) => d.isrWithheldMxn > 0).map((d) => {
    const x = porDoc.get(d.id) ?? { retenido: 0, pagos: 0 };
    return { documentoId: d.id, contraparte: d.counterpartyName, calculado: d.isrWithheldMxn, retenido: x.retenido, pendiente: Math.round((d.isrWithheldMxn - x.retenido) * 100) / 100, pagos: x.pagos };
  });
  return { calculado: Math.round(filas.reduce((a, f) => a + f.calculado, 0) * 100) / 100, retenido: Math.round(filas.reduce((a, f) => a + f.retenido, 0) * 100) / 100, pendiente: Math.round(filas.reduce((a, f) => a + f.pendiente, 0) * 100) / 100, filas };
}


export interface FilaIvaAcreditable {
  documentoId: string; fecha: string; contraparte: string; moneda: string; baseMxn: number;
  calculado: number; acreditable: number; porPagar: number; reversado: number;
  estado: 'sin_propuesta' | 'pendiente' | 'aprobada' | 'reversada';
}
export interface ResumenIvaAcreditable {
  calculado: number; acreditableAprobado: number; porPagarAprobado: number; reversadoAprobado: number;
  pendienteAprobar: number; sinPropuesta: number; netoAcreditable: number; netoPorPagar: number;
  filas: FilaIvaAcreditable[];
}
export function resumenIvaAcreditable(documentos: DocumentoExtranjero[], estados: Record<string, string>): ResumenIvaAcreditable {
  const filas: FilaIvaAcreditable[] = [];
  let calculado = 0, acreditableAprobado = 0, porPagarAprobado = 0, reversadoAprobado = 0, pendienteAprobar = 0, sinPropuesta = 0;
  for (const d of documentos.filter((x) => x.ivaAmountMxn > 0)) {
    const iva = d.ivaAmountMxn; calculado = r2(calculado + iva);
    let estado: FilaIvaAcreditable['estado'];
    let acreditable = 0, porPagar = 0, reversado = 0;
    if (d.taxReversedAt) {
      estado = 'reversada'; reversado = iva; reversadoAprobado = r2(reversadoAprobado + iva);
    } else if (!d.taxProposalId) {
      estado = 'sin_propuesta'; sinPropuesta = r2(sinPropuesta + iva);
    } else if (estados[d.taxProposalId] === 'posted') {
      estado = 'aprobada'; acreditable = iva; porPagar = iva;
      acreditableAprobado = r2(acreditableAprobado + iva); porPagarAprobado = r2(porPagarAprobado + iva);
    } else {
      estado = 'pendiente'; pendienteAprobar = r2(pendienteAprobar + iva);
    }
    filas.push({ documentoId: d.id, fecha: d.issueDate, contraparte: d.counterpartyName, moneda: d.currency, baseMxn: d.taxBaseMxn, calculado: iva, acreditable, porPagar, reversado, estado });
  }
  return {
    calculado, acreditableAprobado, porPagarAprobado, reversadoAprobado, pendienteAprobar, sinPropuesta,
    netoAcreditable: r2(acreditableAprobado - reversadoAprobado), netoPorPagar: r2(porPagarAprobado - reversadoAprobado), filas,
  };
}

export interface FilaDiotExtranjera {
  documentoId: string; fecha: string; periodo: string; contraparte: string; taxId: string | null; moneda: string;
  tratamiento: string; baseMxn: number; ivaAcreditable: number; ivaPorPagar: number; isrRetenido: number;
  ivaReversado: number; estado: 'aprobada' | 'pendiente' | 'reversada'; cuenta: boolean;
}
export interface TotalesDiot { baseMxn: number; ivaAcreditable: number; ivaPorPagar: number; isrRetenido: number; ivaReversado: number; ivaNeto: number; }
export interface ResumenDiotExtranjera {
  filas: FilaDiotExtranjera[];
  totales: TotalesDiot;
  porPeriodo: Array<TotalesDiot & { periodo: string }>;
}
const totalDiot = (filas: FilaDiotExtranjera[]): TotalesDiot => {
  const contables = filas.filter((f) => f.cuenta);
  const baseMxn = r2(contables.reduce((a, f) => a + f.baseMxn, 0));
  const ivaAcreditable = r2(contables.reduce((a, f) => a + f.ivaAcreditable, 0));
  const ivaPorPagar = r2(contables.reduce((a, f) => a + f.ivaPorPagar, 0));
  const isrRetenido = r2(contables.reduce((a, f) => a + f.isrRetenido, 0));
  const ivaReversado = r2(contables.reduce((a, f) => a + f.ivaReversado, 0));
  return { baseMxn, ivaAcreditable, ivaPorPagar, isrRetenido, ivaReversado, ivaNeto: r2(ivaAcreditable - ivaReversado) };
};
/**
 * DIOT/601 informativa. No presenta nada al SAT.
 * originalAprobada: estado de accounting_proposals del proposal_id de la compra.
 * ivaAprobada: estado de la propuesta fiscal de IVA.
 */
export function resumenDiotExtranjera(
  documentos: DocumentoExtranjero[],
  estados: Record<string, string>,
  pagos: Array<{ foreignDocumentId: string; isrWithheldMxn: number; approvedAt: string | null; reversedAt: string | null }>,
  desde?: string,
  hasta?: string,
  periodo?: string,
): ResumenDiotExtranjera {
  const isrPorDoc = new Map<string, number>();
  for (const p of pagos) {
    if (!p.approvedAt || p.reversedAt) continue;
    isrPorDoc.set(p.foreignDocumentId, r2((isrPorDoc.get(p.foreignDocumentId) ?? 0) + Number(p.isrWithheldMxn)));
  }
  const filas: FilaDiotExtranjera[] = [];
  for (const d of documentos) {
    if (d.status === 'cancelled') continue;
    if (d.taxTreatment === 'none' && d.isrWithheldMxn === 0) continue;
    if (desde && d.issueDate < desde) continue;
    if (hasta && d.issueDate > hasta) continue;
    if (periodo && d.issueDate.slice(0, 7) !== periodo) continue;
    const originalAprobada = d.proposalId ? estados[d.proposalId] === 'posted' : false;
    const ivaAprobada = Boolean(originalAprobada && d.taxProposalId && estados[d.taxProposalId] === 'posted' && !d.taxReversedAt);
    const esReversada = Boolean(originalAprobada && d.taxReversedAt);
    const ivaAcreditable = ivaAprobada ? d.ivaAmountMxn : 0;
    const ivaPorPagar = ivaAprobada ? d.ivaAmountMxn : 0;
    const ivaReversado = esReversada ? d.ivaAmountMxn : 0;
    const isrRetenido = originalAprobada && d.isrWithheldMxn > 0 ? (isrPorDoc.get(d.id) ?? 0) : 0;
    filas.push({
      documentoId: d.id, fecha: d.issueDate, periodo: d.issueDate.slice(0, 7), contraparte: d.counterpartyName,
      taxId: d.taxId, moneda: d.currency, tratamiento: d.taxTreatment, baseMxn: d.taxBaseMxn, ivaAcreditable, ivaPorPagar, isrRetenido,
      ivaReversado, estado: !originalAprobada ? 'pendiente' : esReversada ? 'reversada' : (ivaAprobada || isrRetenido > 0 || d.ivaAmountMxn === 0) ? 'aprobada' : 'pendiente', cuenta: originalAprobada,
    });
  }
  const porPeriodoMap = new Map<string, FilaDiotExtranjera[]>();
  for (const f of filas) {
    const arr = porPeriodoMap.get(f.periodo) ?? []; arr.push(f); porPeriodoMap.set(f.periodo, arr);
  }
  const porPeriodo = [...porPeriodoMap.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([p, fs]) => ({ periodo: p, ...totalDiot(fs) }));
  return { filas, totales: totalDiot(filas), porPeriodo };
}
