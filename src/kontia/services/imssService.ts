// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — IMSS: orquestación con Supabase
 * ---------------------------------------------------------------------------
 * Rastreo y cálculo de cuotas IMSS/INFONAVIT. NO timbra CFDI (ADR-001) y NO
 * presenta nada al IMSS ni al INFONAVIT: los importes se calculan aquí y se
 * pagan/cargan manualmente en IDSE/SUA/SIPARE.
 *
 * Flujo por cálculo: borrador → aprobado → (propuesta contable en borrador,
 * aprobada por humano con approve_accounting_proposal) → contabilizado
 * (el trigger imss_proposal_posted marca el cálculo al postearse la póliza).
 * La aprobación del cálculo vincula la obligación `imss` / `infonavit` del
 * período en `tax_obligations` (estado 'calculada', con su vencimiento día 17).
 *
 * Decisiones de diseño (ver docs/IMSS.md):
 *  · El SBC se calcula en el servicio y se GUARDA en el trabajador para
 *    auditarlo; el cálculo mensual/bimestral usa el SBC guardado.
 *  · ZLFN: v1 usa siempre el SM general; el SM de zona fronteriza está en
 *    parámetros pero la zona por trabajador aún no se modela.
 *  · Bimestre: la UMA aplicable es la del primer mes del bimestre (enero del
 *    bimestre 1 de 2026 usa UMA 2025); SUA puede repartir por mes, validar.
 *  · Propuesta mensual: Debe gasto IMSS / Haber pasivo IMSS por el TOTAL
 *    (patrón + obrero). Propuesta bimestral: RCV (retiro + CEAV) en las
 *    cuentas IMSS y aportación + amortización + seguro de daños en las
 *    cuentas INFONAVIT (obligatorias en bimestral).
 *  · Amortización guardada SIN seguro de daños; el seguro va en su columna y
 *    se suma en los totales (así no se duplica).
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  calcularBimestral,
  calcularCuotasMensuales,
  calcularSBC,
  diasCotizadosEnPeriodo,
  factorIntegracion,
  limitesDelBimestre,
  limitesDelMes,
  redondear2,
  tasaCEAV,
  type CreditoInfonavitCalculo,
  type ModalidadCreditoInfonavit,
} from '@/kontia/services/imssCalculo';
import { agruparFilasPorNss, parsearEmisionTexto, type MapeoColumnas } from '@/kontia/services/imssEmisionParser';
import { obtenerParametros, umaParaPeriodo, type ParametrosIMSS } from '@/kontia/services/imssParametros';
import { fechaVencimiento } from '@/kontia/services/obligacionesService';

export type TipoCalculoImss = 'mensual' | 'bimestral';
export type EstadoCalculoImss = 'borrador' | 'aprobado' | 'contabilizado';

export interface TrabajadorImss {
  id: string;
  organizationId: string;
  legalEntityId: string;
  employeeId: string | null;
  nss: string;
  curp: string | null;
  rfc: string | null;
  nombre: string;
  salarioDiario: number;
  fechaIngreso: string;
  fechaBaja: string | null;
  diasVacaciones: number;
  promedioVariablesDiario: number;
  factorIntegracion: number;
  sbc: number;
  sbcTopeAplicado: boolean;
  activo: boolean;
}

export interface RegistroPatronal {
  id: string;
  organizationId: string;
  legalEntityId: string;
  claseRiesgo: 'I' | 'II' | 'III' | 'IV' | 'V';
  primaRt: number;
  factorPrima: number;
  acreditacionStps: boolean;
  fechaVigenciaDesde: string | null;
  fechaVigenciaHasta: string | null;
}

export interface CreditoInfonavit {
  id: string;
  organizationId: string;
  legalEntityId: string;
  trabajadorId: string;
  modalidad: ModalidadCreditoInfonavit;
  valor: number;
  seguroDanos: number;
  fechaInicio: string;
  activo: boolean;
  avisoRef: string | null;
}

export interface CalculoMensual {
  id: string;
  organizationId: string;
  legalEntityId: string;
  periodo: string;
  diasMes: number;
  status: EstadoCalculoImss;
  cuotaFija: number;
  excedentePat: number;
  excedenteObr: number;
  prestDineroPat: number;
  prestDineroObr: number;
  gastosMedPat: number;
  gastosMedObr: number;
  rtPat: number;
  ivPat: number;
  ivObr: number;
  guarderiasPat: number;
  totalPatron: number;
  totalObrero: number;
  total: number;
  obligationId: string | null;
  proposalId: string | null;
  journalEntryId: string | null;
  createdAt: string;
  approvedAt: string | null;
}

export interface DetalleMensual {
  trabajadorId: string;
  nss: string;
  sbc: number;
  diasCotizados: number;
  cuotaFija: number;
  excedentePat: number;
  excedenteObr: number;
  prestDineroPat: number;
  prestDineroObr: number;
  gastosMedPat: number;
  gastosMedObr: number;
  rtPat: number;
  ivPat: number;
  ivObr: number;
  guarderiasPat: number;
  totalPatron: number;
  totalObrero: number;
}

export interface CalculoBimestral {
  id: string;
  organizationId: string;
  legalEntityId: string;
  bimestre: number;
  anio: number;
  status: EstadoCalculoImss;
  retiroPat: number;
  ceavPat: number;
  ceavObr: number;
  aportacionInfonavit: number;
  amortizaciones: number;
  seguroDanos: number;
  totalPatron: number;
  totalObrero: number;
  total: number;
  obligationId: string | null;
  obligationIdImss: string | null;
  obligationIdInfonavit: string | null;
  proposalId: string | null;
  journalEntryId: string | null;
  createdAt: string;
  approvedAt: string | null;
}

export interface DetalleBimestral {
  trabajadorId: string;
  nss: string;
  sbc: number;
  diasCotizados: number;
  retiroPat: number;
  ceavPat: number;
  ceavObr: number;
  aportacionInfonavit: number;
  amortizacion: number;
  seguroDanos: number;
  totalPatron: number;
  totalObrero: number;
}

export interface CuentaImss {
  id: string;
  code: string;
  name: string;
  type: string;
}

export interface EmisionImss {
  id: string;
  organizationId: string;
  legalEntityId: string;
  tipo: 'EMA' | 'EBA';
  periodo: string;
  bimestre: number | null;
  archivoNombre: string;
  archivoHash: string;
  mapeoColumnas: Record<string, number | string>;
  estado: 'importada' | 'conciliada';
  createdAt: string;
}

export interface DiferenciaConfronta {
  id: string;
  emisionId: string;
  calculoTipo: TipoCalculoImss;
  calculoId: string;
  nss: string;
  concepto: string;
  montoCalculado: number;
  montoEmision: number;
  diferencia: number;
  estado: 'coincide' | 'diferencia';
}

export interface ConciliacionPagoImss {
  id: string;
  calculoTipo: TipoCalculoImss;
  calculoId: string;
  bankTransactionId: string;
  status: 'reconciled' | 'reversed';
  reconciledAt: string;
  reversedAt: string | null;
  note: string | null;
}

export interface MovimientoCandidato {
  id: string;
  transactionDate: string;
  description: string;
  amount: number;
  transactionType: string;
  status: string;
}

const mapearTrabajador = (r: Record<string, unknown>): TrabajadorImss => ({
  id: String(r.id),
  organizationId: String(r.organization_id),
  legalEntityId: String(r.legal_entity_id),
  employeeId: r.employee_id ? String(r.employee_id) : null,
  nss: String(r.nss),
  curp: r.curp ? String(r.curp) : null,
  rfc: r.rfc ? String(r.rfc) : null,
  nombre: String(r.nombre),
  salarioDiario: Number(r.salario_diario),
  fechaIngreso: String(r.fecha_ingreso).slice(0, 10),
  fechaBaja: r.fecha_baja ? String(r.fecha_baja).slice(0, 10) : null,
  diasVacaciones: Number(r.dias_vacaciones),
  promedioVariablesDiario: Number(r.promedio_variables_diario),
  factorIntegracion: Number(r.factor_integracion),
  sbc: Number(r.sbc),
  sbcTopeAplicado: Boolean(r.sbc_tope_aplicado),
  activo: Boolean(r.activo),
});

const mapearRegistro = (r: Record<string, unknown>): RegistroPatronal => ({
  id: String(r.id),
  organizationId: String(r.organization_id),
  legalEntityId: String(r.legal_entity_id),
  claseRiesgo: String(r.clase_riesgo) as RegistroPatronal['claseRiesgo'],
  primaRt: Number(r.prima_rt),
  factorPrima: Number(r.factor_prima),
  acreditacionStps: Boolean(r.acreditacion_stps),
  fechaVigenciaDesde: r.fecha_vigencia_desde ? String(r.fecha_vigencia_desde).slice(0, 10) : null,
  fechaVigenciaHasta: r.fecha_vigencia_hasta ? String(r.fecha_vigencia_hasta).slice(0, 10) : null,
});

