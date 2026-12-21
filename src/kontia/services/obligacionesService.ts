// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Obligaciones fiscales (calendario de cumplimiento SAT)
 * ---------------------------------------------------------------------------
 * Una obligación es una fila por entidad × período × concepto. El estado es explícito y
 * **no se puede declarar cumplida sin evidencia**:
 *
 *   pendiente → calculada → revisada → presentada (acuse) → pagada (comprobante)
 *   cualquiera → no_aplica (motivo)
 *   no_aplica → pendiente (si el supuesto cambia, se reabre)
 *
 * El calendario es una referencia operativa por régimen (601, 612 y 626): las reglas exactas y
 * facilidades deben verificarse contra las disposiciones vigentes del SAT. KONTIA calcula fechas
 * y advierte vencimientos; no presenta declaraciones.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  fechaDeclaracionAnual,
  obligacionesDelRegimen,
  reglasNominaDelPeriodo,
  siguienteDiaHabil as siguienteDiaHabilCalendario,
  type Autoridad,
  type Regimen,
} from '@/kontia/services/calendarioFiscalService';

export const ESTADOS_OBLIGACION = [
  'pendiente',
  'calculada',
  'revisada',
  'presentada',
  'pagada',
  'no_aplica',
] as const;
export type EstadoObligacion = (typeof ESTADOS_OBLIGACION)[number];

export const ETIQUETAS_ESTADO: Record<EstadoObligacion, string> = {
  pendiente: 'Pendiente',
  calculada: 'Calculada',
  revisada: 'Revisada',
  presentada: 'Presentada',
  pagada: 'Pagada',
  no_aplica: 'No aplica',
};

export interface ObligacionDef {
  key: string;
  nombre: string;
  fundamento: string;
  /** Día del mes de vencimiento (referencia operativa). */
  diaVencimiento: number;
  /** 1 = mes siguiente; 2 = segundo mes posterior (contabilidad electrónica de PM). */
  mesesDespues?: number;
  /** Autoridad que cobra la obligación; `SAT` por omisión (IMSS, INFONAVIT o estatal en nómina). */
  autoridad?: Autoridad;
}

const aDefiniciones = (regimen: Regimen): ObligacionDef[] =>
  obligacionesDelRegimen(regimen).map((r) => ({
    key: r.key,
    nombre: r.nombre,
    fundamento: r.fundamento,
    diaVencimiento: r.dia,
    mesesDespues: r.mesesDespues,
    autoridad: r.autoridad,
  }));

/** Obligaciones por defecto para una persona moral del régimen general (601). */
export const OBLIGACIONES_601: ObligacionDef[] = aDefiniciones('601');
/** Persona física con actividad empresarial (612). */
export const OBLIGACIONES_612: ObligacionDef[] = aDefiniciones('612');
/** RESICO (626): ISR mensual propio e IVA; sin DIOT ni contabilidad electrónica. */
export const OBLIGACIONES_626: ObligacionDef[] = aDefiniciones('626');

export function definicionesDelRegimen(regimen: Regimen): ObligacionDef[] {
  return aDefiniciones(regimen);
}

/**
 * Obligaciones de nómina (IMSS, INFONAVIT e ISN estatal) que corresponden al período.
 * Son opcionales: dependen de que la entidad tenga trabajadores, no del régimen del SAT.
 */
export function definicionesNominaDelPeriodo(mes: number, estado?: string | null): ObligacionDef[] {
  return reglasNominaDelPeriodo(mes, estado).map((r) => ({
    key: r.key,
    nombre: r.nombre,
    fundamento: r.fundamento,
    diaVencimiento: r.dia,
    mesesDespues: r.mesesDespues ?? 1,
    autoridad: r.autoridad,
  }));
}

export type Vencimiento = 'vencida' | 'vence_hoy' | 'proxima' | 'en_plazo';

