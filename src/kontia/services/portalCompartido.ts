// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Portal del dueño (enlace mágico de solo lectura)
 * ---------------------------------------------------------------------------
 * El contador genera un token aleatorio de 256 bits, guarda su SHA-256 en `shared_dashboards` y
 * comparte la URL. El dueño abre `/portal/:token` sin sesión y ve SOLO agregados: bancos, CxC/CxP,
 * ventas, compras, serie de 6 meses y antigüedad de cartera.
 *
 * Reglas de seguridad:
 *  · El token nunca se guarda en la base; sólo su SHA-256 (la RPC recibe el hash).
 *  · La normalización del payload es una **lista blanca**: cualquier campo extra que devuelva la
 *    base se descarta antes de llegar a la pantalla.
 *  · Este servicio no consulta CFDI ni tablas del tenant: sólo la RPC `get_shared_dashboard`.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  proyeccionFlujo,
  riesgoCartera,
  type ProyeccionFlujo,
  type RiesgoCartera,
} from '@/kontia/services/biEjecutivoService';

export interface PortalPayload {
  version: number;
  empresa: { nombre: string };
  corte: string;
  periodo: string;
  bancos: { saldo: number; cuentas: number };
  cxc: {
    total: number;
    facturas: number;
    vencidas: number;
    monto_vencido: number;
    buckets: Record<'0_30' | '31_60' | '61_90' | '90_plus', number>;
  };
  cxp: { total: number; facturas: number };
  ventas: number;
  compras: number;
  resultado: number;
  serie: Array<{ mes: string; entradas: number; salidas: number; neto: number }>;
  impuestos: { iva: number | null; isr: number | null; periodo: string; fuente: string };
}

export interface EnlaceCreado {
  id: string;
  url: string;
  expiresAt: string;
  dias: number;
  token: string;
}

export interface PortalVista {
  tarjetas: {
    flujo: ProyeccionFlujo;
    ventas: number;
    compras: number;
    impuestos: { iva: number | null; isr: number | null; total: number | null };
  };
  serie: Array<{ mes: string; ingresos: number; gastos: number; neto: number }>;
  cartera: RiesgoCartera & { pie: Array<{ name: string; value: number; pct: number }> };
}

const BYTES_TOKEN = 32;