const mapearCredito = (r: Record<string, unknown>): CreditoInfonavit => ({
  id: String(r.id),
  organizationId: String(r.organization_id),
  legalEntityId: String(r.legal_entity_id),
  trabajadorId: String(r.trabajador_id),
  modalidad: String(r.modalidad) as ModalidadCreditoInfonavit,
  valor: Number(r.valor),
  seguroDanos: Number(r.seguro_danos),
  fechaInicio: String(r.fecha_inicio).slice(0, 10),
  activo: Boolean(r.activo),
  avisoRef: r.aviso_ref ? String(r.aviso_ref) : null,
});

/** SHA-256 hex de un texto (Web Crypto; el hash identifica el archivo importado). */
export async function sha256Hex(texto: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Este navegador no expone Web Crypto para el hash SHA-256 del archivo.');
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function usuarioActualId(): Promise<string> {
  const { data, error } = await getSupabase().auth.getUser();
  if (error || !data.user) throw new Error('No hay sesión activa para registrar el cálculo.');
  return data.user.id;
}

/** SBC con los parámetros del año de la fecha dada (enero usa UMA del año anterior). */
async function calcularSbcConParametros(
  salarioDiario: number,
  diasVacaciones: number,
  promedioVariables: number,
  fecha: string,
): Promise<{ factor: number; sbc: number; topeAplicado: boolean; parametros: ParametrosIMSS }> {
  const anio = Number(fecha.slice(0, 4));
  const parametros = await obtenerParametros(anio);
  const uma = umaParaPeriodo(parametros, fecha);
  const factor = factorIntegracion(diasVacaciones);
  const { sbc, topeAplicado } = calcularSBC(salarioDiario, factor, promedioVariables, uma, parametros.smGeneral);
  return { factor, sbc, topeAplicado, parametros };
}

// ---------------------------------------------------------------------------
/** SBC vigente para el período: no reutiliza el SBC congelado del alta. */
function sbcVigenteParaPeriodo(
  trabajador: TrabajadorImss,
  uma: number,
  smGeneral: number,
): { factor: number; sbc: number; topeAplicado: boolean } {
  const factor = factorIntegracion(trabajador.diasVacaciones);
  const calculo = calcularSBC(trabajador.salarioDiario, factor, trabajador.promedioVariablesDiario, uma, smGeneral);
  return { factor, ...calculo };
}

// Trabajadores
// ---------------------------------------------------------------------------
export async function listarTrabajadores(
  organizationId: string,
  legalEntityId: string,
): Promise<TrabajadorImss[]> {
  const { data, error } = await getSupabase()
    .from('imss_trabajadores')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('nombre');
  if (error) throw new Error('Listando trabajadores IMSS: ' + error.message);
  return (data ?? []).map((r) => mapearTrabajador(r as Record<string, unknown>));
}

export async function crearTrabajador(entrada: {
  organizationId: string;
  legalEntityId: string;
  employeeId?: string | null;
  nss: string;
  curp?: string | null;
  rfc?: string | null;
  nombre: string;
  salarioDiario: number;
  fechaIngreso: string;
  fechaBaja?: string | null;
  diasVacaciones: number;
  promedioVariablesDiario?: number;
}): Promise<TrabajadorImss> {
  const nss = entrada.nss.replace(/\D/g, '');
  if (nss.length !== 11) throw new Error('El NSS debe tener 11 dígitos.');
  if (!entrada.nombre.trim()) throw new Error('El nombre del trabajador es obligatorio.');
  const { factor, sbc, topeAplicado } = await calcularSbcConParametros(
    entrada.salarioDiario,
    entrada.diasVacaciones,
    entrada.promedioVariablesDiario ?? 0,
    entrada.fechaIngreso,
  );
  const { data, error } = await getSupabase()
    .from('imss_trabajadores')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      employee_id: entrada.employeeId ?? null,
      nss,
      curp: entrada.curp?.trim() ? entrada.curp.trim().toUpperCase() : null,
      rfc: entrada.rfc?.trim() ? entrada.rfc.trim().toUpperCase() : null,
      nombre: entrada.nombre.trim(),
      salario_diario: entrada.salarioDiario,
      fecha_ingreso: entrada.fechaIngreso,
      fecha_baja: entrada.fechaBaja ?? null,
      dias_vacaciones: entrada.diasVacaciones,
      promedio_variables_diario: entrada.promedioVariablesDiario ?? 0,
      factor_integracion: factor,
      sbc,
      sbc_tope_aplicado: topeAplicado,
      activo: true,
      created_by: await usuarioActualId(),
    })
    .select('*')
    .single();
  if (error) throw new Error('Creando trabajador IMSS: ' + error.message);
  return mapearTrabajador(data as Record<string, unknown>);
}

export async function actualizarTrabajador(entrada: {
  organizationId: string;
  id: string;
  salarioDiario: number;
  fechaBaja?: string | null;
  diasVacaciones: number;
  promedioVariablesDiario?: number;
  activo: boolean;
}): Promise<TrabajadorImss> {
  const sb = getSupabase();
  const { data: actual, error: errActual } = await sb
    .from('imss_trabajadores')
    .select('fecha_ingreso')
    .eq('organization_id', entrada.organizationId)
    .eq('id', entrada.id)
    .single();
  if (errActual || !actual) throw new Error('Trabajador IMSS no encontrado.');
  const { factor, sbc, topeAplicado } = await calcularSbcConParametros(
    entrada.salarioDiario,
    entrada.diasVacaciones,
    entrada.promedioVariablesDiario ?? 0,
    String(actual.fecha_ingreso).slice(0, 10),
  );
  const { data, error } = await sb
    .from('imss_trabajadores')
    .update({
      salario_diario: entrada.salarioDiario,
      fecha_baja: entrada.fechaBaja ?? null,
      dias_vacaciones: entrada.diasVacaciones,
      promedio_variables_diario: entrada.promedioVariablesDiario ?? 0,
      factor_integracion: factor,
      sbc,
      sbc_tope_aplicado: topeAplicado,
      activo: entrada.activo,
    })
    .eq('organization_id', entrada.organizationId)
    .eq('id', entrada.id)
    .select('*')
    .single();
  if (error) throw new Error('Actualizando trabajador IMSS: ' + error.message);
  return mapearTrabajador(data as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Registro patronal y créditos INFONAVIT
// ---------------------------------------------------------------------------
export async function listarRegistrosPatronales(
  organizationId: string,
  legalEntityId: string,
): Promise<RegistroPatronal[]> {
  const { data, error } = await getSupabase()
    .from('imss_registros_patronales')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId);
  if (error) throw new Error('Listando registros patronales: ' + error.message);
  return (data ?? []).map((r) => mapearRegistro(r as Record<string, unknown>));
}

export async function guardarRegistroPatronal(entrada: {
  organizationId: string;
  legalEntityId: string;
  claseRiesgo: RegistroPatronal['claseRiesgo'];
  primaRt: number;
  factorPrima?: number;
  acreditacionStps?: boolean;
  fechaVigenciaDesde?: string | null;
  fechaVigenciaHasta?: string | null;
}): Promise<RegistroPatronal> {
  if (!(entrada.primaRt >= 0.5 && entrada.primaRt <= 15)) {
    throw new Error('La prima de riesgo debe estar entre 0.50 % y 15.00 %. Captura el porcentaje, no el tanto por uno.');
  }
  const factorPrima = entrada.factorPrima ?? (entrada.acreditacionStps ? 2.2 : 2.3);
  const { data, error } = await getSupabase()
    .from('imss_registros_patronales')
    .upsert(
      {
        organization_id: entrada.organizationId,
        legal_entity_id: entrada.legalEntityId,
        clase_riesgo: entrada.claseRiesgo,
        prima_rt: entrada.primaRt,
        factor_prima: factorPrima,
        acreditacion_stps: entrada.acreditacionStps ?? false,
        fecha_vigencia_desde: entrada.fechaVigenciaDesde ?? null,
        fecha_vigencia_hasta: entrada.fechaVigenciaHasta ?? null,
      },
      { onConflict: 'legal_entity_id' },
    )
    .select('*')
    .single();
  if (error) throw new Error('Guardando registro patronal: ' + error.message);
  return mapearRegistro(data as Record<string, unknown>);
}

export async function listarCreditos(
  organizationId: string,
  legalEntityId: string,
): Promise<CreditoInfonavit[]> {
  const { data, error } = await getSupabase()
    .from('imss_creditos_infonavit')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('fecha_inicio', { ascending: false });
  if (error) throw new Error('Listando créditos INFONAVIT: ' + error.message);
  return (data ?? []).map((r) => mapearCredito(r as Record<string, unknown>));
}

export async function guardarCredito(entrada: {
  organizationId: string;
  legalEntityId: string;
  trabajadorId: string;
  modalidad: ModalidadCreditoInfonavit;
  valor: number;
  seguroDanos?: number;
  fechaInicio: string;
  avisoRef?: string | null;
}): Promise<CreditoInfonavit> {
  if (!(entrada.valor >= 0)) throw new Error('El valor del crédito no puede ser negativo.');
  if (entrada.modalidad === 'porcentaje' && entrada.valor > 1) {
    throw new Error('En modalidad porcentaje el valor va en tanto por uno (0.25 = 25 %).');
  }
  const sb = getSupabase();
  // Un solo crédito activo por trabajador: se desactiva el anterior.
  const { error: errDesactivar } = await sb
    .from('imss_creditos_infonavit')
    .update({ activo: false })
    .eq('organization_id', entrada.organizationId)
    .eq('trabajador_id', entrada.trabajadorId)
    .eq('activo', true);
  if (errDesactivar) throw new Error('Desactivando crédito anterior: ' + errDesactivar.message);
  const { data, error } = await sb
    .from('imss_creditos_infonavit')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      trabajador_id: entrada.trabajadorId,
      modalidad: entrada.modalidad,
      valor: entrada.valor,
      seguro_danos: entrada.seguroDanos ?? 0,
      fecha_inicio: entrada.fechaInicio,
      activo: true,
      aviso_ref: entrada.avisoRef ?? null,
    })
    .select('*')
    .single();
  if (error) throw new Error('Guardando crédito INFONAVIT: ' + error.message);
  return mapearCredito(data as Record<string, unknown>);
}