export interface ObligacionRow {
  id: string;
  organizationId: string;
  legalEntityId: string;
  periodYear: number;
  periodMonth: number;
  obligationKey: string;
  obligationName: string;
  fundamento: string | null;
  dueDate: string;
  status: EstadoObligacion;
  calculatedAmount: number | null;
  presentedAmount: number | null;
  paidAmount: number | null;
  acuseRef: string | null;
  comprobanteRef: string | null;
  noAplicaMotivo: string | null;
  presentedAt: string | null;
  paidAt: string | null;
  /** Evidencia del cálculo sugerido (migración 0051). */
  calculationHash: string | null;
  calculationStale: boolean;
  calculatedAt: string | null;
  /** Desglose auditable del cálculo (JSONB de `calculation_inputs`). */
  calculationInputs: Record<string, unknown> | null;
  updatedAt: string;
}

const aFechaUtc = (iso: string): Date => new Date(`${iso.slice(0, 10)}T00:00:00Z`);
const aIso = (fecha: Date): string => fecha.toISOString().slice(0, 10);

/**
 * Avanza al siguiente día hábil. Ahora considera días festivos oficiales (los datos viven en
 * `calendarioFiscalService`): una fecha de vencimiento que cae en festivo se recorre.
 */
export function siguienteDiaHabil(fecha: Date): Date {
  return new Date(`${siguienteDiaHabilCalendario(aIso(fecha))}T00:00:00Z`);
}

/**
 * Fecha de vencimiento de una obligación: día `diaVencimiento` del mes que resulte de avanzar
 * `mesesDespues` desde el período (1 = mes siguiente; 2 = segundo mes posterior).
 * Si cae en fin de semana o festivo oficial, se recorre al siguiente día hábil.
 */
export function fechaVencimiento(
  anio: number,
  mes: number,
  diaVencimiento = 17,
  mesesDespues = 1
): string {
  if (mes < 1 || mes > 12) throw new Error(`Mes inválido: ${mes}.`);
  if (!Number.isInteger(mesesDespues) || mesesDespues < 1 || mesesDespues > 12) {
    throw new Error(`Desplazamiento de meses inválido: ${mesesDespues}.`);
  }
  const fecha = new Date(Date.UTC(anio, mes + (mesesDespues - 1), diaVencimiento));
  return siguienteDiaHabilCalendario(aIso(fecha));
}

/** Vencimiento relativo a una fecha de corte (hoy). */
export function estadoVencimiento(dueDate: string, hoy: string): Vencimiento {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error(`Fecha inválida: ${dueDate}.`);
  const vence = aFechaUtc(dueDate).getTime();
  const corte = aFechaUtc(hoy).getTime();
  const dias = Math.round((vence - corte) / 86_400_000);
  if (dias < 0) return 'vencida';
  if (dias === 0) return 'vence_hoy';
  if (dias <= 5) return 'proxima';
  return 'en_plazo';
}

export const ORDEN_ESTADO: Record<EstadoObligacion, number> = {
  pendiente: 0,
  calculada: 1,
  revisada: 2,
  presentada: 3,
  pagada: 4,
  no_aplica: 5,
};

/** Transiciones permitidas: sólo avanzar (o marcar no aplica / reabrir). Sin retrocesos. */
export function transicionPermitida(desde: EstadoObligacion, hacia: EstadoObligacion): boolean {
  if (desde === hacia) return false;
  if (hacia === 'no_aplica') return desde !== 'pagada';
  if (desde === 'no_aplica') return hacia === 'pendiente';
  const orden: EstadoObligacion[] = ['pendiente', 'calculada', 'revisada', 'presentada', 'pagada'];
  const i = orden.indexOf(desde);
  const j = orden.indexOf(hacia);
  return i >= 0 && j === i + 1;
}

export interface EvidenciaObligacion {
  acuseRef?: string | null;
  comprobanteRef?: string | null;
  noAplicaMotivo?: string | null;
}

