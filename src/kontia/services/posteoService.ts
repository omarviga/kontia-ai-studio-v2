/**
 * KONTIA — Posteo de pólizas (draft -> contabilizada) y contabilización de pólizas importadas
 * ---------------------------------------------------------------------------
 * EL HUECO QUE CIERRA
 *
 * El sistema ya generaba pólizas (conciliación, apertura, cierre) y ya importaba pólizas de
 * CONTPAQi. Pero:
 *
 *   1. No existía una acción general para CONTABILIZAR una póliza en borrador. La única vía
 *      era aprobar un match de conciliación, que postea su póliza como efecto secundario.
 *   2. Las pólizas importadas de CONTPAQi (`journal_imports`) NUNCA se convertían en asientos
 *      (`journal_entries`). Se validaban y se cruzaban contra nómina, y ahí terminaba el
 *      recorrido: la balanza, el estado de resultados, el balance general y el cierre no las
 *      veían. El documento existía; la contabilidad no avanzaba.
 *
 * QUÉ HACE ESTE SERVICIO
 *
 *   postearAsiento()                 draft -> posted con las validaciones que el posteo exige.
 *   contabilizarPolizaImportada()    convierte una póliza importada en un asiento contable
 *                                    (catálogo + período fiscal + partidas) y lo contabiliza.
 *
 * LAS VALIDACIONES NO SE DUPLICAN POR GUSTO
 *
 * La base ya tiene `trg_journal_entries_validate_post` (cuadre + mínimo 2 partidas),
 * `trg_validate_journal_balance` y `trg_journal_entries_open_period` (migración 0046: no
 * postear en período cerrado). Este servicio valida ANTES para dar un mensaje claro y
 * accionable en lugar de un error 23514 opaco, pero la autoridad sigue siendo la base.
 *
 * CUENTAS FALTANTES
 *
 * Una póliza real de CONTPAQi usa códigos del catálogo del CLIENTE (p. ej. 510001001), que no
 * tienen por qué coincidir con la semilla de KONTIA (12 dígitos). Si una cuenta no existe:
 *
 *   - por defecto se lanza `CuentasFaltantesError` con la lista exacta (nada se inventa);
 *   - con `crearCuentasFaltantes: true` se crean en el catálogo con el nombre de la póliza y
 *     el tipo inferido del primer dígito (1 activo, 2 pasivo, 3 capital, 4 ingreso, 5 costo,
 *     6 gasto), que es la convención del plan contable mexicano. La UI pide confirmación
 *     antes de crear nada: crear cuentas es una decisión contable, no un efecto colateral.
 *
 * IDEMPOTENCIA
 *
 * `journal_imports.journal_entry_id` (migración 0046, UNIQUE parcial) garantiza UNA
 * contabilización por póliza importada. Reintentar devuelve el asiento existente; no duplica.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  conCompatSatPolizaType,
  sinCampoSatPolizaType,
} from './contabilidad/journalPolizaCompat';
import { generarUuid } from '@/kontia/lib/uuid';
import { registrarDecisionAudit } from './auditDecision';
import { normalizarNombre } from './contabilidad/catalogoSemilla';

export type TipoAsiento = 'ingreso' | 'egreso' | 'diario';
export type TipoCuenta = 'asset' | 'liability' | 'equity' | 'revenue' | 'cost' | 'expense';

export interface CuentaFaltante {
  /** Código contable tal como viene en la póliza. */
  codigo: string;
  /** Nombre que la póliza declara para esa cuenta. */
  nombre: string;
  /** Tipo inferido del primer dígito del código. */
  tipo_inferido: TipoCuenta;
}

/** Se lanza cuando faltan cuentas y no se pidió crearlas. Lleva la lista para la UI. */
export class CuentasFaltantesError extends Error {
  readonly cuentas: CuentaFaltante[];
  constructor(cuentas: CuentaFaltante[]) {
    super(
      `Faltan ${cuentas.length} cuenta(s) en el catálogo contable: ` +
        cuentas
          .slice(0, 6)
          .map((c) => `${c.codigo} ${c.nombre}`)
          .join(', ') +
        (cuentas.length > 6 ? ` y ${cuentas.length - 6} más` : '') +
        '. Créalas o complementa el catálogo para poder contabilizar.'
    );
    this.name = 'CuentasFaltantesError';
    this.cuentas = cuentas;
  }
}

