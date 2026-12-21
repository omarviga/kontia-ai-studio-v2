// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Pólizas contables: importación y cruce con nómina
 * ---------------------------------------------------------------------------
 * PREGUNTA QUE RESPONDE
 *
 * «¿Lo que dice la contabilidad coincide con lo que dicen los recibos y el banco?»
 *
 * El cruce de nómina ya une recibos → dispersión → banco. La póliza añade el lado
 * contable: cuánto se cargó a sueldos, cuánto se retuvo y cuánto quedó POR PAGAR por SPEI.
 * Si ese «por pagar» no coincide con la suma de los recibos del periodo, hay una
 * diferencia que ningún reporte mostraba junta.
 *
 * CASO REAL QUE MOTIVÓ ESTO
 *
 * Póliza «Provisión Nómina Abril 2024» (30/04/2024):
 *   Sueldos x Pagar SPEI (haber) = 64,573.20
 * Recibos de abril:
 *   15/04 = 60,057.60 · 30/04 = 56,177.60 · total = 116,235.20
 * Ninguna combinación da 64,573.20. La póliza es la fuente autoritativa; la diferencia
 * de 8,395.60 hay que explicarla (finiquito, ajuste, o periodo distinto).
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { calculateSha256 } from './normalization';
import { registrarDecisionAudit } from './auditDecision';
import { parsearPolizaContpaqi, type MovimientoPoliza, type PolizaParseada } from './polizaContpaqi';

/** Conceptos contables que representan el neto a pagar por transferencia. */
const PATRON_POR_PAGAR = /sueldos?\s*(x|por)\s*pagar|sueldos?\s*por\s*pagar|spei|nomina.*pagar/i;

export interface ValidacionPoliza {
  /** Debe = Haber según los movimientos (tolerancia de un centavo). */
  cuadra: boolean;
  diferencia: number;
  /** Suma real de los movimientos menos lo declarado en la cabecera. */
  diferencia_vs_declarado: number;
  advertencias: string[];
}

/**
 * Valida la póliza ANTES de guardarla.
 *
 * Una póliza descuadrada se importa igual (marcada): es un hallazgo contable que debe
 * quedar registrado, no un motivo para rechazar el documento.
 */
export function validarPoliza(poliza: PolizaParseada): ValidacionPoliza {
  const advertencias: string[] = [];
  const sumaDebe = Math.round(poliza.movimientos.reduce((a, m) => a + m.debe, 0) * 100) / 100;
  const sumaHaber = Math.round(poliza.movimientos.reduce((a, m) => a + m.haber, 0) * 100) / 100;
  const diferencia = Math.round((sumaDebe - sumaHaber) * 100) / 100;
  const cuadra = Math.abs(diferencia) <= 0.01;

  // Los totales de la cabecera NO son confiables: en la póliza real el segundo importe
  // venía en 0 aunque la póliza cuadraba perfectamente. Sólo se avisa cuando la cabecera
  // declara importes distintos de cero y no coinciden con los movimientos.
  let diferenciaVsDeclarado = 0;
  const declDebe = poliza.declarado_debe;
  const declHaber = poliza.declarado_haber;
  if (declDebe !== null && declDebe !== 0 && Math.abs(declDebe - sumaDebe) > 0.01) {
    diferenciaVsDeclarado = Math.round((sumaDebe - declDebe) * 100) / 100;
    advertencias.push(
      `La cabecera declara un debe de ${declDebe.toFixed(2)} y los movimientos suman ` +
        `${sumaDebe.toFixed(2)}.`
    );
  }
  if (declHaber !== null && declHaber !== 0 && Math.abs(declHaber - sumaHaber) > 0.01) {
    advertencias.push(
      `La cabecera declara un haber de ${declHaber.toFixed(2)} y los movimientos suman ` +
        `${sumaHaber.toFixed(2)}.`
    );
  }
  const sinImporte = poliza.movimientos.filter((m) => m.debe === 0 && m.haber === 0);
  if (sinImporte.length > 0) {
    advertencias.push(
      `${sinImporte.length} movimiento(s) sin importe (cuenta ${sinImporte[0].cuenta}).`
    );
  }

  return {
    cuadra,
    diferencia,
    diferencia_vs_declarado: diferenciaVsDeclarado,
    advertencias,
  };
}

