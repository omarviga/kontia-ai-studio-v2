// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Paquete mensual SAT (ensamblado)
 * ---------------------------------------------------------------------------
 * Punto único de lectura para la vista «Paquete mensual» (alcance 2026-12-04):
 * junta la declaración (IVA/ISR), la DIOT, el Anexo 24, las obligaciones y el
 * estado de la nómina DEL MISMO período y la MISMA entidad, y calcula si el
 * paquete está «listo» (consistencia §4.2 del alcance).
 *
 * No reescribe el cálculo, la DIOT ni el Anexo 24: los consume.
 * KONTIA sugiere; el contador confirma. Nada se presenta al SAT (ADR-001).
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  conCompatSatPolizaType,
  resolverSatPolizaTypeOpcional,
} from './contabilidad/journalPolizaCompat';
import {
  calcularIvaSugerido,
  calcularIsrSugerido,
  calcularCoeficienteUtilidad,
  obtenerSaldoAFavorIvaAnterior,
  type CalculoIva,
  type CalculoIsr,
  type CoeficienteUtilidad,
  type CuentaFiscal,
} from './calculoImpuestosService';
import {
  construirDiot,
  resumenDiot,
  validarArchivoDiot,
  type CfdiParaDiot,
  type FilaDiot,
} from './diotService';
import type * as xmlAnexo24 from './anexo24Service';
import {
  prepararPaquete,
  type ArchivoContable,
  type OpcionesPaquete,
  type SnapshotContable,
  type TipoArchivoSat,
} from './contabilidad/paqueteAnexo24';
import { listarObligaciones, resumenObligaciones, type ObligacionRow, type ResumenObligaciones } from './obligacionesService';