export interface ResultadoPosteo {
  entry_id: string;
  entry_number: number;
  entry_type: TipoAsiento;
  fiscal_period_id: string;
  status: 'posted';
  /** true si ya estaba contabilizada y no se reescribió nada. */
  ya_estaba_contabilizada: boolean;
  lineas: number;
  total_debe: number;
  total_haber: number;
  advertencias: string[];
}

export interface ResultadoContabilizacion extends ResultadoPosteo {
  poliza_id: string;
  /** Asiento que contabiliza la póliza (alias de entry_id, nombre explícito del vínculo). */
  journal_entry_id: string;
  fecha: string;
  concepto: string;
  cuentas_creadas: CuentaFaltante[];
}

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

const redondear = (n: number) => Math.round(n * 100) / 100;

/** Tipo contable inferido del primer dígito (convención del plan mexicano). */
export function inferirTipoCuenta(codigo: string): TipoCuenta {
  const primero = String(codigo ?? '').trim().charAt(0);
  if (primero === '1') return 'asset';
  if (primero === '2') return 'liability';
  if (primero === '3') return 'equity';
  if (primero === '4') return 'revenue';
  if (primero === '5') return 'cost';
  if (primero === '6') return 'expense';
  // Código no convencional: se clasifica como gasto para no inventar activos/pasivos.
  return 'expense';
}

/** Clase de póliza CONTPAQi (1 ingreso, 2 egreso, 3 diario) -> entry_type + sat_poliza_type. */
export function mapearClasePoliza(clase: string | null | undefined): {
  entry_type: TipoAsiento;
  sat_poliza_type: 'I' | 'E' | 'D';
} {
  const c = String(clase ?? '').trim();
  if (c === '1') return { entry_type: 'ingreso', sat_poliza_type: 'I' };
  if (c === '2') return { entry_type: 'egreso', sat_poliza_type: 'E' };
  return { entry_type: 'diario', sat_poliza_type: 'D' };
}

interface LineaContable {
  cuenta: string;
  nombre: string;
  debe: number;
  haber: number;
}

/**
 * Reglas que un asiento debe cumplir para postearse. Se validan aquí para dar el mensaje
 * con la línea exacta; la base vuelve a validar (y es la autoridad).
 */
export function validarLineasAsiento(lineas: LineaContable[]): {
  total_debe: number;
  total_haber: number;
  diferencia: number;
} {
  if (lineas.length < 2) {
    throw new Error(
      `Un asiento necesita al menos 2 partidas (debe y haber); la póliza tiene ${lineas.length}.`
    );
  }
  for (const [i, l] of lineas.entries()) {
    const debe = Number(l.debe ?? 0);
    const haber = Number(l.haber ?? 0);
    if (!((debe > 0 && haber === 0) || (haber > 0 && debe === 0))) {
      throw new Error(
        `La partida ${i + 1} (cuenta ${l.cuenta}) tiene debe=${debe} y haber=${haber}: ` +
          'una partida lleva importe sólo en uno de los dos lados.'
      );
    }
  }
  const totalDebe = redondear(lineas.reduce((a, l) => a + Number(l.debe ?? 0), 0));
  const totalHaber = redondear(lineas.reduce((a, l) => a + Number(l.haber ?? 0), 0));
  const diferencia = redondear(totalDebe - totalHaber);
  if (Math.abs(diferencia) > 0.01) {
    throw new Error(
      `La póliza NO cuadra: Debe ${totalDebe.toFixed(2)} vs Haber ${totalHaber.toFixed(
        2
      )} (diferencia ${diferencia.toFixed(2)}). Una póliza descuadrada no se contabiliza.`
    );
  }
  return { total_debe: totalDebe, total_haber: totalHaber, diferencia };
}

