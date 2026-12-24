/**
 * KONTIA — Catálogo de navegación operativa y flujo diario del despacho
 * ---------------------------------------------------------------------------
 * Unifica:
 *   1. Los 4 pasos del ciclo mensual del contador (para saltos en 1 clic sin
 *      buscar entre acordeones).
 *   2. Accesos directos a sub-módulos y pestañas clave dentro de hubs (p. ej.
 *      DIOT, Paquete mensual SAT, Balanza, SUA, Monitor CFDI) para Cmd/Ctrl+K.
 *   3. Búsqueda instantánea de empresas/RFC del despacho desde cualquier vista.
 */
import type { EntidadActiva } from '@/kontia/hooks/useActiveEntity';

export interface PasoCicloMensual {
  id: 'comprobantes' | 'conciliacion' | 'impuestos' | 'cierre';
  numero: number;
  titulo: string;
  subtitulo: string;
  ruta: string;
  /** Prefijos de pathname que activan este paso. */
  coincideCon: string[];
}

export const PASOS_CICLO_MENSUAL: readonly PasoCicloMensual[] = [
  {
    id: 'comprobantes',
    numero: 1,
    titulo: 'Comprobantes y bancos',
    subtitulo: 'XML, gastos y extractos',
    ruta: '/facturas',
    coincideCon: ['/facturas', '/cuentas', '/gastos', '/cobranza/ppd', '/nomina'],
  },
  {
    id: 'conciliacion',
    numero: 2,
    titulo: 'Conciliar',
    subtitulo: 'Banco vs CFDI',
    ruta: '/conciliacion',
    coincideCon: ['/conciliacion', '/cartera', '/proveedores'],
  },
  {
    id: 'impuestos',
    numero: 3,
    titulo: 'Impuestos y DIOT',
    subtitulo: 'ISR, IVA y retenciones',
    ruta: '/calculo-601',
    coincideCon: ['/calculo-601', '/declaraciones', '/obligaciones', '/fiscal'],
  },
  {
    id: 'cierre',
    numero: 4,
    titulo: 'Cierre y Paquete SAT',
    subtitulo: 'Pólizas, balanza y ZIP',
    ruta: '/contabilidad/cierre?tab=paquete',
    coincideCon: ['/contabilidad/cierre', '/contabilidad/electronica', '/contabilidad/balanza', '/contabilidad/bandeja-inteligente'],
  },
];

export interface AccesoDirectoModulo {
  to: string;
  label: string;
  grupo: string;
  aliases: string[];
  /** Roles permitidos (si se omite, basta tener sesión activa con rol). */
  rolesContables?: boolean;
}

