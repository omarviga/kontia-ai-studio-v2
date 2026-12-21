/**
 * KONTIA — Catálogo semilla SAT corregido en modo sombra (arranque en frío / 01010101)
 * ---------------------------------------------------------------------------
 * Módulo PURO que complementa al motor cuando el contribuyente aún no tiene una
 * regla explícita para la ClaveProdServ o cuando el emisor facturó con clave
 * genérica (`01010101`).
 *
 * REGLAS DE MODO SOMBRA (ARRANQUE EN FRÍO):
 *  1. Nunca inventa códigos fuera de `context.satGroups` (solo asigna `satGroup`
 *     si existe y `isPostable === true` en el catálogo cargado).
 *  2. Opera estrictamente en **modo sombra** (`isShadow: true`): todas las
 *     sugerencias del catálogo semilla o por descripción tienen tope `0.60`
 *     (< `UMBRAL_SUGERIDO = 0.65`), quedan en `status = 'review'` y NUNCA entran
 *     a confirmación masiva ni auto-aprobación.
 *  3. Sirven únicamente como referencia visual asistida en el drawer hasta que
 *     el contador valida y enseña la regla real del cliente.
 */

import type { SatGroup, BusinessContext, TargetSubmodule } from './satGroupingCatalog';

export interface SatSeedEntry {
  id: string;
  /** Prefijos de ClaveProdServ (2, 4, 6 u 8 dígitos). Vacío si es regla solo por texto. */
  prefixes: string[];
  direccion: 'emitida' | 'recibida';
  satGroupingCode: string;
  fallbackSatCodes?: string[];
  businessContext: BusinessContext;
  targetSubmodule: TargetSubmodule;
  label: string;
  /** Términos normalizados (sin acentos, minúsculas) en la descripción del CFDI. */
  keywords: string[];
  /** Si aplica umbral de activo fijo o UsoCFDI de inversión (I01–I08). */
  assetCandidate?: {
    satGroupingCode: string;
    fallbackSatCodes?: string[];
    label: string;
  };
}

export interface SeedFallbackInput {
  code: string;
  description: string;
  cfdiUse: string;
  direccion?: 'emitida' | 'recibida';
  unitPrice: number;
  activoFijoThreshold: number;
  satGroups: SatGroup[];
}

export interface SeedFallbackMatch {
  origin: 'seed_prefix' | 'assisted_description';
  isShadow: true;
  seedId: string;
  label: string;
  matchedPrefix?: string;
  matchedKeyword?: string;
  satGroup: SatGroup;
  businessContext: BusinessContext;
  targetSubmodule: TargetSubmodule;
  baseConfidence: number;
  maxConfidence: number;
  corroboratedByDescription: boolean;
  promotedToAsset: boolean;
  reason: string;
}

export const MAX_CONFIDENCE_SOMBRA = 0.60;

export const USOS_CFDI_INVERSION = new Set([
  'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08',
]);

