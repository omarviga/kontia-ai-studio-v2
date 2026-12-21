// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { getSupabase } from '../lib/supabase';
import { construirNotificacionesVencimientos, DIAS_AVISO_POR_OMISION } from './notificacionesVencimientos';

export function fechaVencimientos() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Mexico_City' }).format(new Date());
}

function sumarDias(iso: string, dias: number): string {
  const [anio, mes, dia] = String(iso).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(anio, mes - 1, dia + dias)).toISOString().slice(0, 10);
}

export async function cargarVencimientos(orgId: string, entidadId: string, hoy: string) {
  const sb = getSupabase();
  const limite = sumarDias(hoy, DIAS_AVISO_POR_OMISION);
  const { data: filas, error } = await sb
    .from('tax_obligations')
    .select('obligation_key, obligation_name, due_date, status')
    .eq('organization_id', orgId)
    .eq('legal_entity_id', entidadId)
    .not('status', 'eq', 'presentada')
    .not('status', 'eq', 'pagada')
    .not('status', 'eq', 'no_aplica')
    .lte('due_date', limite)
    .order('due_date', { ascending: true })
    .limit(100);
  if (error) throw new Error(error.message);

  return construirNotificacionesVencimientos({
    hoy,
    diasAviso: DIAS_AVISO_POR_OMISION,
    obligaciones: (filas ?? []).map((fila) => ({
      key: String(fila.obligation_key),
      nombre: String(fila.obligation_name),
      dueDate: String(fila.due_date).slice(0, 10),
      estado: String(fila.status),
    })),
  });
}