export interface ResultadoImportacionPoliza {
  id: string;
  fecha: string;
  concepto: string;
  folio: string | null;
  total_debe: number;
  total_haber: number;
  movimientos: number;
  cuadra: boolean;
  diferencia: number;
  creada: boolean;
  advertencias: string[];
}

/** Importa (o actualiza) una póliza contable. */
export async function importarPoliza(entrada: {
  organizationId: string;
  legalEntityId: string;
  contenido: string;
  userId?: string;
  source?: string;
}): Promise<ResultadoImportacionPoliza> {
  const { poliza, errores } = parsearPolizaContpaqi(entrada.contenido);
  if (errores.length > 0) {
    const detalle = errores
      .slice(0, 5)
      .map((e) => `línea ${e.numero}: ${e.motivo}`)
      .join(' · ');
    throw new Error(`La póliza tiene ${errores.length} problema(s): ${detalle}`);
  }

  const validacion = validarPoliza(poliza);
  const sb = getSupabase();
  const userId = entrada.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';
  if (!userId) throw new Error('Sin sesión para importar la póliza.');

  const fileHash = await calculateSha256(entrada.contenido);

  const { data: previo } = await sb
    .from('journal_imports')
    .select('id')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('file_hash', fileHash)
    .maybeSingle();
  const creada = !previo;

  const { data: cabecera, error: errCab } = await sb
    .from('journal_imports')
    .upsert(
      {
        organization_id: entrada.organizationId,
        legal_entity_id: entrada.legalEntityId,
        fecha: poliza.fecha,
        folio: poliza.folio,
        clase: poliza.clase,
        concepto: poliza.concepto,
        total_debe: poliza.total_debe,
        total_haber: poliza.total_haber,
        cuadra: validacion.cuadra,
        diferencia: validacion.diferencia,
        source: entrada.source ?? 'contpaqi',
        file_hash: fileHash,
        imported_by: userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'legal_entity_id,file_hash', ignoreDuplicates: false }
    )
    .select('id')
    .single();
  if (errCab || !cabecera) throw new Error(`Guardando la póliza: ${errCab?.message}`);
  const id = String(cabecera.id);

  await sb.from('journal_import_lines').delete().eq('journal_import_id', id);
  const filas = poliza.movimientos.map((m) => ({
    journal_import_id: id,
    numero: m.numero,
    cuenta: m.cuenta,
    concepto: m.concepto,
    debe: m.debe,
    haber: m.haber,
    referencia: m.referencia,
  }));
  const { error: errLineas } = await sb.from('journal_import_lines').insert(filas);
  if (errLineas) throw new Error(`Guardando los movimientos: ${errLineas.message}`);

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'journal_imported',
    entityType: 'journal_import',
    entityId: id,
    payload: {
      fecha: poliza.fecha,
      folio: poliza.folio,
      concepto: poliza.concepto,
      total_debe: poliza.total_debe,
      total_haber: poliza.total_haber,
      cuadra: validacion.cuadra,
      diferencia: validacion.diferencia,
      movimientos: poliza.movimientos.length,
      file_hash: fileHash,
    },
  });

  return {
    id,
    fecha: poliza.fecha,
    concepto: poliza.concepto,
    folio: poliza.folio,
    total_debe: poliza.total_debe,
    total_haber: poliza.total_haber,
    movimientos: poliza.movimientos.length,
    cuadra: validacion.cuadra,
    diferencia: validacion.diferencia,
    creada,
    advertencias: validacion.advertencias,
  };
}

export interface LineaPorPagar {
  cuenta: string;
  concepto: string;
  importe: number;
}

export interface CruceNominaPoliza {
  poliza_id: string;
  fecha: string;
  concepto: string;
  /** Suma de los abonos a cuentas de «sueldos por pagar / SPEI» dentro de la póliza. */
  por_pagar_poliza: number;
  lineas_por_pagar: LineaPorPagar[];
  /** Dispersiones importadas del mismo mes. */
  dispersiones: Array<{ id: string; period_date: string; total: number; estado: string }>;
  dispersiones_total: number;
  /** por_pagar_poliza − dispersiones_total. */
  diferencia: number;
  explicacion: string;
}

/**
 * Cruza el «por pagar» de la póliza contra las dispersiones de nómina del mismo mes.
 *
 * La póliza es una PROVISIÓN: puede cubrir una quincena o el mes completo. Por eso el
 * resultado no afirma cuál es el error, sino cuánto difiere y qué dispersiones existen en
 * el mes; la atribución es del contador.
 */
