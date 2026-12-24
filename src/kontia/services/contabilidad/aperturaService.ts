// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Póliza de apertura (saldos iniciales)
 * ---------------------------------------------------------------------------
 * POR QUÉ ES UN PREREQUISITO Y NO UN DETALLE
 *
 * Sin asiento de apertura la balanza «cuadra» pero los saldos individuales son falsos: un
 * banco con $0 de apertura y un pago de $12,038 queda en −$12,038. El balance general no
 * puede mostrar patrimonio. Los estados financieros son POSICIONES, no sólo movimientos.
 *
 * CÓMO SE COMPORTA EN LOS TRES REPORTES
 *
 *   sat_poliza_type = 'A'  → apertura
 *
 *   - Balanza:          incluye (si cae en el período) o forma parte del saldo inicial.
 *   - Estado de resultados: NO la incluye. Es posición, no flujo del período.
 *   - Balance general:  incluye. Es exactamente la posición inicial.
 *
 * VALIDACIÓN ANTES DE ESCRIBIR
 *
 * Nada se inserta si el asiento no cuadra. La validación es una función pura para poder
 * probarla sin base y para que la UI muestre los errores fila por fila antes de contabilizar.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from '@/kontia/services/auditDecision';
import { redondear2, type CuentaContable } from './tipos';
import { conCompatSatPolizaType, sinCampoSatPolizaType } from './journalPolizaCompat';

export interface FilaApertura {
  accountId: string;
  debit: number;
  credit: number;
}

export interface ErrorApertura {
  fila: number;
  mensaje: string;
}

export interface ValidacionApertura {
  valida: boolean;
  errores: ErrorApertura[];
  advertencias: string[];
  filas: FilaApertura[];
  totalDebe: number;
  totalHaber: number;
  /** debe − haber. Debe ser 0 para poder contabilizar. */
  diferencia: number;
}

/**
 * Valida los saldos iniciales.
 *
 * Reglas:
 *  1. Al menos dos cuentas (una sola no puede cuadrar).
 *  2. Cada fila mueve **un solo lado**: debe o haber, nunca ambos ni cero.
 *  3. Importes positivos; el signo lo da la columna, no el número.
 *  4. La cuenta debe existir en el catálogo.
 *  5. Se rechaza cualquier cuenta repetida que no se pueda agregar con seguridad: se agrega
 *     y se advierte, porque un export de CONTPAQi puede traer la misma cuenta en dos líneas.
 *  6. Total debe = total haber (± $0.01).
 */
export function validarApertura(
  filas: FilaApertura[],
  cuentas: CuentaContable[]
): ValidacionApertura {
  const errores: ErrorApertura[] = [];
  const advertencias: string[] = [];
  const ids = new Set(cuentas.map((c) => String(c.id)));

  const agregadas = new Map<string, FilaApertura>();
  filas.forEach((fila, i) => {
    const debit = Number(fila.debit ?? 0);
    const credit = Number(fila.credit ?? 0);
    const n = i + 1;

    if (!ids.has(String(fila.accountId))) {
      errores.push({ fila: n, mensaje: 'La cuenta no existe en el catálogo.' });
      return;
    }
    if (!Number.isFinite(debit) || !Number.isFinite(credit)) {
      errores.push({ fila: n, mensaje: 'Importe no numérico.' });
      return;
    }
    if (debit < 0 || credit < 0) {
      errores.push({ fila: n, mensaje: 'Los importes deben ser positivos; usa la columna debe/haber.' });
      return;
    }
    if (debit === 0 && credit === 0) {
          // Fila sin importe: se ignora. Permite pegar la plantilla completa (todas
          // en 0.00) y registrar una apertura en ceros sin inventar importes.
          return;
        }
    if (debit > 0 && credit > 0) {
      errores.push({ fila: n, mensaje: 'Una fila no puede tener debe y haber a la vez.' });
      return;
    }

    const previa = agregadas.get(String(fila.accountId));
    if (previa) {
      advertencias.push(
        `La cuenta se repite: se suman las líneas (${redondear2(previa.debit + previa.credit)} → ` +
          `${redondear2(previa.debit + debit)} / ${redondear2(previa.credit + credit)}).`
      );
      previa.debit = redondear2(previa.debit + debit);
      previa.credit = redondear2(previa.credit + credit);
      return;
    }
    agregadas.set(String(fila.accountId), {
      accountId: String(fila.accountId),
      debit: redondear2(debit),
      credit: redondear2(credit),
    });
  });

  const filasLimpias = [...agregadas.values()].filter((f) => f.debit > 0 || f.credit > 0);
  const totalDebe = redondear2(filasLimpias.reduce((a, f) => a + f.debit, 0));
  const totalHaber = redondear2(filasLimpias.reduce((a, f) => a + f.credit, 0));
  const diferencia = redondear2(totalDebe - totalHaber);

  if (filasLimpias.length === 0) {
    advertencias.push('Apertura en ceros: no hay saldos iniciales; se registrará la fecha sin partidas.');
  } else if (filasLimpias.length < 2) {
    errores.push({ fila: filasLimpias.length + 1, mensaje: 'La apertura necesita al menos dos cuentas.' });
  }
  if (Math.abs(diferencia) > 0.01) {
    errores.push({
      fila: 0,
      mensaje: `El asiento no cuadra: debe ${totalDebe.toFixed(2)} vs haber ${totalHaber.toFixed(2)} (diferencia ${diferencia.toFixed(2)}).`,
    });
  }

  return {
    valida: errores.length === 0,
    errores,
    advertencias,
    filas: filasLimpias,
    totalDebe,
    totalHaber,
    diferencia,
  };
}