export interface PaqueteMensual {
  encabezado: {
    legalEntityId: string;
    rfc: string;
    nombre: string;
    regimen: string;
    anio: number;
    mes: number;
    periodoId: string | null;
    periodoEstado: string;
  };
  declaracion: { iva: CalculoIva | null; isr: CalculoIsr | null; advertencias: string[] };
  diot: { filas: FilaDiot[]; resumen: ReturnType<typeof resumenDiot>; validacion: { valido: boolean; errores: string[] } };
  anexo24: { archivos: ArchivoContable[]; errores: string[]; cuentas: number; polizas: number };
  obligaciones: { rows: ObligacionRow[]; resumen: ResumenObligaciones };
  nomina: { estado: string };
  conciliacionRetIva?: {
    retenidoDiot: number;
    retenidoIvaRecibidos: number;
    obligacionRetIva: number | null;
  };
  /** true si todas las piezas son del mismo período/entidad y la balanza cuadra. */
  listo: boolean;
  /** Motivos por los que el paquete no está listo (vacío = listo). */
  razones: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Rango del mes en UTC con límite superior exclusivo (`< inicio del mes siguiente`)
 * para no excluir CFDI del último día que incluyan hora (`issue_date` timestamp).
 */
export function rangoMesPaquete(
  anio: number,
  mes: number
): { desde: string; hasta: string; inicioIso: string; finExclusivoIso: string } {
  const mm = String(mes).padStart(2, '0');
  const ultimoDia = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
  const inicioIso = new Date(Date.UTC(anio, mes - 1, 1)).toISOString();
  const finExclusivoIso = new Date(Date.UTC(anio, mes, 1)).toISOString();
  return {
    desde: `${anio}-${mm}-01`,
    hasta: `${anio}-${mm}-${String(ultimoDia).padStart(2, '0')}`,
    inicioIso,
    finExclusivoIso,
  };
}

/**
 * Filtra únicamente los CFDI recibidos por la entidad (`receiver_rfc === rfcEntidad`)
 * excluyendo facturas emitidas por la propia empresa antes de construir la DIOT.
 */
export function filtrarCfdisRecibidosParaDiot<
  T extends { issuer_rfc?: unknown; receiver_rfc?: unknown }
>(cfdis: T[], rfcEntidad: string): T[] {
  const rfcPropio = String(rfcEntidad ?? '').trim().toUpperCase();
  if (!rfcPropio) return [];
  return cfdis.filter((c) => {
    const receptor = String(c.receiver_rfc ?? '').trim().toUpperCase();
    const emisor = String(c.issuer_rfc ?? '').trim().toUpperCase();
    return receptor === rfcPropio && emisor !== rfcPropio;
  });
}

/**
 * Concilia el IVA retenido a proveedores reportado en la DIOT (campo 48) contra:
 *   1. La suma de `ret_iva` en CFDI recibidos tipo I vigentes del período.
 *   2. El importe de la obligación `retenciones_iva` (si existe presentada o calculada).
 *
 * NO se compara contra `iva.retenidoCentavos`, ya que esa cuenta representa el
 * IVA que los clientes le retuvieron a la empresa (activo acreditable opuesto).
 */
export function conciliarRetencionIvaDiot(params: {
  diotFilas: Array<{ retIvaRetenido?: number }>;
  cfdisRecibidos: Array<{ cfdi_type?: unknown; sat_status?: unknown; ret_iva?: unknown }>;
  obligaciones: Array<{
    obligationKey: string;
    presentedAmount?: number | string | null;
    calculatedAmount?: number | string | null;
  }>;
}): {
  retenidoDiot: number;
  retenidoIvaRecibidos: number;
  obligacionRetIva: number | null;
  razones: string[];
} {
  const retenidoDiot = r2(
    params.diotFilas.reduce((s, f) => s + Number(f.retIvaRetenido ?? 0), 0)
  );
  const retenidoIvaRecibidos = r2(
    params.cfdisRecibidos
      .filter(
        (c) =>
          String(c.cfdi_type ?? '').trim().toUpperCase() === 'I' &&
          String(c.sat_status ?? '').trim().toLowerCase() === 'vigente'
      )
      .reduce((s, c) => s + Number(c.ret_iva ?? 0), 0)
  );
  const obRetIva = params.obligaciones.find((o) => o.obligationKey === 'retenciones_iva');
  const montoObRaw =
    obRetIva && obRetIva.presentedAmount !== null && obRetIva.presentedAmount !== undefined && obRetIva.presentedAmount !== ''
      ? obRetIva.presentedAmount
      : obRetIva && obRetIva.calculatedAmount !== null && obRetIva.calculatedAmount !== undefined && obRetIva.calculatedAmount !== ''
        ? obRetIva.calculatedAmount
        : null;
  const obligacionRetIva = montoObRaw === null ? null : r2(Number(montoObRaw));

  // La DIOT exige pesos enteros por RFC (CFF art. 20, función `entero` de diotService),
  // por lo que cada fila puede diferir hasta ±$0.50 respecto al importe exacto en centavos.
  const tolerancia =
    params.diotFilas.length > 0 ? Math.max(0.5, params.diotFilas.length * 0.5) + 0.01 : 0.01;

  const razones: string[] = [];
  if (Math.abs(retenidoDiot - retenidoIvaRecibidos) > tolerancia) {
    razones.push(
      `La retención de IVA no coincide: DIOT ${retenidoDiot.toFixed(2)} vs CFDI recibidos vigentes ${retenidoIvaRecibidos.toFixed(2)}.`
    );
  }
  if (obligacionRetIva !== null && Math.abs(retenidoDiot - obligacionRetIva) > tolerancia) {
    razones.push(
      `La retención de IVA no coincide: DIOT ${retenidoDiot.toFixed(2)} vs obligación retenciones_iva ${obligacionRetIva.toFixed(2)}.`
    );
  }
  return { retenidoDiot, retenidoIvaRecibidos, obligacionRetIva, razones };
}

export async function cargarPaqueteMensual(entrada: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  mes: number;
  /** Tipos de archivo Anexo 24 a generar (por defecto `['CT', 'BN']`). */
  tiposAnexo24?: TipoArchivoSat[];
  /** Tipo de solicitud del SAT para `PL`/`XC`/`XF` (`AF`, `FC`, `DE`, `CO`). */
  tipoSolicitud?: xmlAnexo24.TipoSolicitud;
  /** Número de orden de la solicitud del SAT (el que asigna el portal). */
  numOrden?: string;
  /** Número de trámite para solicitudes `DE`/`CO`. */
  numTramite?: string;
  /** Fecha de modificación para balanza complementaria (`BC`). */
  fechaModificacion?: string;
  /** Coeficiente de utilidad capturado a mano por el contador (si no hay año anterior). */
  coeficienteAjustado?: number;
}): Promise<PaqueteMensual> {
  const sb = getSupabase();
  const {
    organizationId,
    legalEntityId,
    anio,
    mes,
    numOrden,
    numTramite,
    fechaModificacion,
    tipoSolicitud,
    tiposAnexo24,
  } = entrada;
  const { hasta, inicioIso, finExclusivoIso } = rangoMesPaquete(anio, mes);
  const razones: string[] = [];

  // 1. Entidad y período (la misma fuente para todas las piezas).
  const [{ data: entidad }, { data: periodo }] = await Promise.all([
    sb.from('legal_entities').select('id, rfc, legal_name, tax_regime').eq('id', legalEntityId).maybeSingle(),
    sb
      .from('fiscal_periods')
      .select('id, status')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .eq('fiscal_year', anio)
      .eq('month', mes)
      .maybeSingle(),
  ]);
  if (!entidad) throw new Error('La entidad no existe o no pertenece a la organización.');
  if (!periodo) razones.push(`No hay período fiscal ${anio}-${String(mes).padStart(2, '0')} registrado.`);
  else if (periodo.status !== 'open') razones.push(`El período fiscal está «${periodo.status}»: ábrelo para preparar el paquete.`);

  // 2. Balanza del período: pólizas contabilizadas + sus partidas + cuentas.
  const [{ data: polizas }, { data: cuentas }] = await Promise.all([
    periodo
      ? conCompatSatPolizaType(
          () =>
            sb
              .from('journal_entries')
              .select('id, entry_date, entry_number, sat_poliza_type, concept, status')
              .eq('organization_id', organizationId)
              .eq('legal_entity_id', legalEntityId)
              .eq('fiscal_period_id', String(periodo.id))
              .eq('status', 'posted'),
          () =>
            sb
              .from('journal_entries')
              .select('id, entry_date, entry_number, entry_type, concept, status')
              .eq('organization_id', organizationId)
              .eq('legal_entity_id', legalEntityId)
              .eq('fiscal_period_id', String(periodo.id))
              .eq('status', 'posted'),
        )
      : Promise.resolve({ data: [] as Array<Record<string, unknown>>, error: null }),
    sb
      .from('chart_of_accounts')
      .select('id, account_code, account_name, account_type, sat_grouping_code, tax_role, is_active, parent_account_id')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId),
  ]);
  const polizaIds = (polizas ?? []).map((p) => String(p.id));
  const { data: lineas } = polizaIds.length
    ? await sb
        .from('journal_lines')
        .select('journal_entry_id, line_number, account_id, debit, credit, concept, uuid_cfdi, rfc')
        .in('journal_entry_id', polizaIds)
    : { data: [] as Array<Record<string, unknown>> };

  const cuentaPorId = new Map((cuentas ?? []).map((c) => [String(c.id), c]));
  const acumulado = new Map<string, { cargos: number; abonos: number }>();
  for (const l of lineas ?? []) {
    const id = String(l.account_id);
    const prev = acumulado.get(id) ?? { cargos: 0, abonos: 0 };
    prev.cargos = r2(prev.cargos + Number(l.debit ?? 0));
    prev.abonos = r2(prev.abonos + Number(l.credit ?? 0));
    acumulado.set(id, prev);
  }
  const balanza: CuentaFiscal[] = (cuentas ?? []).map((c) => {
    const a = acumulado.get(String(c.id));
    return {
      code: String(c.account_code),
      name: String(c.account_name),
      accountType: c.account_type === null ? null : String(c.account_type),
      satGroupingCode: c.sat_grouping_code === null ? null : String(c.sat_grouping_code),
      taxRole: c.tax_role === null ? null : String(c.tax_role),
      cargos: a?.cargos ?? 0,
      abonos: a?.abonos ?? 0,
      saldoFinal: r2((a?.cargos ?? 0) - (a?.abonos ?? 0)),
    };
  });

  const totalDebe = r2(balanza.reduce((s, c) => s + (c.cargos ?? 0), 0));
  const totalHaber = r2(balanza.reduce((s, c) => s + (c.abonos ?? 0), 0));
  if (Math.abs(totalDebe - totalHaber) > 0.005) {
    razones.push(`La balanza no cuadra: debe ${totalDebe.toFixed(2)} vs haber ${totalHaber.toFixed(2)}.`);
  }

  // 3. CFDI del período (rango UTC exclusivo para incluir todo el último día del mes).
  const { data: cfdis } = await sb
    .from('cfdi_documents')
    .select('uuid, cfdi_type, sat_status, issue_date, issuer_rfc, issuer_name, receiver_rfc, subtotal_amount, discount_amount, ieps_amount, iva_base, iva_amount, ret_iva, ret_isr, total_amount, currency, payment_method, payment_form')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .gte('issue_date', inicioIso)
    .lt('issue_date', finExclusivoIso);

  const cfdisRecibidos = filtrarCfdisRecibidosParaDiot(cfdis ?? [], String(entidad.rfc ?? ''));
  const paraDiot: CfdiParaDiot[] = cfdisRecibidos.map((c) => ({
    uuid: String(c.uuid),
    tipo: String(c.cfdi_type ?? ''),
    estatusSat: String(c.sat_status ?? ''),
    fecha: String(c.issue_date ?? '').slice(0, 10),
    emisorRfc: String(c.issuer_rfc ?? ''),
    emisorNombre: String(c.issuer_name ?? ''),
    subtotal: Number(c.subtotal_amount ?? 0),
    descuento: Number(c.discount_amount ?? 0),
    ieps: Number(c.ieps_amount ?? 0),
    ivaBase: c.iva_base == null ? undefined : Number(c.iva_base),
    iva: Number(c.iva_amount ?? 0),
    retencionIva: Number(c.ret_iva ?? 0),
    retencionIsr: Number(c.ret_isr ?? 0),
  }));

  // 4. Declaración: IVA desde la balanza + saldo a favor del mes anterior + ISR.
  // El saldo a favor del mes anterior se acredita en este mes (primer mes: 0).
  const saldoAFavorAnterior = await obtenerSaldoAFavorIvaAnterior({
    organizationId,
    legalEntityId,
    anio,
    mes,
  });
  const iva = calcularIvaSugerido({ filas: balanza, saldoAFavorAnteriorCentavos: saldoAFavorAnterior });
  const ingresosMesCentavos = Math.round(
    balanza
      .filter((c) => String(c.accountType ?? '').toLowerCase() === 'revenue')
      .reduce((s, c) => s + (c.abonos ?? 0) - (c.cargos ?? 0), 0) * 100
  );

  // El coeficiente del ISR (LISR art. 14) es del EJERCICIO ANTERIOR (ingresos y
  // deducciones del año pasado), NUNCA del mes en curso. Si no hay datos del año
  // anterior, calcularCoeficienteUtilidad devuelve coeficiente null con
  // advertencia y el contador lo captura a mano (coeficienteAjustado).
  const { data: periodosPrevios } = await sb
    .from('fiscal_periods')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .eq('fiscal_year', anio - 1);
  const idsPrevios = (periodosPrevios ?? []).map((p) => String(p.id));
  const { data: polizasPrevias } = idsPrevios.length
    ? await sb.from('journal_entries').select('id').in('fiscal_period_id', idsPrevios).eq('status', 'posted')
    : { data: [] as Array<{ id: string }> };
  const idsPolizasPrevias = (polizasPrevias ?? []).map((p) => String(p.id));
  const { data: lineasPrevias } = idsPolizasPrevias.length
    ? await sb
        .from('journal_lines')
        .select('account_id, debit, credit')
        .in('journal_entry_id', idsPolizasPrevias)
    : { data: [] as Array<{ account_id: string; debit: number | string; credit: number | string }> };
  let ingresosPrevios = 0;
  let deduccionesPrevias = 0;
  for (const l of lineasPrevias ?? []) {
    const cuenta = cuentaPorId.get(String(l.account_id));
    const tipo = String(cuenta?.account_type ?? '').toLowerCase();
    const d = Number(l.debit ?? 0);
    const h = Number(l.credit ?? 0);
    if (tipo === 'revenue') ingresosPrevios += h - d;
    else if (tipo === 'expense' || tipo === 'cost') deduccionesPrevias += d - h;
  }
  const anioAnterior: CoeficienteUtilidad = calcularCoeficienteUtilidad({
    ingresosCentavos: Math.round(ingresosPrevios * 100),
    deduccionesCentavos: Math.round(deduccionesPrevias * 100),
  });
  const isr = calcularIsrSugerido({
    anioAnterior,
    ingresosMesCentavos,
    coeficienteAjustado: entrada.coeficienteAjustado ?? null,
  });

  // 5. DIOT (CFDI recibidos del período).
  const diot = construirDiot(paraDiot, { rfcReceptor: String(entidad.rfc ?? '') });
  const diotFilas: FilaDiot[] = diot.filas;
  const diotResumen = resumenDiot(diotFilas);
  const diotValidacion = validarArchivoDiot(diotFilas);

  // 6. Anexo 24: genera los tipos solicitados (CT/BN por defecto; soporta BC/PL/XC/XF).
  const snapshot: SnapshotContable = {
    entity: { id: legalEntityId, organization_id: organizationId, rfc: String(entidad.rfc ?? '') },
    period: `${anio}-${String(mes).padStart(2, '0')}-01`,
    version: '1.3',
    accounts: (cuentas ?? [])
      .filter((c) => c.is_active !== false)
      .map((c) => ({
        id: String(c.id),
        account_code: String(c.account_code),
        account_name: String(c.account_name),
        account_type: String(c.account_type ?? ''),
        sat_grouping_code: String(c.sat_grouping_code ?? ''),
        parent_account_id: c.parent_account_id ? String(c.parent_account_id) : null,
      })),
    // Solo las pólizas contabilizadas (POSTED) van al Anexo 24: un borrador o
    // una póliza aprobada pero no contabilizada NO debe declararse al SAT.
    entries: (polizas ?? [])
      .filter((p) => String((p as { status?: unknown }).status ?? '').toUpperCase() === 'POSTED')
      .map((p) => ({
        id: String(p.id),
        entry_date: String(p.entry_date ?? '').slice(0, 10),
        entry_number: Number(p.entry_number ?? 0),
        sat_poliza_type: resolverSatPolizaTypeOpcional(p as Record<string, unknown>) ?? '',
        concept: String(p.concept ?? ''),
        status: String(p.status ?? ''),
      })),
    lines: (lineas ?? []).map((l) => ({
      journal_entry_id: String(l.journal_entry_id),
      line_number: Number(l.line_number ?? 0),
      account_id: String(l.account_id),
      debit: String(l.debit ?? '0'),
      credit: String(l.credit ?? '0'),
      concept: l.concept === null || l.concept === undefined ? undefined : String(l.concept),
      uuid_cfdi: l.uuid_cfdi ? String(l.uuid_cfdi) : undefined,
      rfc: l.rfc ? String(l.rfc) : undefined,
    })),
    cfdis: (cfdis ?? []).map((c) => ({
      uuid: String(c.uuid),
      total_amount: String(c.total_amount ?? '0'),
      issuer_rfc: String(c.issuer_rfc ?? ''),
      receiver_rfc: String(c.receiver_rfc ?? ''),
      payment_form: c.payment_form ? String(c.payment_form) : undefined,
      currency: String(c.currency ?? 'MXN'),
    })),
  };
  const opcionesAnexo: OpcionesPaquete = {
    tipos: tiposAnexo24 && tiposAnexo24.length > 0 ? tiposAnexo24 : ['CT', 'BN'],
    tipoSolicitud: tipoSolicitud ?? (numOrden ? 'AF' : numTramite ? 'DE' : undefined),
    numOrden,
    numTramite,
    fechaModificacion,
  };
  const anexo = prepararPaquete(snapshot, opcionesAnexo);

  // 7. Obligaciones del mes (601 y retenciones; la nómina va por su carril).
  const obligaciones = await listarObligaciones({ organizationId, legalEntityId, anio, mes });
  const obligacionesResumen = resumenObligaciones(obligaciones, hasta);

  // 8. Nómina: solo estado y enlace (sin construir nada nuevo, §4.1.6).
  const cfdisNomina = (cfdis ?? []).filter((c) => String(c.cfdi_type ?? '').toUpperCase() === 'N').length;

  // 9. Consistencia: IVA retenido a proveedores (DIOT campo 48) vs CFDI recibidos vigentes
  // y obligación `retenciones_iva` (NO contra `iva.retenidoCentavos`, que es IVA retenido a la empresa).
  const conciliacionRetIva = conciliarRetencionIvaDiot({
    diotFilas,
    cfdisRecibidos,
    obligaciones,
  });
  razones.push(...conciliacionRetIva.razones);

  return {
    encabezado: {
      legalEntityId,
      rfc: String(entidad.rfc ?? ''),
      nombre: String(entidad.legal_name ?? ''),
      regimen: String(entidad.tax_regime ?? ''),
      anio,
      mes,
      periodoId: periodo ? String(periodo.id) : null,
      periodoEstado: periodo ? String(periodo.status) : 'sin_periodo',
    },
    declaracion: { iva, isr, advertencias: [...iva.advertencias, ...isr.advertencias] },
    diot: { filas: diotFilas, resumen: diotResumen, validacion: diotValidacion },
    anexo24: {
      archivos: anexo.archivos,
      errores: anexo.errores ?? [],
      cuentas: balanza.filter((c) => (c.cargos ?? 0) > 0 || (c.abonos ?? 0) > 0).length,
      polizas: polizaIds.length,
    },
    obligaciones: { rows: obligaciones, resumen: obligacionesResumen },
    nomina: {
      estado: cfdisNomina > 0 ? `${cfdisNomina} CFDI de nómina en el período` : 'Sin CFDI de nómina en el período (Chekador externo)',
    },
    conciliacionRetIva: {
      retenidoDiot: conciliacionRetIva.retenidoDiot,
      retenidoIvaRecibidos: conciliacionRetIva.retenidoIvaRecibidos,
      obligacionRetIva: conciliacionRetIva.obligacionRetIva,
    },
    listo: razones.length === 0,
    razones,
  };
}