function aBase64Url(bytes: Uint8Array): string {
  let binario = '';
  for (const b of bytes) binario += String.fromCharCode(b);
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Token aleatorio de 256 bits en base64url (43 caracteres). */
export function generarTokenPortal(): string {
  const bytes = new Uint8Array(BYTES_TOKEN);
  globalThis.crypto.getRandomValues(bytes);
  return aBase64Url(bytes);
}

/** SHA-256 hexadecimal del token; es lo único que viaja y se guarda. */
export async function hashTokenPortal(token: string): Promise<string> {
  const limpio = String(token ?? '');
  if (!/^[A-Za-z0-9_-]{43}$/.test(limpio)) {
    throw new Error('El token del portal no tiene el formato esperado.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(limpio));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function construirUrlPortal(origen: string, token: string): string {
  const base = String(origen ?? '').replace(/\/+$/, '');
  return `${base}/portal/${token}`;
}

/** Días completos que faltan para que expire el enlace (negativo si ya expiró). */
export function diasRestantes(expiresAt: string, ahora: string): number {
  const fin = new Date(expiresAt).getTime();
  const hoy = new Date(ahora).getTime();
  if (!Number.isFinite(fin) || !Number.isFinite(hoy)) return 0;
  return Math.round((fin - hoy) / 86_400_000);
}

export function enlaceVigente(
  enlace: { expires_at: string; revoked_at?: string | null },
  ahora: string
): boolean {
  if (enlace.revoked_at) return false;
  return new Date(enlace.expires_at).getTime() > new Date(ahora).getTime();
}

const numero = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/**
 * Normaliza el JSON de la RPC con una lista blanca. Un payload desconocido lanza; un payload con
 * campos extra los descarta (nunca se propagan a la UI).
 */
export function normalizarPayloadPortal(raw: unknown): PortalPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('El portal no devolvió datos.');
  }
  const r = raw as Record<string, unknown>;
  if (Number(r.version) !== 1) throw new Error('Versión de portal no soportada.');
  const bancos = (r.bancos ?? {}) as Record<string, unknown>;
  const cxc = (r.cxc ?? {}) as Record<string, unknown>;
  const cxp = (r.cxp ?? {}) as Record<string, unknown>;
  const empresa = (r.empresa ?? {}) as Record<string, unknown>;
  const impuestos = (r.impuestos ?? {}) as Record<string, unknown>;
  const bucketsRaw = (cxc.buckets ?? {}) as Record<string, unknown>;
  const serie = Array.isArray(r.serie) ? r.serie : [];

  return {
    version: 1,
    empresa: { nombre: String(empresa.nombre ?? '').slice(0, 160) },
    corte: String(r.corte ?? '').slice(0, 10),
    periodo: String(r.periodo ?? ''),
    bancos: { saldo: numero(bancos.saldo), cuentas: Math.trunc(numero(bancos.cuentas)) },
    cxc: {
      total: numero(cxc.total),
      facturas: Math.trunc(numero(cxc.facturas)),
      vencidas: Math.trunc(numero(cxc.vencidas)),
      monto_vencido: numero(cxc.monto_vencido),
      buckets: {
        '0_30': numero(bucketsRaw['0_30']),
        '31_60': numero(bucketsRaw['31_60']),
        '61_90': numero(bucketsRaw['61_90']),
        '90_plus': numero(bucketsRaw['90_plus']),
      },
    },
    cxp: { total: numero(cxp.total), facturas: Math.trunc(numero(cxp.facturas)) },
    ventas: numero(r.ventas),
    compras: numero(r.compras),
    resultado: numero(r.resultado),
    serie: serie.slice(-6).map((p) => {
      const punto = (p ?? {}) as Record<string, unknown>;
      return {
        mes: String(punto.mes ?? ''),
        entradas: numero(punto.entradas),
        salidas: numero(punto.salidas),
        neto: numero(punto.neto),
      };
    }),
    impuestos: {
      iva: impuestos.iva === null || impuestos.iva === undefined ? null : numero(impuestos.iva),
      isr: impuestos.isr === null || impuestos.isr === undefined ? null : numero(impuestos.isr),
      periodo: String(impuestos.periodo ?? ''),
      fuente: String(impuestos.fuente ?? ''),
    },
  };
}

/** Convierte el payload en las tarjetas y gráficos del portal (mismas reglas que /inteligencia). */
export function construirVistaPortal(payload: PortalPayload): PortalVista {
  const flujo = proyeccionFlujo({
    saldoBancos: payload.bancos.saldo,
    cxcTotal: payload.cxc.total,
    cxpTotal: payload.cxp.total,
    // El portal no lleva el tiempo de cobro histórico: se declara el supuesto del 50 %.
    tiempoPagoDias: null,
  });
  const cartera = riesgoCartera({ buckets: payload.cxc.buckets, total: payload.cxc.total });
  const iva = payload.impuestos.iva;
  const isr = payload.impuestos.isr;
  const total = iva === null && isr === null ? null : (iva ?? 0) + (isr ?? 0);
  return {
    tarjetas: {
      flujo,
      ventas: payload.ventas,
      compras: payload.compras,
      impuestos: { iva, isr, total },
    },
    serie: payload.serie.map((p) => ({
      mes: p.mes,
      ingresos: p.entradas,
      gastos: p.salidas,
      neto: p.neto,
    })),
    cartera: {
      ...cartera,
      pie: cartera.bandas.map((b) => ({
        name: b.clave === '0_30' ? 'Corriente (0–30)' : `${b.etiqueta}`,
        value: b.monto,
        pct: b.pct,
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Red
// ---------------------------------------------------------------------------

export async function crearEnlacePortal(entrada: {
  organizationId: string;
  legalEntityId: string;
  dias?: number;
  origen?: string;
}): Promise<EnlaceCreado> {
  const token = generarTokenPortal();
  const hash = await hashTokenPortal(token);
  const sb = getSupabase();
  const { data, error } = await sb.rpc('create_shared_dashboard', {
    p_organization_id: entrada.organizationId,
    p_legal_entity_id: entrada.legalEntityId,
    p_token_hash: hash,
    p_dias: entrada.dias ?? 7,
  });
  if (error) throw new Error(error.message);
  const fila = (data ?? {}) as Record<string, unknown>;
  const origen =
    entrada.origen ??
    (typeof window !== 'undefined' ? window.location.origin : 'https://kontia.mx');
  return {
    id: String(fila.id ?? ''),
    url: construirUrlPortal(origen, token),
    expiresAt: String(fila.expires_at ?? ''),
    dias: Number(fila.dias ?? entrada.dias ?? 7),
    token,
  };
}

export async function revocarEnlacePortal(id: string): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb.rpc('revoke_shared_dashboard', { p_id: id });
  if (error) throw new Error(error.message);
}

export async function listarEnlacesPortal(organizationId: string): Promise<
  Array<{ id: string; expires_at: string; revoked_at: string | null; last_viewed_at: string | null; created_at: string }>
> {
  const sb = getSupabase();
  const { data, error } = await sb.rpc('list_shared_dashboards', { p_organization_id: organizationId });
  if (error) throw new Error(error.message);
  return (Array.isArray(data) ? data : []) as Array<{
    id: string;
    expires_at: string;
    revoked_at: string | null;
    last_viewed_at: string | null;
    created_at: string;
  }>;
}

/** Carga el portal público con el token crudo (lo hashea antes de llamar a la RPC). */
export async function cargarPortalPublico(token: string): Promise<PortalPayload> {
  const hash = await hashTokenPortal(token);
  const sb = getSupabase();
  const { data, error } = await sb.rpc('get_shared_dashboard', { p_token_hash: hash });
  if (error) throw new Error(error.message);
  return normalizarPayloadPortal(data);
}
