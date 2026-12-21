// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * Informes derivados de `cfdi_documents` (ronda 24) — lógica pura, sin DB.
 *
 * Reglas:
 *  · Emisor ≠ receptor SIEMPRE: ventas agrupan por `receiver_rfc`, compras por `issuer_rfc`.
 *  · Retención: sólo CFDI con `ret_isr > 0` o `ret_iva > 0`.
 *  · Tiempo de pago: días = fecha de pago (banco) − fecha de emisión; sin pago = pendiente.
 *  · Antigüedad: buckets 0–30 / 31–60 / 61–90 / 90+ desde la fecha de emisión al corte.
 *  · `reconciled_amount` no se usa como fuente de pago: la relación real es
 *    `match_cfdi_links` → `reconciliation_matches` → `bank_transactions.transaction_date`.
 */

export const BUCKETS_ANTIGUEDAD = ['0_30', '31_60', '61_90', '90_plus'] as const;
export type BucketAntiguedad = (typeof BUCKETS_ANTIGUEDAD)[number];

export interface CfdiInforme {
  id?: string;
  uuid: string;
  tipo: string;
  serie: string;
  folio: string;
  fecha: string;
  issuerRfc: string;
  issuerNombre: string;
  receiverRfc: string;
  receiverNombre: string;
  subtotal: number;
  iva: number;
  total: number;
  retIsr: number;
  retIva: number;
  metodoPago: string;
  formaPago: string;
  estatusSat: string;
  /** Estado de verificación offline del SelloSAT (Hito 2). */
  selloSatStatus?: string;
  selloSatReason?: string;
}

export interface PagoInforme {
  cfdiUuid: string;
  fechaPago: string;
  monto: number;
}

export interface FiltroCfdi {
  desde?: string;
  hasta?: string;
  estatus?: string;
  rfc?: string;
}

export interface RenglonDetalle extends CfdiInforme {
  direccion: 'emitido' | 'recibido';
}

const fechaDe = (valor: string | Date | null | undefined): string =>
  valor ? String(valor).slice(0, 10) : '';

const diasEntre = (desde: string, hasta: string): number =>
  Math.round(
    (new Date(`${hasta}T00:00:00Z`).getTime() - new Date(`${desde}T00:00:00Z`).getTime()) /
      86_400_000
  );

export function esDelPeriodo(cfdi: CfdiInforme, filtro: FiltroCfdi): boolean {
  const fecha = fechaDe(cfdi.fecha);
  if (filtro.desde && fecha < fechaDe(filtro.desde)) return false;
  if (filtro.hasta && fecha > fechaDe(filtro.hasta)) return false;
  if (filtro.estatus && String(cfdi.estatusSat).toLowerCase() !== filtro.estatus.toLowerCase()) {
    return false;
  }
  if (
    filtro.rfc &&
    cfdi.issuerRfc.toUpperCase() !== filtro.rfc.toUpperCase() &&
    cfdi.receiverRfc.toUpperCase() !== filtro.rfc.toUpperCase()
  ) {
    return false;
  }
  return true;
}

/** Candado 1: detalle de factura, con emisor/receptor separados. */
export function detalleFacturas(cfdis: CfdiInforme[], filtro: FiltroCfdi = {}): RenglonDetalle[] {
  return cfdis
    .filter((c) => esDelPeriodo(c, filtro))
    .map((c): RenglonDetalle => ({
      ...c,
      direccion:
        c.issuerRfc.toUpperCase() === (filtro.rfc ?? '').toUpperCase()
          ? 'emitido'
          : 'recibido',
    }))
    .sort((a, b) => (fechaDe(a.fecha) === fechaDe(b.fecha) ? a.uuid.localeCompare(b.uuid) : fechaDe(a.fecha).localeCompare(fechaDe(b.fecha))));
}

/** Candado 2: sólo CFDI con retención (ISR o IVA). */
export function facturasConRetencion(cfdis: CfdiInforme[], filtro: FiltroCfdi = {}): RenglonDetalle[] {
  return detalleFacturas(cfdis, filtro).filter((c) => c.retIsr > 0 || c.retIva > 0);
}

export interface ResultadoTiempoPago {
  renglones: Array<{
    uuid: string;
    contraparte: string;
    fechaEmision: string;
    fechaPago: string | null;
    dias: number | null;
    monto: number;
  }>;
  pagados: number;
  pendientes: number;
  promedioDias: number;
}