async function usuarioId(userId?: string): Promise<string> {
  if (userId) return userId;
  const sb = getSupabase();
  const id = (await sb.auth.getUser()).data.user?.id ?? '';
  if (!id) throw new Error('No hay usuario autenticado para postear la póliza.');
  return id;
}

/** Lee el período y falla con un mensaje accionable si está cerrado. */
async function verificarPeriodoAbierto(fiscalPeriodId: string): Promise<void> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('fiscal_periods')
    .select('fiscal_year, month, status')
    .eq('id', fiscalPeriodId)
    .maybeSingle();
  if (error) throw new Error(`Leyendo el período fiscal: ${error.message}`);
  if (!data) throw new Error(`No existe el período fiscal ${fiscalPeriodId}.`);
  if (String(data.status) === 'closed') {
    const etiqueta = `${data.fiscal_year}-${String(data.month).padStart(2, '0')}`;
    throw new Error(
      `El período ${etiqueta} está cerrado: no se puede contabilizar. Reábrelo primero.`
    );
  }
}

async function borrarAsientoSinEfecto(entryId: string): Promise<void> {
  const sb = getSupabase();
  // Si llegó a postearse, primero se devuelve a borrador: las partidas de una póliza
  // contabilizada no se pueden tocar (trigger trg_journal_lines_prevent_modification).
  await sb
    .from('journal_entries')
    .update({ status: 'draft', posted_at: null, posted_by: null })
    .eq('id', entryId)
    .eq('status', 'posted');
  await sb.from('journal_lines').delete().eq('journal_entry_id', entryId);
  await sb.from('journal_entries').delete().eq('id', entryId);
}

interface ResumenLineas {
  total_debe: number;
  total_haber: number;
  lineas: number;
}

async function resumenAsiento(entryId: string): Promise<ResumenLineas> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('journal_lines')
    .select('debit, credit')
    .eq('journal_entry_id', entryId);
  if (error) throw new Error(`Leyendo las partidas: ${error.message}`);
  const filas = data ?? [];
  return {
    lineas: filas.length,
    total_debe: redondear(filas.reduce((a, l) => a + Number(l.debit ?? 0), 0)),
    total_haber: redondear(filas.reduce((a, l) => a + Number(l.credit ?? 0), 0)),
  };
}

// ---------------------------------------------------------------------------
// Posteo de un asiento existente
// ---------------------------------------------------------------------------

export interface ContextoAuditoria {
  /** Datos extra que se agregan al payload del evento `journal_posted`. */
  payload?: Record<string, unknown>;
  entityType?: string | null;
  entityId?: string | null;
}

/**
 * Contabiliza (draft -> posted) un asiento existente.
 *
 * @throws si el asiento no existe, está reversado, no cuadra, tiene menos de 2 partidas o su
 *         período fiscal está cerrado.
 */
