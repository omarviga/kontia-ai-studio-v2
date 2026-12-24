// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Gestión de gastos: comprobaciones, anticipos, política y contabilización
 * ---------------------------------------------------------------------------
 * QUÉ RESUELVE
 *
 * El módulo de gastos de 0048 registra un gasto suelto y lo aprueba. Un gasto de
 * empresa (referencia operativa: Focaltec Control de Gastos / Gastos de Viaje) necesita
 * tres piezas que cuadren entre sí:
 *
 *   ANTICIPO  ->  dinero entregado al colaborador antes del gasto.
 *   REPORTE   ->  comprobación (comisión/viáticos) que agrupa gastos y se autoriza.
 *   SALDO     ->  comprobado − anticipo. Positivo: la empresa reembolsa.
 *                 Negativo: el colaborador devuelve.
 *
 * Además, un reporte aprobado debe llegar a la contabilidad: aquí se genera la póliza
 * (gasto + IVA acreditable − anticipo/reembolso) usando el mismo posteo que el resto
 * del sistema (`postearAsiento`), no un asiento paralelo.
 *
 * DEDUCIBILIDAD
 *
 * Sólo un CFDI se marca deducible automáticamente. Ticket, comprobante extranjero o
 * gasto sin comprobante quedan en 0 (IVA no acreditable, ISR 0) hasta revisión de
 * Contabilidad. Es deliberadamente conservador: preferimos que el contador revise a
 * acreditar IVA sin sustento. Los % de ISR son parámetros de política, no una
 * afirmación legal.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
import { registrarDecisionAudit } from './auditDecision';
import { postearAsiento } from './posteoService';
import { CATEGORIAS_GASTO, type CategoriaGasto } from './gastosService';
import {
  conCompatSatPolizaType,
  sinCampoSatPolizaType,
} from './contabilidad/journalPolizaCompat';

export type ComprobanteTipo = 'cfdi' | 'ticket' | 'extranjero' | 'sin_comprobante';
export const COMPROBANTES: ComprobanteTipo[] = [
  'cfdi',
  'ticket',
  'extranjero',
  'sin_comprobante',
];

export const PROPOSITOS_REPORTE = ['operativo', 'viaje', 'representacion', 'otros'] as const;
export type PropositoReporte = (typeof PROPOSITOS_REPORTE)[number];

export const ESTADOS_REPORTE = [
  'borrador',
  'enviado',
  'aprobado',
  'rechazado',
  'contabilizado',
  'reembolsado',
] as const;
export type EstadoReporte = (typeof ESTADOS_REPORTE)[number];

export const ESTADOS_ANTICIPO = [
  'solicitado',
  'autorizado',
  'pagado',
  'aplicado',
  'cancelado',
] as const;
export type EstadoAnticipo = (typeof ESTADOS_ANTICIPO)[number];

export const ROLES_APRUEBAN = ['owner', 'admin', 'accountant'];
export const ROLES_TESORERIA = ['owner', 'admin', 'accountant', 'treasury'];

function redondear(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100 + 0;
}

export const dinero = (n: number): string =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

// ===========================================================================
// 1. Política de gastos (puro)
// ===========================================================================
export interface PoliticaGasto {
  id?: string;
  categoria: CategoriaGasto;
  cuentaId: string | null;
  limitePorEvento: number;
  limiteDiario: number;
  ivaAcreditable: boolean;
  isrDeduciblePct: number;
  requiereComprobante: boolean;
  activa: boolean;
}

/**
 * Valores por omisión. Son PARÁMETROS de la empresa demo, no una afirmación legal:
 * el contador los ajusta por entidad. Un límite de 0 significa «sin límite».
 */
export const POLITICAS_DEFAULT: PoliticaGasto[] = [
  {
    categoria: 'operativo',
    cuentaId: null,
    limitePorEvento: 0,
    limiteDiario: 0,
    ivaAcreditable: true,
    isrDeduciblePct: 1,
    requiereComprobante: true,
    activa: true,
  },
  {
    categoria: 'administrativo',
    cuentaId: null,
    limitePorEvento: 0,
    limiteDiario: 0,
    ivaAcreditable: true,
    isrDeduciblePct: 1,
    requiereComprobante: true,
    activa: true,
  },
  {
    categoria: 'ventas',
    cuentaId: null,
    limitePorEvento: 0,
    limiteDiario: 0,
    ivaAcreditable: true,
    isrDeduciblePct: 1,
    requiereComprobante: true,
    activa: true,
  },
  {
    categoria: 'viaticos',
    cuentaId: null,
    limitePorEvento: 0,
    limiteDiario: 0,
    ivaAcreditable: true,
    isrDeduciblePct: 1,
    requiereComprobante: true,
    activa: true,
  },
  {
    categoria: 'otros',
    cuentaId: null,
    limitePorEvento: 0,
    limiteDiario: 0,
    ivaAcreditable: true,
    isrDeduciblePct: 1,
    requiereComprobante: true,
    activa: true,
  },
];

export interface HallazgoPolitica {
  codigo: 'sin_cfdi' | 'excede_limite' | 'comprobante_obligatorio';
  mensaje: string;
  monto?: number;
  limite?: number;
}

export interface ResultadoEvaluacionGasto {
  deducible: boolean;
  ivaAcreditable: number;
  isrDeduciblePct: number;
  hallazgos: HallazgoPolitica[];
}

/**
 * Evalúa un gasto contra la política de su categoría y calcula su deducibilidad.
 *
 * NO bloquea: devuelve hallazgos. Un exceso de política puede tener justificación y
 * la atribución es del autorizador; ocultarlo sí sería un defecto.
 */
export function evaluarGastoContraPolitica(
  gasto: {
    categoria: CategoriaGasto;
    total: number;
    iva: number;
    comprobanteTipo: ComprobanteTipo;
  },
  politica?: PoliticaGasto | null
): ResultadoEvaluacionGasto {
  const p =
    politica ??
    POLITICAS_DEFAULT.find((x) => x.categoria === gasto.categoria) ??
    POLITICAS_DEFAULT[0];
  const hallazgos: HallazgoPolitica[] = [];

  const tieneCfdi = gasto.comprobanteTipo === 'cfdi';
  const exigeComprobante = p.requiereComprobante;
  if (!tieneCfdi && exigeComprobante) {
    hallazgos.push({
      codigo: p.requiereComprobante && gasto.comprobanteTipo === 'sin_comprobante'
        ? 'comprobante_obligatorio'
        : 'sin_cfdi',
      mensaje: tieneCfdi
        ? ''
        : gasto.comprobanteTipo === 'sin_comprobante'
          ? 'Gasto sin comprobante: no es deducible ni acreditable.'
          : `Comprobante ${gasto.comprobanteTipo}: no se deduce automáticamente; requiere revisión de Contabilidad.`,
    });
  }

  if (p.limitePorEvento > 0 && gasto.total > p.limitePorEvento + 0.005) {
    hallazgos.push({
      codigo: 'excede_limite',
      mensaje: `Excede el límite por evento de la categoría ${gasto.categoria}.`,
      monto: redondear(gasto.total),
      limite: p.limitePorEvento,
    });
  }

  const deducible = tieneCfdi;
  return {
    deducible,
    ivaAcreditable: deducible && p.ivaAcreditable ? redondear(gasto.iva) : 0,
    isrDeduciblePct: deducible ? p.isrDeduciblePct : 0,
    hallazgos,
  };
}

// ===========================================================================
// 2. Saldo y transiciones (puro)
// ===========================================================================
/**
 * saldo = comprobado − anticipo.
 *   > 0  la empresa debe reembolsar al colaborador
 *   < 0  el colaborador debe devolver
 */
export function calcularSaldoReporte(comprobado: number, anticipo: number): number {
  return redondear(Math.max(0, comprobado) - Math.max(0, anticipo));
}

export function describirSaldo(saldo: number, colaborador: string): string {
  if (saldo > 0.01) {
    return `La empresa debe reembolsar ${dinero(saldo)} a ${colaborador}.`;
  }
  if (saldo < -0.01) {
    return `${colaborador} debe devolver ${dinero(Math.abs(saldo))}.`;
  }
  return 'Sin saldo pendiente.';
}