/** Candado 3: días promedio de cobro/pago (sólo CFDI con pago vinculado). */
export function tiempoPago(cfdis: CfdiInforme[], pagos: PagoInforme[]): ResultadoTiempoPago {
  const pagoPorUuid = new Map<string, PagoInforme>();
  for (const pago of pagos) {
    const previo = pagoPorUuid.get(pago.cfdiUuid.toUpperCase());
    if (!previo || fechaDe(pago.fechaPago) < fechaDe(previo.fechaPago)) {
      pagoPorUuid.set(pago.cfdiUuid.toUpperCase(), pago);
    }
  }
  const renglones = cfdis
    .map((c) => {
      const pago = pagoPorUuid.get(c.uuid.toUpperCase());
      return {
        uuid: c.uuid,
        contraparte: c.issuerRfc === c.receiverRfc ? '' : c.receiverRfc,
        fechaEmision: fechaDe(c.fecha),
        fechaPago: pago ? fechaDe(pago.fechaPago) : null,
        dias: pago ? diasEntre(fechaDe(c.fecha), fechaDe(pago.fechaPago)) : null,
        monto: c.total,
      };
    })
    .sort((a, b) => a.fechaEmision.localeCompare(b.fechaEmision));
  const pagados = renglones.filter((r) => r.dias !== null);
  const promedioDias = pagados.length
    ? Math.round(pagados.reduce((acc, r) => acc + Number(r.dias), 0) / pagados.length)
    : 0;
  return {
    renglones,
    pagados: pagados.length,
    pendientes: renglones.length - pagados.length,
    promedioDias,
  };
}

export interface ResultadoAntiguedad {
  corte: string;
  cxc: { total: number; pendientes: number; buckets: Record<BucketAntiguedad, number> };
  cxp: { total: number; pendientes: number; buckets: Record<BucketAntiguedad, number> };
}

const bucketDe = (dias: number): BucketAntiguedad => {
  if (dias <= 30) return '0_30';
  if (dias <= 60) return '31_60';
  if (dias <= 90) return '61_90';
  return '90_plus';
};

/** Candado 4: antigüedad CxC (emitidas) y CxP (recibidas), sin pago vinculado. */
export function antiguedadSaldos(
  cfdis: CfdiInforme[],
  pagos: PagoInforme[],
  opciones: { corte: string; rfcPropio: string }
): ResultadoAntiguedad {
  const pagados = new Set(pagos.map((p) => p.cfdiUuid.toUpperCase()));
  const vacio = (): Record<BucketAntiguedad, number> => ({
    '0_30': 0,
    '31_60': 0,
    '61_90': 0,
    '90_plus': 0,
  });
  const cxc = { total: 0, pendientes: 0, buckets: vacio() };
  const cxp = { total: 0, pendientes: 0, buckets: vacio() };
  const corte = fechaDe(opciones.corte);
  const propio = opciones.rfcPropio.toUpperCase();

  for (const cfdi of cfdis) {
    if (cfdi.tipo !== 'I') continue;
    if (pagados.has(cfdi.uuid.toUpperCase())) continue;
    const esEmitida = cfdi.issuerRfc.toUpperCase() === propio;
    const esRecibida = cfdi.receiverRfc.toUpperCase() === propio;
    if (!esEmitida && !esRecibida) continue;
    const dias = diasEntre(fechaDe(cfdi.fecha), corte);
    if (dias < 0) continue;
    const destino = esEmitida ? cxc : cxp;
    destino.total = Math.round((destino.total + Number(cfdi.total)) * 100) / 100;
    destino.pendientes += 1;
    destino.buckets[bucketDe(dias)] = Math.round((destino.buckets[bucketDe(dias)] + Number(cfdi.total)) * 100) / 100;
  }
  return { corte, cxc, cxp };
}

/** Candado 5: ventas por cliente (CFDI emitidos, agrupados por receptor). */
export function ventasPorCliente(
  cfdis: CfdiInforme[],
  opciones: { rfcPropio: string; desde?: string; hasta?: string }
): Array<{ rfc: string; nombre: string; cfdis: number; subtotal: number; iva: number; total: number }> {
  const propio = opciones.rfcPropio.toUpperCase();
  const grupos = new Map<string, { rfc: string; nombre: string; cfdis: number; subtotal: number; iva: number; total: number }>();
  for (const cfdi of cfdis) {
    if (cfdi.tipo !== 'I' || cfdi.issuerRfc.toUpperCase() !== propio) continue;
    if (!esDelPeriodo(cfdi, { desde: opciones.desde, hasta: opciones.hasta })) continue;
    const llave = cfdi.receiverRfc.toUpperCase();
    const actual = grupos.get(llave) ?? {
      rfc: cfdi.receiverRfc,
      nombre: cfdi.receiverNombre,
      cfdis: 0,
      subtotal: 0,
      iva: 0,
      total: 0,
    };
    actual.cfdis += 1;
    actual.subtotal = Math.round((actual.subtotal + Number(cfdi.subtotal)) * 100) / 100;
    actual.iva = Math.round((actual.iva + Number(cfdi.iva)) * 100) / 100;
    actual.total = Math.round((actual.total + Number(cfdi.total)) * 100) / 100;
    grupos.set(llave, actual);
  }
  return [...grupos.values()].sort((a, b) => b.total - a.total);
}