export async function cruzarPolizaConNomina(params: {
  polizaId: string;
}): Promise<CruceNominaPoliza> {
  const sb = getSupabase();
  const { data: poliza, error } = await sb
    .from('journal_imports')
    .select('id, legal_entity_id, fecha, concepto')
    .eq('id', params.polizaId)
    .single();
  if (error || !poliza) throw new Error(`No se encontró la póliza: ${error?.message}`);

  const { data: lineas } = await sb
    .from('journal_import_lines')
    .select('cuenta, concepto, debe, haber')
    .eq('journal_import_id', String(poliza.id));

  const porPagar: LineaPorPagar[] = [];
  for (const l of lineas ?? []) {
    const concepto = String(l.concepto ?? '');
    const haber = Number(l.haber ?? 0);
    if (haber > 0 && PATRON_POR_PAGAR.test(concepto)) {
      porPagar.push({ cuenta: String(l.cuenta), concepto, importe: haber });
    }
  }
  const porPagarTotal =
    Math.round(porPagar.reduce((a, l) => a + l.importe, 0) * 100) / 100;

  // Dispersiones del mismo mes que la póliza.
  const fecha = new Date(String(poliza.fecha));
  const desde = new Date(fecha.getFullYear(), fecha.getMonth(), 1).toISOString().slice(0, 10);
  const hasta = new Date(fecha.getFullYear(), fecha.getMonth() + 1, 0).toISOString().slice(0, 10);

  const { data: disps } = await sb
    .from('payroll_disbursements')
    .select('id, period_date, total, estado')
    .eq('legal_entity_id', String(poliza.legal_entity_id))
    .gte('period_date', desde)
    .lte('period_date', hasta)
    .order('period_date', { ascending: true });

  const dispersiones = (disps ?? []).map((d) => ({
    id: String(d.id),
    period_date: String(d.period_date),
    total: Number(d.total),
    estado: String(d.estado),
  }));
  const dispersionesTotal =
    Math.round(dispersiones.reduce((a, d) => a + d.total, 0) * 100) / 100;

  const diferencia = Math.round((porPagarTotal - dispersionesTotal) * 100) / 100;

  let explicacion: string;
  if (porPagar.length === 0) {
    explicacion =
      'La póliza no tiene ninguna cuenta de «sueldos por pagar / SPEI»: puede ser una ' +
      'póliza que no es de nómina, o el concepto de la cuenta cambió.';
  } else if (dispersiones.length === 0) {
    explicacion =
      `La póliza declara ${porPagarTotal.toFixed(2)} por pagar, pero no hay dispersiones ` +
      'importadas de ese mes: falta el export de nómina para comparar.';
  } else if (Math.abs(diferencia) <= 0.01) {
    explicacion =
      `El por pagar de la póliza (${porPagarTotal.toFixed(2)}) coincide con la suma de las ` +
      `${dispersiones.length} dispersión(es) del mes.`;
  } else {
    const individual = dispersiones.find((d) => Math.abs(d.total - porPagarTotal) <= 0.01);
    if (individual) {
      explicacion =
        `El por pagar de la póliza coincide con la dispersión del ${individual.period_date}, ` +
        `no con el total del mes (${dispersionesTotal.toFixed(2)}). Probablemente la póliza ` +
        'cubre sólo esa quincena.';
    } else {
      // Se dice la dirección de la diferencia en palabras: un signo negativo no comunica.
      const faltante = porPagarTotal < dispersionesTotal;
      const monto = Math.abs(diferencia).toFixed(2);
      const masCercana = [...dispersiones].sort(
        (a, b) => Math.abs(a.total - porPagarTotal) - Math.abs(b.total - porPagarTotal)
      )[0];
      const contraQuincena = masCercana
        ? ` Si la póliza cubriera sólo la quincena del ${masCercana.period_date} ` +
          `(${masCercana.total.toFixed(2)}), quedarían ${Math.abs(
            porPagarTotal - masCercana.total
          ).toFixed(2)} por explicar.`
        : '';
      explicacion =
        `La póliza reconoce ${porPagarTotal.toFixed(2)} por pagar y la suma de recibos del ` +
        `mes es ${dispersionesTotal.toFixed(2)}: la contabilidad registra ${monto} ` +
        `${faltante ? 'MENOS' : 'MÁS'} de lo que dicen los recibos.` +
        contraQuincena +
        ' Hay que explicar la diferencia con contabilidad (posible finiquito, ajuste o ' +
        'periodo distinto).';
    }
  }

  return {
    poliza_id: String(poliza.id),
    fecha: String(poliza.fecha),
    concepto: String(poliza.concepto),
    por_pagar_poliza: porPagarTotal,
    lineas_por_pagar: porPagar,
    dispersiones,
    dispersiones_total: dispersionesTotal,
    diferencia,
    explicacion,
  };
}

