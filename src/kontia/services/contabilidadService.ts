/**
 * KONTIA — Contabilidad: verificación de capacidad de los reportes
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * Un estado de resultados con `revenue = 0` devuelve «utilidad = −gastos»: aritméticamente
 * correcto, de negocio falso. El cliente tiene $1.4M de CFDI emitidos y el reporte diría que
 * no tiene ingresos. Es el mismo patrón que el bug de $293,000 de Fase 10: un número que se
 * ve bien y no lo es.
 *
 * Antes de pintar balanza, estado de resultados o balance general, hay que responder:
 *
 *   1. ¿El catálogo tiene las naturalezas necesarias?
 *   2. ¿Hay pólizas contabilizadas (`posted`) que reportar?
 *   3. ¿Todos los CFDI/pólizas cuadran (debe = haber)?
 *   4. ¿Existe saldo inicial calculable?
 *
 * Este servicio responde eso y NO calcula reportes: si devuelve `completo: false`, la
 * pantalla debe mostrar la advertencia en lugar del número.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export type NaturalezaCuenta = 'deudora' | 'acreedora';

/**
 * Naturaleza contable de una cuenta.
 *
 * Activo y gasto son deudoras (aumentan al debe); pasivo, capital e ingreso son acreedoras
 * (aumentan al haber). El saldo natural es `debe − haber` para las deudoras y
 * `haber − debe` para las acreedoras: invertirlo cambia el signo de todo el reporte.
 */
export function naturalezaDe(accountType: string): NaturalezaCuenta {
  const t = String(accountType ?? '').toLowerCase();
  if (t === 'asset' || t === 'expense' || t === 'cost') return 'deudora';
  if (t === 'liability' || t === 'equity' || t === 'revenue') return 'acreedora';
  // Desconocido: se trata como deudora, pero el verificador lo reporta como faltante.
  return 'deudora';
}

/** Tipos de cuenta que un juego de estados financieros completo necesita. */
export const TIPOS_REQUERIDOS = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const;

export interface VerificacionCatalogo {
  /** ¿Se pueden emitir los tres reportes sin números engañosos? */
  completo: boolean;
  /** Integridad contable independiente del mapeo para Anexo 24. */
  completoContable?: boolean;
  cuentas: number;
  sinCodigoAgrupador: number;
  /** Cuentas cuyo sat_grouping_code no existe en el catálogo SAT cargado. */
  codigosAgrupadoresInvalidos: number;
  porTipo: Record<string, number>;
  /** Tipos requeridos que no tienen ninguna cuenta. */
  faltantes: string[];
  polizas: { posted: number; draft: number; reversed: number; total: number };
  partidas: { total: number; descuadradas: number };
  /** Suma del debe de las pólizas contabilizadas: si es 0 no hay nada que reportar. */
  debePosted: number;
  periodos: { total: number; abiertos: number; cerrados: number };
  advertencias: string[];
}