async function creditoActivoDe(
  organizationId: string,
  trabajadorId: string,
): Promise<CreditoInfonavitCalculo | null> {
  const { data, error } = await getSupabase()
    .from('imss_creditos_infonavit')
    .select('modalidad, valor, seguro_danos')
    .eq('organization_id', organizationId)
    .eq('trabajador_id', trabajadorId)
    .eq('activo', true)
    .maybeSingle();
  if (error) throw new Error('Leyendo crédito INFONAVIT: ' + error.message);
  if (!data) return null;
  return {
    modalidad: String(data.modalidad) as ModalidadCreditoInfonavit,
    valor: Number(data.valor),
    seguroDanos: Number(data.seguro_danos),
  };
}

// ---------------------------------------------------------------------------
// Cálculo mensual
// ---------------------------------------------------------------------------
const mapearCalculoMensual = (r: Record<string, unknown>): CalculoMensual => ({
  id: String(r.id),
  organizationId: String(r.organization_id),
  legalEntityId: String(r.legal_entity_id),
  periodo: String(r.periodo).slice(0, 10),
  diasMes: Number(r.dias_mes),
  status: String(r.status) as EstadoCalculoImss,
  cuotaFija: Number(r.cuota_fija),
  excedentePat: Number(r.excedente_pat),
  excedenteObr: Number(r.excedente_obr),
  prestDineroPat: Number(r.prest_dinero_pat),
  prestDineroObr: Number(r.prest_dinero_obr),
  gastosMedPat: Number(r.gastos_med_pat),
  gastosMedObr: Number(r.gastos_med_obr),
  rtPat: Number(r.rt_pat),
  ivPat: Number(r.iv_pat),
  ivObr: Number(r.iv_obr),
  guarderiasPat: Number(r.guarderias_pat),
  totalPatron: Number(r.total_patron),
  totalObrero: Number(r.total_obrero),
  total: Number(r.total),
  obligationId: r.obligation_id ? String(r.obligation_id) : null,
  proposalId: r.proposal_id ? String(r.proposal_id) : null,
  journalEntryId: r.journal_entry_id ? String(r.journal_entry_id) : null,
  createdAt: String(r.created_at),
  approvedAt: r.approved_at ? String(r.approved_at) : null,
});

export async function listarCalculosMensuales(
  organizationId: string,
  legalEntityId: string,
): Promise<CalculoMensual[]> {
  const { data, error } = await getSupabase()
    .from('imss_calculo_mensual')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('periodo', { ascending: false });
  if (error) throw new Error('Listando cálculos mensuales IMSS: ' + error.message);
  return (data ?? []).map((r) => mapearCalculoMensual(r as Record<string, unknown>));
}

export async function listarDetalleMensual(calculoId: string): Promise<DetalleMensual[]> {
  const { data, error } = await getSupabase()
    .from('imss_calculo_mensual_detalle')
    .select('*')
    .eq('calculo_id', calculoId)
    .order('nss');
  if (error) throw new Error('Listando detalle mensual IMSS: ' + error.message);
  return (data ?? []).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      trabajadorId: String(row.trabajador_id),
      nss: String(row.nss),
      sbc: Number(row.sbc),
      diasCotizados: Number(row.dias_cotizados),
      cuotaFija: Number(row.cuota_fija),
      excedentePat: Number(row.excedente_pat),
      excedenteObr: Number(row.excedente_obr),
      prestDineroPat: Number(row.prest_dinero_pat),
      prestDineroObr: Number(row.prest_dinero_obr),
      gastosMedPat: Number(row.gastos_med_pat),
      gastosMedObr: Number(row.gastos_med_obr),
      rtPat: Number(row.rt_pat),
      ivPat: Number(row.iv_pat),
      ivObr: Number(row.iv_obr),
      guarderiasPat: Number(row.guarderias_pat),
      totalPatron: Number(row.total_patron),
      totalObrero: Number(row.total_obrero),
    };
  });
}

export async function crearCalculoMensual(entrada: {
  organizationId: string;
  legalEntityId: string;
  /** Período ISO YYYY-MM-01. */
  periodo: string;
}): Promise<CalculoMensual> {
  const sb = getSupabase();
  const { inicio, fin, diasMes } = limitesDelMes(entrada.periodo);
  const existente = await sb
    .from('imss_calculo_mensual')
    .select('id, status')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('periodo', entrada.periodo)
    .maybeSingle();
  if (existente.error) throw new Error('Buscando cálculo mensual: ' + existente.error.message);
  if (existente.data) {
    throw new Error(`Ya existe un cálculo mensual IMSS para ${entrada.periodo.slice(0, 7)} (estado: ${String(existente.data.status)}).`);
  }
  const registros = await listarRegistrosPatronales(entrada.organizationId, entrada.legalEntityId);
  if (!registros.length) {
    throw new Error('Registra primero el registro patronal (clase de riesgo y prima) de la entidad.');
  }
  const registro = registros[0];
  const anio = Number(entrada.periodo.slice(0, 4));
  const parametros = await obtenerParametros(anio);
  const uma = umaParaPeriodo(parametros, entrada.periodo);
  const trabajadores = await listarTrabajadores(entrada.organizationId, entrada.legalEntityId);
  if (!trabajadores.length) throw new Error('No hay trabajadores registrados para calcular.');

  const detalle: Array<Record<string, unknown>> = [];
  const totales = {
    cuotaFija: 0, excedentePat: 0, excedenteObr: 0, prestDineroPat: 0, prestDineroObr: 0,
    gastosMedPat: 0, gastosMedObr: 0, rtPat: 0, ivPat: 0, ivObr: 0, guarderiasPat: 0,
    totalPatron: 0, totalObrero: 0,
  };
  for (const t of trabajadores) {
    const dias = diasCotizadosEnPeriodo(t.fechaIngreso, t.fechaBaja, inicio, fin);
    if (dias === 0) continue;
    const { sbc } = sbcVigenteParaPeriodo(t, uma, parametros.smGeneral);
    const cuotas = calcularCuotasMensuales({
      sbc,
      diasCotizados: dias,
      uma,
      sm: parametros.smGeneral,
      primaRT: registro.primaRt,
      cuotaDiariaEsSM: redondear2(t.salarioDiario) === redondear2(parametros.smGeneral),
    });
    detalle.push({
      trabajador_id: t.id,
      nss: t.nss,
      sbc,
      dias_cotizados: dias,
      cuota_fija: cuotas.cuotaFija,
      excedente_pat: cuotas.excedentePat,
      excedente_obr: cuotas.excedenteObr,
      prest_dinero_pat: cuotas.prestDineroPat,
      prest_dinero_obr: cuotas.prestDineroObr,
      gastos_med_pat: cuotas.gastosMedPat,
      gastos_med_obr: cuotas.gastosMedObr,
      rt_pat: cuotas.rtPat,
      iv_pat: cuotas.ivPat,
      iv_obr: cuotas.ivObr,
      guarderias_pat: cuotas.guarderiasPat,
      total_patron: cuotas.totalPatron,
      total_obrero: cuotas.totalObrero,
    });
    totales.cuotaFija = redondear2(totales.cuotaFija + cuotas.cuotaFija);
    totales.excedentePat = redondear2(totales.excedentePat + cuotas.excedentePat);
    totales.excedenteObr = redondear2(totales.excedenteObr + cuotas.excedenteObr);
    totales.prestDineroPat = redondear2(totales.prestDineroPat + cuotas.prestDineroPat);
    totales.prestDineroObr = redondear2(totales.prestDineroObr + cuotas.prestDineroObr);
    totales.gastosMedPat = redondear2(totales.gastosMedPat + cuotas.gastosMedPat);
    totales.gastosMedObr = redondear2(totales.gastosMedObr + cuotas.gastosMedObr);
    totales.rtPat = redondear2(totales.rtPat + cuotas.rtPat);
    totales.ivPat = redondear2(totales.ivPat + cuotas.ivPat);
    totales.ivObr = redondear2(totales.ivObr + cuotas.ivObr);
    totales.guarderiasPat = redondear2(totales.guarderiasPat + cuotas.guarderiasPat);
    totales.totalPatron = redondear2(totales.totalPatron + cuotas.totalPatron);
    totales.totalObrero = redondear2(totales.totalObrero + cuotas.totalObrero);
  }
  if (!detalle.length) throw new Error('Ningún trabajador cotizó días en este período.');

  const { data: calculo, error } = await sb
    .from('imss_calculo_mensual')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      periodo: entrada.periodo,
      dias_mes: diasMes,
      status: 'borrador',
      cuota_fija: totales.cuotaFija,
      excedente_pat: totales.excedentePat,
      excedente_obr: totales.excedenteObr,
      prest_dinero_pat: totales.prestDineroPat,
      prest_dinero_obr: totales.prestDineroObr,
      gastos_med_pat: totales.gastosMedPat,
      gastos_med_obr: totales.gastosMedObr,
      rt_pat: totales.rtPat,
      iv_pat: totales.ivPat,
      iv_obr: totales.ivObr,
      guarderias_pat: totales.guarderiasPat,
      total_patron: totales.totalPatron,
      total_obrero: totales.totalObrero,
      total: redondear2(totales.totalPatron + totales.totalObrero),
      created_by: await usuarioActualId(),
    })
    .select('*')
    .single();
  if (error || !calculo) throw new Error('Creando cálculo mensual IMSS: ' + error?.message);
  const calculoId = String((calculo as Record<string, unknown>).id);
  const { error: errDetalle } = await sb
    .from('imss_calculo_mensual_detalle')
    .insert(detalle.map((d) => ({ ...d, calculo_id: calculoId })));
  if (errDetalle) throw new Error('Guardando detalle mensual IMSS: ' + errDetalle.message);
  return mapearCalculoMensual(calculo as Record<string, unknown>);
}