export const ACCESOS_SUBMODULOS: readonly AccesoDirectoModulo[] = [
  {
    to: '/?tab=empresas',
    label: 'Tablero multiempresa (todos los RFC)',
    grupo: 'Despacho',
    aliases: ['despacho', 'multiempresa', 'todos los rfc', 'clientes activos', 'semaforo', 'prioridades', 'pre-cierre'],
  },
  {
    to: '/contabilidad/cierre?tab=paquete',
    label: 'Paquete mensual SAT (ZIP y papeles)',
    grupo: 'Cierre SAT',
    aliases: ['paquete mensual', 'zip sat', 'descargar cierre', 'expediente mensual', 'anexo 24', 'contpaqi'],
    rolesContables: true,
  },
  {
    to: '/declaraciones',
    label: 'DIOT y conciliación IVA vs ISR',
    grupo: 'Impuestos',
    aliases: ['diot', 'declaraciones', 'conciliacion cruzada', 'iva vs isr', 'retenciones declaradas'],
    rolesContables: true,
  },
  {
    to: '/contabilidad/balanza',
    label: 'Balanza de comprobación',
    grupo: 'Contabilidad',
    aliases: ['balanza', 'sumas y saldos', 'cuentas contables mes'],
    rolesContables: true,
  },
  {
    to: '/contabilidad/estado-resultados',
    label: 'Estado de resultados',
    grupo: 'Estados financieros',
    aliases: ['estado de resultados', 'utilidad', 'perdida', 'pyg'],
  },
  {
    to: '/contabilidad/balance-general',
    label: 'Balance general',
    grupo: 'Estados financieros',
    aliases: ['balance general', 'activo pasivo capital', 'situacion financiera'],
  },
  {
    to: '/contabilidad/bandeja-inteligente',
    label: 'Bandeja inteligente (clasificación IA / DFN)',
    grupo: 'Contabilidad',
    aliases: ['bandeja inteligente', 'dfn', 'deducibilidad', 'clasificar cfdi'],
    rolesContables: true,
  },
  {
    to: '/cobranza/ppd?tab=monitor',
    label: 'Monitor automático REP / PPD',
    grupo: 'Operación diaria',
    aliases: ['monitor rep', 'complementos faltantes', 'ppd vencidos'],
  },
  {
    to: '/obligaciones',
    label: 'Obligaciones y calendario SAT (día 17)',
    grupo: 'Impuestos',
    aliases: ['obligaciones', 'dia 17', 'vencimientos sat', 'calendario'],
  },
  {
    to: '/nomina/sua',
    label: 'SUA e IDSE (IMSS / INFONAVIT)',
    grupo: 'Nómina',
    aliases: ['sua', 'idse', 'imss', 'infonavit', 'cuotas obrero patronales'],
  },
  {
    to: '/nomina/imss',
    label: 'Cálculo IMSS y cédulas',
    grupo: 'Nómina',
    aliases: ['cedulas imss', 'salario diario integrado', 'sdi'],
  },
  {
    to: '/contabilidad/activos-fijos',
    label: 'Activos fijos y depreciación',
    grupo: 'Contabilidad',
    aliases: ['activos fijos', 'depreciacion', 'moi', 'inpc'],
    rolesContables: true,
  },
  {
    to: '/contabilidad/apertura',
    label: 'Saldos iniciales / apertura',
    grupo: 'Contabilidad',
    aliases: ['saldos iniciales', 'poliza de apertura'],
    rolesContables: true,
  },
  {
    to: '/fiscal/carta-porte',
    label: 'Carta Porte 3.1',
    grupo: 'Fiscal',
    aliases: ['carta porte', 'traslados', 'autotransporte'],
  },
];

export function normalizarTextoBusqueda(valor: string): string {
  return valor
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function resolverPasoActivo(pathname: string): PasoCicloMensual['id'] | null {
  for (const paso of PASOS_CICLO_MENSUAL) {
    if (paso.coincideCon.some((prefijo) => pathname === prefijo || pathname.startsWith(`${prefijo}/`))) {
      return paso.id;
    }
  }
  return null;
}

export interface ResultadoModuloBusqueda {
  to: string;
  label: string;
  grupo: string;
}

export function buscarModulosYSubmodulos(
  consulta: string,
  principales: ReadonlyArray<{ to: string; label: string; aliases?: string[] }>,
  tieneAccesoContable: boolean,
): ResultadoModuloBusqueda[] {
  const q = normalizarTextoBusqueda(consulta);
  if (!q) return [];

  const vistos = new Set<string>();
  const resultados: ResultadoModuloBusqueda[] = [];

  for (const item of principales) {
    const coincide =
      normalizarTextoBusqueda(item.label).includes(q) ||
      (item.aliases ?? []).some((a) => normalizarTextoBusqueda(a).includes(q));
    if (coincide && !vistos.has(item.to)) {
      vistos.add(item.to);
      resultados.push({ to: item.to, label: item.label, grupo: 'Menú principal' });
    }
  }

  for (const sub of ACCESOS_SUBMODULOS) {
    if (sub.rolesContables && !tieneAccesoContable) continue;
    const coincide =
      normalizarTextoBusqueda(sub.label).includes(q) ||
      sub.aliases.some((a) => normalizarTextoBusqueda(a).includes(q));
    if (coincide && !vistos.has(sub.to)) {
      vistos.add(sub.to);
      resultados.push({ to: sub.to, label: sub.label, grupo: sub.grupo });
    }
  }

  return resultados.slice(0, 10);
}

export function buscarEntidadesPorTexto(
  consulta: string,
  entidades: readonly EntidadActiva[],
  limite = 6,
): EntidadActiva[] {
  const q = normalizarTextoBusqueda(consulta);
  if (!q) return [];
  return entidades
    .filter((e) => {
      const rfc = normalizarTextoBusqueda(e.rfc);
      const nombre = normalizarTextoBusqueda(e.legal_name ?? '');
      return rfc.includes(q) || nombre.includes(q);
    })
    .slice(0, limite);
}