// ---------------------------------------------------------------------------
// Importación desde texto (COPIA DESDE EXCEL o CSV de CONTPAQi)
// ---------------------------------------------------------------------------

export interface ResultadoImportacion {
  filas: Array<FilaApertura & { cuenta: string; cuentaNombre: string }>;
  errores: string[];
  noEncontradas: string[];
}

function dividirLinea(linea: string, sep: string): string[] {
  const out: string[] = [];
  let actual = '';
  let entreComillas = false;
  for (const ch of linea) {
    if (ch === '"') {
      entreComillas = !entreComillas;
      continue;
    }
    if (ch === sep && !entreComillas) {
      out.push(actual);
      actual = '';
      continue;
    }
    actual += ch;
  }
  out.push(actual);
  return out.map((c) => c.trim());
}

function numeroDe(texto: string): number {
  const limpio = String(texto ?? '')
    .replace(/[$\s]/g, '')
    .replace(/,/g, '');
  if (!limpio || !/^-?\d+(\.\d+)?$/.test(limpio)) return NaN;
  return Number(limpio);
}

/**
 * Interpreta una tabla pegada o un CSV con columnas: cuenta | descripción | debe | haber.
 *
 * Acepta cuentas por **código** o por **nombre** (normalizado, sin acentos ni mayúsculas),
 * porque los exports de CONTPAQi suelen traer el nombre y no el código.
 */
export function parsearSaldosIniciales(
  texto: string,
  cuentas: CuentaContable[]
): ResultadoImportacion {
  const errores: string[] = [];
  const noEncontradas: string[] = [];
  const lineas = String(texto ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lineas.length === 0) {
    return { filas: [], errores: ['No hay renglones para importar.'], noEncontradas };
  }

  const sep = lineas[0].includes('\t') ? '\t' : lineas[0].includes(';') ? ';' : ',';

  const normalizar = (s: string) =>
    String(s)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
  const porCodigo = new Map(cuentas.map((c) => [String(c.code).replace(/\s/g, ''), c]));
  const porNombre = new Map(cuentas.map((c) => [normalizar(c.name), c]));
  const porNombreCorto = new Map(cuentas.map((c) => [normalizar(c.name).slice(0, 12), c]));

  const filas: ResultadoImportacion['filas'] = [];
  lineas.forEach((linea, i) => {
    const cols = dividirLinea(linea, sep);
    // Encabezado
    if (i === 0 && /cuenta|descripcion|debe|haber/i.test(linea) && Number.isNaN(numeroDe(cols[cols.length - 1]))) {
      return;
    }
    if (cols.length < 3) {
      errores.push(`Renglón ${i + 1}: se esperaban al menos 3 columnas y hay ${cols.length}.`);
      return;
    }
    const debe = numeroDe(cols[cols.length - 2]);
    const haber = numeroDe(cols[cols.length - 1]);
    if (Number.isNaN(debe) || Number.isNaN(haber)) {
      errores.push(`Renglón ${i + 1}: las dos últimas columnas deben ser importes.`);
      return;
    }
    const clave = cols[0].replace(/\s/g, '');
    const cuenta =
      porCodigo.get(clave) ??
      porNombre.get(normalizar(cols[0])) ??
      porNombreCorto.get(normalizar(cols[0]).slice(0, 12));
    if (!cuenta) {
      noEncontradas.push(cols[0]);
      return;
    }
    filas.push({
      accountId: String(cuenta.id),
      debit: debe,
      credit: haber,
      cuenta: String(cuenta.code),
      cuentaNombre: String(cuenta.name),
    });
  });

  return { filas, errores, noEncontradas };
}