/** Reglas de evidencia: presentar exige acuse; pagar exige comprobante; no aplicar exige motivo. */
export function validarEvidencia(
  estado: EstadoObligacion,
  evidencia: EvidenciaObligacion
): string[] {
  const errores: string[] = [];
  if (estado === 'presentada' && !String(evidencia.acuseRef ?? '').trim()) {
    errores.push('Para marcar «presentada» se requiere la referencia del acuse del SAT.');
  }
  if (estado === 'pagada' && !String(evidencia.comprobanteRef ?? '').trim()) {
    errores.push('Para marcar «pagada» se requiere la referencia del comprobante de pago.');
  }
  if (estado === 'no_aplica' && String(evidencia.noAplicaMotivo ?? '').trim().length < 5) {
    errores.push('Para marcar «no aplica» se requiere un motivo de al menos 5 caracteres.');
  }
  return errores;
}

/** Obligaciones que corresponden al período, con su fecha de vencimiento. */
export function construirObligacionesPeriodo(entrada: {
  anio: number;
  mes: number;
  regimen?: Regimen;
  definiciones?: ObligacionDef[];
  /** Agrega IMSS, INFONAVIT (bimestral) e ISN estatal. Por omisión, sólo SAT. */
  incluirNomina?: boolean;
  /** Estado del domicilio fiscal: ajusta el vencimiento del ISN (Guanajuato: día 22). */
  estado?: string | null;
}): Array<{ key: string; nombre: string; fundamento: string; dueDate: string }> {
  const base =
    entrada.definiciones ?? (entrada.regimen ? definicionesDelRegimen(entrada.regimen) : OBLIGACIONES_601);
  const definiciones = entrada.incluirNomina
    ? [...base, ...definicionesNominaDelPeriodo(entrada.mes, entrada.estado)]
    : base;
  return definiciones.map((d) => ({
    key: d.key,
    nombre: d.nombre,
    fundamento: d.fundamento,
    dueDate: fechaVencimiento(
      entrada.anio,
      entrada.mes,
      d.diaVencimiento,
      d.mesesDespues ?? 1
    ),
  }));
}

const CUMPLIDAS: EstadoObligacion[] = ['presentada', 'pagada', 'no_aplica'];

export interface ResumenObligaciones {
  total: number;
  cumplidas: number;
  pendientes: number;
  vencidas: number;
  porEstado: Record<EstadoObligacion, number>;
  avance: number;
  proximaFecha: string | null;
}

export function resumenObligaciones(rows: ObligacionRow[], hoy: string): ResumenObligaciones {
  const porEstado = Object.fromEntries(ESTADOS_OBLIGACION.map((e) => [e, 0])) as Record<
    EstadoObligacion,
    number
  >;
  let vencidas = 0;
  let pendientes = 0;
  const abiertas: ObligacionRow[] = [];
  for (const row of rows) {
    porEstado[row.status] = (porEstado[row.status] ?? 0) + 1;
    if (!CUMPLIDAS.includes(row.status)) {
      pendientes++;
      abiertas.push(row);
      if (estadoVencimiento(row.dueDate, hoy) === 'vencida') vencidas++;
    }
  }
  const cumplidas = rows.length - pendientes;
  const proximaFecha =
    abiertas.length === 0
      ? null
      : [...abiertas].sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0].dueDate;
  return {
    total: rows.length,
    cumplidas,
    pendientes,
    vencidas,
    porEstado,
    avance: rows.length === 0 ? 0 : Math.round((cumplidas / rows.length) * 100),
    proximaFecha,
  };
}

// ---------------------------------------------------------------------------
// Persistencia
// ---------------------------------------------------------------------------

type Supabase = ReturnType<typeof getSupabase>;

interface FilaObligacion {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  period_year: number;
  period_month: number;
  obligation_key: string;
  obligation_name: string;
  fundamento: string | null;
  due_date: string;
  status: string;
  calculated_amount: number | string | null;
  presented_amount: number | string | null;
  paid_amount: number | string | null;
  acuse_ref: string | null;
  comprobante_ref: string | null;
  no_aplica_motivo: string | null;
  presented_at: string | null;
  paid_at: string | null;
  calculation_hash: string | null;
  calculation_stale: boolean | null;
  calculated_at: string | null;
  calculation_inputs: unknown;
  updated_at: string;
}

