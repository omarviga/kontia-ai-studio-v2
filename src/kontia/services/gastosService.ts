// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Gastos y Viáticos
 * ---------------------------------------------------------------------------
 * MODELO
 *
 *   `expenses`        gasto con desglose de IVA y flujo de aprobación:
 *                     borrador → aprobado → reembolsado · o borrador → rechazado (con motivo).
 *   `travel_expenses` viático ligado a un gasto: destino, fechas, transporte, hospedaje,
 *                     alimentos, otros y kilometraje.
 *
 * TOPES (política de la empresa demo, parametrizable en el futuro):
 *   alimentos 750 MXN/día · hospedaje 2.500 MXN/noche · kilometraje 3,50 MXN/km.
 * La validación devuelve EXCESOS con nombre y monto: no bloquea el guardado (un exceso puede
 * tener justificación), pero la pantalla lo advierte antes de aprobar.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export const CATEGORIAS_GASTO = [
  'operativo',
  'administrativo',
  'ventas',
  'viaticos',
  'otros',
] as const;
export type CategoriaGasto = (typeof CATEGORIAS_GASTO)[number];

export const ESTADOS_GASTO = ['borrador', 'aprobado', 'rechazado', 'reembolsado'] as const;
export type EstadoGasto = (typeof ESTADOS_GASTO)[number];

export const LIMITES_VIATICO = {
  alimentosPorDia: 750,
  hospedajePorNoche: 2500,
  kilometrajePorKm: 3.5,
};

export type ComprobanteTipo = 'cfdi' | 'ticket' | 'extranjero' | 'sin_comprobante';

export interface Gasto {
  id: string;
  sourceCfdiGroupId?: string | null;
  fecha: string;
  categoria: CategoriaGasto;
  proveedorRfc: string | null;
  proveedorNombre: string | null;
  descripcion: string;
  subtotal: number;
  iva: number;
  total: number;
  /** Total en pesos (total × tipo de cambio). Es el importe del saldo y la póliza. */
  totalMxn: number;
  /** IVA acreditable calculado; 0 si el comprobante no es CFDI. */
  ivaAcreditable: number;
  deducible: boolean;
  isrDeduciblePct: number;
  comprobanteTipo: ComprobanteTipo;
  cuentaId: string | null;
  reportId: string | null;
  colaboradorNombre: string | null;
  moneda: string;
  tipoCambio: number;
  formaPago: string | null;
  cfdiUuid: string | null;
  estado: EstadoGasto;
  motivoRechazo: string | null;
}

export interface Viatico {
  id: string;
  expenseId: string;
  destino: string;
  fechaInicio: string;
  fechaFin: string;
  transporte: number;
  hospedaje: number;
  alimentos: number;
  otros: number;
  km: number | null;
  tarifaKm: number;
}

function redondear(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100 + 0;
}

/** IVA y total a partir del subtotal. Tasa por omisión 16 %. */
export function calcularTotalesGasto(
  subtotal: number,
  tasaIva = 0.16
): { subtotal: number; iva: number; total: number } {
  const base = Math.max(0, redondear(subtotal));
  const iva = redondear(base * Math.min(1, Math.max(0, tasaIva)));
  return { subtotal: base, iva, total: redondear(base + iva) };
}

/** Días cubiertos por el viático (inclusive). Fechas ISO `YYYY-MM-DD`. */
export function diasViatico(fechaInicio: string, fechaFin: string): number {
  const inicio = Date.parse(`${fechaInicio}T00:00:00Z`);
  const fin = Date.parse(`${fechaFin}T00:00:00Z`);
  if (!Number.isFinite(inicio) || !Number.isFinite(fin) || fin < inicio) return 0;
  return Math.floor((fin - inicio) / 86_400_000) + 1;
}

/** Total del viático: conceptos + kilometraje. */
export function totalViatico(v: {
  transporte: number;
  hospedaje: number;
  alimentos: number;
  otros: number;
  km: number | null;
  tarifaKm: number;
}): number {
  const km = Math.max(0, v.km ?? 0) * Math.max(0, v.tarifaKm);
  return redondear(
    Math.max(0, v.transporte) +
      Math.max(0, v.hospedaje) +
      Math.max(0, v.alimentos) +
      Math.max(0, v.otros) +
      km
  );
}

export interface ValidacionViatico {
  dias: number;
  noches: number;
  total: number;
  excesos: Array<{ concepto: string; monto: number; limite: number; exceso: number }>;
  valido: boolean;
}