const TRANSICIONES_REPORTE: Record<EstadoReporte, EstadoReporte[]> = {
  borrador: ['enviado'],
  enviado: ['aprobado', 'rechazado'],
  aprobado: ['contabilizado'],
  rechazado: ['borrador'],
  contabilizado: ['reembolsado'],
  reembolsado: [],
};

export function transicionReportePermitida(
  desde: EstadoReporte,
  hacia: EstadoReporte
): boolean {
  return TRANSICIONES_REPORTE[desde]?.includes(hacia) ?? false;
}

const TRANSICIONES_ANTICIPO: Record<EstadoAnticipo, EstadoAnticipo[]> = {
  solicitado: ['autorizado', 'cancelado'],
  autorizado: ['pagado', 'cancelado'],
  pagado: ['aplicado'],
  aplicado: [],
  cancelado: [],
};

export function transicionAnticipoPermitida(
  desde: EstadoAnticipo,
  hacia: EstadoAnticipo
): boolean {
  return TRANSICIONES_ANTICIPO[desde]?.includes(hacia) ?? false;
}

/** Totales de un reporte a partir de sus gastos (total en pesos). */
export function totalesReporte(
  gastos: Array<{ total: number; totalMxn?: number | null }>,
  anticipoMxn: number
): { comprobado: number; anticipoAplicado: number; saldo: number } {
  const comprobado = redondear(
    gastos.reduce((a, g) => a + Number(g.totalMxn ?? g.total ?? 0), 0)
  );
  const aplicado = redondear(Math.min(Math.max(0, anticipoMxn), comprobado));
  return { comprobado, anticipoAplicado: aplicado, saldo: calcularSaldoReporte(comprobado, aplicado) };
}

// ===========================================================================
// 3. Tipos de lectura
// ===========================================================================
export interface GastoDetalle {
  id: string;
  fecha: string;
  categoria: CategoriaGasto;
  descripcion: string;
  proveedorNombre: string | null;
  subtotal: number;
  iva: number;
  total: number;
  totalMxn: number;
  ivaAcreditable: number;
  deducible: boolean;
  isrDeduciblePct: number;
  comprobanteTipo: ComprobanteTipo;
  cuentaId: string | null;
  reportId: string | null;
  estado: string;
  colaboradorNombre: string | null;
  moneda: string;
  tipoCambio: number;
}

export interface ReporteGasto {
  id: string;
  folio: string;
  titulo: string;
  colaboradorNombre: string;
  proposito: PropositoReporte;
  fechaInicio: string;
  fechaFin: string;
  estado: EstadoReporte;
  comprobadoMxn: number;
  anticipoAplicadoMxn: number;
  saldoMxn: number;
  anticipoId: string | null;
  polizaId: string | null;
  motivoRechazo: string | null;
  gastos: GastoDetalle[];
}

export interface Anticipo {
  id: string;
  folio: string;
  colaboradorNombre: string;
  motivo: string;
  monto: number;
  montoMxn: number;
  moneda: string;
  tipoCambio: number;
  estado: EstadoAnticipo;
  montoAplicado: number;
  reporteId: string | null;
  notas: string | null;
  createdAt: string;
}

export interface EstadoCuentaColaborador {
  colaborador: string;
  anticipos: number;
  comprobado: number;
  saldo: number;
}

// ===========================================================================
// 4. Helpers de base
// ===========================================================================
async function usuarioActual(): Promise<string> {
  const sb = getSupabase();
  const id = (await sb.auth.getUser()).data.user?.id ?? '';
  if (!id) throw new Error('No hay sesión para operar gastos.');
  return id;
}

async function exigirRol(organizationId: string, roles: string[]): Promise<string> {
  const sb = getSupabase();
  const userId = await usuarioActual();
  const { data, error } = await sb
    .from('memberships')
    .select('role, status')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`Verificando permisos: ${error.message}`);
  const rol = String(data?.role ?? '');
  if (String(data?.status ?? '') !== 'active' || !roles.includes(rol)) {
    throw new Error(
      `Tu rol (${rol || 'sin membresía'}) no permite esta acción. Requiere: ${roles.join(', ')}.`
    );
  }
  return userId;
}

function mapGasto(g: Record<string, unknown>): GastoDetalle {
  const total = Number(g.total ?? 0);
  return {
    id: String(g.id),
    fecha: String(g.fecha),
    categoria: String(g.categoria) as CategoriaGasto,
    descripcion: String(g.descripcion ?? ''),
    proveedorNombre: (g.proveedor_nombre as string | null) ?? null,
    subtotal: Number(g.subtotal ?? 0),
    iva: Number(g.iva ?? 0),
    total,
    totalMxn: g.total_mxn === null || g.total_mxn === undefined ? total : Number(g.total_mxn),
    ivaAcreditable: Number(g.iva_acreditable ?? 0),
    deducible: Boolean(g.deducible ?? true),
    isrDeduciblePct: Number(g.isr_deducible_pct ?? 1),
    comprobanteTipo: String(g.comprobante_tipo ?? 'cfdi') as ComprobanteTipo,
    cuentaId: g.cuenta_id === null || g.cuenta_id === undefined ? null : String(g.cuenta_id),
    reportId: g.report_id === null || g.report_id === undefined ? null : String(g.report_id),
    estado: String(g.estado ?? 'borrador'),
    colaboradorNombre: (g.colaborador_nombre as string | null) ?? null,
    moneda: String(g.moneda ?? 'MXN'),
    tipoCambio: Number(g.tipo_cambio ?? 1),
  };
}

const SELECT_GASTO =
  'id, fecha, categoria, descripcion, proveedor_nombre, subtotal, iva, total, total_mxn, ' +
  'iva_acreditable, deducible, isr_deducible_pct, comprobante_tipo, cuenta_id, report_id, ' +
  'estado, colaborador_nombre, moneda, tipo_cambio';

const SELECT_REPORTE =
  'id, folio, titulo, colaborador_nombre, proposito, fecha_inicio, fecha_fin, estado, ' +
  'comprobado_mxn, anticipo_aplicado_mxn, saldo_mxn, anticipo_id, poliza_id, rechazado_motivo';

async function siguienteFolio(
  legalEntityId: string,
  tabla: 'expense_reports' | 'expense_advances',
  prefijo: string
): Promise<string> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from(tabla)
    .select('folio')
    .eq('legal_entity_id', legalEntityId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw new Error(`Calculando folio: ${error.message}`);
  let maximo = 0;
  for (const fila of data ?? []) {
    const m = /(\d+)$/.exec(String(fila.folio ?? ''));
    if (m) maximo = Math.max(maximo, Number(m[1]));
  }
  return `${prefijo}-${String(maximo + 1).padStart(4, '0')}`;
}

async function auditar(entrada: {
  organizationId: string;
  legalEntityId: string;
  eventType:
    | 'expense_report_created'
    | 'expense_report_submitted'
    | 'expense_report_approved'
    | 'expense_report_rejected'
    | 'expense_report_reimbursed'
    | 'expense_advance_requested'
    | 'expense_advance_authorized'
    | 'expense_advance_paid'
    | 'expense_advance_cancelled';
  entityType: string;
  entityId: string;
  payload: Record<string, unknown>;
}): Promise<string[]> {
  const res = await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: entrada.eventType,
    entityType: entrada.entityType,
    entityId: entrada.entityId,
    payload: entrada.payload,
  });
  return res.ok ? [] : [`No se pudo auditar: ${res.error}`];
}