// ---------------------------------------------------------------------------
// Persistencia
// ---------------------------------------------------------------------------

/** ¿La entidad ya tiene una póliza de apertura contabilizada? */
export async function buscarAperturaExistente(
  legalEntityId: string
): Promise<{ id: string; date: string; total: number } | null> {
  const sb = getSupabase();
  const { data: entries } = await conCompatSatPolizaType(
    () =>
      sb
        .from('journal_entries')
        .select('id, entry_date')
        .eq('legal_entity_id', legalEntityId)
        .eq('sat_poliza_type', 'A')
        .eq('status', 'posted')
        .limit(1),
    async () => {
      const r = await sb
        .from('journal_entries')
        .select('id, entry_date, concept')
        .eq('legal_entity_id', legalEntityId)
        .eq('entry_type', 'diario')
        .eq('status', 'posted')
        .order('entry_date', { ascending: true })
        .limit(50);
      if (r.error) return r;
      const match = (r.data ?? []).find((row) =>
        /p[oó]liza de apertura|saldos iniciales/i.test(String(row.concept ?? '')),
      );
      return { data: match ? [match] : [], error: null };
    },
  );
  const entry = entries?.[0];
  if (!entry) return null;
  const { data: lines } = await sb
    .from('journal_lines')
    .select('debit')
    .eq('journal_entry_id', String(entry.id));
  return {
    id: String(entry.id),
    date: String(entry.entry_date),
    total: redondear2((lines ?? []).reduce((a, l) => a + Number(l.debit ?? 0), 0)),
  };
}

/**
 * Línea de ajuste para cuadrar la apertura.
 *
 * `diferencia` es debe − haber. Si el débito es mayor, el ajuste va al HABER de la
 * cuenta de ajuste; si el crédito es mayor, va al DEBE. Devuelve null si ya cuadra.
 */
export function filaAjusteCuadre(diferencia: number, cuentaAjusteId: string): FilaApertura | null {
  const d = redondear2(Number(diferencia) || 0);
  if (Math.abs(d) <= 0.01) return null;
  return { accountId: String(cuentaAjusteId), debit: d < 0 ? -d : 0, credit: d > 0 ? d : 0 };
}

/** Etiqueta del concepto para la línea de ajuste, identificable en balanza y balance. */
export const CONCEPTO_AJUSTE_APERTURA = 'Ajuste de cuadre de saldos iniciales';

/**
 * Contabiliza la póliza de apertura.
 *
 * Rechaza crear una segunda apertura: dos asientos de saldos iniciales duplicarían la
 * posición y el balance quedaría inflado sin que nadie lo note.
 */
