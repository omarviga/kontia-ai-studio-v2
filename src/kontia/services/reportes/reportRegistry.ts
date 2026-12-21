/**
 * KONTIA — Registro de reportes (Hito 5)
 * ---------------------------------------------------------------------------
 * El hub NO duplica reportes que ya tienen su propia sección en la navegación:
 * Balanza, Cambios en el capital y Flujo de efectivo viven en Contabilidad;
 * CFDI emitidos/recibidos en Ventas/Compras (y en la Bandeja); Carta Porte en
 * Impuestos. Aquí sólo se listan los reportes que no tienen otro punto de
 * entrada, para que cada uno viva en un solo lugar.
 *
 * Los reportes nuevos se marcan como `pendiente` hasta implementarse. Ningún
 * reporte declara certificación fiscal del motor.
 */
export type RolReporte = 'owner' | 'admin' | 'accountant' | 'treasury';

export interface ReporteDefinicion {
  id: string;
  titulo: string;
  descripcion: string;
  ruta: string;
  roles: RolReporte[];
  estado: 'disponible' | 'pendiente';
  fuente: string;
  nota?: string;
}

export const REPORTES: ReporteDefinicion[] = [
  {
    id: 'libro',
    titulo: 'Libro diario / mayor / detallado',
    descripcion: 'Partidas por póliza, mayor por cuenta y auxiliar detallado con saldos iniciales.',
    ruta: '/reportes/libro',
    roles: ['owner', 'admin', 'accountant'],
    estado: 'disponible',
    fuente: 'journal_entries + journal_lines + chart_of_accounts',
  },
  {
    id: 'estado-resultados',
    titulo: 'Estado de resultados',
    descripcion: 'Ingresos, costos, gastos y resultado del período.',
    ruta: '/contabilidad/estado-resultados',
    roles: ['owner', 'admin', 'accountant'],
    estado: 'disponible',
    fuente: 'catálogo contable + pólizas',
  },
  {
    id: 'balance-general',
    titulo: 'Balance general',
    descripcion: 'Activo, pasivo y capital a una fecha de corte.',
    ruta: '/contabilidad/balance-general',
    roles: ['owner', 'admin', 'accountant'],
    estado: 'disponible',
    fuente: 'catálogo contable + pólizas',
  },
  {
    id: 'cfdi-retenciones',
    titulo: 'CFDI con retenciones',
    descripcion: 'CFDI con retención de ISR/IVA, tipo de retención y fundamento.',
    ruta: '/reportes/cfdi-retenciones',
    roles: ['owner', 'admin', 'accountant'],
    estado: 'disponible',
    fuente: 'cfdi_documents',
  },
  // Encargo 2026-12-10 (Omar 18:11): la bandeja es una sola.
  // cfdi-emitidos y cfdi-recibidos se quitaron del registry porque sus rutas ya
  // redirigen a /facturas; dejarlas aqui era codigo muerto y contradecia el
  // criterio "no hay bandejas separadas de emitidos/recibidos".
  {
    id: 'balanza',
    titulo: 'Balanza de comprobación',
    descripcion: 'Saldos por cuenta del periodo: inicial, cargos, abonos y final.',
    ruta: '/contabilidad/balanza',
    roles: ['owner', 'admin', 'accountant'],
    estado: 'disponible',
    fuente: 'journal_entries + journal_lines + chart_of_accounts',
  },
];

export function reportesVisibles(role: string | null | undefined): ReporteDefinicion[] {
  if (!role) return [];
  return REPORTES.filter((r) => r.roles.includes(role as RolReporte));
}