// ===========================================================================
// 5. Políticas: lectura y siembra de valores por omisión
// ===========================================================================
export async function listarPoliticas(
  organizationId: string,
  legalEntityId: string
): Promise<PoliticaGasto[]> {
  const sb = getSupabase();
  const leer = async () => {
    const { data, error } = await sb
      .from('expense_policies')
      .select(
        'id, categoria, cuenta_id, limite_por_evento, limite_diario, iva_acreditable, isr_deducible_pct, requiere_comprobante, activa'
      )
      .eq('legal_entity_id', legalEntityId);
    if (error) throw new Error(`Leyendo la política de gastos: ${error.message}`);
    return data ?? [];
  };

  let filas = await leer();
  const existentes = new Set(filas.map((f) => String(f.categoria)));
  const faltantes = CATEGORIAS_GASTO.filter((c) => !existentes.has(c));
  if (faltantes.length > 0) {
    const { error } = await sb.from('expense_policies').upsert(
      faltantes.map((categoria) => {
        const p = POLITICAS_DEFAULT.find((x) => x.categoria === categoria) as PoliticaGasto;
        return {
          organization_id: organizationId,
          legal_entity_id: legalEntityId,
          categoria,
          limite_por_evento: p.limitePorEvento,
          limite_diario: p.limiteDiario,
          iva_acreditable: p.ivaAcreditable,
          isr_deducible_pct: p.isrDeduciblePct,
          requiere_comprobante: p.requiereComprobante,
          activa: p.activa,
        };
      }),
      { onConflict: 'legal_entity_id,categoria', ignoreDuplicates: true }
    );
    if (error) throw new Error(`Sembrando la política de gastos: ${error.message}`);
    filas = await leer();
  }

  return filas.map((f) => ({
    id: String(f.id),
    categoria: String(f.categoria) as CategoriaGasto,
    cuentaId: f.cuenta_id === null ? null : String(f.cuenta_id),
    limitePorEvento: Number(f.limite_por_evento ?? 0),
    limiteDiario: Number(f.limite_diario ?? 0),
    ivaAcreditable: Boolean(f.iva_acreditable),
    isrDeduciblePct: Number(f.isr_deducible_pct ?? 1),
    requiereComprobante: Boolean(f.requiere_comprobante),
    activa: Boolean(f.activa),
  }));
}

export async function guardarPolitica(entrada: {
  organizationId: string;
  legalEntityId: string;
  categoria: CategoriaGasto;
  cuentaId?: string | null;
  limitePorEvento: number;
  limiteDiario: number;
  ivaAcreditable: boolean;
  isrDeduciblePct: number;
  requiereComprobante: boolean;
  activa: boolean;
}): Promise<void> {
  await exigirRol(entrada.organizationId, ['owner', 'admin', 'accountant']);
  const sb = getSupabase();
  const { error } = await sb.from('expense_policies').upsert(
    {
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      categoria: entrada.categoria,
      cuenta_id: entrada.cuentaId ?? null,
      limite_por_evento: Math.max(0, entrada.limitePorEvento),
      limite_diario: Math.max(0, entrada.limiteDiario),
      iva_acreditable: entrada.ivaAcreditable,
      isr_deducible_pct: Math.min(1, Math.max(0, entrada.isrDeduciblePct)),
      requiere_comprobante: entrada.requiereComprobante,
      activa: entrada.activa,
    },
    { onConflict: 'legal_entity_id,categoria' }
  );
  if (error) throw new Error(`Guardando la política: ${error.message}`);
}

// ===========================================================================
// 6. Anticipos
// ===========================================================================
export async function listarAnticipos(
  organizationId: string,
  legalEntityId: string
): Promise<Anticipo[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('expense_advances')
    .select(
      'id, folio, colaborador_nombre, motivo, monto, monto_mxn, moneda, tipo_cambio, estado, monto_aplicado, reporte_id, notas, created_at'
    )
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw new Error(`Leyendo anticipos: ${error.message}`);
  return (data ?? []).map((a) => ({
    id: String(a.id),
    folio: String(a.folio),
    colaboradorNombre: String(a.colaborador_nombre),
    motivo: String(a.motivo),
    monto: Number(a.monto),
    montoMxn: Number(a.monto_mxn),
    moneda: String(a.moneda ?? 'MXN'),
    tipoCambio: Number(a.tipo_cambio ?? 1),
    estado: String(a.estado) as EstadoAnticipo,
    montoAplicado: Number(a.monto_aplicado ?? 0),
    reporteId: a.reporte_id === null ? null : String(a.reporte_id),
    notas: (a.notas as string | null) ?? null,
    createdAt: String(a.created_at),
  }));
}

export async function solicitarAnticipo(entrada: {
  organizationId: string;
  legalEntityId: string;
  colaboradorNombre: string;
  colaboradorId?: string;
  motivo: string;
  monto: number;
  moneda?: string;
  tipoCambio?: number;
  notas?: string;
}): Promise<{ id: string; folio: string }> {
  if (!entrada.colaboradorNombre.trim()) throw new Error('Falta el colaborador del anticipo.');
  if (!entrada.motivo.trim()) throw new Error('Falta el motivo del anticipo.');
  if (!(entrada.monto > 0)) throw new Error('El monto del anticipo debe ser mayor a cero.');
  const tipoCambio = entrada.tipoCambio ?? 1;
  if (!(tipoCambio > 0)) throw new Error('El tipo de cambio debe ser mayor a cero.');
  const sb = getSupabase();
  const userId = await usuarioActual();
  const folio = await siguienteFolio(entrada.legalEntityId, 'expense_advances', 'ANT');
  const id = generarUuid();
  const { error } = await sb.from('expense_advances').insert({
    id,
    organization_id: entrada.organizationId,
    legal_entity_id: entrada.legalEntityId,
    folio,
    colaborador_id: entrada.colaboradorId ?? null,
    colaborador_nombre: entrada.colaboradorNombre.trim(),
    motivo: entrada.motivo.trim(),
    monto: redondear(entrada.monto),
    moneda: (entrada.moneda ?? 'MXN').toUpperCase().slice(0, 3),
    tipo_cambio: tipoCambio,
    monto_mxn: redondear(entrada.monto * tipoCambio),
    estado: 'solicitado',
    solicitado_por: userId,
    notas: entrada.notas?.trim() || null,
  });
  if (error) throw new Error(`Solicitando el anticipo: ${error.message}`);
  const advertencias = await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'expense_advance_requested',
    entityType: 'expense_advance',
    entityId: id,
    payload: { folio, monto: redondear(entrada.monto), moneda: entrada.moneda ?? 'MXN' },
  });
  if (advertencias.length > 0) console.warn(advertencias.join(' '));
  return { id, folio };
}

async function leerAnticipo(
  organizationId: string,
  anticipoId: string
): Promise<Record<string, unknown>> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('expense_advances')
    .select('*')
    .eq('id', anticipoId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) throw new Error(`Leyendo el anticipo: ${error.message}`);
  if (!data) throw new Error('No se encontró el anticipo.');
  return data as Record<string, unknown>;
}

export async function autorizarAnticipo(entrada: {
  organizationId: string;
  anticipoId: string;
}): Promise<void> {
  const userId = await exigirRol(entrada.organizationId, ROLES_APRUEBAN);
  const anticipo = await leerAnticipo(entrada.organizationId, entrada.anticipoId);
  const estado = String(anticipo.estado) as EstadoAnticipo;
  if (!transicionAnticipoPermitida(estado, 'autorizado')) {
    throw new Error(`No se puede autorizar un anticipo en estado «${estado}».`);
  }
  const sb = getSupabase();
  const { error } = await sb
    .from('expense_advances')
    .update({ estado: 'autorizado', autorizado_por: userId, autorizado_at: new Date().toISOString() })
    .eq('id', entrada.anticipoId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', estado);
  if (error) throw new Error(`Autorizando el anticipo: ${error.message}`);
  await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: String(anticipo.legal_entity_id),
    eventType: 'expense_advance_authorized',
    entityType: 'expense_advance',
    entityId: entrada.anticipoId,
    payload: { folio: anticipo.folio, monto_mxn: anticipo.monto_mxn },
  });
}