const numero = (v: number | string | null): number | null =>
  v === null || v === undefined || v === '' ? null : Number(v);

function mapearFila(fila: FilaObligacion): ObligacionRow {
  return {
    id: String(fila.id),
    organizationId: String(fila.organization_id),
    legalEntityId: String(fila.legal_entity_id),
    periodYear: Number(fila.period_year),
    periodMonth: Number(fila.period_month),
    obligationKey: String(fila.obligation_key),
    obligationName: String(fila.obligation_name),
    fundamento: fila.fundamento,
    dueDate: String(fila.due_date).slice(0, 10),
    status: fila.status as EstadoObligacion,
    calculatedAmount: numero(fila.calculated_amount),
    presentedAmount: numero(fila.presented_amount),
    paidAmount: numero(fila.paid_amount),
    acuseRef: fila.acuse_ref,
    comprobanteRef: fila.comprobante_ref,
    noAplicaMotivo: fila.no_aplica_motivo,
    presentedAt: fila.presented_at ? String(fila.presented_at).slice(0, 10) : null,
    paidAt: fila.paid_at ? String(fila.paid_at).slice(0, 10) : null,
    calculationHash: fila.calculation_hash,
    calculationStale: Boolean(fila.calculation_stale),
    calculatedAt: fila.calculated_at ? String(fila.calculated_at) : null,
    calculationInputs:
      fila.calculation_inputs && typeof fila.calculation_inputs === 'object'
        ? (fila.calculation_inputs as Record<string, unknown>)
        : null,
    updatedAt: String(fila.updated_at),
  };
}

const COLUMNAS =
  'id, organization_id, legal_entity_id, period_year, period_month, obligation_key, obligation_name, fundamento, due_date, status, calculated_amount, presented_amount, paid_amount, acuse_ref, comprobante_ref, no_aplica_motivo, presented_at, paid_at, calculation_hash, calculation_stale, calculated_at, calculation_inputs, updated_at';

export async function listarObligaciones(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  mes: number;
}): Promise<ObligacionRow[]> {
  const sb: Supabase = getSupabase();
  const { data, error } = await sb
    .from('tax_obligations')
    .select(COLUMNAS)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('period_year', entrada.anio)
    .eq('period_month', entrada.mes)
    .order('due_date', { ascending: true });
  if (error) throw new Error(`No se pudieron cargar las obligaciones: ${error.message}`);
  return ((data ?? []) as FilaObligacion[]).map(mapearFila);
}

// ---------------------------------------------------------------------------
// Declaración anual
// ---------------------------------------------------------------------------

/**
 * La declaración anual es una obligación del **ejercicio**, no de un mes. Se guarda en el período
 * 12 del mismo ejercicio para reutilizar estado, expediente y evidencias sin columnas nuevas; su
 * vencimiento cae en el año siguiente (31 de marzo PM / 30 de abril PF).
 */
export const MES_CIERRE_EJERCICIO = 12;
export const CLAVE_DECLARACION_ANUAL = 'declaracion_anual';

/** Definición pura de la obligación anual del ejercicio. */
export function construirObligacionAnual(entrada: {
  anio: number;
  regimen?: Regimen;
}): { key: string; nombre: string; fundamento: string; dueDate: string } {
  return {
    key: CLAVE_DECLARACION_ANUAL,
    nombre: `Declaración anual del ejercicio ${entrada.anio}`,
    fundamento: 'LISR arts. 76 y 150',
    dueDate: fechaDeclaracionAnual({ anio: entrada.anio, regimen: entrada.regimen }),
  };
}