export async function postearAsiento(params: {
  entryId: string;
  userId?: string;
  contexto?: ContextoAuditoria;
}): Promise<ResultadoPosteo> {
  if (!params.entryId) throw new Error('Falta el asiento a contabilizar.');
  const sb = getSupabase();

  const { data: entry, error } = await sb
    .from('journal_entries')
    .select(
      'id, organization_id, legal_entity_id, fiscal_period_id, entry_number, entry_type, status'
    )
    .eq('id', params.entryId)
    .maybeSingle();
  if (error) throw new Error(`Leyendo la póliza: ${error.message}`);
  if (!entry) throw new Error('No se encontró la póliza a contabilizar.');

  const entryType = String(entry.entry_type) as TipoAsiento;
  const entryNumber = Number(entry.entry_number);
  const fiscalPeriodId = String(entry.fiscal_period_id);
  const resumen = await resumenAsiento(params.entryId);

  if (String(entry.status) === 'posted') {
    return {
      entry_id: params.entryId,
      entry_number: entryNumber,
      entry_type: entryType,
      fiscal_period_id: fiscalPeriodId,
      status: 'posted',
      ya_estaba_contabilizada: true,
      lineas: resumen.lineas,
      total_debe: resumen.total_debe,
      total_haber: resumen.total_haber,
      advertencias: [],
    };
  }
  if (String(entry.status) === 'reversed') {
    throw new Error('La póliza está reversada: no se puede volver a contabilizar.');
  }

  const lineas = await sb
    .from('journal_lines')
    .select('debit, credit, account_id')
    .eq('journal_entry_id', params.entryId);
  if (lineas.error) throw new Error(`Leyendo las partidas: ${lineas.error.message}`);
  validarLineasAsiento(
    (lineas.data ?? []).map((l) => ({
      cuenta: String(l.account_id),
      nombre: '',
      debe: Number(l.debit ?? 0),
      haber: Number(l.credit ?? 0),
    }))
  );

  await verificarPeriodoAbierto(fiscalPeriodId);
  const userId = await usuarioId(params.userId);
  const ahora = new Date().toISOString();

  const { data: actualizadas, error: errUpdate } = await sb
    .from('journal_entries')
    .update({ status: 'posted', posted_at: ahora, posted_by: userId })
    .eq('id', params.entryId)
    .eq('status', 'draft')
    .select('id');
  if (errUpdate) {
    throw new Error(`No se pudo contabilizar la póliza: ${errUpdate.message}`);
  }
  if ((actualizadas ?? []).length === 0) {
    // Otro proceso la contabilizó entre la lectura y la escritura: se reporta idempotente.
    return {
      entry_id: params.entryId,
      entry_number: entryNumber,
      entry_type: entryType,
      fiscal_period_id: fiscalPeriodId,
      status: 'posted',
      ya_estaba_contabilizada: true,
      lineas: resumen.lineas,
      total_debe: resumen.total_debe,
      total_haber: resumen.total_haber,
      advertencias: ['La póliza fue contabilizada por otro proceso durante el posteo.'],
    };
  }

  const advertencias: string[] = [];
  const auditoria = await registrarDecisionAudit({
    organizationId: String(entry.organization_id),
    legalEntityId: String(entry.legal_entity_id),
    eventType: 'journal_posted',
    entityType: params.contexto?.entityType ?? 'journal_entry',
    entityId: params.contexto?.entityId ?? params.entryId,
    payload: {
      entry_id: params.entryId,
      entry_number: entryNumber,
      entry_type: entryType,
      fiscal_period_id: fiscalPeriodId,
      total_debe: resumen.total_debe,
      total_haber: resumen.total_haber,
      lineas: resumen.lineas,
      ...(params.contexto?.payload ?? {}),
    },
  });
  if (!auditoria.ok) advertencias.push(`El posteo no se pudo auditar: ${auditoria.error}`);

  return {
    entry_id: params.entryId,
    entry_number: entryNumber,
    entry_type: entryType,
    fiscal_period_id: fiscalPeriodId,
    status: 'posted',
    ya_estaba_contabilizada: false,
    lineas: resumen.lineas,
    total_debe: resumen.total_debe,
    total_haber: resumen.total_haber,
    advertencias,
  };
}

// ---------------------------------------------------------------------------
// Contabilización de una póliza importada (CONTPAQi)
// ---------------------------------------------------------------------------

interface PolizaImportada {
  id: string;
  organization_id: string;
  legal_entity_id: string;
  fecha: string;
  folio: string | null;
  clase: string | null;
  concepto: string;
  total_debe: number;
  total_haber: number;
  cuadra: boolean;
  diferencia: number;
  journal_entry_id: string | null;
}

interface LineaImportada {
  numero: number;
  cuenta: string;
  nombre: string;
  debe: number;
  haber: number;
}

interface CuentaCatalogo {
  id: string;
  codigo: string;
  nombre: string;
  tipo: string;
}

