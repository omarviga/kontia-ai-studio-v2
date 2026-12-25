/**
 * KONTIA — Pulso de negocio (Inicio)
 * Consume la RPC `dashboard_pulse` (una sola llamada) y traduce los eventos técnicos a lenguaje
 * humano. La lógica pura de traducción/fechas se prueba sin red en `test:dashboard-pulse`.
 */

import type { NotificacionVencimiento } from './notificacionesVencimientos';

export type SeveridadAlerta = 'error' | 'warning' | 'info';

export interface AlertaPulso {
  severidad: SeveridadAlerta;
  titulo: string;
  mensaje: string;
  ruta: string;
  accion: string;
}

export function construirBandejaPendientes(
  alertas: AlertaPulso[],
  vencimientos: NotificacionVencimiento[] | undefined
) {
  const orden = { error: 0, warning: 1, info: 2 };
  const pendientes = alertas
    .filter((alerta) => alerta.ruta !== '/obligaciones' || !vencimientos?.some((vencimiento) =>
      alerta.mensaje.startsWith(`${vencimiento.nombre} de `) &&
      alerta.mensaje.endsWith(`(vence ${vencimiento.dueDate.split('-').reverse().join('/')}).`)
    ))
    .map((alerta) => ({ ...alerta, id: `${alerta.ruta}:${alerta.titulo}` }));

  for (const vencimiento of vencimientos ?? []) {
    pendientes.push({
      id: `fiscal:${vencimiento.id}`,
      severidad: vencimiento.severidad === 'proxima' ? 'warning' : 'error',
      titulo: vencimiento.nombre,
      mensaje: vencimiento.mensaje,
      ruta: vencimiento.ruta,
      accion: 'Ver obligaciones',
    });
  }
  return pendientes.sort((a, b) => orden[a.severidad] - orden[b.severidad]);
}

export interface EventoPulso {
  event_type: string;
  created_at: string;
  entity_type: string | null;
}

export interface PulsoNegocio {
  bancos: {
    saldo: number;
    cuentas: number;
    saldo_reportado?: number;
    flujo_neto_movs?: number;
    saldo_fuente?: 'current_balance' | 'balance_after' | 'flujo_movs';
  };
  cxc: { total: number; facturas: number; vencidas: number; monto_vencido: number };
  cxp: { total: number; facturas: number };
  resultado: {
    periodo: string | null;
    ventas: number;
    compras: number;
    resultado: number;
    fuente: string;
    anterior?: {
      periodo: string | null;
      ventas: number;
      compras: number;
      resultado: number;
    };
  };
  conciliacion: { pendientes: number; total: number; conciliados: number };
  serie: Array<{ mes: string; entradas: number; salidas: number; neto: number }>;
  alertas: AlertaPulso[];
  eventos: EventoPulso[];
  generado_at: string;
}

/** Carga el pulso desde la RPC. Si falla, lanza con el mensaje de Supabase. */
export async function cargarPulso(
  sb: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> },
  organizationId: string,
  legalEntityId: string,
  periodo?: string | null
): Promise<PulsoNegocio> {
  const usarPeriodo = Boolean(periodo);
  const { data, error } = usarPeriodo
    ? await sb.rpc('dashboard_pulse_periodo', {
        p_organization_id: organizationId,
        p_legal_entity_id: legalEntityId,
        p_periodo: periodo,
      })
    : await sb.rpc('dashboard_pulse', {
        p_organization_id: organizationId,
        p_legal_entity_id: legalEntityId,
      });
  if (error) throw new Error(error.message);
  if (!data || typeof data !== 'object') throw new Error('El pulso de negocio vino vacío.');
  const pulso = data as PulsoNegocio;
  // La RPC histórica usa «cobranza»; la UI usa el término de cartera.
  pulso.alertas = (pulso.alertas ?? []).map((a) =>
    a.titulo === 'Cobranza vencida'
      ? { ...a, titulo: 'Cartera vencida', accion: 'Ir a cartera' }
      : a
  );
  return pulso;
}