/**
 * Valida el viático contra los topes. `alimentos` se compara con días × tope; `hospedaje` con
 * noches (días − 1, mínimo 1) × tope; el kilometraje se valida contra la tarifa por km.
 */
export function validarViatico(v: {
  fechaInicio: string;
  fechaFin: string;
  transporte: number;
  hospedaje: number;
  alimentos: number;
  otros: number;
  km: number | null;
  tarifaKm: number;
}): ValidacionViatico {
  const dias = diasViatico(v.fechaInicio, v.fechaFin);
  const noches = Math.max(1, dias - 1);
  const excesos: ValidacionViatico['excesos'] = [];

  const limiteAlimentos = redondear(dias * LIMITES_VIATICO.alimentosPorDia);
  if (v.alimentos > limiteAlimentos) {
    excesos.push({
      concepto: 'Alimentos',
      monto: redondear(v.alimentos),
      limite: limiteAlimentos,
      exceso: redondear(v.alimentos - limiteAlimentos),
    });
  }

  const limiteHospedaje = redondear(noches * LIMITES_VIATICO.hospedajePorNoche);
  if (v.hospedaje > limiteHospedaje) {
    excesos.push({
      concepto: 'Hospedaje',
      monto: redondear(v.hospedaje),
      limite: limiteHospedaje,
      exceso: redondear(v.hospedaje - limiteHospedaje),
    });
  }

  const tarifaMaxima = LIMITES_VIATICO.kilometrajePorKm;
  if ((v.tarifaKm ?? 0) > tarifaMaxima) {
    excesos.push({
      concepto: 'Tarifa por km',
      monto: redondear(v.tarifaKm),
      limite: tarifaMaxima,
      exceso: redondear(v.tarifaKm - tarifaMaxima),
    });
  }

  return {
    dias,
    noches,
    total: totalViatico(v),
    excesos,
    valido: excesos.length === 0,
  };
}

/** Transiciones permitidas del flujo de gasto. */
export function transicionGastoPermitida(desde: EstadoGasto, hacia: EstadoGasto): boolean {
  const permitidas: Record<EstadoGasto, EstadoGasto[]> = {
    borrador: ['aprobado', 'rechazado'],
    aprobado: ['reembolsado', 'rechazado'],
    rechazado: ['borrador'],
    reembolsado: [],
  };
  return permitidas[desde]?.includes(hacia) ?? false;
}

export async function listarGastos(
  organizationId: string,
  legalEntityId: string
): Promise<{ gastos: Gasto[]; viaticos: Viatico[] }> {
  const sb = getSupabase();
  const [{ data: gastos, error: errG }, { data: viaticos, error: errV }] = await Promise.all([
    sb
      .from('expenses')
      .select(
        'id, source_cfdi_group_id, fecha, categoria, proveedor_rfc, proveedor_nombre, descripcion, subtotal, iva, total, total_mxn, iva_acreditable, deducible, isr_deducible_pct, comprobante_tipo, cuenta_id, report_id, colaborador_nombre, moneda, tipo_cambio, forma_pago, cfdi_uuid, estado, motivo_rechazo'
      )
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .order('fecha', { ascending: false })
      .limit(300),
    sb
      .from('travel_expenses')
      .select(
        'id, expense_id, destino, fecha_inicio, fecha_fin, transporte, hospedaje, alimentos, otros, km, tarifa_km'
      )
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .limit(300),
  ]);
  if (errG) throw new Error(`Leyendo gastos: ${errG.message}`);
  if (errV) throw new Error(`Leyendo viáticos: ${errV.message}`);
  return {
    gastos: (gastos ?? []).map((g) => ({
      id: String(g.id),
      sourceCfdiGroupId: g.source_cfdi_group_id ?? null,
      fecha: String(g.fecha),
      categoria: String(g.categoria) as CategoriaGasto,
      proveedorRfc: (g.proveedor_rfc as string | null) ?? null,
      proveedorNombre: (g.proveedor_nombre as string | null) ?? null,
      descripcion: String(g.descripcion),
      subtotal: Number(g.subtotal),
      iva: Number(g.iva),
      total: Number(g.total),
      totalMxn:
        g.total_mxn === null || g.total_mxn === undefined ? Number(g.total) : Number(g.total_mxn),
      ivaAcreditable: Number(g.iva_acreditable ?? 0),
      deducible: Boolean(g.deducible ?? true),
      isrDeduciblePct: Number(g.isr_deducible_pct ?? 1),
      comprobanteTipo: String(g.comprobante_tipo ?? 'cfdi') as ComprobanteTipo,
      cuentaId: g.cuenta_id === null || g.cuenta_id === undefined ? null : String(g.cuenta_id),
      reportId: g.report_id === null || g.report_id === undefined ? null : String(g.report_id),
      colaboradorNombre: (g.colaborador_nombre as string | null) ?? null,
      moneda: String(g.moneda ?? 'MXN'),
      tipoCambio: Number(g.tipo_cambio ?? 1),
      formaPago: (g.forma_pago as string | null) ?? null,
      cfdiUuid: (g.cfdi_uuid as string | null) ?? null,
      estado: String(g.estado) as EstadoGasto,
      motivoRechazo: (g.motivo_rechazo as string | null) ?? null,
    })),
    viaticos: (viaticos ?? []).map((v) => ({
      id: String(v.id),
      expenseId: String(v.expense_id),
      destino: String(v.destino),
      fechaInicio: String(v.fecha_inicio),
      fechaFin: String(v.fecha_fin),
      transporte: Number(v.transporte),
      hospedaje: Number(v.hospedaje),
      alimentos: Number(v.alimentos),
      otros: Number(v.otros),
      km: v.km === null ? null : Number(v.km),
      tarifaKm: Number(v.tarifa_km),
    })),
  };
}