export async function pagarAnticipo(entrada: {
  organizationId: string;
  anticipoId: string;
}): Promise<void> {
  const userId = await exigirRol(entrada.organizationId, ROLES_TESORERIA);
  const anticipo = await leerAnticipo(entrada.organizationId, entrada.anticipoId);
  const estado = String(anticipo.estado) as EstadoAnticipo;
  if (!transicionAnticipoPermitida(estado, 'pagado')) {
    throw new Error(`No se puede pagar un anticipo en estado «${estado}».`);
  }
  const sb = getSupabase();
  const { error } = await sb
    .from('expense_advances')
    .update({ estado: 'pagado', pagado_por: userId, pagado_at: new Date().toISOString() })
    .eq('id', entrada.anticipoId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', estado);
  if (error) throw new Error(`Pagando el anticipo: ${error.message}`);
  await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: String(anticipo.legal_entity_id),
    eventType: 'expense_advance_paid',
    entityType: 'expense_advance',
    entityId: entrada.anticipoId,
    payload: { folio: anticipo.folio, monto_mxn: anticipo.monto_mxn },
  });
}

export async function cancelarAnticipo(entrada: {
  organizationId: string;
  anticipoId: string;
  motivo: string;
}): Promise<void> {
  if (!entrada.motivo.trim()) throw new Error('Para cancelar el anticipo hay que indicar el motivo.');
  await exigirRol(entrada.organizationId, ROLES_APRUEBAN);
  const anticipo = await leerAnticipo(entrada.organizationId, entrada.anticipoId);
  const estado = String(anticipo.estado) as EstadoAnticipo;
  if (!transicionAnticipoPermitida(estado, 'cancelado')) {
    throw new Error(
      `No se puede cancelar un anticipo en estado «${estado}». Sólo antes de pagarlo.`
    );
  }
  const sb = getSupabase();
  const { error } = await sb
    .from('expense_advances')
    .update({ estado: 'cancelado', cancelado_motivo: entrada.motivo.trim() })
    .eq('id', entrada.anticipoId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', estado);
  if (error) throw new Error(`Cancelando el anticipo: ${error.message}`);
  await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: String(anticipo.legal_entity_id),
    eventType: 'expense_advance_cancelled',
    entityType: 'expense_advance',
    entityId: entrada.anticipoId,
    payload: { folio: anticipo.folio, motivo: entrada.motivo.trim() },
  });
}

// ===========================================================================
// 7. Reportes de gastos (comprobaciones)
// ===========================================================================
const SELECT_REPORTE_COMPLETO =
  'id, organization_id, legal_entity_id, folio, titulo, colaborador_nombre, proposito, ' +
  'fecha_inicio, fecha_fin, estado, comprobado_mxn, anticipo_aplicado_mxn, saldo_mxn, ' +
  'anticipo_id, poliza_id, rechazado_motivo, centro_costo_id, moneda, tipo_cambio';

export async function listarReportes(
  organizationId: string,
  legalEntityId: string
): Promise<ReporteGasto[]> {
  const sb = getSupabase();
  const { data: reportes, error } = await sb
    .from('expense_reports')
    .select(SELECT_REPORTE_COMPLETO)
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) throw new Error(`Leyendo comprobaciones: ${error.message}`);

  // PostgREST no infiere el tipo cuando el select es una constante; se normaliza a
  // registros y se mapea explícitamente. La forma la fija SELECT_REPORTE_COMPLETO.
  const filasReportes = ((reportes ?? []) as unknown) as Array<Record<string, unknown>>;
  const ids = filasReportes.map((r) => String(r.id));
  const porReporte = new Map<string, GastoDetalle[]>();
  if (ids.length > 0) {
    const { data: gastos, error: errG } = await sb
      .from('expenses')
      .select(SELECT_GASTO)
      .eq('organization_id', organizationId)
      .in('report_id', ids)
      .order('fecha', { ascending: true });
    if (errG) throw new Error(`Leyendo gastos de las comprobaciones: ${errG.message}`);
    for (const g of ((gastos ?? []) as unknown) as Array<Record<string, unknown>>) {
      const k = String(g.report_id);
      const lista = porReporte.get(k) ?? [];
      lista.push(mapGasto(g));
      porReporte.set(k, lista);
    }
  }

  return filasReportes.map((r) => ({
    id: String(r.id),
    folio: String(r.folio),
    titulo: String(r.titulo),
    colaboradorNombre: String(r.colaborador_nombre),
    proposito: String(r.proposito) as PropositoReporte,
    fechaInicio: String(r.fecha_inicio),
    fechaFin: String(r.fecha_fin),
    estado: String(r.estado) as EstadoReporte,
    comprobadoMxn: Number(r.comprobado_mxn ?? 0),
    anticipoAplicadoMxn: Number(r.anticipo_aplicado_mxn ?? 0),
    saldoMxn: Number(r.saldo_mxn ?? 0),
    anticipoId: r.anticipo_id === null ? null : String(r.anticipo_id),
    polizaId: r.poliza_id === null ? null : String(r.poliza_id),
    motivoRechazo: (r.rechazado_motivo as string | null) ?? null,
    gastos: porReporte.get(String(r.id)) ?? [],
  }));
}

async function leerReporte(
  organizationId: string,
  reporteId: string
): Promise<Record<string, unknown>> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('expense_reports')
    .select(SELECT_REPORTE_COMPLETO)
    .eq('id', reporteId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) throw new Error(`Leyendo la comprobación: ${error.message}`);
  if (!data) throw new Error('No se encontró la comprobación.');
  return data as unknown as Record<string, unknown>;
}

async function gastosDeReporte(
  organizationId: string,
  reporteId: string
): Promise<GastoDetalle[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('expenses')
    .select(SELECT_GASTO)
    .eq('organization_id', organizationId)
    .eq('report_id', reporteId)
    .order('fecha', { ascending: true });
  if (error) throw new Error(`Leyendo los gastos de la comprobación: ${error.message}`);
  return ((data ?? []) as unknown as Array<Record<string, unknown>>).map((g) => mapGasto(g));
}

/**
 * Recalcula comprobado, anticipo aplicado y saldo de la comprobación.
 * El saldo se recalcula desde los gastos, nunca se acumula a mano.
 */
export async function recalcularReporte(reporteId: string): Promise<{
  comprobado: number;
  anticipoAplicado: number;
  saldo: number;
}> {
  const sb = getSupabase();
  const { data: reporte, error } = await sb
    .from('expense_reports')
    .select('id, organization_id, anticipo_id')
    .eq('id', reporteId)
    .maybeSingle();
  if (error) throw new Error(`Leyendo la comprobación: ${error.message}`);
  if (!reporte) throw new Error('No se encontró la comprobación.');

  const { data: gastos } = await sb
    .from('expenses')
    .select('total, total_mxn')
    .eq('report_id', reporteId);
  const comprobado = redondear(
    (gastos ?? []).reduce(
      (a, g) => a + Number(g.total_mxn ?? g.total ?? 0),
      0
    )
  );

  let anticipoMxn = 0;
  if (reporte.anticipo_id) {
    const { data: anticipo } = await sb
      .from('expense_advances')
      .select('monto_mxn, estado')
      .eq('id', String(reporte.anticipo_id))
      .maybeSingle();
    if (anticipo && String(anticipo.estado) !== 'cancelado') {
      anticipoMxn = Number(anticipo.monto_mxn ?? 0);
    }
  }
  const aplicado = redondear(Math.min(anticipoMxn, comprobado));
  const saldo = calcularSaldoReporte(comprobado, aplicado);

  const { error: errUpd } = await sb
    .from('expense_reports')
    .update({
      comprobado_mxn: comprobado,
      anticipo_aplicado_mxn: aplicado,
      saldo_mxn: saldo,
    })
    .eq('id', reporteId);
  if (errUpd) throw new Error(`Recalculando la comprobación: ${errUpd.message}`);
  return { comprobado, anticipoAplicado: aplicado, saldo };
}

export interface EntradaCrearReporte {
  organizationId: string;
  legalEntityId: string;
  titulo: string;
  colaboradorNombre: string;
  colaboradorId?: string;
  proposito?: PropositoReporte;
  centroCostoId?: string | null;
  fechaInicio: string;
  fechaFin: string;
  anticipoId?: string | null;
  gastoIds?: string[];
}