/** Vincula (o crea) la fila de `tax_obligations` del período con el importe calculado. */
async function vincularObligacion(entrada: {
  organizationId: string;
  legalEntityId: string;
  periodYear: number;
  periodMonth: number;
  obligationKey: 'imss' | 'infonavit';
  obligationName: string;
  fundamento: string;
  dueDate: string;
  calculatedAmount: number;
}): Promise<string> {
  const sb = getSupabase();
  const { data: existente, error } = await sb
    .from('tax_obligations')
    .select('id, status')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('period_year', entrada.periodYear)
    .eq('period_month', entrada.periodMonth)
    .eq('obligation_key', entrada.obligationKey)
    .maybeSingle();
  if (error) throw new Error('Buscando obligación del período: ' + error.message);
  if (existente) {
    const { error: errUpdate } = await sb
      .from('tax_obligations')
      .update({
        calculated_amount: entrada.calculatedAmount,
        ...(String(existente.status) === 'pendiente' ? { status: 'calculada' } : {}),
      })
      .eq('id', String(existente.id));
    if (errUpdate) throw new Error('Actualizando obligación del período: ' + errUpdate.message);
    return String(existente.id);
  }
  const { data: creada, error: errInsert } = await sb
    .from('tax_obligations')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      period_year: entrada.periodYear,
      period_month: entrada.periodMonth,
      obligation_key: entrada.obligationKey,
      obligation_name: entrada.obligationName,
      fundamento: entrada.fundamento,
      due_date: entrada.dueDate,
      status: 'calculada',
      calculated_amount: entrada.calculatedAmount,
      created_by: await usuarioActualId(),
    })
    .select('id')
    .single();
  if (errInsert || !creada) throw new Error('Creando obligación del período: ' + errInsert?.message);
  return String((creada as Record<string, unknown>).id);
}

export async function aprobarCalculoMensual(id: string): Promise<CalculoMensual> {
  const sb = getSupabase();
  const { data: calculo, error } = await sb
    .from('imss_calculo_mensual')
    .select('*')
    .eq('id', id)
    .single();
  if (error || !calculo) throw new Error('Cálculo mensual IMSS no encontrado.');
  const row = calculo as Record<string, unknown>;
  if (String(row.status) !== 'borrador') throw new Error('Sólo se puede aprobar un cálculo en borrador.');
  const anio = Number(String(row.periodo).slice(0, 4));
  const mes = Number(String(row.periodo).slice(5, 7));
  const obligationId = await vincularObligacion({
    organizationId: String(row.organization_id),
    legalEntityId: String(row.legal_entity_id),
    periodYear: anio,
    periodMonth: mes,
    obligationKey: 'imss',
    obligationName: 'IMSS — cuotas obrero-patronales',
    fundamento: 'LSS art. 287',
    dueDate: fechaVencimiento(anio, mes, 17, 1),
    calculatedAmount: Number(row.total),
  });
  const { data: actualizado, error: errUpdate } = await sb
    .from('imss_calculo_mensual')
    .update({ status: 'aprobado', approved_by: await usuarioActualId(), approved_at: new Date().toISOString(), obligation_id: obligationId })
    .eq('id', id)
    .select('*')
    .single();
  if (errUpdate || !actualizado) throw new Error('Aprobando cálculo mensual IMSS: ' + errUpdate?.message);
  return mapearCalculoMensual(actualizado as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Cálculo bimestral
// ---------------------------------------------------------------------------
const mapearCalculoBimestral = (r: Record<string, unknown>): CalculoBimestral => ({
  id: String(r.id),
  organizationId: String(r.organization_id),
  legalEntityId: String(r.legal_entity_id),
  bimestre: Number(r.bimestre),
  anio: Number(r.anio),
  status: String(r.status) as EstadoCalculoImss,
  retiroPat: Number(r.retiro_pat),
  ceavPat: Number(r.ceav_pat),
  ceavObr: Number(r.ceav_obr),
  aportacionInfonavit: Number(r.aportacion_infonavit),
  amortizaciones: Number(r.amortizaciones),
  seguroDanos: Number(r.seguro_danos),
  totalPatron: Number(r.total_patron),
  totalObrero: Number(r.total_obrero),
  total: Number(r.total),
  obligationId: r.obligation_id ? String(r.obligation_id) : null,
  obligationIdImss: r.obligation_id_imss ? String(r.obligation_id_imss) : null,
  obligationIdInfonavit: r.obligation_id_infonavit ? String(r.obligation_id_infonavit) : null,
  proposalId: r.proposal_id ? String(r.proposal_id) : null,
  journalEntryId: r.journal_entry_id ? String(r.journal_entry_id) : null,
  createdAt: String(r.created_at),
  approvedAt: r.approved_at ? String(r.approved_at) : null,
});

export async function listarCalculosBimestrales(
  organizationId: string,
  legalEntityId: string,
): Promise<CalculoBimestral[]> {
  const { data, error } = await getSupabase()
    .from('imss_calculo_bimestral')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('anio', { ascending: false })
    .order('bimestre', { ascending: false });
  if (error) throw new Error('Listando cálculos bimestrales IMSS: ' + error.message);
  return (data ?? []).map((r) => mapearCalculoBimestral(r as Record<string, unknown>));
}

export async function listarDetalleBimestral(calculoId: string): Promise<DetalleBimestral[]> {
  const { data, error } = await getSupabase()
    .from('imss_calculo_bimestral_detalle')
    .select('*')
    .eq('calculo_id', calculoId)
    .order('nss');
  if (error) throw new Error('Listando detalle bimestral IMSS: ' + error.message);
  return (data ?? []).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      trabajadorId: String(row.trabajador_id),
      nss: String(row.nss),
      sbc: Number(row.sbc),
      diasCotizados: Number(row.dias_cotizados),
      retiroPat: Number(row.retiro_pat),
      ceavPat: Number(row.ceav_pat),
      ceavObr: Number(row.ceav_obr),
      aportacionInfonavit: Number(row.aportacion_infonavit),
      amortizacion: Number(row.amortizacion),
      seguroDanos: Number(row.seguro_danos),
      totalPatron: Number(row.total_patron),
      totalObrero: Number(row.total_obrero),
    };
  });
}