/** Declaración anual ya generada para el ejercicio, si existe. */
export async function listarObligacionAnual(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
}): Promise<ObligacionRow | null> {
  const sb: Supabase = getSupabase();
  const { data, error } = await sb
    .from('tax_obligations')
    .select(COLUMNAS)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('period_year', entrada.anio)
    .eq('period_month', MES_CIERRE_EJERCICIO)
    .eq('obligation_key', CLAVE_DECLARACION_ANUAL)
    .maybeSingle();
  if (error) throw new Error(`No se pudo cargar la declaración anual: ${error.message}`);
  return data ? mapearFila(data as FilaObligacion) : null;
}

/** Crea la declaración anual del ejercicio (idempotente). */
export async function generarObligacionAnual(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  regimen?: Regimen;
  creadoPor: string;
}): Promise<{ creada: boolean; row: ObligacionRow }> {
  const existente = await listarObligacionAnual(entrada);
  if (existente) return { creada: false, row: existente };
  const definicion = construirObligacionAnual({ anio: entrada.anio, regimen: entrada.regimen });
  const sb: Supabase = getSupabase();
  const { data, error } = await sb
    .from('tax_obligations')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      period_year: entrada.anio,
      period_month: MES_CIERRE_EJERCICIO,
      obligation_key: definicion.key,
      obligation_name: definicion.nombre,
      fundamento: definicion.fundamento,
      due_date: definicion.dueDate,
      status: 'pendiente',
      created_by: entrada.creadoPor,
    })
    .select(COLUMNAS)
    .single();
  if (error) {
    // Carrera entre dos generaciones concurrentes: el índice único decide y se devuelve la fila.
    if (/duplicate|unique|23505/i.test(error.message)) {
      const row = await listarObligacionAnual(entrada);
      if (row) return { creada: false, row };
    }
    throw new Error(`No se pudo crear la declaración anual: ${error.message}`);
  }
  return { creada: true, row: mapearFila(data as FilaObligacion) };
}

/** Meses del ejercicio contable que están cerrados (para la dependencia de la anual). */
export async function contarMesesCerradosDelEjercicio(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
}): Promise<number> {
  const sb: Supabase = getSupabase();
  const { data, error } = await sb
    .from('fiscal_periods')
    .select('month, status')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('fiscal_year', entrada.anio);
  if (error) throw new Error(`No se pudieron cargar los cierres del ejercicio: ${error.message}`);
  return (data ?? []).filter((p) => String(p.status) === 'closed').length;
}

/** Crea las obligaciones del período que aún no existan (idempotente). */
export async function generarObligacionesPeriodo(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  mes: number;
  creadoPor: string;
  regimen?: Regimen;
  definiciones?: ObligacionDef[];
  incluirNomina?: boolean;
  /** Estado del domicilio fiscal. Si falta, se lee de `client_profiles.state`. */
  estado?: string | null;
}): Promise<{ creadas: number; existentes: number }> {
  const sb: Supabase = getSupabase();
  let estado = entrada.estado;
  if (estado === undefined && entrada.incluirNomina) {
    const { data: perfil } = await sb
      .from('client_profiles')
      .select('state')
      .eq('organization_id', entrada.organizationId)
      .eq('legal_entity_id', entrada.legalEntityId)
      .maybeSingle();
    estado = perfil?.state ? String(perfil.state) : null;
  }
  const definiciones = construirObligacionesPeriodo({
    anio: entrada.anio,
    mes: entrada.mes,
    regimen: entrada.regimen,
    definiciones: entrada.definiciones,
    incluirNomina: entrada.incluirNomina,
    estado,
  });
  const existentes = await listarObligaciones(entrada);
  const yaEstan = new Set(existentes.map((o) => o.obligationKey));
  const nuevas = definiciones.filter((d) => !yaEstan.has(d.key));
  if (nuevas.length > 0) {
    const { error } = await sb.from('tax_obligations').insert(
      nuevas.map((d) => ({
        organization_id: entrada.organizationId,
        legal_entity_id: entrada.legalEntityId,
        period_year: entrada.anio,
        period_month: entrada.mes,
        obligation_key: d.key,
        obligation_name: d.nombre,
        fundamento: d.fundamento,
        due_date: d.dueDate,
        status: 'pendiente',
        created_by: entrada.creadoPor,
      }))
    );
    if (error) throw new Error(`No se pudieron crear las obligaciones: ${error.message}`);
  }
  return { creadas: nuevas.length, existentes: existentes.length };
}

