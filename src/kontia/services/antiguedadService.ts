/**
 * KONTIA — Antigüedad CxC/CxP por contraparte
 * ---------------------------------------------------------------------------
 * Toma las facturas que devuelve portfolio_invoices (saldo = total - aplicado)
 * y las agrupa por RFC/cliente-proveedor. Usa due_date del RPC; si no existe,
 * cae a la fecha de emisión.
 *
 * Buckets: 0-30, 31-60, 61-90, 90+ días desde el vencimiento al corte.
 */

export const BUCKETS_ANTIGUEDAD = ['0_30', '31_60', '61_90', '90_plus'] as const;
export type BucketAntiguedad = (typeof BUCKETS_ANTIGUEDAD)[number];

export interface FacturaAntiguedad {
  id?: string;
  uuid?: string;
  rfc: string;
  name: string;
  date: string;
  due_date?: string | null;
  total_cents: number;
  applied_cents: number;
  currency?: string;
  precision_supported?: boolean;
}

export interface FilaAntiguedad {
  rfc: string;
  nombre: string;
  total: number;
  pendientes: number;
  buckets: Record<BucketAntiguedad, number>;
}

export interface ResultadoAntiguedadDetalle {
  corte: string;
  filas: FilaAntiguedad[];
  total: number;
  pendientes: number;
  buckets: Record<BucketAntiguedad, number>;
  excluidas: number;
}

const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100 + 0;
const fecha = (v: unknown): string => String(v ?? '').slice(0, 10);
const diasEntre = (desde: string, hasta: string): number => {
  if (!desde || !hasta) return 0;
  const a = new Date(desde + 'T00:00:00Z').getTime();
  const b = new Date(hasta + 'T00:00:00Z').getTime();
  return Math.round((b - a) / 86400000);
};
const bucketDe = (dias: number): BucketAntiguedad => dias <= 30 ? '0_30' : dias <= 60 ? '31_60' : dias <= 90 ? '61_90' : '90_plus';
const vacio = (): Record<BucketAntiguedad, number> => ({ '0_30': 0, '31_60': 0, '61_90': 0, '90_plus': 0 });

export function agruparAntiguedad(
  facturas: FacturaAntiguedad[],
  opciones: { corte: string }
): ResultadoAntiguedadDetalle {
  const corte = fecha(opciones.corte);
  const grupos = new Map<string, FilaAntiguedad>();
  const totales = vacio();
  let total = 0;
  let pendientes = 0;
  let excluidas = 0;

  for (const f of facturas) {
    if (f.currency && f.currency !== 'MXN') { excluidas++; continue; }
    if (f.precision_supported === false) { excluidas++; continue; }
    const saldo = r2(Number(f.total_cents) / 100 - Number(f.applied_cents ?? 0) / 100);
    if (!(saldo > 0)) continue;
    const vencimiento = fecha(f.due_date) || fecha(f.date);
    const dias = Math.max(0, diasEntre(vencimiento, corte));
    const bucket = bucketDe(dias);
    const rfc = String(f.rfc ?? '').toUpperCase();
    const fila = grupos.get(rfc) ?? { rfc, nombre: String(f.name ?? rfc), total: 0, pendientes: 0, buckets: vacio() };
    fila.total = r2(fila.total + saldo);
    fila.pendientes += 1;
    fila.buckets[bucket] = r2(fila.buckets[bucket] + saldo);
    grupos.set(rfc, fila);
    total = r2(total + saldo);
    totales[bucket] = r2(totales[bucket] + saldo);
    pendientes += 1;
  }

  return {
    corte,
    filas: [...grupos.values()].sort((a, b) => b.total - a.total),
    total,
    pendientes,
    buckets: totales,
    excluidas,
  };
}