export async function crearCalculoBimestral(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  bimestre: number;
}): Promise<CalculoBimestral> {
  const sb = getSupabase();
  const { inicio, fin, diasBimestre } = limitesDelBimestre(entrada.anio, entrada.bimestre);
  const existente = await sb
    .from('imss_calculo_bimestral')
    .select('id, status')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('anio', entrada.anio)
    .eq('bimestre', entrada.bimestre)
    .maybeSingle();
  if (existente.error) throw new Error('Buscando cálculo bimestral: ' + existente.error.message);
  if (existente.data) {
    throw new Error(`Ya existe un cálculo bimestral IMSS para el bimestre ${entrada.bimestre} de ${entrada.anio} (estado: ${String(existente.data.status)}).`);
  }
  const parametros = await obtenerParametros(entrada.anio);
  // UMA del primer mes del bimestre (bimestre 1 de 2026 usa UMA 2025 en enero).
  const uma = umaParaPeriodo(parametros, inicio);
  const trabajadores = (await listarTrabajadores(entrada.organizationId, entrada.legalEntityId)).filter(
    (t) => t.activo,
  );
  if (!trabajadores.length) throw new Error('No hay trabajadores activos para calcular.');

  const detalle: Array<Record<string, unknown>> = [];
  const totales = { retiroPat: 0, ceavPat: 0, ceavObr: 0, aportacion: 0, amortizaciones: 0, seguroDanos: 0, totalPatron: 0, totalObrero: 0 };
  for (const t of trabajadores) {
    const dias = diasCotizadosEnPeriodo(t.fechaIngreso, t.fechaBaja, inicio, fin);
    if (dias === 0) continue;
    const { sbc } = sbcVigenteParaPeriodo(t, uma, parametros.smGeneral);
    const tasa = tasaCEAV(sbc, uma, parametros.smGeneral, parametros.ceavTabla, entrada.anio);
    const credito = await creditoActivoDe(entrada.organizationId, t.id);
    const bim = calcularBimestral({
      sbc,
      diasCotizados: dias,
      tasaCEAV: tasa,
      creditoInfonavit: credito,
      diasBimestre,
      umi: parametros.umi,
    });
    detalle.push({
      trabajador_id: t.id,
      nss: t.nss,
      sbc,
      dias_cotizados: dias,
      retiro_pat: bim.retiroPat,
      ceav_pat: bim.ceavPat,
      ceav_obr: bim.ceavObr,
      aportacion_infonavit: bim.aportacionInfonavit,
      amortizacion: bim.amortizacion,
      seguro_danos: bim.seguroDanos,
      total_patron: bim.totalPatron,
      total_obrero: bim.totalObrero,
    });
    totales.retiroPat = redondear2(totales.retiroPat + bim.retiroPat);
    totales.ceavPat = redondear2(totales.ceavPat + bim.ceavPat);
    totales.ceavObr = redondear2(totales.ceavObr + bim.ceavObr);
    totales.aportacion = redondear2(totales.aportacion + bim.aportacionInfonavit);
    totales.amortizaciones = redondear2(totales.amortizaciones + bim.amortizacion);
    totales.seguroDanos = redondear2(totales.seguroDanos + bim.seguroDanos);
    totales.totalPatron = redondear2(totales.totalPatron + bim.totalPatron);
    totales.totalObrero = redondear2(totales.totalObrero + bim.totalObrero);
  }
  if (!detalle.length) throw new Error('Ningún trabajador cotizó días en este bimestre.');

  const { data: calculo, error } = await sb
    .from('imss_calculo_bimestral')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      bimestre: entrada.bimestre,
      anio: entrada.anio,
      status: 'borrador',
      retiro_pat: totales.retiroPat,
      ceav_pat: totales.ceavPat,
      ceav_obr: totales.ceavObr,
      aportacion_infonavit: totales.aportacion,
      amortizaciones: totales.amortizaciones,
      seguro_danos: totales.seguroDanos,
      total_patron: totales.totalPatron,
      total_obrero: totales.totalObrero,
      total: redondear2(totales.totalPatron + totales.totalObrero),
      created_by: await usuarioActualId(),
    })
    .select('*')
    .single();
  if (error || !calculo) throw new Error('Creando cálculo bimestral IMSS: ' + error?.message);
  const calculoId = String((calculo as Record<string, unknown>).id);
  const { error: errDetalle } = await sb
    .from('imss_calculo_bimestral_detalle')
    .insert(detalle.map((d) => ({ ...d, calculo_id: calculoId })));
  if (errDetalle) throw new Error('Guardando detalle bimestral IMSS: ' + errDetalle.message);
  return mapearCalculoBimestral(calculo as Record<string, unknown>);
}

export async function aprobarCalculoBimestral(id: string): Promise<CalculoBimestral> {
  const sb = getSupabase();
  const { data: calculo, error } = await sb
    .from('imss_calculo_bimestral')
    .select('*')
    .eq('id', id)
    .single();
  if (error || !calculo) throw new Error('Cálculo bimestral IMSS no encontrado.');
  const row = calculo as Record<string, unknown>;
  if (String(row.status) !== 'borrador') throw new Error('Sólo se puede aprobar un cálculo en borrador.');
  const anio = Number(row.anio);
  const mesCierre = Number(row.bimestre) * 2;
  const rcv = redondear2(Number(row.retiro_pat) + Number(row.ceav_pat) + Number(row.ceav_obr));
  const infonavit = redondear2(Number(row.aportacion_infonavit) + Number(row.amortizaciones) + Number(row.seguro_danos));
  const dueDate = fechaVencimiento(anio, mesCierre, 17, 1);
  const obligationImss = rcv > 0 ? await vincularObligacion({
    organizationId: String(row.organization_id),
    legalEntityId: String(row.legal_entity_id),
    periodYear: anio,
    periodMonth: mesCierre,
    obligationKey: 'imss',
    obligationName: 'IMSS — RCV (retiro, cesantía y vejez)',
    fundamento: 'LSS arts. 168 y 287',
    dueDate,
    calculatedAmount: rcv,
  }) : null;
  const obligationInfonavit = infonavit > 0 ? await vincularObligacion({
    organizationId: String(row.organization_id),
    legalEntityId: String(row.legal_entity_id),
    periodYear: anio,
    periodMonth: mesCierre,
    obligationKey: 'infonavit',
    obligationName: 'INFONAVIT — aportaciones y amortización',
    fundamento: 'LINFONAVIT art. 29',
    dueDate,
    calculatedAmount: infonavit,
  }) : null;
  const { data: actualizado, error: errUpdate } = await sb
    .from('imss_calculo_bimestral')
    .update({
      status: 'aprobado',
      approved_by: await usuarioActualId(),
      approved_at: new Date().toISOString(),
      obligation_id: obligationInfonavit,
      obligation_id_imss: obligationImss,
      obligation_id_infonavit: obligationInfonavit,
    })
    .eq('id', id)
    .select('*')
    .single();
  if (errUpdate || !actualizado) throw new Error('Aprobando cálculo bimestral IMSS: ' + errUpdate?.message);
  return mapearCalculoBimestral(actualizado as Record<string, unknown>);
}

// Propuesta contable (borrador; la aprobación humana es con approve_accounting_proposal)
// ---------------------------------------------------------------------------
export async function listarCuentasImss(
  organizationId: string,
  legalEntityId: string,
): Promise<CuentaImss[]> {
  const { data, error } = await getSupabase()
    .from('chart_of_accounts')
    .select('id,account_code,account_name,account_type')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .eq('is_active', true)
    .in('account_type', ['asset', 'liability', 'expense', 'revenue', 'cost'])
    .order('account_code');
  if (error) throw new Error('Leyendo catálogo contable: ' + error.message);
  return (data ?? []).map((c) => ({
    id: String(c.id),
    code: String(c.account_code),
    name: String(c.account_name),
    type: String(c.account_type),
  }));
}

type LineaPropuesta = { account_id: string; concept: string; debit: string; credit: string };