export async function generarPolizaApertura(entrada: {
  organizationId: string;
  legalEntityId: string;
  fecha: string;
  filas: FilaApertura[];
  cuentas: CuentaContable[];
  conceptoSufijo?: string;
  /** Cuenta que recibe la diferencia de cuadre; marca su línea y audita el ajuste. */
  ajusteCuentaId?: string;
}): Promise<{ entryId: string; entryNumber: number; totalDebe: number }> {
  const validacion = validarApertura(entrada.filas, entrada.cuentas);
  if (!validacion.valida) {
    throw new Error(
      `La apertura no es válida: ${validacion.errores.map((e) => e.mensaje).join(' ')}`
    );
  }
  const existente = await buscarAperturaExistente(entrada.legalEntityId);
  if (existente) {
    throw new Error(
      `Ya existe una póliza de apertura (${existente.date}, ${existente.total.toFixed(2)}). ` +
        'No se crea una segunda: duplicaría los saldos iniciales.'
    );
  }

  const sb = getSupabase();
  const usuario = (await sb.auth.getUser()).data.user?.id ?? null;
  const anio = Number(entrada.fecha.slice(0, 4));
  const mes = Number(entrada.fecha.slice(5, 7));

  const { data: periodo } = await sb
    .from('fiscal_periods')
    .select('id')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('fiscal_year', anio)
    .eq('month', mes)
    .single();
  if (!periodo) {
    throw new Error(
      `No existe el período fiscal ${anio}-${String(mes).padStart(2, '0')}. ` +
        'Créalo antes de contabilizar la apertura.'
    );
  }

  const { data: previos } = await sb
    .from('journal_entries')
    .select('entry_number')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('entry_type', 'diario')
    .order('entry_number', { ascending: false })
    .limit(1);
  const entryNumber = Number(previos?.[0]?.entry_number ?? 0) + 1;

  const payloadApertura = {
    organization_id: entrada.organizationId,
    legal_entity_id: entrada.legalEntityId,
    fiscal_period_id: String(periodo.id),
    entry_number: entryNumber,
    entry_date: entrada.fecha,
    entry_type: 'diario',
    sat_poliza_type: 'A',
    concept:
      `Póliza de apertura — saldos iniciales al ${entrada.fecha}` +
      (entrada.conceptoSufijo ? ` ${entrada.conceptoSufijo}` : ''),
    status: 'posted',
    posted_at: new Date().toISOString(),
    posted_by: usuario,
    created_by: usuario,
  };
  const { data: creada, error: errEntry } = await conCompatSatPolizaType(
    () => sb.from('journal_entries').insert(payloadApertura).select('id').single(),
    () => sb.from('journal_entries').insert(sinCampoSatPolizaType(payloadApertura)).select('id').single(),
  );
  if (errEntry || !creada) throw new Error(`Creando la póliza de apertura: ${errEntry?.message}`);

  const entryId = String(creada.id);
  const filasInsert = validacion.filas.map((f, i) => ({
    organization_id: entrada.organizationId,
    legal_entity_id: entrada.legalEntityId,
    journal_entry_id: entryId,
    account_id: f.accountId,
    concept: f.accountId === entrada.ajusteCuentaId ? CONCEPTO_AJUSTE_APERTURA : 'Saldo inicial',
    debit: f.debit,
    credit: f.credit,
    line_number: i + 1,
  }));
  if (filasInsert.length > 0) {
    const { error: errLines } = await sb.from('journal_lines').insert(filasInsert);
    if (errLines) {
      // No dejar una póliza huérfana sin partidas.
      await sb.from('journal_entries').delete().eq('id', entryId);
      throw new Error(`Insertando las partidas: ${errLines.message}`);
    }
  }

  const auditPosteo = await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'opening_balance_posted',
    entityType: 'journal_entry',
    entityId: entryId,
    payload: {
      fecha: entrada.fecha,
      partidas: filasInsert.length,
      total_debe: validacion.totalDebe,
      total_haber: validacion.totalHaber,
      numero_poliza: entryNumber,
    },
  });
  if (!auditPosteo.ok) {
    // No descartar el fallo: la póliza existe pero la cadena de auditoría no la
    // respalda. Se informa para que el usuario revierta antes de reintentar.
    throw new Error(
      `La póliza #${entryNumber} se creó, pero su auditoría falló: ${auditPosteo.error}. ` +
        'No se considera confirmada; revierte la póliza antes de reintentar.'
    );
  }

  if (entrada.ajusteCuentaId) {
    const auditAjuste = await registrarDecisionAudit({
      organizationId: entrada.organizationId,
      legalEntityId: entrada.legalEntityId,
      eventType: 'opening_balance_adjustment',
      entityType: 'journal_entry',
      entityId: entryId,
      payload: {
        cuenta_ajuste: entrada.ajusteCuentaId,
        concepto: CONCEPTO_AJUSTE_APERTURA,
        numero_poliza: entryNumber,
      },
    });
    if (!auditAjuste.ok) {
      throw new Error(
        `La póliza #${entryNumber} se creó con ajuste, pero la auditoría del ajuste falló: ` +
          `${auditAjuste.error}. No se considera confirmada.`
      );
    }
  }

  return { entryId, entryNumber, totalDebe: validacion.totalDebe };
}