async function leerPolizaImportada(polizaId: string): Promise<PolizaImportada> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('journal_imports')
    .select(
      'id, organization_id, legal_entity_id, fecha, folio, clase, concepto, total_debe, total_haber, cuadra, diferencia, journal_entry_id'
    )
    .eq('id', polizaId)
    .maybeSingle();
  if (error) throw new Error(`Leyendo la póliza importada: ${error.message}`);
  if (!data) throw new Error('No se encontró la póliza importada.');
  return {
    id: String(data.id),
    organization_id: String(data.organization_id),
    legal_entity_id: String(data.legal_entity_id),
    fecha: String(data.fecha),
    folio: data.folio === null ? null : String(data.folio),
    clase: data.clase === null ? null : String(data.clase),
    concepto: String(data.concepto),
    total_debe: Number(data.total_debe ?? 0),
    total_haber: Number(data.total_haber ?? 0),
    cuadra: Boolean(data.cuadra),
    diferencia: Number(data.diferencia ?? 0),
    journal_entry_id: data.journal_entry_id === null ? null : String(data.journal_entry_id),
  };
}

async function leerLineasImportadas(polizaId: string): Promise<LineaImportada[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('journal_import_lines')
    .select('numero, cuenta, concepto, debe, haber')
    .eq('journal_import_id', polizaId)
    .order('numero', { ascending: true });
  if (error) throw new Error(`Leyendo los movimientos de la póliza: ${error.message}`);
  return (data ?? []).map((l) => ({
    numero: Number(l.numero),
    cuenta: String(l.cuenta),
    nombre: String(l.concepto ?? ''),
    debe: Number(l.debe ?? 0),
    haber: Number(l.haber ?? 0),
  }));
}

async function leerCatalogo(legalEntityId: string): Promise<CuentaCatalogo[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('chart_of_accounts')
    .select('id, account_code, account_name, account_type')
    .eq('legal_entity_id', legalEntityId);
  if (error) throw new Error(`Leyendo el catálogo contable: ${error.message}`);
  return (data ?? []).map((c) => ({
    id: String(c.id),
    codigo: String(c.account_code),
    nombre: String(c.account_name),
    tipo: String(c.account_type),
  }));
}

/**
 * Resuelve cada cuenta de la póliza contra el catálogo: primero por código exacto, después
 * por nombre normalizado. No adivina por posición: una cuenta mal asignada produce una
 * póliza contablemente falsa.
 */
function mapearCuentas(
  lineas: LineaImportada[],
  catalogo: CuentaCatalogo[]
): { mapa: Map<string, CuentaCatalogo>; faltantes: CuentaFaltante[] } {
  const porCodigo = new Map(catalogo.map((c) => [c.codigo.trim(), c]));
  const porNombre = new Map(catalogo.map((c) => [normalizarNombre(c.nombre), c]));
  const mapa = new Map<string, CuentaCatalogo>();
  const faltantes: CuentaFaltante[] = [];
  const yaFaltante = new Set<string>();

  for (const linea of lineas) {
    const codigo = linea.cuenta.trim();
    let cuenta = porCodigo.get(codigo);
    if (!cuenta) {
      const porNombreLinea = porNombre.get(normalizarNombre(linea.nombre));
      if (porNombreLinea) cuenta = porNombreLinea;
    }
    if (cuenta) {
      mapa.set(codigo, cuenta);
      continue;
    }
    if (!yaFaltante.has(codigo)) {
      yaFaltante.add(codigo);
      faltantes.push({
        codigo,
        nombre: linea.nombre || `Cuenta ${codigo}`,
        tipo_inferido: inferirTipoCuenta(codigo),
      });
    }
  }
  return { mapa, faltantes };
}

/** Crea las cuentas faltantes con el nombre de la póliza y el tipo inferido. */
async function crearCuentasFaltantes(params: {
  organizationId: string;
  legalEntityId: string;
  faltantes: CuentaFaltante[];
}): Promise<void> {
  const sb = getSupabase();
  if (params.faltantes.length === 0) return;
  const filas = params.faltantes.map((c) => ({
    organization_id: params.organizationId,
    legal_entity_id: params.legalEntityId,
    account_code: c.codigo,
    account_name: c.nombre,
    account_type: c.tipo_inferido,
    sat_grouping_code: null,
    is_active: true,
  }));
  const { error } = await sb
    .from('chart_of_accounts')
    .upsert(filas, { onConflict: 'legal_entity_id,account_code', ignoreDuplicates: true });
  if (error) throw new Error(`Creando las cuentas faltantes: ${error.message}`);
}