/** Resumen para los indicadores: total, por estado y por categoría. */
export function resumenGastos(gastos: Gasto[]) {
  const porEstado = new Map<string, number>();
  const porCategoria = new Map<string, number>();
  let total = 0;
  for (const g of gastos) {
    total += g.total;
    porEstado.set(g.estado, redondear((porEstado.get(g.estado) ?? 0) + g.total));
    porCategoria.set(g.categoria, redondear((porCategoria.get(g.categoria) ?? 0) + g.total));
  }
  return {
    total: redondear(total),
    porAprobar: porEstado.get('borrador') ?? 0,
    aprobado: porEstado.get('aprobado') ?? 0,
    reembolsado: porEstado.get('reembolsado') ?? 0,
    porEstado: Object.fromEntries(porEstado),
    porCategoria: Object.fromEntries(porCategoria),
  };
}

export async function crearGasto(entrada: {
  organizationId: string;
  legalEntityId: string;
  fecha: string;
  categoria: CategoriaGasto;
  proveedorRfc?: string;
  proveedorNombre?: string;
  descripcion: string;
  subtotal: number;
  tasaIva?: number;
  formaPago?: string;
  cfdiUuid?: string;
  userId?: string;
  /** Colaborador que hizo el gasto; alimenta el estado de cuenta. */
  colaboradorNombre?: string;
  colaboradorId?: string;
  /** Cuenta contable del gasto (obligatoria para contabilizar la comprobación). */
  cuentaId?: string;
  comprobanteTipo?: ComprobanteTipo;
  moneda?: string;
  tipoCambio?: number;
  propina?: number;
  retencionIsr?: number;
  retencionIva?: number;
}): Promise<string> {
  if (!entrada.descripcion.trim()) throw new Error('La descripción es obligatoria.');
  const { subtotal, iva, total } = calcularTotalesGasto(entrada.subtotal, entrada.tasaIva ?? 0.16);
  const tipoCambio = entrada.tipoCambio ?? 1;
  if (!(tipoCambio > 0)) throw new Error('El tipo de cambio debe ser mayor a cero.');
  const comprobanteTipo = entrada.comprobanteTipo ?? 'cfdi';
  // Deducibilidad conservadora: sólo CFDI se deduce automáticamente. La política por
  // categoría se aplica al enviar la comprobación (aplicarDeducibilidadSugerida).
  const deducible = comprobanteTipo === 'cfdi';
  const ivaAcreditable = deducible ? iva : 0;
  const sb = getSupabase();
  const { data, error } = await sb
    .from('expenses')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      fecha: entrada.fecha,
      categoria: entrada.categoria,
      proveedor_rfc: entrada.proveedorRfc?.toUpperCase() ?? null,
      proveedor_nombre: entrada.proveedorNombre ?? null,
      descripcion: entrada.descripcion.trim(),
      subtotal,
      iva,
      total,
      forma_pago: entrada.formaPago ?? null,
      cfdi_uuid: entrada.cfdiUuid ?? null,
      estado: 'borrador',
      created_by: entrada.userId ?? null,
      colaborador_nombre: entrada.colaboradorNombre?.trim() || null,
      colaborador_id: entrada.colaboradorId ?? null,
      cuenta_id: entrada.cuentaId ?? null,
      comprobante_tipo: comprobanteTipo,
      deducible,
      iva_acreditable: ivaAcreditable,
      isr_deducible_pct: deducible ? 1 : 0,
      moneda: (entrada.moneda ?? 'MXN').toUpperCase().slice(0, 3),
      tipo_cambio: tipoCambio,
      total_mxn: Math.round(total * tipoCambio * 100) / 100,
      propina: Math.max(0, entrada.propina ?? 0),
      retencion_isr: Math.max(0, entrada.retencionIsr ?? 0),
      retencion_iva: Math.max(0, entrada.retencionIva ?? 0),
    })
    .select('id')
    .single();
  if (error) throw new Error(`Creando gasto: ${error.message}`);
  return String(data.id);
}

