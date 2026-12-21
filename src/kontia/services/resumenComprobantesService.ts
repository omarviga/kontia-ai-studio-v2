/**
 * KONTIA — Resumen de comprobantes (solo lectura)
 * ---------------------------------------------------------------------------
 * Responde, por período y entidad, «¿cuánto facturé/recibí y cuánto IVA
 * generé?» sumando los campos YA persistidos en `cfdi_documents`.
 *
 * NO deriva ingresos ni utilidad: es facturación bruta. Solo suma los campos
 * validados `subtotal_amount`, `iva_amount`, `ret_isr` y `ret_iva`, separando
 * emitidos (la entidad es el emisor) de recibidos (la entidad es el receptor).
 *
 * REGLAS (guardarraíles de la Opción 2):
 *  - Solo lectura: nunca escribe en `cfdi_documents` ni en ninguna tabla.
 *  - Solo CFDI de ingreso (`cfdi_type = 'I'`) con `sat_status = 'vigente'`.
 *  - No resta descuentos ni notas de crédito: es lo facturado bruto (eso ya lo
 *    hace el motor 601; aquí solo se muestra el subtotal sin IVA).
 *  - Cero acoplamiento: no importa `motor601Service`, `constructorPolizaCfdi`
 *    ni `cfdiXml`.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface FilaCfdiResumen {
  subtotal_amount: number | string | null;
  iva_amount: number | string | null;
  ret_isr: number | string | null;
  ret_iva: number | string | null;
  issuer_rfc: string | null;
  receiver_rfc: string | null;
  cfdi_type: string | null;
  sat_status: string | null;
}

export interface LadoResumen {
  conteo: number;
  /** Suma de subtotal_amount (pesos, 2 decimales). */
  subtotal: number;
  /** Suma de iva_amount (pesos, 2 decimales). */
  iva: number;
  /** Suma de ret_isr (pesos, 2 decimales). */
  retIsr: number;
  /** Suma de ret_iva (pesos, 2 decimales). */
  retIva: number;
}

export interface ResumenComprobantes {
  emitidos: LadoResumen;
  recibidos: LadoResumen;
}

const redondear2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const aNumero = (v: number | string | null | undefined): number => {
  if (v === null || v === undefined) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Conteo/importe en cero: usado por la UI para estados vacíos. */
export const RESUMEN_VACIO: ResumenComprobantes = {
  emitidos: { conteo: 0, subtotal: 0, iva: 0, retIsr: 0, retIva: 0 },
  recibidos: { conteo: 0, subtotal: 0, iva: 0, retIsr: 0, retIva: 0 },
};

/**
 * Agregación PURA (la que valida el candado): suma subtotal, IVA y retenciones
 * de los CFDI vigentes, separando emitidos de recibidos. Excluye notas de
 * crédito (cfdi_type distinto de 'I') y cancelados.
 */
export function agregarComprobantes(filas: FilaCfdiResumen[], rfcEntidad: string): ResumenComprobantes {
  const rfc = String(rfcEntidad ?? '').trim().toUpperCase();
  const resumen: ResumenComprobantes = {
    emitidos: { conteo: 0, subtotal: 0, iva: 0, retIsr: 0, retIva: 0 },
    recibidos: { conteo: 0, subtotal: 0, iva: 0, retIsr: 0, retIva: 0 },
  };
  for (const f of filas) {
    if (f.cfdi_type !== 'I') continue;
    if ((f.sat_status ?? '').toLowerCase() !== 'vigente') continue;
    const emisor = String(f.issuer_rfc ?? '').trim().toUpperCase();
    const receptor = String(f.receiver_rfc ?? '').trim().toUpperCase();
    const esEmitido = emisor === rfc;
    const esRecibido = receptor === rfc && emisor !== rfc;
    const lado = esEmitido ? resumen.emitidos : esRecibido ? resumen.recibidos : null;
    if (!lado) continue;
    lado.conteo += 1;
    lado.subtotal = redondear2(lado.subtotal + aNumero(f.subtotal_amount));
    lado.iva = redondear2(lado.iva + aNumero(f.iva_amount));
    lado.retIsr = redondear2(lado.retIsr + aNumero(f.ret_isr));
    lado.retIva = redondear2(lado.retIva + aNumero(f.ret_iva));
  }
  return resumen;
}

/**
 * Lectura de solo lectura: suma los campos del CFDI para el período [desde,
 * hasta] (formato YYYY-MM-DD) de una entidad. No escribe nada.
 */
export async function cargarResumenComprobantes(entrada: {
  organizationId: string;
  legalEntityId: string;
  rfc: string;
  desde: string;
  hasta: string;
}): Promise<ResumenComprobantes> {
  const { data, error } = await getSupabase()
    .from('cfdi_documents')
    .select('subtotal_amount, iva_amount, ret_isr, ret_iva, issuer_rfc, receiver_rfc, cfdi_type, sat_status')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('cfdi_type', 'I')
    .eq('sat_status', 'vigente')
    .gte('issue_date', entrada.desde)
    .lte('issue_date', entrada.hasta);
  if (error) throw new Error(`Leyendo comprobantes del periodo: ${error.message}`);
  return agregarComprobantes((data ?? []) as FilaCfdiResumen[], entrada.rfc);
}
