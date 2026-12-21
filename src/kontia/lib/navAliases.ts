/**
 * KONTIA — Alias de navegación (aditivos, sin romper rutas actuales)
 * ---------------------------------------------------------------------------
 * El sidebar conserva sus rutas canónicas. Estos alias existen para que enlaces nuevos
 * (/ventas/…, /compras/…, /fiscal/…) y material de venta funcionen sin duplicar pantallas.
 * Se resuelven como redirects 1:1; nunca reescriben la URL canónica ni la navegación.
 */
export interface NavAlias {
  from: string;
  to: string;
  label: string;
}

export const NAV_ALIASES: NavAlias[] = [
  { from: '/inicio', to: '/', label: 'Inicio' },
  { from: '/bancos/conciliacion', to: '/conciliacion', label: 'Conciliación bancaria' },
  { from: '/ventas/facturas', to: '/reportes/cfdi-emitidos', label: 'Facturas emitidas' },
  { from: '/ventas/cobranza', to: '/cobranza', label: 'Cobranza (CxC)' },
  { from: '/ventas/cobranza/aplicar', to: '/cobranza/ppd', label: 'Aplicar cobro PPD' },
  { from: '/ventas/rep', to: '/rep', label: 'Complementos de pago (REP)' },
  { from: '/compras/facturas', to: '/reportes/cfdi-recibidos', label: 'CFDI recibidos' },
  { from: '/compras/proveedores', to: '/proveedores', label: 'Proveedores y CRM' },
  { from: '/fiscal/obligaciones', to: '/obligaciones', label: 'Obligaciones SAT' },
  { from: '/fiscal/calendario', to: '/calendario', label: 'Calendario fiscal' },
];

/** Rutas canónicas que ya existen; un alias nunca debe sombrear una de ellas. */
export const RUTAS_CANONICAS = [
  '/', '/inicio/operacion', '/conciliacion', '/cuentas', '/polizas', '/clasificacion',
  '/calculo-601', '/reportes', '/ventas/clientes', '/compras/pagos', '/contabilidad/electronica',
  '/contabilidad/balanza', '/contabilidad/cierre', '/contabilidad/cambios-capital',
  '/contabilidad/diagnostico-cierre', '/contabilidad/estado-resultados', '/contabilidad/balance-general',
  '/open-banking', '/contabilidad/apertura', '/cobranza', '/cobranza/registro', '/cobranza/pue',
  '/cobranza/ppd', '/proveedores', '/compras/repse', '/revision', '/nomina', '/personal',
  '/gastos', '/inventarios', '/declaraciones', '/reportes/cfdi-emitidos', '/reportes/cfdi-recibidos',
  '/reportes/libro', '/reportes/cfdi-retenciones', '/flujo-efectivo', '/rep', '/rep/cobros',
  '/obligaciones', '/calendario', '/inteligencia', '/configuracion/conexiones',
  '/configuracion/modelo-fiscal', '/configuracion/certificados', '/configuracion/auditoria',
];
