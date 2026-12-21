/**
 * Entidad legal activa compartida fuera de React.
 *
 * Las páginas que inicializan su propio selector necesitan un valor por
 * omisión coherente. El AuthProvider mantiene este valor sincronizado y el
 * AppShell remonta el contenido al cambiarlo, así que basta con leerlo al
 * inicializar cada página.
 */
let activeEntityId: string | null = null;

export function getActiveLegalEntityId(): string | null {
  return activeEntityId;
}

export function setActiveLegalEntityIdGlobal(entityId: string | null): void {
  activeEntityId = entityId;
}

/** Elige la entidad activa si está en la lista; si no, la primera. */
export function pickActiveEntity<T extends { id: string }>(lista: readonly T[]): T | undefined {
  const id = getActiveLegalEntityId();
  return lista.find((e) => e.id === id) ?? lista[0];
}

/** Aplica el filtro de la entidad activa a un query builder de Supabase. */
export function filterActiveEntity<T>(query: T): T {
  const id = getActiveLegalEntityId();
  if (!id) return query;
  return (query as unknown as { eq: (column: string, value: string) => T }).eq('id', id);
}

/** Consulta la entidad activa (o la primera si aún no hay selección). */
export async function cargarEntidadActiva(
  // El cliente de Supabase es dinámico; se tipa como unknown y se encadena.
  sb: { from: (table: string) => any },
  organizationId: string,
  select = 'id',
): Promise<{ data: any[] | null; error: any }> {
  const base = sb.from('legal_entities').select(select).eq('organization_id', organizationId);
  const consulta = filterActiveEntity(base);
  const { data, error } = await consulta.order('created_at', { ascending: true }).limit(1);
  return { data: (data ?? null) as any[] | null, error };
}