export interface CambioObligacion {
  id: string;
  organizationId: string;
  estado: EstadoObligacion;
  calculatedAmount?: number | null;
  presentedAmount?: number | null;
  paidAmount?: number | null;
  acuseRef?: string | null;
  comprobanteRef?: string | null;
  noAplicaMotivo?: string | null;
}

/**
 * Cambia el estado de una obligación validando transición y evidencia.
 * Devuelve la fila actualizada. Lanza si la transición no es válida o falta evidencia.
 */
export async function cambiarEstadoObligacion(cambio: CambioObligacion): Promise<ObligacionRow> {
  const sb: Supabase = getSupabase();
  const { data: actual, error: errLectura } = await sb
    .from('tax_obligations')
    .select(COLUMNAS)
    .eq('id', cambio.id)
    .eq('organization_id', cambio.organizationId)
    .maybeSingle();
  if (errLectura) throw new Error(`No se pudo leer la obligación: ${errLectura.message}`);
  if (!actual) throw new Error('La obligación no existe o no pertenece a la empresa activa.');
  const fila = mapearFila(actual as FilaObligacion);
  if (!transicionPermitida(fila.status, cambio.estado)) {
    throw new Error(
      `Transición no permitida: ${ETIQUETAS_ESTADO[fila.status]} → ${ETIQUETAS_ESTADO[cambio.estado]}.`
    );
  }
  const errores = validarEvidencia(cambio.estado, {
    acuseRef: cambio.acuseRef,
    comprobanteRef: cambio.comprobanteRef,
    noAplicaMotivo: cambio.noAplicaMotivo,
  });
  if (errores.length > 0) throw new Error(errores.join(' '));

  const ahora = new Date().toISOString();
  const patch: Record<string, unknown> = {
    status: cambio.estado,
    updated_at: ahora,
  };
  if (cambio.calculatedAmount !== undefined) patch.calculated_amount = cambio.calculatedAmount;
  if (cambio.presentedAmount !== undefined) patch.presented_amount = cambio.presentedAmount;
  if (cambio.paidAmount !== undefined) patch.paid_amount = cambio.paidAmount;
  if (cambio.acuseRef !== undefined) patch.acuse_ref = cambio.acuseRef;
  if (cambio.comprobanteRef !== undefined) patch.comprobante_ref = cambio.comprobanteRef;
  if (cambio.noAplicaMotivo !== undefined) patch.no_aplica_motivo = cambio.noAplicaMotivo;
  if (cambio.estado === 'presentada') {
    patch.presented_at = ahora;
    if (!patch.presented_amount && fila.presentedAmount === null && cambio.presentedAmount == null) {
      patch.presented_amount = cambio.calculatedAmount ?? fila.calculatedAmount ?? null;
    }
  }
  if (cambio.estado === 'pagada') {
    patch.paid_at = ahora;
    if (patch.paid_amount === undefined) {
      patch.paid_amount = cambio.presentedAmount ?? fila.presentedAmount ?? fila.calculatedAmount ?? null;
    }
  }
  if (cambio.estado === 'pendiente') {
    patch.presented_at = null;
    patch.paid_at = null;
    // Reabrir es un cambio de supuesto: el motivo de «no aplica» ya no describe la obligación.
    patch.no_aplica_motivo = null;
  }

  const { data, error } = await sb
    .from('tax_obligations')
    .update(patch)
    .eq('id', cambio.id)
    .eq('organization_id', cambio.organizationId)
    .select(COLUMNAS)
    .single();
  if (error) throw new Error(`No se pudo actualizar la obligación: ${error.message}`);
  return mapearFila(data as FilaObligacion);
}

export const dineroObligacion = (n: number | null): string =>
  n === null
    ? '—'
    : new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n);
