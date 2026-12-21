// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Monitoreo PPD / REP (lectura, no persistencia)
 * ---------------------------------------------------------------------------
 * La persistencia de complementos vive en `repService.ts`. Este servicio es solo el MONITOR:
 * qué CFDI PPD tienen REP, cuáles se pagaron sin REP y cuáles no se han pagado.
 *
 * IMPORTANTE: `cfdi_documents.rep_status` del importador NO es confiable (todo viene como
 * `not_applicable`). El estado se deriva de fuentes verificables:
 *   1. complementos de pago (`payment_complement_documents.related_cfdi_uuid`),
 *   2. pagos conciliados (`match_cfdi_links`),
 *   3. sin pago.
 *
 * LÍMITES
 *  · No emite ni valida XML de REP; solo monitorea faltantes.
 *  · «Pago sin REP» es una alerta, no una certeza: el REP pudo emitirse fuera de KONTIA.
 *  · `dias` va de la emisión al corte, no al vencimiento.
 */

export type EstadoRep = 'con_rep' | 'pagado_sin_rep' | 'sin_pago' | 'pue_no_aplica';

export interface CfdiPpd {
  uuid: string;
  fecha: string;
  emisorRfc: string;
  receptorRfc: string;
  total: number;
  metodoPago: string;
  repStatus: string;
}

export interface PagoLink {
  cfdiUuid: string;
  fechaPago: string;
}

export interface ComplementoLink {
  relatedCfdiUuid: string;
  fechaPago: string;
  monto: number;
}

export interface RenglonPpd {
  uuid: string;
  fecha: string;
  direccion: 'emitida' | 'recibida' | 'otra';
  emisorRfc: string;
  receptorRfc: string;
  total: number;
  metodoPago: string;
  estado: EstadoRep;
  dias: number;
  fechaPago: string | null;
}

export interface ResultadoRep {
  renglones: RenglonPpd[];
  resumen: {
    total: number;
    ppd: number;
    pue: number;
    conRep: number;
    pagadoSinRep: number;
    sinPago: number;
    montoPendienteRep: number;
  };
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const fechaDe = (v: unknown): string => (v ? String(v).slice(0, 10) : '');
const diasEntre = (desde: string, hasta: string): number =>
  Math.round(
    (new Date(`${hasta}T00:00:00Z`).getTime() - new Date(`${desde}T00:00:00Z`).getTime()) /
      86_400_000
  );

export function esPpd(cfdi: CfdiPpd): boolean {
  return String(cfdi.metodoPago ?? '').trim().toUpperCase() === 'PPD';
}

/** Estado REP de un CFDI PPD (derivado de complementos y pagos, no de rep_status). */
export function estadoRep(
  cfdi: CfdiPpd,
  pagos: PagoLink[],
  complementos: ComplementoLink[]
): EstadoRep {
  if (!esPpd(cfdi)) return 'pue_no_aplica';
  const uuid = cfdi.uuid.toUpperCase();
  if (complementos.some((c) => c.relatedCfdiUuid.toUpperCase() === uuid)) return 'con_rep';
  if (pagos.some((p) => p.cfdiUuid.toUpperCase() === uuid)) return 'pagado_sin_rep';
  return 'sin_pago';
}

/** Candado principal: monitor PPD con estado derivado. */
export function monitorPpd(
  cfdis: CfdiPpd[],
  pagos: PagoLink[],
  complementos: ComplementoLink[],
  opciones: { rfcPropio: string; corte?: string; desde?: string; hasta?: string }
): ResultadoRep {
  const propio = opciones.rfcPropio.toUpperCase();
  const corte = fechaDe(opciones.corte) || new Date().toISOString().slice(0, 10);
  const desde = fechaDe(opciones.desde);
  const hasta = fechaDe(opciones.hasta);
  const renglones: RenglonPpd[] = [];
  let pue = 0;

  for (const cfdi of cfdis) {
    const fecha = fechaDe(cfdi.fecha);
    if (desde && fecha < desde) continue;
    if (hasta && fecha > hasta) continue;
    if (!esPpd(cfdi)) {
      pue += 1;
      continue;
    }
    const pagosCfdi = pagos
      .filter((p) => p.cfdiUuid.toUpperCase() === cfdi.uuid.toUpperCase())
      .sort((a, b) => a.fechaPago.localeCompare(b.fechaPago));
    const emisor = cfdi.emisorRfc.toUpperCase();
    const receptor = cfdi.receptorRfc.toUpperCase();
    renglones.push({
      uuid: cfdi.uuid,
      fecha,
      direccion: emisor === propio ? 'emitida' : receptor === propio ? 'recibida' : 'otra',
      emisorRfc: cfdi.emisorRfc,
      receptorRfc: cfdi.receptorRfc,
      total: r2(Number(cfdi.total)),
      metodoPago: cfdi.metodoPago,
      estado: estadoRep(cfdi, pagos, complementos),
      dias: fecha ? Math.max(0, diasEntre(fecha, corte)) : 0,
      fechaPago: pagosCfdi.length ? fechaDe(pagosCfdi[0].fechaPago) : null,
    });
  }

  renglones.sort((a, b) => b.dias - a.dias || a.uuid.localeCompare(b.uuid));
  const resumen = {
    total: renglones.length + pue,
    ppd: renglones.length,
    pue,
    conRep: renglones.filter((r) => r.estado === 'con_rep').length,
    pagadoSinRep: renglones.filter((r) => r.estado === 'pagado_sin_rep').length,
    sinPago: renglones.filter((r) => r.estado === 'sin_pago').length,
    montoPendienteRep: r2(
      renglones
        .filter((r) => r.estado === 'pagado_sin_rep')
        .reduce((n, r) => n + r.total, 0)
    ),
  };
  return { renglones, resumen };
}

/** CFDI PPD pagados sin REP, priorizados por antigüedad. */
export function prioridadRep(resultado: ResultadoRep, limite = 10): RenglonPpd[] {
  return resultado.renglones
    .filter((r) => r.estado === 'pagado_sin_rep')
    .sort((a, b) => b.dias - a.dias)
    .slice(0, limite);
}
