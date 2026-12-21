/**
 * KONTIA — Cuentas por defecto (automatización de pólizas)
 * ---------------------------------------------------------------------------
 * Mapeo configurable "tipo de operación → cuenta contable". Fuente de la propuesta automática
 * de cuentas al generar pólizas desde CFDI. No genera pólizas por sí solo: solo resuelve la cuenta.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export const TIPOS_CUENTA_DEFECTO = [
  { tipo: 'gasto_general', nombre: 'Gasto general' },
  { tipo: 'activo_fijo', nombre: 'Activo fijo (inversión I01–I08)' },
  { tipo: 'ingresos', nombre: 'Ingresos por venta' },
  { tipo: 'iva_acreditable', nombre: 'IVA acreditable' },
  { tipo: 'iva_pendiente', nombre: 'IVA pendiente de acreditamiento (PPD recibido)' },
  { tipo: 'iva_trasladado', nombre: 'IVA trasladado' },
  { tipo: 'proveedores', nombre: 'Proveedores (cuentas por pagar)' },
  { tipo: 'clientes', nombre: 'Clientes (cuentas por cobrar)' },
  { tipo: 'retencion_isr', nombre: 'Retención de ISR' },
  { tipo: 'retencion_iva', nombre: 'Retención de IVA' },
  { tipo: 'retencion_locales', nombre: 'Retenciones locales (ISH retenido)' },
  { tipo: 'gasto_isn', nombre: 'Gasto ISN' },
  { tipo: 'isn_por_pagar', nombre: 'ISN por pagar' },
  { tipo: 'bancos', nombre: 'Bancos' },
] as const;

export type TipoCuentaDefecto = (typeof TIPOS_CUENTA_DEFECTO)[number]['tipo'];

export type MapaCuentaDefecto = Record<TipoCuentaDefecto, string | null>;

/** Mapa vacío: todos los tipos sin cuenta (ausencia explícita). */
export const MAPA_VACIO: MapaCuentaDefecto = {
  gasto_general: null, activo_fijo: null, ingresos: null, iva_acreditable: null,
  iva_pendiente: null, iva_trasladado: null,
  proveedores: null, clientes: null, retencion_isr: null, retencion_iva: null,
  retencion_locales: null, gasto_isn: null, isn_por_pagar: null, bancos: null,
};

/** Resuelve (puro) la cuenta por defecto de un tipo; null = no configurada. */
export function resolverCuentaPorDefecto(mapa: MapaCuentaDefecto, tipo: TipoCuentaDefecto): string | null {
  return mapa[tipo] ?? null;
}

/** Convierte filas de la tabla en el mapa tipado (ausencia explícita, no inferencia). */
export function filasAMapa(filas: Array<{ tipo: string; cuenta_id: string }>): MapaCuentaDefecto {
  const mapa: MapaCuentaDefecto = { ...MAPA_VACIO };
  for (const f of filas) {
    if (f.tipo in mapa) mapa[f.tipo as TipoCuentaDefecto] = String(f.cuenta_id);
  }
  return mapa;
}

/** Lee el mapeo configurado para una entidad. */
export async function obtenerCuentasPorDefecto(legalEntityId: string): Promise<MapaCuentaDefecto> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('cuenta_por_defecto')
    .select('tipo, cuenta_id')
    .eq('legal_entity_id', legalEntityId);
  if (error) throw new Error(`Leyendo cuentas por defecto: ${error.message}`);
  return filasAMapa((data ?? []) as Array<{ tipo: string; cuenta_id: string }>);
}

/** Guarda (upsert) la cuenta por defecto de un tipo. */
export async function guardarCuentaPorDefecto(opts: {
  organizationId: string;
  legalEntityId: string;
  tipo: TipoCuentaDefecto;
  cuentaId: string;
}): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb.from('cuenta_por_defecto').upsert(
    {
      organization_id: opts.organizationId,
      legal_entity_id: opts.legalEntityId,
      tipo: opts.tipo,
      cuenta_id: opts.cuentaId,
    },
    { onConflict: 'legal_entity_id,tipo' }
  );
  if (error) throw new Error(`Guardando cuenta por defecto: ${error.message}`);
}