const TRADUCCIONES: Record<string, string> = {
  match_approved: 'Se aprobó una conciliación bancaria.',
  match_rejected: 'Se rechazó una conciliación bancaria.',
  match_manual: 'Se concilió un movimiento manualmente.',
  bank_sync_completed: 'Se sincronizó una cuenta bancaria.',
  bank_connection_created: 'Se conectó una cuenta bancaria.',
  bank_connection_revoked: 'Se revocó una conexión bancaria.',
  cfdi_imported: 'Se importaron facturas (CFDI).',
  journal_imported: 'Se importó una póliza contable.',
  journal_posted: 'Se contabilizó una póliza.',
  journal_reversed: 'Se revirtió una póliza.',
  period_closed: 'Se cerró un período contable.',
  period_reopened: 'Se reabrió un período contable.',
  payroll_disbursement_reconciled: 'Se concilió una dispersión de nómina.',
  tax_calculation_registered: 'Se registró un cálculo de impuestos.',
  tax_calculation_recalculated: 'Se recalculó un impuesto.',
  diot_generated: 'Se generó la DIOT.',
  cfdi_relation_created: 'Se vinculó una nota de crédito.',
};

/** Traduce un evento de auditoría a lenguaje de negocio (fallback legible, no técnico). */
export function traducirEvento(evento: Pick<EventoPulso, 'event_type'>): string {
  const clave = String(evento.event_type ?? '').trim();
  if (TRADUCCIONES[clave]) return TRADUCCIONES[clave];
  const texto = clave.replace(/_/g, ' ').trim();
  return texto ? `Actividad: ${texto}.` : 'Actividad registrada.';
}

/** Fecha relativa en español a partir de dos ISO; determinista para pruebas. */
export function formatearHace(desdeIso: string, ahoraIso: string): string {
  const desde = new Date(desdeIso).getTime();
  const ahora = new Date(ahoraIso).getTime();
  if (!Number.isFinite(desde) || !Number.isFinite(ahora)) return '';
  const minutos = Math.max(0, Math.floor((ahora - desde) / 60_000));
  if (minutos < 1) return 'Hace un momento';
  if (minutos < 60) return `Hace ${minutos} minuto${minutos === 1 ? '' : 's'}`;
  const horas = Math.floor(minutos / 60);
  if (horas < 24) return `Hace ${horas} hora${horas === 1 ? '' : 's'}`;
  const dias = Math.floor(horas / 24);
  if (dias === 1) return 'Ayer';
  if (dias < 7) return `Hace ${dias} días`;
  return new Date(desdeIso).toLocaleDateString('es-MX');
}

/** Devuelve la ruta de importación sugerida cuando una KPI está en cero. */
export function accionVacio(kpi: 'bancos' | 'cxc' | 'cxp'): { texto: string; ruta: string } {
  if (kpi === 'bancos') return { texto: 'Conectar banco', ruta: '/open-banking' };
  if (kpi === 'cxc') return { texto: 'Importar CFDI', ruta: '/reportes/cfdi-emitidos' };
  return { texto: 'Importar CFDI recibidos', ruta: '/reportes/cfdi-recibidos' };
}

const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];

/** Etiqueta humana de un período YYYY-MM («octubre 2026»). */
export function etiquetaPeriodo(periodo: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periodo ?? ''));
  if (!m) return 'Sin período';
  const mes = Number(m[2]);
  return mes >= 1 && mes <= 12 ? `${MESES[mes - 1]} ${m[1]}` : String(periodo);
}

/** Diferencia absoluta del resultado actual contra el mes anterior. */
export function diferenciaResultado(actual: number, anterior: number | null | undefined): number | null {
  if (typeof anterior !== 'number' || !Number.isFinite(anterior)) return null;
  return Number(actual) - anterior;
}

/** Texto breve del comparativo («+$8,700 vs septiembre 2026»). */
export function textoComparativo(actual: number, anterior: number | null | undefined, periodoAnterior: string | null | undefined): string {
  const delta = diferenciaResultado(actual, anterior);
  if (delta === null || !periodoAnterior) return 'Sin mes anterior comparable';
  const signo = delta > 0 ? '+' : '';
  return `${signo}${delta.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 })} vs ${etiquetaPeriodo(periodoAnterior)}`;
}