export async function crearPropuestaImss(entrada: {
  organizationId: string;
  calculoTipo: TipoCalculoImss;
  calculoId: string;
  cuentas: {
    gastoImss: string;
    pasivoImss: string;
    gastoInfonavit?: string | null;
    pasivoInfonavit?: string | null;
    cuentaObreroImss?: string | null;
    cuentaCreditoInfonavit?: string | null;
  };
}): Promise<string> {
  const sb = getSupabase();
  const tabla = entrada.calculoTipo === 'mensual' ? 'imss_calculo_mensual' : 'imss_calculo_bimestral';
  const { data: calculo, error } = await sb.from(tabla).select('*').eq('id', entrada.calculoId).single();
  if (error || !calculo) throw new Error('Cálculo IMSS no encontrado.');
  const row = calculo as Record<string, unknown>;
  if (String(row.status) !== 'aprobado') throw new Error('Sólo se crea propuesta contable de un cálculo aprobado.');
  if (row.proposal_id) return String(row.proposal_id);

  const cuentas = await listarCuentasImss(entrada.organizationId, String(row.legal_entity_id));
  const porId = new Map(cuentas.map((c) => [c.id, c]));
  const validar = (id: string, tipos: string[], etiqueta: string): CuentaImss => {
    const cuenta = porId.get(id);
    if (!cuenta) throw new Error('La cuenta de ' + etiqueta + ' no existe o no está activa en esta entidad.');
    if (!tipos.includes(cuenta.type)) throw new Error('La cuenta de ' + etiqueta + ' debe ser ' + tipos.join(' o ') + ', no ' + cuenta.type + '.');
    return cuenta;
  };
  const gastoImss = validar(entrada.cuentas.gastoImss, ['expense', 'cost'], 'gasto IMSS');
  const pasivoImss = validar(entrada.cuentas.pasivoImss, ['liability'], 'pasivo IMSS');
  if (gastoImss.id === pasivoImss.id) throw new Error('Las cuentas de gasto y pasivo IMSS deben ser distintas.');
  const cuentaObrero = entrada.cuentas.cuentaObreroImss
    ? validar(entrada.cuentas.cuentaObreroImss, ['asset'], 'cuenta por cobrar obrero IMSS')
    : null;
  const cuentaCredito = entrada.cuentas.cuentaCreditoInfonavit
    ? validar(entrada.cuentas.cuentaCreditoInfonavit, ['liability'], 'crédito INFONAVIT')
    : null;

  const lineas: LineaPropuesta[] = [];
  let fecha = '';
  let concepto = '';
  let clave = '';
  const periodo = String(row.periodo ?? '').slice(0, 10);
  if (entrada.calculoTipo === 'mensual') {
    const patron = Number(row.total_patron);
    const obrero = Number(row.total_obrero);
    const total = redondear2(patron + obrero);
    if (!(total > 0)) throw new Error('El cálculo mensual no tiene importe que contabilizar.');
    if (obrero > 0 && !cuentaObrero) throw new Error('Selecciona la cuenta por cobrar del obrero IMSS: la parte obrera no es gasto del patrón.');
    lineas.push({ account_id: gastoImss.id, concept: 'Cuotas IMSS patrón ' + periodo.slice(0, 7), debit: patron.toFixed(2), credit: '0.00' });
    if (obrero > 0 && cuentaObrero) lineas.push({ account_id: cuentaObrero.id, concept: 'Cuotas IMSS obrero por cobrar ' + periodo.slice(0, 7), debit: obrero.toFixed(2), credit: '0.00' });
    lineas.push({ account_id: pasivoImss.id, concept: 'Cuotas IMSS por pagar ' + periodo.slice(0, 7), debit: '0.00', credit: total.toFixed(2) });
    fecha = periodo;
    concepto = 'Cuotas IMSS · ' + periodo.slice(0, 7);
    clave = 'imss-mensual:' + entrada.calculoId;
  } else {
    const rcvPat = redondear2(Number(row.retiro_pat) + Number(row.ceav_pat));
    const ceavObr = Number(row.ceav_obr);
    const rcv = redondear2(rcvPat + ceavObr);
    const infonavitGasto = redondear2(Number(row.aportacion_infonavit) + Number(row.seguro_danos));
    const amortizacion = Number(row.amortizaciones);
    const infonavit = redondear2(infonavitGasto + amortizacion);
    if (!(rcv > 0 || infonavit > 0)) throw new Error('El cálculo bimestral no tiene importe que contabilizar.');
    if (ceavObr > 0 && !cuentaObrero) throw new Error('Selecciona la cuenta por cobrar del obrero IMSS: la CEAV obrera no es gasto del patrón.');
    if (amortizacion > 0 && !cuentaCredito) throw new Error('Selecciona la cuenta de pasivo del crédito INFONAVIT: la amortización no es gasto.');
    if (!entrada.cuentas.gastoInfonavit || !entrada.cuentas.pasivoInfonavit) throw new Error('El cálculo bimestral requiere también las cuentas de gasto y pasivo INFONAVIT.');
    const gastoInf = validar(entrada.cuentas.gastoInfonavit, ['expense', 'cost'], 'gasto INFONAVIT');
    const pasivoInf = validar(entrada.cuentas.pasivoInfonavit, ['liability'], 'pasivo INFONAVIT');
    if (gastoInf.id === pasivoInf.id) throw new Error('Las cuentas de gasto y pasivo INFONAVIT deben ser distintas.');
    const etiqueta = 'bimestre ' + String(row.bimestre) + ' de ' + String(row.anio);
    if (rcv > 0) {
      lineas.push({ account_id: gastoImss.id, concept: 'RCV patrón ' + etiqueta, debit: rcvPat.toFixed(2), credit: '0.00' });
      if (ceavObr > 0 && cuentaObrero) lineas.push({ account_id: cuentaObrero.id, concept: 'CEAV obrera por cobrar ' + etiqueta, debit: ceavObr.toFixed(2), credit: '0.00' });
      lineas.push({ account_id: pasivoImss.id, concept: 'RCV por pagar ' + etiqueta, debit: '0.00', credit: rcv.toFixed(2) });
    }
    if (infonavit > 0) {
      lineas.push({ account_id: gastoInf.id, concept: 'INFONAVIT aportación y seguro ' + etiqueta, debit: infonavitGasto.toFixed(2), credit: '0.00' });
      if (amortizacion > 0 && cuentaCredito) lineas.push({ account_id: cuentaCredito.id, concept: 'Amortización crédito INFONAVIT ' + etiqueta, debit: amortizacion.toFixed(2), credit: '0.00' });
      lineas.push({ account_id: pasivoInf.id, concept: 'INFONAVIT por pagar ' + etiqueta, debit: '0.00', credit: infonavit.toFixed(2) });
    }
    const inicio = limitesDelBimestre(Number(row.anio), Number(row.bimestre)).inicio;
    fecha = inicio;
    concepto = 'RCV e INFONAVIT · ' + etiqueta;
    clave = 'imss-bimestral:' + entrada.calculoId;
  }

  const { data, error: rpcError } = await sb.rpc('save_accounting_proposal', {
    p_entity: String(row.legal_entity_id), p_key: clave, p_date: fecha, p_concept: concepto, p_lines: lineas,
  });
  if (rpcError) throw new Error('Creando propuesta contable: ' + rpcError.message);
  const proposalId = String(data);
  const { error: errUpdate } = await sb.from(tabla).update({ proposal_id: proposalId }).eq('id', entrada.calculoId);
  if (errUpdate) throw new Error('Guardando vínculo de propuesta: ' + errUpdate.message);
  return proposalId;
}

// Emisiones EMA/EBA: importar y confrontar
// ---------------------------------------------------------------------------
export async function listarEmisiones(
  organizationId: string,
  legalEntityId: string,
): Promise<EmisionImss[]> {
  const { data, error } = await getSupabase()
    .from('imss_emisiones')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('periodo', { ascending: false });
  if (error) throw new Error('Listando emisiones IMSS: ' + error.message);
  return (data ?? []).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      id: String(row.id),
      organizationId: String(row.organization_id),
      legalEntityId: String(row.legal_entity_id),
      tipo: String(row.tipo) as 'EMA' | 'EBA',
      periodo: String(row.periodo).slice(0, 10),
      bimestre: row.bimestre === null ? null : Number(row.bimestre),
      archivoNombre: String(row.archivo_nombre),
      archivoHash: String(row.archivo_hash),
      mapeoColumnas: (row.mapeo_columnas ?? {}) as Record<string, number | string>,
      estado: String(row.estado) as 'importada' | 'conciliada',
      createdAt: String(row.created_at),
    };
  });
}

const CONCEPTOS_MENSUAL = [
  'cuotaFija',
  'excedentePat',
  'excedenteObr',
  'prestDineroPat',
  'prestDineroObr',
  'gastosMedPat',
  'gastosMedObr',
  'rtPat',
  'ivPat',
  'ivObr',
  'guarderiasPat',
  'totalPatron',
  'totalObrero',
] as const;

const CONCEPTOS_BIMESTRAL = [
  'retiroPat',
  'ceavPat',
  'ceavObr',
  'aportacionInfonavit',
  'amortizacion',
  'seguroDanos',
  'totalPatron',
  'totalObrero',
] as const;

/** Valor de un concepto en el detalle mensual (las claves coinciden con DetalleMensual). */
function valorConceptoMensual(d: DetalleMensual, concepto: string): number {
  const mapa: Record<string, number> = {
    cuotaFija: d.cuotaFija,
    excedentePat: d.excedentePat,
    excedenteObr: d.excedenteObr,
    prestDineroPat: d.prestDineroPat,
    prestDineroObr: d.prestDineroObr,
    gastosMedPat: d.gastosMedPat,
    gastosMedObr: d.gastosMedObr,
    rtPat: d.rtPat,
    ivPat: d.ivPat,
    ivObr: d.ivObr,
    guarderiasPat: d.guarderiasPat,
    totalPatron: d.totalPatron,
    totalObrero: d.totalObrero,
  };
  return mapa[concepto] ?? 0;
}