export type { MovimientoPoliza };

// ---------------------------------------------------------------------------
// Consultas
// ---------------------------------------------------------------------------

export interface PolizaListada {
  id: string;
  fecha: string;
  folio: string | null;
  concepto: string;
  total_debe: number;
  total_haber: number;
  movimientos: number;
  cuadra: boolean;
  diferencia: number;
  /** Asiento contable que la contabiliza (`null` = aún no contabilizada). */
  journal_entry_id: string | null;
  entry_number: number | null;
  entry_status: string | null;
}

/** Pólizas importadas de un ente, más recientes primero. */
export async function listarPolizas(legalEntityId: string): Promise<PolizaListada[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('journal_imports')
    .select(
      'id, fecha, folio, concepto, total_debe, total_haber, cuadra, diferencia, journal_entry_id'
    )
    .eq('legal_entity_id', legalEntityId)
    .order('fecha', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw new Error(`Leyendo pólizas: ${error.message}`);

  const ids = (data ?? []).map((p) => String(p.id));
  const conteos = new Map<string, number>();
  if (ids.length > 0) {
    const { data: lineas } = await sb
      .from('journal_import_lines')
      .select('journal_import_id')
      .in('journal_import_id', ids);
    for (const l of lineas ?? []) {
      const k = String(l.journal_import_id);
      conteos.set(k, (conteos.get(k) ?? 0) + 1);
    }
  }

  // Estado contable de las pólizas ya contabilizadas (una póliza importada -> un asiento).
  const entryIds = (data ?? [])
    .map((p) => (p.journal_entry_id === null ? null : String(p.journal_entry_id)))
    .filter((id): id is string => Boolean(id));
  const entriesPorId = new Map<string, { entry_number: number; status: string }>();
  if (entryIds.length > 0) {
    const { data: entries } = await sb
      .from('journal_entries')
      .select('id, entry_number, status')
      .in('id', entryIds);
    for (const e of entries ?? []) {
      entriesPorId.set(String(e.id), {
        entry_number: Number(e.entry_number),
        status: String(e.status),
      });
    }
  }

  return (data ?? []).map((p) => {
    const entryId = p.journal_entry_id === null ? null : String(p.journal_entry_id);
    const entry = entryId ? entriesPorId.get(entryId) : undefined;
    return {
      id: String(p.id),
      fecha: String(p.fecha),
      folio: p.folio === null ? null : String(p.folio),
      concepto: String(p.concepto),
      total_debe: Number(p.total_debe),
      total_haber: Number(p.total_haber),
      movimientos: conteos.get(String(p.id)) ?? 0,
      cuadra: Boolean(p.cuadra),
      diferencia: Number(p.diferencia),
      journal_entry_id: entryId,
      entry_number: entry ? entry.entry_number : null,
      entry_status: entry ? entry.status : null,
    };
  });
}

/** Movimientos de una póliza, en el orden del archivo. */
export async function movimientosDePoliza(polizaId: string): Promise<MovimientoPoliza[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('journal_import_lines')
    .select('numero, cuenta, concepto, debe, haber, referencia')
    .eq('journal_import_id', polizaId)
    .order('numero', { ascending: true });
  if (error) throw new Error(`Leyendo movimientos: ${error.message}`);
  return (data ?? []).map((m) => ({
    numero: Number(m.numero),
    cuenta: String(m.cuenta),
    concepto: String(m.concepto),
    debe: Number(m.debe),
    haber: Number(m.haber),
    referencia: m.referencia === null ? null : String(m.referencia),
  }));
}

/** Elimina una póliza y sus movimientos (cascada). */
export async function eliminarPoliza(polizaId: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb.from('journal_imports').delete().eq('id', polizaId);
  if (error) throw new Error(`Eliminando la póliza: ${error.message}`);
}
