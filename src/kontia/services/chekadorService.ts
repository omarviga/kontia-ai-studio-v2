/**
 * KONTIA — Cliente de la Edge Function chekador-api.
 * La API key de Chekador vive en los secrets de Supabase, no aquí.
 */
import { getSupabase } from '@/kontia/lib/supabase';

type Accion =
  | 'health'
  | 'empresas.list'
  | 'empresas.create'
  | 'trabajadores.list'
  | 'trabajadores.create'
  | 'asistencia'
  | 'nomina';

async function invocar<T>(organizationId: string, action: Accion, payload: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await getSupabase().functions.invoke('chekador-api', {
    body: { organization_id: organizationId, action, ...payload },
  });
  if (error) {
    const raw = String(error.message ?? '');
    if (/failed to send a request|non-2xx|404|not found/i.test(raw)) {
      throw new Error(
        `El servicio externo de Chekador (Edge Function "chekador-api") no está desplegado o no respondió en Supabase (${raw}). ` +
        'La importación de recibos XML tipo N en /nomina funciona de forma independiente.'
      );
    }
    throw new Error(raw || 'No se pudo conectar con la Edge Function chekador-api.');
  }
  if (data && typeof data === 'object' && 'error' in data) {
    throw new Error(String((data as { error?: { message?: string } }).error?.message ?? 'Chekador rechazó la solicitud.'));
  }
  return data as T;
}

export const chekadorService = {
  health: (org: string) => invocar<{ ok: boolean; db: string; payroll?: string }>(org, 'health'),
  listarEmpresas: (org: string) => invocar<{ items: Array<{ id: string; rfc: string; nombre: string; catalogo_base: string }> }>(org, 'empresas.list'),
  crearEmpresa: (org: string, datos: { rfc: string; nombre: string; catalogo_base?: string; kontia_entity_id?: string }) =>
    invocar<{ id: string; rfc: string; nombre: string; catalogo_base?: string }>(org, 'empresas.create', datos),
  listarTrabajadores: (org: string, empresaId: string) =>
    invocar<{ items: Array<{ id: string; nombre: string; rfc: string; activo: boolean }> }>(org, 'trabajadores.list', { empresa_id: empresaId }),
  crearTrabajador: (org: string, empresaId: string, datos: Record<string, unknown>) =>
    invocar<{ id: string }>(org, 'trabajadores.create', { empresa_id: empresaId, ...datos }),
  asistencia: (org: string, empresaId: string, desde: string, hasta: string) =>
    invocar<{ items: Array<{ id: string; trabajador_id: string; timestamp_utc: string }> }>(org, 'asistencia', { empresa_id: empresaId, desde, hasta }),
  nomina: (org: string, empresaId: string, periodo: string) =>
    invocar<{ estado?: string; detalle?: string }>(org, 'nomina', { empresa_id: empresaId, periodo }),
};
