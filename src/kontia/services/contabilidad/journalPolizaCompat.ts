/**
 * KONTIA — Compatibilidad para `journal_entries.sat_poliza_type`
 * ---------------------------------------------------------------------------
 * Algunas instancias de base de datos aún no tienen la columna `sat_poliza_type`
 * en `journal_entries` (solo cuentan con `entry_type`: 'ingreso' | 'egreso' | 'diario').
 *
 * Este módulo detecta el error `column journal_entries.sat_poliza_type does not exist`
 * (42703 / PGRST204), memoriza el soporte en la sesión y reintenta automáticamente
 * sin esa columna, infiriendo el tipo SAT ('I', 'E', 'D', 'A', 'C') desde
 * `entry_type` y `concept`.
 */

let soportaColumnaSatPolizaType: boolean | null = null;

export interface ErrorDbLike {
  code?: string | undefined;
  message?: string | undefined;
}

export function esErrorColumnaSatPolizaType(
  error: ErrorDbLike | null | undefined,
): boolean {
  if (!error) return false;
  const msg = String(error.message ?? '');
  const code = String(error.code ?? '');
  if (!/sat_poliza_type/i.test(msg)) return false;
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    /does not exist|no existe|schema cache|could not find/i.test(msg)
  );
}

export function registrarResultadoSatPolizaType(
  error: ErrorDbLike | null | undefined,
): boolean {
  if (!error) {
    if (soportaColumnaSatPolizaType === null) {
      soportaColumnaSatPolizaType = true;
    }
    return false;
  }
  if (esErrorColumnaSatPolizaType(error)) {
    soportaColumnaSatPolizaType = false;
    return true;
  }
  return false;
}

export function soportaSatPolizaType(): boolean | null {
  return soportaColumnaSatPolizaType;
}

export function resetSoporteSatPolizaTypeParaPruebas(): void {
  soportaColumnaSatPolizaType = null;
}

export function inferirSatPolizaType(row: {
  sat_poliza_type?: unknown;
  entry_type?: unknown;
  concept?: unknown;
}): string {
  const explicito = row.sat_poliza_type;
  if (typeof explicito === 'string' && explicito.trim().length > 0) {
    return explicito.trim();
  }
  const entryType = String(row.entry_type ?? '').toLowerCase();
  if (entryType === 'ingreso') return 'I';
  if (entryType === 'egreso') return 'E';
  const concept = String(row.concept ?? '');
  if (/p[oó]liza de apertura|saldos iniciales/i.test(concept)) return 'A';
  if (/p[oó]liza de cierre|asiento de cierre|cierre del ejercicio/i.test(concept)) return 'C';
  return 'D';
}

export function resolverSatPolizaTypeOpcional(row: Record<string, unknown>): string | null {
  if ('sat_poliza_type' in row) {
    const val = row['sat_poliza_type'];
    return val === null || val === undefined ? null : String(val);
  }
  return inferirSatPolizaType(row);
}

export async function conCompatSatPolizaType<
  TCon extends { error: ErrorDbLike | null },
  TSin extends { error: ErrorDbLike | null } = TCon,
>(
  conColumna: () => PromiseLike<TCon>,
  sinColumna: () => PromiseLike<TSin>,
): Promise<TCon | TSin> {
  if (soportaColumnaSatPolizaType === false) {
    return sinColumna();
  }
  const primero = await conColumna();
  if (registrarResultadoSatPolizaType(primero.error)) {
    return sinColumna();
  }
  return primero;
}

export function sinCampoSatPolizaType<T extends Record<string, unknown>>(
  payload: T,
): Omit<T, 'sat_poliza_type'> {
  const { sat_poliza_type: _omitido, ...resto } = payload;
  return resto;
}

const COLUMNAS_OPCIONALES_JOURNAL_ENTRIES = [
  'sat_poliza_type',
  'created_by',
  'posted_by',
  'posted_at',
] as const;

/**
 * Extrae el nombre de la columna faltante en `journal_entries` cuando Postgres/PostgREST
 * devuelve 42703 / PGRST204 para columnas opcionales de auditoría o tipo SAT.
 */
export function detectarColumnaOpcionalFaltante(
  error: ErrorDbLike | null | undefined,
): (typeof COLUMNAS_OPCIONALES_JOURNAL_ENTRIES)[number] | null {
  if (!error) return null;
  const msg = String(error.message ?? '');
  const code = String(error.code ?? '');
  const esErrorColumna =
    code === '42703' ||
    code === 'PGRST204' ||
    /does not exist|no existe|schema cache|could not find/i.test(msg);
  if (!esErrorColumna) return null;
  for (const col of COLUMNAS_OPCIONALES_JOURNAL_ENTRIES) {
    if (new RegExp(`\\b${col}\\b`, 'i').test(msg)) {
      return col;
    }
  }
  return null;
}

/**
 * Inserta en `journal_entries` reintentando sin las columnas opcionales que falten
 * en instancias antiguas (`sat_poliza_type`, `created_by`, `posted_by`, `posted_at`).
 */
export async function insertarJournalEntryCompat<
  TResp extends { error: ErrorDbLike | null },
>(
  payload: Record<string, unknown>,
  ejecutar: (body: Record<string, unknown>) => PromiseLike<TResp>,
): Promise<TResp> {
  const actual: Record<string, unknown> = { ...payload };
  const omitidas = new Set<string>();
  for (let intento = 0; intento <= COLUMNAS_OPCIONALES_JOURNAL_ENTRIES.length; intento++) {
    const resp = await ejecutar(actual);
    if (!resp.error) return resp;
    const faltante = detectarColumnaOpcionalFaltante(resp.error);
    if (!faltante || omitidas.has(faltante) || !(faltante in actual)) {
      return resp;
    }
    if (faltante === 'sat_poliza_type') {
      registrarResultadoSatPolizaType(resp.error);
    }
    omitidas.add(faltante);
    delete actual[faltante];
  }
  return ejecutar(actual);
}