/** Verifica si la base permite emitir estados financieros honestos. */
export async function verificarContabilidad(
  legalEntityId: string
): Promise<VerificacionCatalogo> {
  const sb = getSupabase();
  const advertencias: string[] = [];

  const [cuentasRes, polizasRes, partidasRes, periodosRes, gruposSatRes] =
    await Promise.all([
      sb
        .from('chart_of_accounts')
        .select('account_type, sat_grouping_code, is_active')
        .eq('legal_entity_id', legalEntityId),
      sb.from('journal_entries').select('id, status').eq('legal_entity_id', legalEntityId),
      sb.from('journal_lines').select('journal_entry_id, debit, credit').eq('legal_entity_id', legalEntityId),
      sb.from('fiscal_periods').select('status').eq('legal_entity_id', legalEntityId),
      sb.from('sat_account_groups').select('code'),
    ]);

  let cuentas = cuentasRes.data as Array<{
    account_type?: string | null;
    sat_grouping_code?: string | null;
    is_active?: boolean | null;
  }> | null;
  if (cuentasRes.error) {
    if (/column .*is_active.* does not exist|schema cache/i.test(cuentasRes.error.message)) {
      const retry = await sb
        .from('chart_of_accounts')
        .select('account_type, sat_grouping_code')
        .eq('legal_entity_id', legalEntityId);
      if (retry.error) {
        throw new Error(`No se pudo consultar el catálogo de cuentas: ${retry.error.message}`);
      }
      cuentas = (retry.data ?? []).map((c) => ({ ...c, is_active: true }));
    } else {
      throw new Error(`No se pudo consultar el catálogo de cuentas: ${cuentasRes.error.message}`);
    }
  }
  const polizas = polizasRes.error ? [] : polizasRes.data;
  const partidas = partidasRes.error ? [] : partidasRes.data;
  const periodos = periodosRes.error ? [] : periodosRes.data;
  const gruposSat = gruposSatRes.error ? [] : gruposSatRes.data;
  if (polizasRes.error) {
    advertencias.push(`No se pudieron leer las pólizas: ${polizasRes.error.message}`);
  }
  const codigosSat = new Set((gruposSat ?? []).map((g) => String(g.code)));

  const cuentasArr = cuentas ?? [];
  const porTipo: Record<string, number> = {};
  let sinCodigoAgrupador = 0;
  for (const c of cuentasArr) {
    const tipo = String(c.account_type ?? 'desconocido').toLowerCase();
    porTipo[tipo] = (porTipo[tipo] ?? 0) + 1;
    if (!c.sat_grouping_code) sinCodigoAgrupador++;
  }

  const codigosAgrupadoresInvalidos = cuentasArr.filter(
    (c) => c.sat_grouping_code && !codigosSat.has(String(c.sat_grouping_code))
  ).length;
  const cuentasActivas = cuentasArr.filter((c) => c.is_active !== false).length;
  if (cuentasArr.length === 0) {
    advertencias.push('No hay catálogo de cuentas: no se puede emitir ningún reporte.');
  }
  if (codigosAgrupadoresInvalidos > 0) {
    advertencias.push(
      `${codigosAgrupadoresInvalidos} cuenta(s) con código agrupador que NO existe en el ` +
        'catálogo SAT: la póliza sería rechazada en contabilidad electrónica. Corrige el mapeo.'
    );
  }
  if (sinCodigoAgrupador > 0) {
    advertencias.push(
      `${sinCodigoAgrupador} cuenta(s) sin código agrupador SAT: completa el mapeo antes de generar archivos de contabilidad electrónica.`
    );
  }

  const faltantes: string[] = TIPOS_REQUERIDOS.filter((t) => (porTipo[t] ?? 0) === 0);
  if (faltantes.includes('revenue')) {
    advertencias.push(
      'Sin cuentas de INGRESOS el estado de resultados mostraría utilidad = −gastos, ' +
        'aunque existan CFDI emitidos. No se debe emitir así.'
    );
  }
  if (faltantes.includes('equity')) {
    advertencias.push(
      'Sin cuentas de CAPITAL el balance general no puede cuadrar por clasificación; la ' +
        'diferencia tendría que mostrarse como partida pendiente, no forzarse a cero.'
    );
  }
  if (faltantes.includes('cost')) {
    advertencias.push('Sin cuentas de COSTO, el estado de resultados no distingue costo de gasto.');
  }
  // Contrapartidas: no basta con que exista la naturaleza, debe haber con qué cuadrar.
  if ((porTipo['asset'] ?? 0) > 0 && (porTipo['equity'] ?? 0) === 0 && !faltantes.includes('equity')) {
    advertencias.push(
      'Hay cuentas de ACTIVO pero ninguna de CAPITAL: el balance general no puede cuadrar. ' +
        'Importa el catálogo desde CONTPAQi o usa el catálogo SAT predeterminado.'
    );
  }
  if ((porTipo['revenue'] ?? 0) > 0 && (porTipo['expense'] ?? 0) + (porTipo['cost'] ?? 0) === 0 && !faltantes.includes('revenue')) {
    advertencias.push(
      'Hay cuentas de INGRESO pero ninguna de GASTO/COSTO: el estado de resultados mostraría ' +
        'toda la facturación como utilidad. Revisa el catálogo.'
    );
  }
  if (
    ((porTipo['revenue'] ?? 0) + (porTipo['expense'] ?? 0) + (porTipo['cost'] ?? 0)) > 0 &&
    (porTipo['equity'] ?? 0) === 0
  ) {
    advertencias.push(
      'Hay cuentas de RESULTADO (ingreso/gasto) sin contrapartida en CAPITAL: falta el asiento ' +
        'de cierre y el resultado del ejercicio no se podrá traspasar.'
    );
  }

  const posted = polizas ?? [];
  const cuentaEstados = { posted: 0, draft: 0, reversed: 0, total: posted.length };
  for (const p of posted) {
    const s = String(p.status ?? '');
    if (s === 'posted') cuentaEstados.posted++;
    else if (s === 'draft') cuentaEstados.draft++;
    else if (s === 'reversed') cuentaEstados.reversed++;
  }
  if (cuentaEstados.posted === 0) {
    advertencias.push(
      'No hay pólizas contabilizadas (status = posted). Los estados financieros no incluyen ' +
        'borradores: si se emiten ahora, saldrían vacíos.'
    );
  }

  // Descuadre por póliza: debe ≠ haber.
  const porPoliza = new Map<string, number>();
  let debePosted = 0;
  const idsPosted = new Set(
    posted.filter((p) => String(p.status) === 'posted').map((p) => String(p.id))
  );
  for (const l of partidas ?? []) {
    const k = String(l.journal_entry_id);
    const dif = Number(l.debit ?? 0) - Number(l.credit ?? 0);
    porPoliza.set(k, (porPoliza.get(k) ?? 0) + dif);
    if (idsPosted.has(k)) debePosted += Number(l.debit ?? 0);
  }
  const descuadradas = [...porPoliza.values()].filter((d) => Math.abs(d) > 0.01).length;
  if (descuadradas > 0) {
    advertencias.push(
      `${descuadradas} póliza(s) descuadrada(s) (debe ≠ haber): la balanza no cuadraría.`
    );
  }

  const periodosArr = periodos ?? [];
  const cerrados = periodosArr.filter((p) => String(p.status) === 'closed').length;
  if (periodosArr.length > 0 && cerrados === 0) {
    advertencias.push(
      'Ningún período fiscal está cerrado: no hay saldos de cierre materializados y el saldo ' +
        'inicial se calcula sumando todo el histórico en cada consulta.'
    );
  }

  const completoContable = faltantes.length === 0 && descuadradas === 0 && cuentaEstados.posted > 0 && cuentasActivas > 0;
  const completo = completoContable && sinCodigoAgrupador === 0 && codigosAgrupadoresInvalidos === 0;

  return {
    completo,
    completoContable,
    cuentas: cuentasArr.length,
    sinCodigoAgrupador,
    codigosAgrupadoresInvalidos,
    porTipo,
    faltantes,
    polizas: cuentaEstados,
    partidas: { total: (partidas ?? []).length, descuadradas },
    debePosted: Math.round(debePosted * 100) / 100,
    periodos: { total: periodosArr.length, abiertos: periodosArr.length - cerrados, cerrados },
    advertencias,
  };
}
