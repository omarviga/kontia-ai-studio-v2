import { estadoPagoPpd, type EstadoPagoPpd } from '@/kontia/services/pagosPpd';
import type { BankTransaction, ReconciliationMatch } from '@/kontia/types/kontia';

export type MotivoSinSoporte = 'sin_factura' | 'ppd_sin_rep';

export interface MovimientoSinSoporte {
  transactionId: string;
  fecha: string;
  descripcion: string;
  tipo: 'credit' | 'debit';
  monto: number;
  motivo: MotivoSinSoporte;
  detalle: string;
  uuidsRelacionados: string[];
}

export interface ResumenSinSoporte {
  total: number;
  sinFactura: number;
  ppdSinRep: number;
  montoTotal: number;
  items: MovimientoSinSoporte[];
}

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Clasifica los movimientos del periodo que carecen de respaldo documental completo:
 * - `sin_factura`: sin ningún CFDI vinculado en un match no rechazado.
 * - `ppd_sin_rep`: vinculado a al menos una factura PPD vigente sin REP vigente registrado.
 */
export function clasificarMovimientosSinSoporte(
  transactions: BankTransaction[],
  matches: Record<string, ReconciliationMatch>,
  estadosPpd: Map<string, EstadoPagoPpd> = new Map(),
): ResumenSinSoporte {
  const items: MovimientoSinSoporte[] = [];

  for (const tx of transactions) {
    const match = matches[tx.id];
    const linksActivos =
      match && match.status !== 'rejected' ? (match.cfdi_links ?? []) : [];

    if (linksActivos.length === 0) {
      items.push({
        transactionId: tx.id,
        fecha: tx.transaction_date,
        descripcion: tx.description,
        tipo: tx.transaction_type,
        monto: r2(Number(tx.amount)),
        motivo: 'sin_factura',
        detalle:
          tx.status === 'in_transit'
            ? 'Partida en tránsito sin factura vinculada'
            : 'Sin CFDI vinculado',
        uuidsRelacionados: [],
      });
      continue;
    }

    const ppdFaltantes: string[] = [];
    for (const link of linksActivos) {
      const cfdi = link.cfdi;
      if (!cfdi) continue;
      if (cfdi.payment_method !== 'PPD' || cfdi.sat_status === 'cancelado') continue;

      const estado = estadosPpd.get(cfdi.id);
      const tieneRepEnEstado = Boolean(estado && estado.complementos.length > 0);
      const tieneRepEnCfdi = cfdi.rep_status === 'received';

      if (!tieneRepEnEstado && !tieneRepEnCfdi) {
        ppdFaltantes.push(cfdi.uuid);
      }
    }

    if (ppdFaltantes.length > 0) {
      const unicos = [...new Set(ppdFaltantes)];
      items.push({
        transactionId: tx.id,
        fecha: tx.transaction_date,
        descripcion: tx.description,
        tipo: tx.transaction_type,
        monto: r2(Number(tx.amount)),
        motivo: 'ppd_sin_rep',
        detalle:
          unicos.length === 1
            ? 'Factura PPD sin complemento de pago (REP) vigente'
            : `${unicos.length} facturas PPD sin complemento de pago (REP) vigente`,
        uuidsRelacionados: unicos,
      });
    }
  }

  items.sort((a, b) => b.fecha.localeCompare(a.fecha));

  const sinFactura = items.filter((i) => i.motivo === 'sin_factura').length;
  const ppdSinRep = items.filter((i) => i.motivo === 'ppd_sin_rep').length;
  const montoTotal = r2(items.reduce((sum, i) => sum + Math.abs(i.monto), 0));

  return {
    total: items.length,
    sinFactura,
    ppdSinRep,
    montoTotal,
    items,
  };
}

/**
 * Consulta en Supabase el estado vigente de complementos REP para todas las
 * facturas PPD vinculadas a los movimientos del periodo.
 */
export async function cargarEstadosPpdDeMovimientos(
  transactions: BankTransaction[],
  matches: Record<string, ReconciliationMatch>,
): Promise<Map<string, EstadoPagoPpd>> {
  const idsPpd = new Set<string>();
  for (const tx of transactions) {
    const match = matches[tx.id];
    if (!match || match.status === 'rejected') continue;
    for (const link of match.cfdi_links ?? []) {
      const cfdi = link.cfdi;
      if (cfdi && cfdi.payment_method === 'PPD' && cfdi.sat_status !== 'cancelado' && cfdi.id) {
        idsPpd.add(cfdi.id);
      }
    }
  }
  if (idsPpd.size === 0) return new Map();
  return estadoPagoPpd([...idsPpd]);
}

function escaparCsv(valor: string): string {
  const texto = String(valor ?? '');
  const seguro = /^[=+\-@\t\r]/.test(texto) ? `'${texto}` : texto;
  return `"${seguro.replace(/"/g, '""')}"`;
}

export function generarCsvSinSoporte(items: MovimientoSinSoporte[]): string {
  const encabezados = ['Fecha', 'Tipo', 'Monto', 'Motivo', 'Detalle', 'Descripcion', 'UUIDs'];
  const filas = items.map((item) => [
    item.fecha,
    item.tipo === 'credit' ? 'Abono' : 'Cargo',
    item.monto.toFixed(2),
    item.motivo === 'sin_factura' ? 'Sin factura' : 'PPD sin REP',
    item.detalle,
    item.descripcion,
    item.uuidsRelacionados.join(' | '),
  ]);
  return [encabezados, ...filas]
    .map((fila) => fila.map(escaparCsv).join(','))
    .join('\r\n');
}
