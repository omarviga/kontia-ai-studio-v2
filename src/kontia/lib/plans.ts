/**
 * KONTIA — Catálogo de planes y condiciones comerciales
 * ---------------------------------------------------------------------------
 * Alineado con la Propuesta Económica y Anexo A (Orden de Servicio) de
 * PROTEUS DIGITAL MEDIA, S.A.S. (precios en MXN + IVA 16%).
 *
 * No hay pasarela de tarjetas: la contratación y cobro comercial operan
 * mediante Orden de Servicio y transferencia SPEI.
 */
export interface Plan {
  code: 'starter' | 'despacho' | 'enterprise';
  name: string;
  /** Precio mensual de lista en MXN + IVA. */
  monthly: number;
  /** Tarifa fundador (primeros 10 despachos, protegida 12 meses), MXN + IVA/mes. */
  founderMonthly?: number | undefined;
  rfcs: number;
  users: number;
  /** Cuentas bancarias por RFC (null = según cotización). */
  banksPerRfc: number | null;
  /** Costo por RFC adicional mensual en MXN + IVA. */
  extraRfcMonthly?: number | undefined;
  history: string;
  portalLevel: 'Básico' | 'Completo';
  customQuote?: boolean | undefined;
  features: string[];
}

export const PILOT_TERMS = {
  durationDays: 30,
  maxActivePilots: 2,
  creditCondition: '100% acreditable al primer pago anual si convierte antes del día 30',
  protectedMonths: 12,
  autoRenew: false,
  validatedRegime: '601 · General de Ley Personas Morales',
  roadmapRegimes: '612 y 626 (en hoja de ruta; no incluidos por defecto en el piloto)',
} as const;

export const PLANS: Plan[] = [
  {
    code: 'starter',
    name: 'Contador',
    monthly: 490,
    founderMonthly: 245,
    rfcs: 3,
    users: 2,
    banksPerRfc: 1,
    history: '12 meses',
    portalLevel: 'Básico',
    features: [
      '1 a 3 RFC incluidos · 1 cuenta bancaria por RFC',
      'CFDI, conciliación bancaria, DIOT y Anexo 24',
      'Portal del dueño Básico y alertas 69-B',
      'Soporte L–V 9:00–18:00 (Acámbaro)',
    ],
  },
  {
    code: 'despacho',
    name: 'Despacho',
    monthly: 990,
    founderMonthly: 495,
    rfcs: 15,
    users: 6,
    banksPerRfc: 5,
    extraRfcMonthly: 79,
    history: '24 meses',
    portalLevel: 'Completo',
    features: [
      '4 a 15 RFC incluidos · 5 cuentas bancarias por RFC',
      'RFC adicional desde $79 + IVA/mes',
      'Portal del dueño Completo y panel multiempresa',
      'Soporte prioritario por correo y WhatsApp',
    ],
  },
  {
    code: 'enterprise',
    name: 'Despacho Pro',
    monthly: 1690,
    rfcs: 30,
    users: 15,
    banksPerRfc: null,
    extraRfcMonthly: 79,
    history: '48 meses',
    portalLevel: 'Completo',
    customQuote: true,
    features: [
      '16 a 30+ RFC bajo cotización a medida',
      'Migración asistida y capacidad bancaria extendida',
      'Exportación masiva y API según Orden de Servicio',
      'Atención dedicada y SLA comercial 99.5%',
    ],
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