async function siguienteNumeroAsiento(
  legalEntityId: string,
  entryType: TipoAsiento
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

/**
 * Convierte una póliza importada en asiento contable y la contabiliza.
 *
 * @param crearCuentasFaltantes Si es false (por defecto) y faltan cuentas, lanza
 *        `CuentasFaltantesError` con la lista. Si es true, las crea y continúa.
 */
export async function contabilizarPolizaImportada(params: {
  polizaId: string;
  crearCuentasFaltantes?: boolean;
  userId?: string;
}): Promise<ResultadoContabilizacion> {
  if (!params.polizaId) throw new Error('Falta la póliza a contabilizar.');
  const sb = getSupabase();
  const poliza = await leerPolizaImportada(params.polizaId);

  // Idempotencia: ya contabilizada.
  if (poliza.journal_entry_id) {
    const resumen = await resumenAsiento(poliza.journal_entry_id);
    const { data: entry } = await sb
      .from('journal_entries')
      .select('entry_number, entry_type, fiscal_period_id')
      .eq('id', poliza.journal_entry_id)
      .maybeSingle();
    return {
      poliza_id: poliza.id,
      journal_entry_id: poliza.journal_entry_id,
      entry_id: poliza.journal_entry_id,
      entry_number: Number(entry?.entry_number ?? 0),
      entry_type: String(entry?.entry_type ?? 'diario') as TipoAsiento,
      fiscal_period_id: String(entry?.fiscal_period_id ?? ''),
      fecha: poliza.fecha,
      concepto: poliza.concepto,
      status: 'posted',
      ya_estaba_contabilizada: true,
      lineas: resumen.lineas,
      total_debe: resumen.total_debe,
      total_haber: resumen.total_haber,
      cuentas_creadas: [],
      advertencias: [],
    };
  }

  const lineas = await leerLineasImportadas(poliza.id);
  const validacion = validarLineasAsiento(
    lineas.map((l) => ({ cuenta: l.cuenta, nombre: l.nombre, debe: l.debe, haber: l.haber }))
  );

  // Período fiscal: se obtiene o crea ANTES de escribir, y se rechaza si está cerrado.
  const { data: periodoId, error: errPeriodo } = await sb.rpc('get_or_create_fiscal_period', {
    p_organization_id: poliza.organization_id,
    p_legal_entity_id: poliza.legal_entity_id,
    p_fecha: poliza.fecha,
  });
  if (errPeriodo || !periodoId) {
    throw new Error(`No se pudo obtener el período fiscal: ${errPeriodo?.message ?? 'sin id'}`);
  }
  const fiscalPeriodId = String(periodoId);
  await verificarPeriodoAbierto(fiscalPeriodId);

  // Cuentas: código exacto, luego nombre; nunca por posición.
  let catalogo = await leerCatalogo(poliza.legal_entity_id);
  let { mapa, faltantes } = mapearCuentas(lineas, catalogo);
  const cuentasCreadas: CuentaFaltante[] = [];
  if (faltantes.length > 0) {
    if (!params.crearCuentasFaltantes) {
      throw new CuentasFaltantesError(faltantes);
    }
    await crearCuentasFaltantes({
      organizationId: poliza.organization_id,
      legalEntityId: poliza.legal_entity_id,
      faltantes,
    });
    cuentasCreadas.push(...faltantes);
    catalogo = await leerCatalogo(poliza.legal_entity_id);
    const remapeo = mapearCuentas(lineas, catalogo);
    mapa = remapeo.mapa;
    if (remapeo.faltantes.length > 0) {
      throw new CuentasFaltantesError(remapeo.faltantes);
    }
  }

  const { entry_type: entryType, sat_poliza_type: satType } = mapearClasePoliza(poliza.clase);
  const userId = await usuarioId(params.userId);
  const entryId = generarUuid();
  const conceptoCorto = poliza.folio ? `CONTPAQi ${poliza.folio}` : 'CONTPAQi';
  const concepto = `Póliza ${conceptoCorto} — ${poliza.concepto}`.slice(0, 400);

  // El número de póliza es único por (entidad, tipo). Se reintenta si otro proceso tomó
  // el número entre el cálculo y la inserción (23505).
  let insertada = false;
  let ultimoError: string | null = null;
  for (let intento = 0; intento < 3 && !insertada; intento++) {
    const numero = await siguienteNumeroAsiento(poliza.legal_entity_id, entryType);
    const payloadEntry = {
      id: entryId,
      organization_id: poliza.organization_id,
      legal_entity_id: poliza.legal_entity_id,
      fiscal_period_id: fiscalPeriodId,
      entry_number: numero,
      entry_date: poliza.fecha,
      entry_type: entryType,
      sat_poliza_type: satType,
      concept: concepto,
      status: 'draft',
      created_by: userId,
    };
    const { error: errInsert } = await conCompatSatPolizaType(
      () => sb.from('journal_entries').insert(payloadEntry),
      () => sb.from('journal_entries').insert(sinCampoSatPolizaType(payloadEntry)),
    );
    if (!errInsert) {
      insertada = true;
      break;
    }
    ultimoError = errInsert.message;
    if (!/duplicate key|23505/i.test(errInsert.message + String(errInsert.code ?? ''))) break;
  }
  if (!insertada) {
    throw new Error(`Creando el asiento de la póliza: ${ultimoError ?? 'error desconocido'}`);
  }

  const filasLinea = lineas.map((l, i) => {
    const cuenta = mapa.get(l.cuenta.trim());
    // mapa ya se validó completo; el guardia evita un no-null silencioso.
    if (!cuenta) throw new CuentasFaltantesError([{ codigo: l.cuenta, nombre: l.nombre, tipo_inferido: inferirTipoCuenta(l.cuenta) }]);
    return {
      organization_id: poliza.organization_id,
      legal_entity_id: poliza.legal_entity_id,
      journal_entry_id: entryId,
      account_id: cuenta.id,
      concept: (l.nombre || poliza.concepto).slice(0, 200),
      debit: l.debe,
      credit: l.haber,
      line_number: i + 1,
    };
  });

  const { error: errLineas } = await sb.from('journal_lines').insert(filasLinea);
  if (errLineas) {
    await borrarAsientoSinEfecto(entryId);
    throw new Error(`Guardando las partidas del asiento: ${errLineas.message}`);
  }

  let posteo: ResultadoPosteo;
  try {
    posteo = await postearAsiento({
      entryId,
      userId,
      contexto: {
        entityType: 'journal_import',
        entityId: poliza.id,
        payload: {
          source: 'contpaqi',
          poliza_id: poliza.id,
          folio: poliza.folio,
          concepto: poliza.concepto,
          cuentas_creadas: cuentasCreadas.map((c) => c.codigo),
          cuadra: poliza.cuadra,
          diferencia_declarada: poliza.diferencia,
        },
      },
    });
  } catch (e) {
    await borrarAsientoSinEfecto(entryId);
    throw e;
  }

  const { error: errLink } = await sb
    .from('journal_imports')
    .update({ journal_entry_id: entryId, updated_at: new Date().toISOString() })
    .eq('id', poliza.id);
  if (errLink) {
    // Sin el vínculo se perdería la idempotencia: se deshace el asiento para no dejar un
    // duplicado huérfano la próxima vez que se intente.
    await borrarAsientoSinEfecto(entryId);
    throw new Error(`Enlazando la póliza con su asiento: ${errLink.message}`);
  }

  return {
    poliza_id: poliza.id,
    journal_entry_id: entryId,
    entry_id: entryId,
    entry_number: posteo.entry_number,
    entry_type: posteo.entry_type,
    fiscal_period_id: fiscalPeriodId,
    fecha: poliza.fecha,
    concepto,
    status: 'posted',
    ya_estaba_contabilizada: false,
    lineas: posteo.lineas,
    total_debe: validacion.total_debe,
    total_haber: validacion.total_haber,
    cuentas_creadas: cuentasCreadas,
    advertencias: posteo.advertencias,
  };
}
