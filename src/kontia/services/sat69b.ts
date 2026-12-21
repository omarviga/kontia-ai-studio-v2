/**
 * KONTIA — Cruce del Artículo 69-B del CFF
 * ---------------------------------------------------------------------------
 * POR QUÉ ESTA REGLA ES LA MÁS CARA DEL SISTEMA
 *
 * Deducir o acreditar IVA con un comprobante de un contribuyente publicado en el
 * listado DEFINITIVO del 69-B no produce efecto fiscal alguno. No es una observación:
 * es la deducción que se cae completa, más multa.
 *
 * LO QUE YA EXISTÍA Y NADIE CONSUMÍA
 *
 *   · `sat_listas_69b`: 14,143 renglones del archivo público del SAT.
 *   · `sat_listado_fuentes`: fuente configurada y última sincronización registrada.
 *   · `evaluar69B()` en `supabase/functions/_shared/listas69b.ts`: lógica pura y probada.
 *
 * El motor fiscal nunca la consultaba, y `cfdi_documents.is_69b_risk` estaba en `false`
 * para los 184 comprobantes — por omisión, no por cruce.
 *
 * SE REUTILIZA `evaluar69B`, NO SE REESCRIBE
 *
 * Esa función ya resuelve lo delicado: ordena las apariciones por publicación MÁS
 * RECIENTE y decide con la vigente. Un contribuyente que DESVIRTUÓ la presunción o
 * ganó sentencia favorable **no** es riesgo actual. Marcarlo sería un falso positivo con
 * consecuencias legales — exactamente el tipo de error que este proyecto evita.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  evaluar69B,
  type Fila69B,
  type Resultado69B,
  type Situacion69B,
} from '@/kontia/shared69b/listas69b';

// Se reexporta la lógica pura para que los candados la prueben sin depender de la DB.
export { evaluar69B };
export type { Fila69B, Resultado69B, Situacion69B };

export interface EstadoLista69B {
  nombre: string;
  last_synced_at: string | null;
  last_row_count: number | null;
  last_error: string | null;
  /** Días transcurridos desde la última sincronización. null si nunca se sincronizó. */
  dias_desde_sync: number | null;
  /** true si la lista tiene más de 7 días: el cruce puede estar desactualizado. */
  desactualizada: boolean;
}

/** Umbral de frescura: el listado del SAT cambia a diario como mucho. */
const DIAS_FRESCURA = 7;

/**
 * Carga el estado 69-B de un conjunto de RFC.
 *
 * Devuelve un mapa RFC → resultado. Los RFC sin registro simplemente no aparecen en el
 * mapa (equivale a «sin registro en los listados»), para no inflar la respuesta.
 */
export async function cargarRiesgo69B(rfcs: string[]): Promise<Map<string, Resultado69B>> {
  const mapa = new Map<string, Resultado69B>();
  const objetivo = [...new Set(rfcs.map((r) => r.trim().toUpperCase()).filter(Boolean))];
  if (objetivo.length === 0) return mapa;

  const sb = getSupabase();
  for (let i = 0; i < objetivo.length; i += 150) {
    const lote = objetivo.slice(i, i + 150);
    const { data, error } = await sb
      .from('sat_listas_69b')
      .select('rfc, nombre_contribuyente, lista_type, fecha_publicacion, oficio_global')
      .in('rfc', lote);
    if (error) throw new Error(`Leyendo los listados 69-B: ${error.message}`);

    // Se agrupan TODAS las apariciones por RFC: `evaluar69B` necesita el historial
    // completo para resolver cuál es la situación vigente.
    const porRfc = new Map<string, Array<{
      rfc: string;
      nombre: string;
      situacion: Situacion69B;
      situacionOriginal: string;
      fechaPublicacion: string | null;
      oficio: string | null;
    }>>();
    for (const f of data ?? []) {
      const rfc = String(f.rfc).toUpperCase();
      const arr = porRfc.get(rfc) ?? [];
      arr.push({
        rfc,
        nombre: String(f.nombre_contribuyente ?? ''),
        situacion: String(f.lista_type) as Situacion69B,
        situacionOriginal: String(f.lista_type),
        fechaPublicacion: (f.fecha_publicacion as string | null) ?? null,
        oficio: (f.oficio_global as string | null) ?? null,
      });
      porRfc.set(rfc, arr);
    }

    for (const [rfc, filas] of porRfc) {
      mapa.set(rfc, evaluar69B(rfc, filas));
    }
  }
  return mapa;
}

/** Estado de frescura del listado (para poder decirlo en el hallazgo y en la UI). */
export async function estadoLista69B(): Promise<EstadoLista69B | null> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('sat_listado_fuentes')
    .select('nombre, last_synced_at, last_row_count, last_error')
    .eq('is_active', true)
    .order('last_synced_at', { ascending: false })
    .limit(1);
  if (error) throw new Error(`Leyendo el estado de la lista 69-B: ${error.message}`);
  const f = data?.[0];
  if (!f) return null;

  const sincronizada = (f.last_synced_at as string | null) ?? null;
  const dias = sincronizada
    ? Math.floor((Date.now() - new Date(sincronizada).getTime()) / 86_400_000)
    : null;
  return {
    nombre: String(f.nombre),
    last_synced_at: sincronizada,
    last_row_count: f.last_row_count === null ? null : Number(f.last_row_count),
    last_error: (f.last_error as string | null) ?? null,
    dias_desde_sync: dias,
    desactualizada: dias === null || dias > DIAS_FRESCURA,
  };
}

/**
 * Regla y severidad que corresponde a un resultado 69-B.
 *
 * `desvirtuado` y `sentencia_favorable` devuelven `null`: **no generan hallazgo**. La
 * aparición histórica no es riesgo actual y presentarla como tal sería un falso positivo.
 */
export function hallazgoPorSituacion(
  r: Resultado69B
): { regla: string; severidad: 'error' | 'advertencia' } | null {
  if (r.definitivo) return { regla: '69B-DEFINITIVO', severidad: 'error' };
  if (r.presunto) return { regla: '69B-PRESUNTO', severidad: 'advertencia' };
  return null;
}

/** Fundamentos legales por regla. */
export const FUNDAMENTO_69B = {
  '69B-DEFINITIVO':
    'Art. 69-B, párrafo cuarto del CFF — las operaciones amparadas con comprobantes de ' +
    'contribuyentes en el listado definitivo no producen efecto fiscal alguno. ' +
    'Art. 27, fracción III de la LISR — las deducciones deben estar amparadas con ' +
    'comprobantes que reúnan requisitos y correspondan a operaciones reales.',
  '69B-PRESUNTO':
    'Art. 69-B, párrafo segundo del CFF — el contribuyente está en el listado de ' +
    'presuntos: la operación es vulnerable mientras no desvirtúe. Conviene revisar antes ' +
    'de deducir o acreditar el IVA.',
} as const;