export async function crearReporte(
  entrada: EntradaCrearReporte
): Promise<{ id: string; folio: string; advertencias: string[] }> {
  if (!entrada.titulo.trim()) throw new Error('La comprobación necesita un título.');
  if (!entrada.colaboradorNombre.trim()) throw new Error('Falta el colaborador.');
  if (!entrada.fechaInicio || !entrada.fechaFin) {
    throw new Error('La comprobación necesita fecha de inicio y fin.');
  }
  if (entrada.fechaFin < entrada.fechaInicio) {
    throw new Error('La fecha final no puede ser anterior a la inicial.');
  }
  const userId = await exigirRol(entrada.organizationId, ROLES_TESORERIA);
  const sb = getSupabase();

  // Anticipo: debe estar PAGADO y no estar aplicado a otra comprobación.
  if (entrada.anticipoId) {
    const { data: anticipo, error: errA } = await sb
      .from('expense_advances')
      .select('id, estado, organization_id, legal_entity_id')
      .eq('id', entrada.anticipoId)
      .eq('organization_id', entrada.organizationId)
      .maybeSingle();
    if (errA) throw new Error(`Leyendo el anticipo: ${errA.message}`);
    if (!anticipo) throw new Error('El anticipo elegido no existe en esta empresa.');
    if (String(anticipo.estado) !== 'pagado') {
      throw new Error(
        `Sólo se puede asociar un anticipo PAGADO; el elegido está en «${anticipo.estado}».`
      );
    }
    if (String(anticipo.legal_entity_id) !== entrada.legalEntityId) {
      throw new Error('El anticipo pertenece a otra entidad legal.');
    }
    const { data: usado } = await sb
      .from('expense_reports')
      .select('id')
      .eq('anticipo_id', entrada.anticipoId)
      .maybeSingle();
    if (usado) throw new Error('Ese anticipo ya está aplicado a otra comprobación.');
  }

  // Gastos a asignar: deben existir, ser borrador y no tener comprobación.
  const gastoIds = [...new Set((entrada.gastoIds ?? []).filter(Boolean))];
  if (gastoIds.length > 0) {
    const { data: gastos, error: errG } = await sb
      .from('expenses')
      .select('id, report_id, estado')
      .eq('organization_id', entrada.organizationId)
      .in('id', gastoIds);
    if (errG) throw new Error(`Leyendo los gastos a asignar: ${errG.message}`);
    if ((gastos ?? []).length !== gastoIds.length) {
      throw new Error('Alguno de los gastos elegidos no existe en esta empresa.');
    }
    const ocupado = (gastos ?? []).find(
      (g) => g.report_id !== null || String(g.estado) !== 'borrador'
    );
    if (ocupado) {
      throw new Error(
        `El gasto ${String(ocupado.id).slice(0, 8)} ya está en otra comprobación o no está en borrador.`
      );
    }
  }

  // Folio con reintento si otro proceso tomó el número.
  const id = generarUuid();
  let folio = '';
  let insertado = false;
  let ultimoError = '';
  for (let intento = 0; intento < 3 && !insertado; intento++) {
    folio = await siguienteFolio(entrada.legalEntityId, 'expense_reports', 'GR');
    const { error } = await sb.from('expense_reports').insert({
      id,
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      folio,
      titulo: entrada.titulo.trim(),
      colaborador_id: entrada.colaboradorId ?? null,
      colaborador_nombre: entrada.colaboradorNombre.trim(),
      proposito: entrada.proposito ?? 'operativo',
      centro_costo_id: entrada.centroCostoId ?? null,
      fecha_inicio: entrada.fechaInicio,
      fecha_fin: entrada.fechaFin,
      anticipo_id: entrada.anticipoId ?? null,
      estado: 'borrador',
      created_by: userId,
    });
    if (!error) {
      insertado = true;
      break;
    }
    ultimoError = error.message;
    if (!/duplicate|23505/i.test(error.message + String(error.code ?? ''))) break;
  }
  if (!insertado) throw new Error(`Creando la comprobación: ${ultimoError}`);

  if (gastoIds.length > 0) {
    try {
      for (const gastoId of gastoIds) {
        const { data: asignados, error } = await sb
          .from('expenses')
          .update({ report_id: id })
          .eq('id', gastoId)
          .eq('organization_id', entrada.organizationId)
          .is('report_id', null)
          .eq('estado', 'borrador')
          .select('id');
        if (error || (asignados ?? []).length === 0) {
          throw new Error(
            `No se pudo asignar el gasto ${gastoId.slice(0, 8)}: ${error?.message ?? 'ya estaba asignado'}.`
          );
        }
      }
    } catch (e) {
      await sb.from('expenses').update({ report_id: null }).eq('report_id', id);
      await sb.from('expense_reports').delete().eq('id', id);
      throw e;
    }
  }

  await recalcularReporte(id);
  const advertencias = await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'expense_report_created',
    entityType: 'expense_report',
    entityId: id,
    payload: {
      folio,
      colaborador: entrada.colaboradorNombre,
      gastos: gastoIds.length,
      anticipo_id: entrada.anticipoId ?? null,
    },
  });
  return { id, folio, advertencias };
}

export async function asignarGastoAReporte(entrada: {
  organizationId: string;
  reporteId: string;
  gastoId: string;
}): Promise<void> {
  await exigirRol(entrada.organizationId, ROLES_TESORERIA);
  const reporte = await leerReporte(entrada.organizationId, entrada.reporteId);
  if (String(reporte.estado) !== 'borrador') {
    throw new Error('Sólo se pueden agregar gastos a una comprobación en borrador.');
  }
  const sb = getSupabase();
  const { data, error } = await sb
    .from('expenses')
    .update({ report_id: entrada.reporteId })
    .eq('id', entrada.gastoId)
    .eq('organization_id', entrada.organizationId)
    .is('report_id', null)
    .eq('estado', 'borrador')
    .select('id');
  if (error) throw new Error(`Agregando el gasto: ${error.message}`);
  if ((data ?? []).length === 0) {
    throw new Error('El gasto no existe, ya está en una comprobación o no está en borrador.');
  }
  await recalcularReporte(entrada.reporteId);
}

export async function quitarGastoDeReporte(entrada: {
  organizationId: string;
  reporteId: string;
  gastoId: string;
}): Promise<void> {
  await exigirRol(entrada.organizationId, ROLES_TESORERIA);
  const reporte = await leerReporte(entrada.organizationId, entrada.reporteId);
  if (String(reporte.estado) !== 'borrador') {
    throw new Error('Sólo se pueden quitar gastos de una comprobación en borrador.');
  }
  const sb = getSupabase();
  const { error } = await sb
    .from('expenses')
    .update({ report_id: null })
    .eq('id', entrada.gastoId)
    .eq('organization_id', entrada.organizationId)
    .eq('report_id', entrada.reporteId);
  if (error) throw new Error(`Quitando el gasto: ${error.message}`);
  await recalcularReporte(entrada.reporteId);
}

/**
 * Aplica la deducibilidad sugerida por la política a cada gasto del reporte.
 * Es la versión automatizada de «aplicar deducible sugerido» de la referencia:
 * deja explícito qué IVA es acreditable y qué % de ISR es deducible.
 */
export async function aplicarDeducibilidadSugerida(
  organizationId: string,
  reporteId: string
): Promise<{ actualizados: number; noDeducibles: number }> {
  const reporte = await leerReporte(organizationId, reporteId);
  const politicas = await listarPoliticas(
    organizationId,
    String(reporte.legal_entity_id)
  );
  const porCategoria = new Map(politicas.map((p) => [p.categoria, p]));
  const gastos = await gastosDeReporte(organizationId, reporteId);
  const sb = getSupabase();
  let actualizados = 0;
  let noDeducibles = 0;
  for (const g of gastos) {
    const evaluacion = evaluarGastoContraPolitica(
      {
        categoria: g.categoria,
        total: g.total,
        iva: g.iva,
        comprobanteTipo: g.comprobanteTipo,
      },
      porCategoria.get(g.categoria) ?? null
    );
    const totalMxn = redondear(g.total * g.tipoCambio);
    const { error } = await sb
      .from('expenses')
      .update({
        deducible: evaluacion.deducible,
        iva_acreditable: redondear(evaluacion.ivaAcreditable * g.tipoCambio),
        isr_deducible_pct: evaluacion.isrDeduciblePct,
        total_mxn: totalMxn,
      })
      .eq('id', g.id)
      .eq('organization_id', organizationId);
    if (error) throw new Error(`Aplicando deducibilidad: ${error.message}`);
    actualizados++;
    if (!evaluacion.deducible) noDeducibles++;
  }
  await recalcularReporte(reporteId);
  return { actualizados, noDeducibles };
}