/** Valor de un concepto en el detalle bimestral (las claves coinciden con DetalleBimestral). */
function valorConceptoBimestral(d: DetalleBimestral, concepto: string): number {
  const mapa: Record<string, number> = {
    retiroPat: d.retiroPat,
    ceavPat: d.ceavPat,
    ceavObr: d.ceavObr,
    aportacionInfonavit: d.aportacionInfonavit,
    amortizacion: d.amortizacion,
    seguroDanos: d.seguroDanos,
    totalPatron: d.totalPatron,
    totalObrero: d.totalObrero,
  };
  return mapa[concepto] ?? 0;
}

export async function importarEmision(entrada: {
  organizationId: string;
  legalEntityId: string;
  tipo: 'EMA' | 'EBA';
  periodo: string;
  bimestre?: number | null;
  nombreArchivo: string;
  textoArchivo: string;
  delimitador: string;
  mapeoColumnas: MapeoColumnas;
}): Promise<EmisionImss> {
  const sb = getSupabase();
  const { filas, errores } = parsearEmisionTexto(entrada.textoArchivo, entrada.delimitador, entrada.mapeoColumnas);
  if (!filas.length) {
    throw new Error('No se encontró ninguna fila válida en el archivo.' + (errores.length ? ` Primer error (línea ${errores[0].linea}): ${errores[0].motivo}` : ''));
  }
  const hash = await sha256Hex(entrada.textoArchivo);
  const duplicada = await sb
    .from('imss_emisiones')
    .select('id, archivo_nombre')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('archivo_hash', hash)
    .maybeSingle();
  if (duplicada.error) throw new Error('Buscando emisión duplicada: ' + duplicada.error.message);
  if (duplicada.data) {
    throw new Error(`Este archivo ya fue importado como «${String((duplicada.data as Record<string, unknown>).archivo_nombre)}» (mismo SHA-256).`);
  }
  const agrupadas = agruparFilasPorNss(filas);
  const { data: emision, error } = await sb
    .from('imss_emisiones')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      tipo: entrada.tipo,
      periodo: entrada.periodo,
      bimestre: entrada.tipo === 'EBA' ? (entrada.bimestre ?? null) : null,
      archivo_nombre: entrada.nombreArchivo,
      archivo_hash: hash,
      mapeo_columnas: entrada.mapeoColumnas,
      estado: 'importada',
      created_by: await usuarioActualId(),
    })
    .select('*')
    .single();
  if (error || !emision) throw new Error('Guardando emisión IMSS: ' + error?.message);
  const emisionId = String((emision as Record<string, unknown>).id);
  const detalle = agrupadas.map((f) => {
    // Totales del renglón: si el archivo trae totalPatron/totalObrero se usan
    // tal cual; si no, se suman las claves de montos por sufijo (Pat/Obr).
    const montos = f.montos;
    const sumaPorSufijo = (sufijo: string, extras: string[]): number =>
      redondear2(
        Object.entries(montos)
          .filter(([k]) => k.endsWith(sufijo) || extras.includes(k))
          .reduce((a, [, v]) => a + (typeof v === 'number' ? v : 0), 0),
      );
    return {
      emision_id: emisionId,
      nss: f.nss,
      nombre: f.nombre || null,
      dias_cotizados: f.dias,
      salario_diario: f.salarioDiario,
      montos: f.montos,
      total_patron:
        typeof montos.totalPatron === 'number'
          ? redondear2(montos.totalPatron)
          : sumaPorSufijo('Pat', ['cuotaFija']),
      total_obrero:
        typeof montos.totalObrero === 'number'
          ? redondear2(montos.totalObrero)
          : sumaPorSufijo('Obr', []),
    };
  });
  const { error: errDetalle } = await sb.from('imss_emision_detalle').insert(detalle);
  if (errDetalle) throw new Error('Guardando detalle de emisión IMSS: ' + errDetalle.message);
  const row = emision as Record<string, unknown>;
  return {
    id: emisionId,
    organizationId: String(row.organization_id),
    legalEntityId: String(row.legal_entity_id),
    tipo: String(row.tipo) as 'EMA' | 'EBA',
    periodo: String(row.periodo).slice(0, 10),
    bimestre: row.bimestre === null ? null : Number(row.bimestre),
    archivoNombre: String(row.archivo_nombre),
    archivoHash: String(row.archivo_hash),
    mapeoColumnas: (row.mapeo_columnas ?? {}) as Record<string, number | string>,
    estado: 'importada',
    createdAt: String(row.created_at),
  };
}

export async function confrontarEmision(entrada: {
  emisionId: string;
  calculoTipo: TipoCalculoImss;
  calculoId: string;
}): Promise<DiferenciaConfronta[]> {
  const sb = getSupabase();
  const { data: emision, error: errEmision } = await sb
    .from('imss_emisiones')
    .select('id, organization_id')
    .eq('id', entrada.emisionId)
    .single();
  if (errEmision || !emision) throw new Error('Emisión IMSS no encontrada.');
  const { data: detalleEmision, error: errDetalle } = await sb
    .from('imss_emision_detalle')
    .select('nss, montos')
    .eq('emision_id', entrada.emisionId);
  if (errDetalle) throw new Error('Leyendo detalle de emisión: ' + errDetalle.message);
  const porNssEmision = new Map<string, Record<string, number>>();
  for (const r of detalleEmision ?? []) {
    const row = r as Record<string, unknown>;
    porNssEmision.set(String(row.nss), (row.montos ?? {}) as Record<string, number>);
  }

  const conceptos: readonly string[] =
    entrada.calculoTipo === 'mensual' ? CONCEPTOS_MENSUAL : CONCEPTOS_BIMESTRAL;
  const porNssCalculo = new Map<string, Record<string, number>>();
  if (entrada.calculoTipo === 'mensual') {
    const detalle = await listarDetalleMensual(entrada.calculoId);
    for (const d of detalle) {
      porNssCalculo.set(
        d.nss,
        Object.fromEntries(conceptos.map((c) => [c, valorConceptoMensual(d, c)])),
      );
    }
  } else {
    const detalle = await listarDetalleBimestral(entrada.calculoId);
    for (const d of detalle) {
      porNssCalculo.set(
        d.nss,
        Object.fromEntries(conceptos.map((c) => [c, valorConceptoBimestral(d, c)])),
      );
    }
  }

  const nssTodos = new Set([...porNssEmision.keys(), ...porNssCalculo.keys()]);
  const filas: Array<Record<string, unknown>> = [];
  for (const nss of nssTodos) {
    const montosEmision = porNssEmision.get(nss) ?? {};
    const montosCalculo = porNssCalculo.get(nss) ?? {};
    for (const concepto of conceptos) {
      const calculado = redondear2(montosCalculo[concepto] ?? 0);
      const emisionMonto = redondear2(montosEmision[concepto] ?? 0);
      const diferencia = redondear2(calculado - emisionMonto);
      filas.push({
        emision_id: entrada.emisionId,
        calculo_tipo: entrada.calculoTipo,
        calculo_id: entrada.calculoId,
        nss,
        concepto,
        monto_calculado: calculado,
        monto_emision: emisionMonto,
        diferencia,
        estado: Math.abs(diferencia) < 0.005 ? 'coincide' : 'diferencia',
      });
    }
  }

  const { error: errLimpiar } = await sb
    .from('imss_confronta_diferencias')
    .delete()
    .eq('emision_id', entrada.emisionId)
    .eq('calculo_tipo', entrada.calculoTipo)
    .eq('calculo_id', entrada.calculoId);
  if (errLimpiar) throw new Error('Limpiando confronta anterior: ' + errLimpiar.message);
  const { data: insertadas, error: errInsert } = await sb
    .from('imss_confronta_diferencias')
    .insert(filas)
    .select('*');
  if (errInsert) throw new Error('Guardando confronta: ' + errInsert.message);
  const { error: errEstado } = await sb
    .from('imss_emisiones')
    .update({ estado: 'conciliada' })
    .eq('id', entrada.emisionId);
  if (errEstado) throw new Error('Marcando emisión conciliada: ' + errEstado.message);
  return (insertadas ?? []).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      id: String(row.id),
      emisionId: String(row.emision_id),
      calculoTipo: String(row.calculo_tipo) as TipoCalculoImss,
      calculoId: String(row.calculo_id),
      nss: String(row.nss),
      concepto: String(row.concepto),
      montoCalculado: Number(row.monto_calculado),
      montoEmision: Number(row.monto_emision),
      diferencia: Number(row.diferencia),
      estado: String(row.estado) as 'coincide' | 'diferencia',
    };
  });
}

