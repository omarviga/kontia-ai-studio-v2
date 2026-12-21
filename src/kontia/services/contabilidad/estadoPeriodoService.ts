/**
 * KONTIA — Estado oficial del período contable (F3b)
 * ---------------------------------------------------------------------------
 * Acceso a datos separado de la lógica: consulta `fiscal_periods.status` filtrando por
 * organización + entidad + año + mes (RLS `is_org_member` refuerza el aislamiento).
 * La transformación pura (`esPeriodoCerrado`, `etiquetaEstadoPeriodo`) vive en
 * `trazabilidadEstadoResultados.ts`.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import type { EstadoPeriodoOficial } from './auditoriaReporte';

const ESTADOS_OFICIALES: EstadoPeriodoOficial[] = ['open', 'review', 'closed', 'reopened'];

/**
 * Devuelve el estado oficial del período. La ausencia de registro NO se asume como
 * «abierto»: se devuelve `sin_registro` para que el llamador decida.
 */
export async function obtenerEstadoPeriodo(opts: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  mes: number;
}): Promise<EstadoPeriodoOficial> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('fiscal_periods')
    .select('status')
    .eq('organization_id', opts.organizationId)
    .eq('legal_entity_id', opts.legalEntityId)
    .eq('fiscal_year', opts.anio)
    .eq('month', opts.mes)
    .maybeSingle();
  if (error) throw new Error(`Leyendo el estado del período: ${error.message}`);
  if (!data) return 'sin_registro';
  const status = String(data.status);
  return (ESTADOS_OFICIALES as string[]).includes(status) ? (status as EstadoPeriodoOficial) : 'desconocido';
}