export async function enviarReporte(entrada: {
  organizationId: string;
  reporteId: string;
}): Promise<{ advertencias: string[]; noDeducibles: number }> {
  await exigirRol(entrada.organizationId, ROLES_TESORERIA);
  const reporte = await leerReporte(entrada.organizationId, entrada.reporteId);
  const estado = String(reporte.estado) as EstadoReporte;
  if (!transicionReportePermitida(estado, 'enviado')) {
    throw new Error(`No se puede enviar una comprobación en estado «${estado}».`);
  }
  const gastos = await gastosDeReporte(entrada.organizationId, entrada.reporteId);
  if (gastos.length === 0) {
    throw new Error('La comprobación no tiene gastos: agrega al menos uno antes de enviarla.');
  }
  const { noDeducibles } = await aplicarDeducibilidadSugerida(
    entrada.organizationId,
    entrada.reporteId
  );
  const sb = getSupabase();
  const { error } = await sb
    .from('expense_reports')
    .update({ estado: 'enviado', enviado_at: new Date().toISOString() })
    .eq('id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', estado);
  if (error) throw new Error(`Enviando la comprobación: ${error.message}`);
  const advertencias = await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: String(reporte.legal_entity_id),
    eventType: 'expense_report_submitted',
    entityType: 'expense_report',
    entityId: entrada.reporteId,
    payload: {
      folio: reporte.folio,
      comprobado_mxn: reporte.comprobado_mxn,
      gastos: gastos.length,
      no_deducibles: noDeducibles,
    },
  });
  return { advertencias, noDeducibles };
}

export async function aprobarReporte(entrada: {
  organizationId: string;
  reporteId: string;
}): Promise<{ advertencias: string[]; saldo: number }> {
  const userId = await exigirRol(entrada.organizationId, ROLES_APRUEBAN);
  const reporte = await leerReporte(entrada.organizationId, entrada.reporteId);
  const estado = String(reporte.estado) as EstadoReporte;
  if (!transicionReportePermitida(estado, 'aprobado')) {
    throw new Error(`No se puede aprobar una comprobación en estado «${estado}».`);
  }
  const gastos = await gastosDeReporte(entrada.organizationId, entrada.reporteId);
  if (gastos.length === 0) throw new Error('La comprobación no tiene gastos.');
  const sb = getSupabase();

  // El anticipo se aplica al aprobar; antes no compromete saldo.
  if (reporte.anticipo_id) {
    const anticipoId = String(reporte.anticipo_id);
    const { data: anticipo, error: errA } = await sb
      .from('expense_advances')
      .select('id, estado, monto_mxn, legal_entity_id, folio')
      .eq('id', anticipoId)
      .eq('organization_id', entrada.organizationId)
      .maybeSingle();
    if (errA) throw new Error(`Leyendo el anticipo: ${errA.message}`);
    if (!anticipo) throw new Error('El anticipo asociado ya no existe.');
    if (String(anticipo.estado) !== 'pagado') {
      throw new Error(
        `El anticipo ${String(anticipo.folio)} no está pagado (estado: ${anticipo.estado}).`
      );
    }
    const { data: aplicado, error: errApl } = await sb
      .from('expense_advances')
      .update({
        estado: 'aplicado',
        reporte_id: entrada.reporteId,
        monto_aplicado: Number(reporte.anticipo_aplicado_mxn ?? 0),
      })
      .eq('id', anticipoId)
      .eq('organization_id', entrada.organizationId)
      .eq('estado', 'pagado')
      .select('id');
    if (errApl || (aplicado ?? []).length === 0) {
      throw new Error(
        `No se pudo aplicar el anticipo: ${errApl?.message ?? 'fue aplicado por otro proceso'}.`
      );
    }
  }

  const { error } = await sb
    .from('expense_reports')
    .update({ estado: 'aprobado', aprobado_por: userId, aprobado_at: new Date().toISOString() })
    .eq('id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', estado);
  if (error) throw new Error(`Aprobando la comprobación: ${error.message}`);
  const { error: errG } = await sb
    .from('expenses')
    .update({ estado: 'aprobado' })
    .eq('report_id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', 'borrador');
  if (errG) throw new Error(`Marcando los gastos como aprobados: ${errG.message}`);

  const advertencias = await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: String(reporte.legal_entity_id),
    eventType: 'expense_report_approved',
    entityType: 'expense_report',
    entityId: entrada.reporteId,
    payload: {
      folio: reporte.folio,
      comprobado_mxn: reporte.comprobado_mxn,
      anticipo_aplicado_mxn: reporte.anticipo_aplicado_mxn,
      saldo_mxn: reporte.saldo_mxn,
    },
  });
  return { advertencias, saldo: Number(reporte.saldo_mxn ?? 0) };
}

export async function rechazarReporte(entrada: {
  organizationId: string;
  reporteId: string;
  motivo: string;
}): Promise<void> {
  if (!entrada.motivo.trim()) {
    throw new Error('Para rechazar una comprobación hay que indicar el motivo.');
  }
  const userId = await exigirRol(entrada.organizationId, ROLES_APRUEBAN);
  const reporte = await leerReporte(entrada.organizationId, entrada.reporteId);
  const estado = String(reporte.estado) as EstadoReporte;
  if (!transicionReportePermitida(estado, 'rechazado')) {
    throw new Error(`No se puede rechazar una comprobación en estado «${estado}».`);
  }
  const sb = getSupabase();
  const { error } = await sb
    .from('expense_reports')
    .update({
      estado: 'rechazado',
      rechazado_motivo: entrada.motivo.trim(),
      aprobado_por: userId,
      aprobado_at: new Date().toISOString(),
    })
    .eq('id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', estado);
  if (error) throw new Error(`Rechazando la comprobación: ${error.message}`);
  await sb
    .from('expenses')
    .update({ estado: 'borrador' })
    .eq('report_id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId);
  await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: String(reporte.legal_entity_id),
    eventType: 'expense_report_rejected',
    entityType: 'expense_report',
    entityId: entrada.reporteId,
    payload: { folio: reporte.folio, motivo: entrada.motivo.trim() },
  });
}

export async function reabrirReporte(entrada: {
  organizationId: string;
  reporteId: string;
}): Promise<void> {
  await exigirRol(entrada.organizationId, ROLES_APRUEBAN);
  const reporte = await leerReporte(entrada.organizationId, entrada.reporteId);
  const estado = String(reporte.estado) as EstadoReporte;
  if (!transicionReportePermitida(estado, 'borrador')) {
    throw new Error(`No se puede reabrir una comprobación en estado «${estado}».`);
  }
  const sb = getSupabase();
  const { error } = await sb
    .from('expense_reports')
    .update({ estado: 'borrador', rechazado_motivo: null })
    .eq('id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', estado);
  if (error) throw new Error(`Reabriendo la comprobación: ${error.message}`);
}

// ===========================================================================
// 8. Contabilización de la comprobación (póliza real)
// ===========================================================================
export class CuentasContablesFaltantesError extends Error {
  readonly faltantes: string[];
  constructor(faltantes: string[]) {
    super(
      'Faltan cuentas contables para contabilizar la comprobación: ' +
        faltantes.join(' · ') +
        '. Configúralas en el catálogo y vuelve a intentar.'
    );
    this.name = 'CuentasContablesFaltantesError';
    this.faltantes = faltantes;
  }
}