/** Ronda 25: compras por proveedor (CFDI recibidos, agrupados por emisor). */
export function comprasPorProveedor(
  cfdis: CfdiInforme[],
  opciones: { rfcPropio: string; desde?: string; hasta?: string }
): Array<{ rfc: string; nombre: string; cfdis: number; subtotal: number; iva: number; total: number }> {
  const propio = opciones.rfcPropio.toUpperCase();
  const grupos = new Map<string, { rfc: string; nombre: string; cfdis: number; subtotal: number; iva: number; total: number }>();
  for (const cfdi of cfdis) {
    if (cfdi.tipo !== 'I' || cfdi.receiverRfc.toUpperCase() !== propio) continue;
    if (!esDelPeriodo(cfdi, { desde: opciones.desde, hasta: opciones.hasta })) continue;
    const llave = cfdi.issuerRfc.toUpperCase();
    const actual = grupos.get(llave) ?? {
      rfc: cfdi.issuerRfc,
      nombre: cfdi.issuerNombre,
      cfdis: 0,
      subtotal: 0,
      iva: 0,
      total: 0,
    };
    actual.cfdis += 1;
    actual.subtotal = Math.round((actual.subtotal + Number(cfdi.subtotal)) * 100) / 100;
    actual.iva = Math.round((actual.iva + Number(cfdi.iva)) * 100) / 100;
    actual.total = Math.round((actual.total + Number(cfdi.total)) * 100) / 100;
    grupos.set(llave, actual);
  }
  return [...grupos.values()].sort((a, b) => b.total - a.total);
}

export interface EventoAuditoria {
  createdAt: string;
  eventType: string;
  entityType: string;
  entityId: string | null;
  actorId: string | null;
  payload?: unknown;
}

/** Candado 6: filtros de la UI de auditoría. */
export function filtrarAuditoria(
  eventos: EventoAuditoria[],
  filtro: { actorId?: string; tipo?: string; entidad?: string; desde?: string; hasta?: string }
): EventoAuditoria[] {
  return eventos
    .filter((e) => {
      const fecha = fechaDe(e.createdAt);
      if (filtro.actorId && e.actorId !== filtro.actorId) return false;
      if (filtro.tipo && e.eventType !== filtro.tipo) return false;
      if (filtro.entidad && e.entityType !== filtro.entidad) return false;
      if (filtro.desde && fecha < fechaDe(filtro.desde)) return false;
      if (filtro.hasta && fecha > fechaDe(filtro.hasta)) return false;
      return true;
    })
    .sort((a, b) => fechaDe(b.createdAt).localeCompare(fechaDe(a.createdAt)));
}

/** Mapea una fila de Supabase a `CfdiInforme` (sin acoplar el servicio a la DB). */
export function cfdiDesdeFila(fila: Record<string, unknown>): CfdiInforme {
  const texto = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
  const numero = (v: unknown): number => Number(v ?? 0);
  return {
    id: texto(fila.id),
    uuid: texto(fila.uuid),
    tipo: texto(fila.cfdi_type),
    serie: texto(fila.series),
    folio: texto(fila.folio),
    fecha: fechaDe(fila.issue_date as string),
    issuerRfc: texto(fila.issuer_rfc),
    issuerNombre: texto(fila.issuer_name),
    receiverRfc: texto(fila.receiver_rfc),
    receiverNombre: texto(fila.receiver_name),
    subtotal: numero(fila.subtotal_amount),
    iva: numero(fila.iva_amount),
    total: numero(fila.total_amount),
    retIsr: numero(fila.ret_isr),
    retIva: numero(fila.ret_iva),
    metodoPago: texto(fila.payment_method),
    formaPago: texto(fila.payment_form),
    estatusSat: texto(fila.sat_status),
    selloSatStatus: fila.sello_sat_status === null || fila.sello_sat_status === undefined ? undefined : texto(fila.sello_sat_status),
    selloSatReason: fila.sello_sat_reason === null || fila.sello_sat_reason === undefined ? undefined : texto(fila.sello_sat_reason),
  };
}
