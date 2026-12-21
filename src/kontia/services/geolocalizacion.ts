// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Geolocalización para viáticos (distancia empresa → CP del CFDI)
 * ---------------------------------------------------------------------------
 * El CP de expedición del CFDI (LugarExpedicion) NO es la ubicación exacta del
 * gasto: se resuelve a nivel municipio/estado (SEPOMEX) y se geocodifica con
 * Nominatim. Sirve como aproximación para el criterio de 50 km; la ubicación
 * real se confirma aparte.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { distanceKm } from './travelRules';

export interface Coordenadas {
  latitud: number;
  longitud: number;
}

/**
 * Geocodifica un lugar (municipio, estado) con Nominatim (OpenStreetMap).
 * Resuelve nombres de ciudad, no códigos postales aislados.
 */
export async function geocodificarLugar(municipio: string, estado: string): Promise<Coordenadas> {
  const q = `${municipio}, ${estado}, México`;
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=mx&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'KONTIA/1.0 (ERP fiscal MX; contacto: soporte@kontia.mx)' },
  });
  if (!res.ok) throw new Error(`Geocodificación falló (HTTP ${res.status})`);
  const data = (await res.json()) as Array<{ lat: string; lon: string; display_name: string }>;
  if (!data.length) throw new Error(`Sin coordenadas para ${municipio}, ${estado}`);
  return { latitud: Number(data[0].lat), longitud: Number(data[0].lon) };
}

/**
 * CP → municipio/estado, desde el catálogo SEPOMEX cargado en `codigos_postales`.
 */
export async function municipioDeCodigoPostal(cp: string): Promise<{ municipio: string; estado: string }> {
  const c = String(cp ?? '').trim();
  if (!/^\d{5}$/.test(c)) throw new Error(`Código postal inválido: «${cp}»`);
  const { data, error } = await getSupabase().from('codigos_postales').select('municipio,estado').eq('codigo', c).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`CP ${c} no encontrado en el catálogo SEPOMEX`);
  return { municipio: String(data.municipio), estado: String(data.estado) };
}

/**
 * Geocodifica un código postal: SEPOMEX → municipio/estado → Nominatim → coordenadas.
 */
export async function geocodificarCodigoPostal(cp: string): Promise<Coordenadas> {
  const { municipio, estado } = await municipioDeCodigoPostal(cp);
  return geocodificarLugar(municipio, estado);
}

/**
 * Distancia en km desde el establecimiento de la empresa hasta el CP de
 * expedición de un CFDI. Lanza si el CP no se puede resolver o geocodificar.
 */
export async function distanciaEmpresaACp(
  empresaLatitud: number,
  empresaLongitud: number,
  cp: string,
): Promise<{ km: number; destino: Coordenadas }> {
  const destino = await geocodificarCodigoPostal(cp);
  const km = distanceKm(empresaLatitud, empresaLongitud, destino.latitud, destino.longitud);
  return { km, destino };
}