interface CuentaCatalogo {
  id: string;
  codigo: string;
  nombre: string;
  tipo: string;
  agrupador: string | null;
}

const normalizar = (texto: string) =>
  String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

async function resolverCuentas(entrada: {
  legalEntityId: string;
  gastos: GastoDetalle[];
  totalIva: number;
  anticipoAplicado: number;
  reembolso: number;
}): Promise<{
  porGasto: Map<string, CuentaCatalogo>;
  iva: CuentaCatalogo | null;
  anticipo: CuentaCatalogo | null;
  bancos: CuentaCatalogo | null;
}> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('chart_of_accounts')
    .select('id, account_code, account_name, account_type, sat_grouping_code')
    .eq('legal_entity_id', entrada.legalEntityId);
  if (error) throw new Error(`Leyendo el catálogo contable: ${error.message}`);
  const cuentas: CuentaCatalogo[] = (data ?? []).map((c) => ({
    id: String(c.id),
    codigo: String(c.account_code),
    nombre: String(c.account_name),
    tipo: String(c.account_type),
    agrupador: c.sat_grouping_code === null ? null : String(c.sat_grouping_code),
  }));
  const buscar = (pred: (c: CuentaCatalogo) => boolean) => cuentas.find(pred) ?? null;

  const porGasto = new Map<string, CuentaCatalogo>();
  const faltantes: string[] = [];
  for (const g of entrada.gastos) {
    if (!g.cuentaId) {
      faltantes.push(`cuenta del gasto «${g.descripcion}»`);
      continue;
    }
    const cuenta = cuentas.find((c) => c.id === g.cuentaId);
    if (!cuenta) {
      faltantes.push(`cuenta del gasto «${g.descripcion}» (no está en el catálogo)`);
      continue;
    }
    porGasto.set(g.id, cuenta);
  }

  const iva =
    entrada.totalIva > 0
      ? buscar(
          (c) =>
            normalizar(c.nombre).includes('iva acreditable') ||
            c.agrupador === '106.01'
        )
      : null;
  if (entrada.totalIva > 0 && !iva) {
    faltantes.push('cuenta de IVA acreditable');
  }
  const anticipo =
    entrada.anticipoAplicado > 0
      ? buscar((c) => /anticipo|deudores|por comprobar/.test(normalizar(c.nombre)))
      : null;
  if (entrada.anticipoAplicado > 0 && !anticipo) {
    faltantes.push('cuenta de anticipos a colaboradores');
  }
  const bancos =
    entrada.reembolso > 0
      ? buscar(
          (c) =>
            normalizar(c.nombre).includes('banco') ||
            normalizar(c.nombre).includes('bancos')
        )
      : null;
  if (entrada.reembolso > 0 && !bancos) {
    faltantes.push('cuenta de bancos para el reembolso');
  }
  if (faltantes.length > 0) throw new CuentasContablesFaltantesError(faltantes);
  return { porGasto, iva, anticipo, bancos };
}

async function siguienteNumeroAsiento(
  legalEntityId: string,
  entryType: 'ingreso' | 'egreso' | 'diario'
): Promise<number> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('journal_entries')
    .select('entry_number')
    .eq('legal_entity_id', legalEntityId)
    .eq('entry_type', entryType)
    .order('entry_number', { ascending: false })
    .limit(1);
  if (error) throw new Error(`Calculando el número de póliza: ${error.message}`);
  return Number(data?.[0]?.entry_number ?? 0) + 1;
}

async function borrarAsientoSinEfecto(entryId: string): Promise<void> {
  const sb = getSupabase();
  await sb
    .from('journal_entries')
    .update({ status: 'draft', posted_at: null, posted_by: null })
    .eq('id', entryId)
    .eq('status', 'posted');
  await sb.from('journal_lines').delete().eq('journal_entry_id', entryId);
  await sb.from('journal_entries').delete().eq('id', entryId);
}

export interface ResultadoContabilizacionReporte {
  reporteId: string;
  entryId: string;
  entryNumber: number;
  lineas: number;
  totalDebe: number;
  totalHaber: number;
  yaEstabaContabilizado: boolean;
  advertencias: string[];
}

/**
 * Contabiliza una comprobación APROBADA.
 *
 *   Debe   cuentas de gasto (total − IVA acreditable de cada gasto)
 *          IVA acreditable
 *   Haber  anticipo aplicado (activo del colaborador)
 *          bancos (reembolso restante)
 *
 * Si el anticipo cubre más de lo comprobado, sólo se aplica lo comprobado: el resto
 * queda como saldo a devolver y NO se abona a bancos.
 */