export async function listarDiferencias(
  emisionId: string,
  calculoTipo: TipoCalculoImss,
  calculoId: string,
): Promise<DiferenciaConfronta[]> {
  const { data, error } = await getSupabase()
    .from('imss_confronta_diferencias')
    .select('*')
    .eq('emision_id', emisionId)
    .eq('calculo_tipo', calculoTipo)
    .eq('calculo_id', calculoId)
    .order('nss')
    .order('concepto');
  if (error) throw new Error('Listando diferencias de confronta: ' + error.message);
  return (data ?? []).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      id: String(row.id),
      emisionId: String(row.emision_id),
      calculoTipo: String(row.calculo_tipo) as TipoCalculoImss,
      calculoId: String(row.calculo_id),
      nss: String(row.nss),
      concepto: String(row.concepto),
      montoCalculado: Number(row.monto_calculado),
      montoEmision: Number(row.monto_emision),
      diferencia: Number(row.diferencia),
      estado: String(row.estado) as 'coincide' | 'diferencia',
    };
  });
}

// ---------------------------------------------------------------------------
// Conciliación de pago contra el banco (patrón nominaService.conciliarDispersion)
// ---------------------------------------------------------------------------
export async function conciliarPagoImss(entrada: {
  organizationId: string;
  legalEntityId: string;
  calculoTipo: TipoCalculoImss;
  calculoId: string;
  /** Si se da, concilia directamente con ese movimiento (RPC reconcile_imss_pago). */
  bankTransactionId?: string | null;
}): Promise<
  | { conciliado: true; reconciliacionId: string }
  | { conciliado: false; vencimiento: string; total: number; candidatos: MovimientoCandidato[]; sugerido: MovimientoCandidato | null }
> {
  const sb = getSupabase();
  const tabla = entrada.calculoTipo === 'mensual' ? 'imss_calculo_mensual' : 'imss_calculo_bimestral';
  const { data: calculo, error } = await sb
    .from(tabla)
    .select('id, organization_id, legal_entity_id, total, status, periodo, anio, bimestre')
    .eq('id', entrada.calculoId)
    .single();
  if (error || !calculo) throw new Error('Cálculo IMSS no encontrado.');
  const row = calculo as Record<string, unknown>;
  if (!['aprobado', 'contabilizado'].includes(String(row.status))) {
    throw new Error('Sólo se concilia el pago de un cálculo aprobado o contabilizado.');
  }
  if (entrada.bankTransactionId) {
    const { data, error: rpcError } = await sb.rpc('reconcile_imss_pago', {
      p_calculo_tipo: entrada.calculoTipo,
      p_calculo_id: entrada.calculoId,
      p_bank_transaction: entrada.bankTransactionId,
    });
    if (rpcError) throw new Error('Conciliando pago IMSS: ' + rpcError.message);
    return { conciliado: true, reconciliacionId: String(data) };
  }

  const total = Number(row.total);
  const vencimiento =
    entrada.calculoTipo === 'mensual'
      ? fechaVencimiento(Number(String(row.periodo).slice(0, 4)), Number(String(row.periodo).slice(5, 7)), 17, 1)
      : fechaVencimiento(Number(row.anio), Number(row.bimestre) * 2, 17, 1);
  const vence = new Date(`${vencimiento}T00:00:00Z`);
  const desde = new Date(vence);
  desde.setUTCDate(desde.getUTCDate() - 5);
  const hasta = new Date(vence);
  hasta.setUTCDate(hasta.getUTCDate() + 5);
  const iso = (d: Date): string => d.toISOString().slice(0, 10);

  const { data: usados } = await sb
    .from('imss_pago_conciliaciones')
    .select('bank_transaction_id')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('status', 'reconciled');
  const ocupados = new Set((usados ?? []).map((u) => String((u as Record<string, unknown>).bank_transaction_id)));

  const { data: candidatos, error: errCand } = await sb
    .from('bank_transactions')
    .select('id, transaction_date, description, amount, transaction_type, status')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('transaction_type', 'debit')
    .in('status', ['pending', 'matched'])
    .gte('transaction_date', iso(desde))
    .lte('transaction_date', iso(hasta))
    .order('transaction_date', { ascending: true });
  if (errCand) throw new Error('Buscando movimientos bancarios: ' + errCand.message);
  const disponibles: MovimientoCandidato[] = (candidatos ?? [])
    .filter((c) => !ocupados.has(String((c as Record<string, unknown>).id)))
    .map((c) => {
      const r2 = c as Record<string, unknown>;
      return {
        id: String(r2.id),
        transactionDate: String(r2.transaction_date).slice(0, 10),
        description: String(r2.description ?? ''),
        amount: Number(r2.amount),
        transactionType: String(r2.transaction_type),
        status: String(r2.status),
      };
    });
  const sugerido = disponibles.find((c) => c.amount === total) ?? null;
  return { conciliado: false, vencimiento, total, candidatos: disponibles, sugerido };
}

export async function desconciliarPagoImss(reconciliacionId: string): Promise<void> {
  const { error } = await getSupabase().rpc('unreconcile_imss_pago', { p_recon: reconciliacionId });
  if (error) throw new Error('Desconciliando pago IMSS: ' + error.message);
}

export async function listarConciliacionesPago(
  organizationId: string,
  legalEntityId: string,
): Promise<ConciliacionPagoImss[]> {
  const { data, error } = await getSupabase()
    .from('imss_pago_conciliaciones')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .order('reconciled_at', { ascending: false });
  if (error) throw new Error('Listando conciliaciones de pago IMSS: ' + error.message);
  return (data ?? []).map((r) => {
    const row = r as Record<string, unknown>;
    return {
      id: String(row.id),
      calculoTipo: String(row.calculo_tipo) as TipoCalculoImss,
      calculoId: String(row.calculo_id),
      bankTransactionId: String(row.bank_transaction_id),
      status: String(row.status) as 'reconciled' | 'reversed',
      reconciledAt: String(row.reconciled_at),
      reversedAt: row.reversed_at ? String(row.reversed_at) : null,
      note: row.note ? String(row.note) : null,
    };
  });
}

// ---------------------------------------------------------------------------
// Filas de reporte (CSV con exportarReporte)
// ---------------------------------------------------------------------------
export function filasReporteMensual(
  calculo: CalculoMensual,
  detalle: DetalleMensual[],
): Array<Array<string | number>> {
  const filas: Array<Array<string | number>> = [
    ['IMSS — Cálculo mensual', calculo.periodo.slice(0, 7)],
    ['NSS', 'SBC', 'Días', 'Cuota fija', 'Excedente pat', 'Excedente obr', 'Prest. dinero pat', 'Prest. dinero obr', 'Gastos méd. pat', 'Gastos méd. obr', 'RT pat', 'IV pat', 'IV obr', 'Guarderías pat', 'Total patrón', 'Total obrero'],
  ];
  for (const d of detalle) {
    filas.push([d.nss, d.sbc, d.diasCotizados, d.cuotaFija, d.excedentePat, d.excedenteObr, d.prestDineroPat, d.prestDineroObr, d.gastosMedPat, d.gastosMedObr, d.rtPat, d.ivPat, d.ivObr, d.guarderiasPat, d.totalPatron, d.totalObrero]);
  }
  filas.push(['TOTAL', '', '', calculo.cuotaFija, calculo.excedentePat, calculo.excedenteObr, calculo.prestDineroPat, calculo.prestDineroObr, calculo.gastosMedPat, calculo.gastosMedObr, calculo.rtPat, calculo.ivPat, calculo.ivObr, calculo.guarderiasPat, calculo.totalPatron, calculo.totalObrero]);
  return filas;
}

export function filasReporteBimestral(
  calculo: CalculoBimestral,
  detalle: DetalleBimestral[],
): Array<Array<string | number>> {
  const filas: Array<Array<string | number>> = [
    [`RCV e INFONAVIT — Bimestre ${calculo.bimestre} de ${calculo.anio}`],
    ['NSS', 'SBC', 'Días', 'Retiro pat', 'CEAV pat', 'CEAV obr', 'Aportación INFONAVIT', 'Amortización', 'Seguro de daños', 'Total patrón', 'Total obrero'],
  ];
  for (const d of detalle) {
    filas.push([d.nss, d.sbc, d.diasCotizados, d.retiroPat, d.ceavPat, d.ceavObr, d.aportacionInfonavit, d.amortizacion, d.seguroDanos, d.totalPatron, d.totalObrero]);
  }
  filas.push(['TOTAL', '', '', calculo.retiroPat, calculo.ceavPat, calculo.ceavObr, calculo.aportacionInfonavit, calculo.amortizaciones, calculo.seguroDanos, calculo.totalPatron, calculo.totalObrero]);
  return filas;
}
