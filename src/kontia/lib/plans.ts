/**
 * KONTIA — Catálogo de planes (fuente única para la página informativa de precios).
 * ---------------------------------------------------------------------------
 * Valores oficiales, coherentes con `kontia-reimagined/src/lib/plans.ts`.
 * No hay pasarela de pagos: la página es informativa y deriva a venta asistida
 * por WhatsApp. No lee ni escribe `sat_subscription_plans` (el contrato real
 * sigue viviendo en la base; la migración de precios es una decisión aparte).
 */
export interface Plan {
  name: string;
  /** Precio mensual en MXN + IVA. */
  monthly: number;
  rfcs: number;
  users: number;
  history: string;
  features: string[];
}

export const PLANS: Plan[] = [
  {
    name: 'Contador',
    monthly: 490,
    rfcs: 3,
    users: 2,
    history: 'Ejercicio actual',
    features: ['CFDI y conciliación bancaria', 'Contabilidad y reportes', 'Soporte por correo'],
  },
  {
    name: 'Despacho',
    monthly: 990,
    rfcs: 15,
    users: 6,
    history: '24 meses',
    features: ['Todo lo de Contador', 'Portal de clientes y análisis', 'Soporte por correo y WhatsApp'],
  },
  {
    name: 'Despacho Pro',
    monthly: 1690,
    rfcs: 40,
    users: 15,
    history: '48 meses',
    features: ['Todo lo de Despacho', 'Exportación masiva y API', 'Atención prioritaria'],
  },
];

/** Pago anual = 10 mensualidades (2 meses de regalo). */
export function annualTotal(monthly: number): number {
  return monthly * 10;
}

/** Equivalente mensual del pago anual, para mostrar «equivale a $X/mes». */
export function annualMonthly(monthly: number): number {
  return Math.round((monthly * 10) / 12);
}