export async function contabilizarReporte(entrada: {
  organizationId: string;
  reporteId: string;
}): Promise<ResultadoContabilizacionReporte> {
  const userId = await exigirRol(entrada.organizationId, ROLES_APRUEBAN);
  const sb = getSupabase();
  const reporte = await leerReporte(entrada.organizationId, entrada.reporteId);
  const estado = String(reporte.estado) as EstadoReporte;

  if (reporte.poliza_id) {
    const entryId = String(reporte.poliza_id);
    const { data: entry } = await sb
      .from('journal_entries')
      .select('entry_number')
      .eq('id', entryId)
      .maybeSingle();
    const { data: lineas } = await sb
      .from('journal_lines')
      .select('debit, credit')
      .eq('journal_entry_id', entryId);
    return {
      reporteId: entrada.reporteId,
      entryId,
      entryNumber: Number(entry?.entry_number ?? 0),
      lineas: (lineas ?? []).length,
      totalDebe: redondear((lineas ?? []).reduce((a, l) => a + Number(l.debit ?? 0), 0)),
      totalHaber: redondear((lineas ?? []).reduce((a, l) => a + Number(l.credit ?? 0), 0)),
      yaEstabaContabilizado: true,
      advertencias: [],
    };
  }
  if (estado !== 'aprobado') {
    throw new Error(`Sólo se contabiliza una comprobación aprobada (estado actual: «${estado}»).`);
  }

  await recalcularReporte(entrada.reporteId);
  const actual = await leerReporte(entrada.organizationId, entrada.reporteId);
  const gastos = await gastosDeReporte(entrada.organizationId, entrada.reporteId);
  if (gastos.length === 0) throw new Error('La comprobación no tiene gastos.');

  const comprobado = Number(actual.comprobado_mxn ?? 0);
  const anticipoAplicado = Number(actual.anticipo_aplicado_mxn ?? 0);
  const totalIva = redondear(gastos.reduce((a, g) => a + g.ivaAcreditable, 0));
  const reembolso = redondear(Math.max(0, comprobado - anticipoAplicado));
  const cuentas = await resolverCuentas({
    legalEntityId: String(actual.legal_entity_id),
    gastos,
    totalIva,
    anticipoAplicado,
    reembolso,
  });

  const lineas: Array<{
    accountId: string;
    concept: string;
    debit: number;
    credit: number;
  }> = [];
  for (const g of gastos) {
    const cuenta = cuentas.porGasto.get(g.id);
    if (!cuenta) continue;
    const base = redondear(g.totalMxn - g.ivaAcreditable);
    if (base > 0) {
      lineas.push({
        accountId: cuenta.id,
        concept: `Gasto: ${g.descripcion}`.slice(0, 180),
        debit: base,
        credit: 0,
      });
    }
  }
  if (totalIva > 0 && cuentas.iva) {
    lineas.push({
      accountId: cuentas.iva.id,
      concept: 'IVA acreditable de la comprobación',
      debit: totalIva,
      credit: 0,
    });
  }
  if (anticipoAplicado > 0 && cuentas.anticipo) {
    lineas.push({
      accountId: cuentas.anticipo.id,
      concept: `Aplicación de anticipo ${String(actual.folio)}`,
      debit: 0,
      credit: anticipoAplicado,
    });
  }
  if (reembolso > 0 && cuentas.bancos) {
    lineas.push({
      accountId: cuentas.bancos.id,
      concept: 'Reembolso al colaborador',
      debit: 0,
      credit: reembolso,
    });
  }

  const totalDebe = redondear(lineas.reduce((a, l) => a + l.debit, 0));
  const totalHaber = redondear(lineas.reduce((a, l) => a + l.credit, 0));
  if (Math.abs(totalDebe - totalHaber) > 0.01) {
    throw new Error(
      `La póliza de la comprobación no cuadra: Debe ${totalDebe} vs Haber ${totalHaber}.`
    );
  }

  // Período fiscal: se rechaza si está cerrado antes de escribir.
  const { data: periodoId, error: errPeriodo } = await sb.rpc('get_or_create_fiscal_period', {
    p_organization_id: entrada.organizationId,
    p_legal_entity_id: String(actual.legal_entity_id),
    p_fecha: String(actual.fecha_fin),
  });
  if (errPeriodo || !periodoId) {
    throw new Error(`No se pudo obtener el período fiscal: ${errPeriodo?.message ?? 'sin id'}`);
  }
  const fiscalPeriodId = String(periodoId);
  const { data: periodo, error: errP } = await sb
    .from('fiscal_periods')
    .select('fiscal_year, month, status')
    .eq('id', fiscalPeriodId)
    .maybeSingle();
  if (errP) throw new Error(`Leyendo el período: ${errP.message}`);
  if (String(periodo?.status ?? '') === 'closed') {
    throw new Error(
      `El período ${periodo?.fiscal_year}-${String(periodo?.month).padStart(2, '0')} está cerrado: reábrelo antes de contabilizar la comprobación.`
    );
  }

  const entryId = generarUuid();
  const concepto = `Comprobación ${String(actual.folio)} — ${String(actual.titulo)}`.slice(0, 400);
  let insertada = false;
  let ultimoError = '';
  for (let intento = 0; intento < 3 && !insertada; intento++) {
    const numero = await siguienteNumeroAsiento(String(actual.legal_entity_id), 'egreso');
    const payloadEntry = {
      id: entryId,
      organization_id: entrada.organizationId,
      legal_entity_id: String(actual.legal_entity_id),
      fiscal_period_id: fiscalPeriodId,
      entry_number: numero,
      entry_date: String(actual.fecha_fin),
      entry_type: 'egreso',
      sat_poliza_type: 'E',
      concept: concepto,
      status: 'draft',
      created_by: userId,
    };
    const { error } = await conCompatSatPolizaType(
      () => sb.from('journal_entries').insert(payloadEntry),
      () => sb.from('journal_entries').insert(sinCampoSatPolizaType(payloadEntry)),
    );
    if (!error) {
      insertada = true;
      break;
    }
    ultimoError = error.message;
    if (!/duplicate|23505/i.test(error.message + String(error.code ?? ''))) break;
  }
  if (!insertada) throw new Error(`Creando la póliza de la comprobación: ${ultimoError}`);

  const filas = lineas.map((l, i) => ({
    organization_id: entrada.organizationId,
    legal_entity_id: String(actual.legal_entity_id),
    journal_entry_id: entryId,
    account_id: l.accountId,
    concept: l.concept,
    debit: l.debit,
    credit: l.credit,
    line_number: i + 1,
  }));
  const { error: errLineas } = await sb.from('journal_lines').insert(filas);
  if (errLineas) {
    await borrarAsientoSinEfecto(entryId);
    throw new Error(`Guardando las partidas de la comprobación: ${errLineas.message}`);
  }

  let posteo;
  try {
    posteo = await postearAsiento({
      entryId,
      userId,
      contexto: {
        entityType: 'expense_report',
        entityId: entrada.reporteId,
        payload: {
          source: 'gastos',
          folio: String(actual.folio),
          comprobado_mxn: comprobado,
          anticipo_aplicado_mxn: anticipoAplicado,
          reembolso_mxn: reembolso,
          iva_acreditable_mxn: totalIva,
          gastos: gastos.length,
        },
      },
    });
  } catch (e) {
    await borrarAsientoSinEfecto(entryId);
    throw e;
  }

  const { error: errReporte } = await sb
    .from('expense_reports')
    .update({ poliza_id: entryId, estado: 'contabilizado' })
    .eq('id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId);
  if (errReporte) {
    await borrarAsientoSinEfecto(entryId);
    throw new Error(`Enlazando la póliza con la comprobación: ${errReporte.message}`);
  }
  await sb
    .from('expenses')
    .update({ poliza_id: entryId })
    .eq('report_id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId);

  return {
    reporteId: entrada.reporteId,
    entryId,
    entryNumber: posteo.entry_number,
    lineas: lineas.length,
    totalDebe,
    totalHaber,
    yaEstabaContabilizado: false,
    advertencias: posteo.advertencias,
  };
}

export async function reembolsarReporte(entrada: {
  organizationId: string;
  reporteId: string;
}): Promise<void> {
  const userId = await exigirRol(entrada.organizationId, ROLES_TESORERIA);
  const reporte = await leerReporte(entrada.organizationId, entrada.reporteId);
  const estado = String(reporte.estado) as EstadoReporte;
  if (!transicionReportePermitida(estado, 'reembolsado')) {
    throw new Error(`No se puede reembolsar una comprobación en estado «${estado}».`);
  }
  const saldo = Number(reporte.saldo_mxn ?? 0);
  if (saldo < -0.01) {
    throw new Error(
      `El colaborador debe devolver ${dinero(Math.abs(saldo))}: no hay reembolso que pagar.`
    );
  }
  const sb = getSupabase();
  const { error } = await sb
    .from('expense_reports')
    .update({ estado: 'reembolsado', reembolsado_at: new Date().toISOString() })
    .eq('id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId)
    .eq('estado', estado);
  if (error) throw new Error(`Reembolsando la comprobación: ${error.message}`);
  await sb
    .from('expenses')
    .update({ estado: 'reembolsado' })
    .eq('report_id', entrada.reporteId)
    .eq('organization_id', entrada.organizationId);
  await auditar({
    organizationId: entrada.organizationId,
    legalEntityId: String(reporte.legal_entity_id),
    eventType: 'expense_report_reimbursed',
    entityType: 'expense_report',
    entityId: entrada.reporteId,
    payload: { folio: reporte.folio, saldo_mxn: saldo, pagado_por: userId },
  });
}

// ===========================================================================
// 9. Estado de cuenta por colaborador
// ===========================================================================
/**
 * Saldo por colaborador: anticipos pagados/aplicados − comprobado de reportes aprobados.
 * Positivo = la empresa le debe; negativo = el colaborador debe devolver.
 */
export async function estadoCuentaColaboradores(
  organizationId: string,
  legalEntityId: string
): Promise<EstadoCuentaColaborador[]> {
  const sb = getSupabase();
  const [{ data: anticipos }, { data: reportes }] = await Promise.all([
    sb
      .from('expense_advances')
      .select('colaborador_nombre, monto_mxn, estado')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .in('estado', ['pagado', 'aplicado']),
    sb
      .from('expense_reports')
      .select('colaborador_nombre, comprobado_mxn, estado')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .in('estado', ['aprobado', 'contabilizado', 'reembolsado']),
  ]);
  const mapa = new Map<string, { anticipos: number; comprobado: number }>();
  const acumular = (nombre: string, campo: 'anticipos' | 'comprobado', monto: number) => {
    const actual = mapa.get(nombre) ?? { anticipos: 0, comprobado: 0 };
    actual[campo] = redondear(actual[campo] + monto);
    mapa.set(nombre, actual);
  };
  for (const a of anticipos ?? []) {
    acumular(String(a.colaborador_nombre), 'anticipos', Number(a.monto_mxn ?? 0));
  }
  for (const r of reportes ?? []) {
    acumular(String(r.colaborador_nombre), 'comprobado', Number(r.comprobado_mxn ?? 0));
  }
  return [...mapa.entries()]
    .map(([colaborador, v]) => ({
      colaborador,
      anticipos: v.anticipos,
      comprobado: v.comprobado,
      saldo: calcularSaldoReporte(v.comprobado, v.anticipos),
    }))
    .sort((a, b) => Math.abs(b.saldo) - Math.abs(a.saldo));
}