export function normalizarTextoFiscal(texto: string | null | undefined): string {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function esClaveGenericaSat(code: string): boolean {
  return code === '01010101' || code.startsWith('0101');
}

/**
 * Catálogo semilla curado de ClaveProdServ SAT → Anexo 24 (corregido).
 * Códigos destino verificados contra Anexo 24 y `sat_account_groups`.
 */
export const SAT_SEED_CATALOG: ReadonlyArray<SatSeedEntry> = [
  // ---- Telecomunicaciones e Internet (601.50 Teléfono, internet)
  {
    id: 'TELECOM_INTERNET',
    prefixes: ['811121', '831115', '831116', '8311'],
    direccion: 'recibida',
    satGroupingCode: '601.50',
    fallbackSatCodes: ['601.48', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Teléfono, internet y telecomunicaciones',
    keywords: ['internet', 'telefono', 'telefonia', 'celular', 'fibra optica', 'telmex', 'telcel', 'at&t', 'megacable', 'totalplay', 'plan tarifario', 'datos moviles'],
  },
  // ---- Software, nube, TI y licencias (601.32 Servicios administrativos / 601.84)
  {
    id: 'TI_SOFTWARE_NUBE',
    prefixes: ['4323', '811115', '811118', '811122', '811125', '8111'],
    direccion: 'recibida',
    satGroupingCode: '601.32',
    fallbackSatCodes: ['601.50', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Servicios de TI, software y suscripciones en la nube',
    keywords: ['software', 'licencia', 'suscripcion', 'hosting', 'dominio', 'nube', 'cloud', 'saas', 'microsoft', 'google workspace', 'adobe', 'aws', 'antivirus', 'soporte tecnico'],
  },
  // ---- Equipo de cómputo y periféricos (puede ser activo fijo por UsoCFDI I04 o monto)
  {
    id: 'EQUIPO_COMPUTO',
    prefixes: ['432115', '432116', '432117', '432121', '4321', '4322'],
    direccion: 'recibida',
    satGroupingCode: '601.55',
    fallbackSatCodes: ['601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Equipo y accesorios de cómputo',
    keywords: ['laptop', 'computadora', 'notebook', 'monitor', 'impresora', 'servidor', 'macbook', 'workstation', 'escaner', 'no break', 'ups', 'teclado', 'mouse'],
    assetCandidate: {
      satGroupingCode: '156.01',
      fallbackSatCodes: ['160.01'],
      label: 'Equipo de cómputo (activo fijo)',
    },
  },
  // ---- Combustibles y lubricantes (601.48 Combustibles y lubricantes)
  {
    id: 'COMBUSTIBLES',
    prefixes: ['151015', '1510', '1512'],
    direccion: 'recibida',
    satGroupingCode: '601.48',
    fallbackSatCodes: ['601.56', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Combustibles y lubricantes',
    keywords: ['gasolina', 'magna', 'premium', 'diesel', 'combustible', 'pemex', 'lubricante', 'aceite motor'],
  },
  // ---- Papelería y artículos de oficina (601.55 Papelería y artículos de oficina)
  {
    id: 'PAPELERIA_OFICINA',
    prefixes: ['141115', '4412', '4410', '4411', '1411'],
    direccion: 'recibida',
    satGroupingCode: '601.55',
    fallbackSatCodes: ['601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Papelería y artículos de oficina',
    keywords: ['papeleria', 'toner', 'cartucho', 'hojas', 'carpeta', 'pluma', 'boligrafo', 'marcador', 'sobre', 'articulos de oficina'],
  },
  // ---- Hospedaje, alimentos y transporte de viaje (601.49 Viáticos y gastos de viaje)
  {
    id: 'VIATICOS_VIAJE',
    prefixes: ['901115', '901116', '901118', '901015', '901016', '9010', '9011', '781115', '781118', '951116'],
    direccion: 'recibida',
    satGroupingCode: '601.49',
    fallbackSatCodes: ['601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'viaticos',
    label: 'Viáticos, hospedaje, transporte y consumo de viaje',
    keywords: ['hotel', 'hospedaje', 'alojamiento', 'habitacion', 'boleto de avion', 'vuelo', 'aerolinea', 'autobus', 'caseta', 'peaje', 'viatico', 'restaurante', 'alimentos', 'desayuno', 'comida', 'cena', 'uber', 'taxi'],
  },
  // ---- Fletes, paquetería y logística (601.72 / 602.56 Fletes y acarreos — corregido de 601.51 Agua)
  {
    id: 'FLETES_PAQUETERIA',
    prefixes: ['781018', '781022', '7810', '7812', '7814'],
    direccion: 'recibida',
    satGroupingCode: '601.72',
    fallbackSatCodes: ['602.56', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Fletes, envíos y paquetería',
    keywords: ['flete', 'envio', 'paqueteria', 'mensajeria', 'guia', 'acarreo', 'transporte carga', 'dhl', 'fedex', 'estafeta', 'ups'],
  },
  // ---- Servicios profesionales / honorarios / contabilidad / legal (601.34 Honorarios PM / 601.33 PF)
  {
    id: 'HONORARIOS_PROFESIONALES',
    prefixes: ['8010', '8011', '8012', '841115', '841116', '8411'],
    direccion: 'recibida',
    satGroupingCode: '601.34',
    fallbackSatCodes: ['601.33', '601.32', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Honorarios y servicios profesionales',
    keywords: ['honorario', 'consultoria', 'asesoria', 'contabilidad', 'auditoria', 'servicios profesionales', 'abogado', 'notario', 'dictamen', 'capacitacion'],
  },
  // ---- Arrendamiento de inmuebles / oficinas / equipo (601.45 Arrendamiento)
  {
    id: 'ARRENDAMIENTO',
    prefixes: ['801315', '8013'],
    direccion: 'recibida',
    satGroupingCode: '601.45',
    fallbackSatCodes: ['601.46', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Arrendamiento y renta',
    keywords: ['renta', 'arrendamiento', 'alquiler', 'oficina', 'bodega', 'local comercial', 'estacionamiento'],
  },
  // ---- Agua potable (601.51 Agua)
  {
    id: 'AGUA_POTABLE',
    prefixes: ['831015'],
    direccion: 'recibida',
    satGroupingCode: '601.51',
    fallbackSatCodes: ['601.52', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Agua potable',
    keywords: ['agua potable', 'suministro de agua', 'alcantarillado'],
  },
  // ---- Energía eléctrica (601.52 Energía eléctrica)
  {
    id: 'ENERGIA_ELECTRICA',
    prefixes: ['831018', '8310'],
    direccion: 'recibida',
    satGroupingCode: '601.52',
    fallbackSatCodes: ['601.51', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Energía eléctrica',
    keywords: ['energia electrica', 'electricidad', 'cfe', 'luz', 'suministro electrico'],
  },
  // ---- Seguros y fianzas (601.57 Seguros y fianzas)
  {
    id: 'SEGUROS_FIANZAS',
    prefixes: ['841315', '841316', '8413'],
    direccion: 'recibida',
    satGroupingCode: '601.57',
    fallbackSatCodes: ['601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Seguros y fianzas',
    keywords: ['seguro', 'poliza', 'prima de seguro', 'fianza', 'cobertura', 'gastos medicos'],
  },
  // ---- Mantenimiento, conservación y limpieza (601.56 Mantenimiento y conservación — corregido de 601.58 Impuestos)
  {
    id: 'MANTENIMIENTO_LIMPIEZA',
    prefixes: ['7210', '7215', '7611', '7612'],
    direccion: 'recibida',
    satGroupingCode: '601.56',
    fallbackSatCodes: ['601.54', '601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Mantenimiento, reparación y limpieza',
    keywords: ['mantenimiento', 'reparacion', 'limpieza', 'fumigacion', 'sanitizacion', 'pintura', 'plomeria', 'instalacion'],
  },
  // ---- Publicidad, mercadotecnia y propaganda (602.61 / 602.56)
  {
    id: 'PUBLICIDAD_MARKETING',
    prefixes: ['8210', '8211', '8212', '8214'],
    direccion: 'recibida',
    satGroupingCode: '602.61',
    fallbackSatCodes: ['602.56', '601.61', '602.84', '601.84'],
    businessContext: 'gasto_venta',
    targetSubmodule: 'gastos',
    label: 'Propaganda y publicidad',
    keywords: ['publicidad', 'propaganda', 'marketing', 'mercadotecnia', 'pauta', 'anuncio', 'meta ads', 'google ads', 'diseno grafico', 'impresion lona'],
  },
  // ---- Comisiones y servicios bancarios (701.10 Comisiones bancarias, con fallback 603.03 si 701 no es postable)
  {
    id: 'FINANCIERO_BANCARIO',
    prefixes: ['841215', '8412'],
    direccion: 'recibida',
    satGroupingCode: '701.10',
    fallbackSatCodes: ['701.01', '603.03', '601.84'],
    businessContext: 'financiero',
    targetSubmodule: 'gastos',
    label: 'Comisiones y servicios financieros',
    keywords: ['comision bancaria', 'manejo de cuenta', 'anualidad tarjeta', 'spei', 'interes', 'financiero', 'terminal punto de venta'],
  },
  // ---- Mobiliario y equipo de oficina (candidato a activo fijo 155.01 / 160.01)
  {
    id: 'MOBILIARIO_OFICINA',
    prefixes: ['561015', '561017', '5610', '5611'],
    direccion: 'recibida',
    satGroupingCode: '601.55',
    fallbackSatCodes: ['601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Mobiliario y equipo de oficina',
    keywords: ['escritorio', 'silla ergonomica', 'archivero', 'mueble', 'mobiliario', 'estante'],
    assetCandidate: {
      satGroupingCode: '155.01',
      fallbackSatCodes: ['160.01'],
      label: 'Mobiliario y equipo de oficina (activo fijo)',
    },
  },
  // ---- Maquinaria, herramienta y equipo industrial (601.56 Mantenimiento/consumibles o 153.01/160.01)
  {
    id: 'MAQUINARIA_HERRAMIENTA',
    prefixes: ['2315', '2320', '2711', '4014', '4015'],
    direccion: 'recibida',
    satGroupingCode: '601.56',
    fallbackSatCodes: ['601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Herramienta y maquinaria',
    keywords: ['maquinaria', 'taladro', 'compresor', 'herramienta', 'equipo industrial', 'montacargas'],
    assetCandidate: {
      satGroupingCode: '153.01',
      fallbackSatCodes: ['160.01'],
      label: 'Maquinaria y equipo (activo fijo)',
    },
  },
  // ---- Vehículos y transporte (601.56 mantenimiento o 154.01/160.01 activo fijo)
  {
    id: 'VEHICULOS_TRANSPORTE',
    prefixes: ['251015', '2510'],
    direccion: 'recibida',
    satGroupingCode: '601.56',
    fallbackSatCodes: ['601.84', '601.02'],
    businessContext: 'gasto_general',
    targetSubmodule: 'gastos',
    label: 'Vehículos y equipo de transporte',
    keywords: ['automovil', 'camioneta', 'vehiculo', 'motocicleta', 'flotilla'],
    assetCandidate: {
      satGroupingCode: '154.01',
      fallbackSatCodes: ['160.01'],
      label: 'Equipo de transporte (activo fijo)',
    },
  },
  // ---- Compras / materia prima / mercancía
  {
    id: 'COMPRAS_MERCANCIAS',
    prefixes: ['10', '11', '12', '13', '24', '30', '31', '39', '41', '50', '51', '52', '53', '55'],
    direccion: 'recibida',
    satGroupingCode: '502.01',
    fallbackSatCodes: ['501.01', '501.08'],
    businessContext: 'costo',
    targetSubmodule: 'compras',
    label: 'Compras de mercancías, insumos o materia prima',
    keywords: ['mercancia', 'materia prima', 'insumo', 'inventario', 'lote', 'producto terminado', 'caja con', 'pieza'],
  },
  // ---- Ventas emitidas (productos o servicios)
  {
    id: 'VENTAS_EMITIDAS',
    prefixes: ['10', '11', '12', '13', '14', '20', '21', '22', '23', '24', '25', '30', '31', '43', '50', '51', '52', '53', '78', '80', '81', '82', '83', '84', '90'],
    direccion: 'emitida',
    satGroupingCode: '401.02',
    fallbackSatCodes: ['401.03', '401.04', '402.02'],
    businessContext: 'ingreso',
    targetSubmodule: 'ventas',
    label: 'Ingresos por ventas o prestación de servicios',
    keywords: ['venta', 'servicio prestado', 'mensualidad', 'igualas', 'factura venta', 'proyecto'],
  },
];

function resolverSatGroupDesdeSemilla(
  satGroups: SatGroup[],
  primaryCode: string,
  fallbackCodes: string[] = [],
): SatGroup | null {
  const candidates = [primaryCode, ...fallbackCodes];
  for (const code of candidates) {
    const found = satGroups.find((g) => g.code === code && g.isPostable);
    if (found) return found;
  }
  return null;
}

function ajustarContextoSegunGrupo(
  satGroup: SatGroup,
  currentContext: BusinessContext,
): BusinessContext {
  const fam = satGroup.code.slice(0, 3);
  if (fam === '601' || fam === '603') return 'gasto_general';
  if (fam === '602') return 'gasto_venta';
  if (fam === '701' || fam === '702' || fam === '703' || fam === '704') return 'financiero';
  if (fam === '501' || fam === '502' || fam === '503' || fam === '504') return 'costo';
  if (fam === '401' || fam === '402' || fam === '403') return 'ingreso';
  return currentContext;
}

function resolverActivoFijoPorUso(uso: string): { satGroupingCode: string; fallbackSatCodes: string[]; label: string } | null {
  switch (uso) {
    case 'I01':
      return { satGroupingCode: '152.01', fallbackSatCodes: ['160.01'], label: 'Construcciones (activo fijo)' };
    case 'I02':
      return { satGroupingCode: '155.01', fallbackSatCodes: ['160.01'], label: 'Mobiliario y equipo de oficina (activo fijo)' };
    case 'I03':
      return { satGroupingCode: '154.01', fallbackSatCodes: ['160.01'], label: 'Equipo de transporte (activo fijo)' };
    case 'I04':
      return { satGroupingCode: '156.01', fallbackSatCodes: ['160.01'], label: 'Equipo de cómputo (activo fijo)' };
    case 'I05':
    case 'I06':
    case 'I07':
    case 'I08':
      return { satGroupingCode: '153.01', fallbackSatCodes: ['160.01'], label: 'Maquinaria y otros activos fijos' };
    default:
      return null;
  }
}

function encontrarKeywordCoincidente(textoNorm: string, keywords: string[]): string | undefined {
  if (!textoNorm) return undefined;
  let best: string | undefined;
  for (const kw of keywords) {
    const kwNorm = normalizarTextoFiscal(kw);
    if (!kwNorm) continue;
    if (textoNorm.includes(kwNorm)) {
      if (!best || kwNorm.length > best.length) best = kw;
    }
  }
  return best;
}

/**
 * Busca una sugerencia en MODO SOMBRA en el catálogo semilla SAT o por
 * descripción + UsoCFDI cuando no existe regla del contribuyente (arranque en frío).
 * Siempre mantiene tope <= 0.60 (`MAX_CONFIDENCE_SOMBRA`) para exigir revisión humana.
 */
export function sugerirPorCatalogoSemilla(input: SeedFallbackInput): SeedFallbackMatch | null {
  const code = String(input.code ?? '').trim();
  if (!/^\d{8}$/.test(code)) return null;

  const direccion = input.direccion ?? 'recibida';
  const uso = String(input.cfdiUse ?? '').trim().toUpperCase();
  const descNorm = normalizarTextoFiscal(input.description);
  const generica = esClaveGenericaSat(code);

  // 1. Clave no genérica: buscar prefijo más largo en SAT_SEED_CATALOG.
  if (!generica) {
    let bestEntry: SatSeedEntry | null = null;
    let bestPrefix = '';

    for (const entry of SAT_SEED_CATALOG) {
      if (entry.direccion !== direccion) continue;
      for (const prefix of entry.prefixes) {
        if (code.startsWith(prefix) && prefix.length > bestPrefix.length) {
          bestEntry = entry;
          bestPrefix = prefix;
        }
      }
    }

    if (bestEntry) {
      const matchedKeyword = encontrarKeywordCoincidente(descNorm, bestEntry.keywords);
      const corroborated = Boolean(matchedKeyword);

      // ¿Promoción a activo fijo por UsoCFDI I01–I08 o monto sobre umbral?
      const usoInversion = USOS_CFDI_INVERSION.has(uso);
      const sobreUmbral = input.unitPrice >= input.activoFijoThreshold;
      const promoteAsset =
        direccion === 'recibida' &&
        Boolean(bestEntry.assetCandidate) &&
        (usoInversion || sobreUmbral);

      let targetCode = bestEntry.satGroupingCode;
      let targetFallbacks = bestEntry.fallbackSatCodes ?? [];
      let targetContext = bestEntry.businessContext;
      let targetSubmodule = bestEntry.targetSubmodule;
      let targetLabel = bestEntry.label;

      if (promoteAsset && bestEntry.assetCandidate) {
        const byUso = resolverActivoFijoPorUso(uso);
        targetCode = byUso?.satGroupingCode ?? bestEntry.assetCandidate.satGroupingCode;
        targetFallbacks = byUso?.fallbackSatCodes ?? bestEntry.assetCandidate.fallbackSatCodes ?? ['160.01'];
        targetSubmodule = 'activos_fijos';
        targetLabel = byUso?.label ?? bestEntry.assetCandidate.label;
      } else if (direccion === 'recibida' && uso === 'G01' && targetSubmodule === 'gastos' && bestPrefix.length <= 2) {
        targetCode = '502.01';
        targetFallbacks = ['501.01'];
        targetContext = 'costo';
        targetSubmodule = 'compras';
      }

      const satGroup = resolverSatGroupDesdeSemilla(input.satGroups, targetCode, targetFallbacks);
      if (satGroup) {
        const finalContext = promoteAsset
          ? targetContext
          : ajustarContextoSegunGrupo(satGroup, targetContext);
        const len = bestPrefix.length;
        let baseConfidence = len >= 6 ? 0.56 : len >= 4 ? 0.52 : 0.45;
        if (corroborated) baseConfidence += 0.04;
        if (len === 2 && ((uso === 'G01' && targetSubmodule === 'compras') || (uso === 'G03' && finalContext === 'gasto_general'))) {
          baseConfidence += 0.05;
        }
        baseConfidence = Math.min(MAX_CONFIDENCE_SOMBRA, Math.round(baseConfidence * 100) / 100);

        return {
          origin: 'seed_prefix',
          isShadow: true,
          seedId: bestEntry.id,
          label: targetLabel,
          matchedPrefix: bestPrefix,
          ...(matchedKeyword ? { matchedKeyword } : {}),
          satGroup,
          businessContext: finalContext,
          targetSubmodule,
          baseConfidence,
          maxConfidence: MAX_CONFIDENCE_SOMBRA,
          corroboratedByDescription: corroborated,
          promotedToAsset: promoteAsset,
          reason:
            `Modo sombra (arranque en frío · catálogo semilla SAT, prefijo ${bestPrefix} → ${targetLabel})` +
            (matchedKeyword ? `, corroborado por "${matchedKeyword}"` : '') +
            '. Referencia no vinculante: requiere validación del contador.',
        };
      }
    }
  }

  // 2. Clave genérica (01010101) o clave sin prefijo semilla: heurística por descripción + UsoCFDI.
  let bestKwEntry: SatSeedEntry | null = null;
  let bestKw: string | undefined;
  for (const entry of SAT_SEED_CATALOG) {
    if (entry.direccion !== direccion) continue;
    if (entry.id === 'VENTAS_EMITIDAS' || entry.id === 'COMPRAS_MERCANCIAS') continue;
    const kw = encontrarKeywordCoincidente(descNorm, entry.keywords);
    if (kw && (!bestKw || kw.length > bestKw.length)) {
      bestKwEntry = entry;
      bestKw = kw;
    }
  }

  // Si tampoco coincidió una categoría específica, probar compras/ventas por texto o UsoCFDI
  if (!bestKwEntry && direccion === 'recibida') {
    const comprasEntry = SAT_SEED_CATALOG.find((e) => e.id === 'COMPRAS_MERCANCIAS');
    const kwCompra = comprasEntry ? encontrarKeywordCoincidente(descNorm, comprasEntry.keywords) : undefined;
    if (comprasEntry && (kwCompra || uso === 'G01')) {
      bestKwEntry = comprasEntry;
      bestKw = kwCompra ?? 'UsoCFDI G01';
    }
  }
  if (!bestKwEntry && direccion === 'emitida') {
    const ventasEntry = SAT_SEED_CATALOG.find((e) => e.id === 'VENTAS_EMITIDAS');
    if (ventasEntry) {
      bestKwEntry = ventasEntry;
      bestKw = encontrarKeywordCoincidente(descNorm, ventasEntry.keywords) ?? 'CFDI emitido';
    }
  }

  // Último respaldo: UsoCFDI de inversión (I01–I08) en recibida
  if (!bestKwEntry && direccion === 'recibida' && USOS_CFDI_INVERSION.has(uso)) {
    const assetInfo = resolverActivoFijoPorUso(uso);
    if (assetInfo) {
      const satGroup = resolverSatGroupDesdeSemilla(input.satGroups, assetInfo.satGroupingCode, assetInfo.fallbackSatCodes);
      if (satGroup) {
        return {
          origin: 'assisted_description',
          isShadow: true,
          seedId: `USO_${uso}`,
          label: assetInfo.label,
          matchedKeyword: uso,
          satGroup,
          businessContext: 'gasto_general',
          targetSubmodule: 'activos_fijos',
          baseConfidence: 0.54,
          maxConfidence: MAX_CONFIDENCE_SOMBRA,
          corroboratedByDescription: false,
          promotedToAsset: true,
          reason: `Modo sombra por UsoCFDI ${uso} (${assetInfo.label}). Referencia no vinculante: requiere confirmación manual.`,
        };
      }
    }
  }

  if (!bestKwEntry) return null;

  const usoInversion = USOS_CFDI_INVERSION.has(uso);
  const promoteAsset =
    direccion === 'recibida' &&
    Boolean(bestKwEntry.assetCandidate) &&
    (usoInversion || input.unitPrice >= input.activoFijoThreshold);

  let targetCode = bestKwEntry.satGroupingCode;
  let targetFallbacks = bestKwEntry.fallbackSatCodes ?? [];
  let targetSubmodule = bestKwEntry.targetSubmodule;
  let targetLabel = bestKwEntry.label;

  if (promoteAsset && bestKwEntry.assetCandidate) {
    const byUso = resolverActivoFijoPorUso(uso);
    targetCode = byUso?.satGroupingCode ?? bestKwEntry.assetCandidate.satGroupingCode;
    targetFallbacks = byUso?.fallbackSatCodes ?? bestKwEntry.assetCandidate.fallbackSatCodes ?? ['160.01'];
    targetSubmodule = 'activos_fijos';
    targetLabel = byUso?.label ?? bestKwEntry.assetCandidate.label;
  }

  const satGroup = resolverSatGroupDesdeSemilla(input.satGroups, targetCode, targetFallbacks);
  if (!satGroup) return null;

  const finalContext = promoteAsset
    ? bestKwEntry.businessContext
    : ajustarContextoSegunGrupo(satGroup, bestKwEntry.businessContext);

  return {
    origin: 'assisted_description',
    isShadow: true,
    seedId: bestKwEntry.id,
    label: targetLabel,
    ...(bestKw ? { matchedKeyword: bestKw } : {}),
    satGroup,
    businessContext: finalContext,
    targetSubmodule,
    baseConfidence: generica ? 0.55 : 0.52,
    maxConfidence: MAX_CONFIDENCE_SOMBRA,
    corroboratedByDescription: Boolean(bestKw),
    promotedToAsset: promoteAsset,
    reason: generica
      ? `Modo sombra (${code} genérica): sugerencia por descripción ("${bestKw}") → ${targetLabel}. Confirmar manualmente.`
      : `Modo sombra (arranque en frío): sugerencia por descripción ("${bestKw}") → ${targetLabel}. Confirmar manualmente.`,
  };
}