export async function cambiarEstadoGasto(entrada: {
  organizationId: string;
  gastoId: string;
  desde: EstadoGasto;
  hacia: EstadoGasto;
  userId?: string;
  motivoRechazo?: string;
}): Promise<void> {
  if (!transicionGastoPermitida(entrada.desde, entrada.hacia)) {
    throw new Error(`Transición no permitida: ${entrada.desde} → ${entrada.hacia}.`);
  }
  if (entrada.hacia === 'rechazado' && !entrada.motivoRechazo?.trim()) {
    throw new Error('Para rechazar un gasto hay que indicar el motivo.');
  }
  const sb = getSupabase();
  const { error } = await sb
    .from('expenses')
    .update({
      estado: entrada.hacia,
      aprobado_por: entrada.hacia === 'aprobado' ? (entrada.userId ?? null) : null,
      aprobado_at: entrada.hacia === 'aprobado' ? new Date().toISOString() : null,
      motivo_rechazo: entrada.hacia === 'rechazado' ? (entrada.motivoRechazo ?? null) : null,
    })
    .eq('id', entrada.gastoId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', entrada.desde);
  if (error) throw new Error(`Actualizando gasto: ${error.message}`);
}

/** Crea gasto + viático en una sola operación lógica; si falla el segundo, borra el primero. */
export async function crearViatico(entrada: {
  organizationId: string;
  legalEntityId: string;
  fecha: string;
  descripcion: string;
  destino: string;
  fechaInicio: string;
  fechaFin: string;
  transporte: number;
  hospedaje: number;
  alimentos: number;
  otros: number;
  km?: number | null;
  tarifaKm?: number;
  userId?: string;
}): Promise<{ gastoId: string; validacion: ValidacionViatico }> {
  const validacion = validarViatico({
    fechaInicio: entrada.fechaInicio,
    fechaFin: entrada.fechaFin,
    transporte: entrada.transporte,
    hospedaje: entrada.hospedaje,
    alimentos: entrada.alimentos,
    otros: entrada.otros,
    km: entrada.km ?? null,
    tarifaKm: entrada.tarifaKm ?? 0,
  });
  if (validacion.dias <= 0) throw new Error('Las fechas del viático no son válidas.');
  const gastoId = await crearGasto({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    fecha: entrada.fecha,
    categoria: 'viaticos',
    descripcion: entrada.descripcion,
    subtotal: validacion.total,
    userId: entrada.userId,
  });
  const sb = getSupabase();
  const { error } = await sb.from('travel_expenses').insert({
    organization_id: entrada.organizationId,
    legal_entity_id: entrada.legalEntityId,
    expense_id: gastoId,
    destino: entrada.destino,
    fecha_inicio: entrada.fechaInicio,
    fecha_fin: entrada.fechaFin,
    transporte: entrada.transporte,
    hospedaje: entrada.hospedaje,
    alimentos: entrada.alimentos,
    otros: entrada.otros,
    km: entrada.km ?? null,
    tarifa_km: entrada.tarifaKm ?? 0,
  });
  if (error) {
    await sb.from('expenses').delete().eq('id', gastoId).eq('organization_id', entrada.organizationId);
    throw new Error(`Creando viático: ${error.message}`);
  }
  return { gastoId, validacion };
}

export const dineroGasto = (n: number): string =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
