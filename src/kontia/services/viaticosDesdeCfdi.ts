// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Viáticos derivados del CFDI (flujo del despacho)
 * ---------------------------------------------------------------------------
 * El despacho no solicita ni comprueba viajes: recibe CFDI ya emitidos en la
 * bandeja y los contabiliza. Por eso el viaje se DERIVA del CFDI, sin formulario:
 *
 *   destino y distancia  ← CP de lugar de expedición (>50 km de la empresa)
 *   fecha (un día)       ← fecha del CFDI («cada CFDI es el gasto de un día»)
 *   tipo y montos        ← conceptos del XML (clave_prodserv → tipo, importes)
 *
 * Sobre esa derivación el contador hace su CHEQUEO fiscal (no una aprobación de
 * solicitud): CFDI vigente, distancia >50 km y topes diarios LISR 28 V / RLISR 57
 * con `evaluarViaticosDiario`. El exceso va a «Gastos no deducibles»
 * (620000500000) dentro de la misma póliza:
 *
 *   Debe gasto deducible + Debe IVA acreditable + Debe no deducible (exceso)
 *   Haber Proveedores por el total
 *
 * DECISIONES PARAMETRIZABLES (pendientes de Omar, con provisional implementado):
 *  (a) Origen del viajero — `ORIGEN_VIAJERO_POR_DEFECTO = 'despacho'`: el
 *      contador asigna el viajero una vez por CFDI en la bandeja. Si Omar
 *      decide que la empresa lo indique al enviar el XML, se cambia esta
 *      constante a `'empresa_xml'` y el nombre/relación se leen de
 *      `raw_data.viajero` del CFDI (ver `viajeroDesdeEmpresaXml`); el resto del
 *      flujo (chequeo, póliza, expediente) no cambia.
 *  (b) Registro manual de viaje — queda como ruta OPCIONAL y aislada para
 *      gastos sin CFDI (`GastosPage` → «Nuevo viático (manual)» y el expediente
 *      de `TravelValidationPanel`). Ya no es requisito de nada en esta ruta.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { municipioDeCodigoPostal } from '@/kontia/services/geolocalizacion';
import {
  DISTANCIA_MINIMA_KM,
  evaluarViaticosDiario,
  limiteDiario,
  tipoViaticoDeClave,
  type GastoViatico,
  type ResultadoViatico,
  type TipoViatico,
} from '@/kontia/services/fiscal/reglasViaticos';
import {
  repartirEnConceptos,
  totalCalculadoCfdi,
  type ImportesPolizaCfdi,
  type LineaPropuesta,
} from '@/kontia/services/contabilidad/constructorPolizaCfdi';
import { obtenerCuentasPorDefecto, type MapaCuentaDefecto } from '@/kontia/services/contabilidad/cuentaPorDefectoService';

const redondear2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => redondear2(n).toFixed(2);

/** Cuenta del exceso no deducible (LISR 28 V), por código, sin inventar cuentas. */
export const CODIGO_CUENTA_NO_DEDUCIBLE = '620000500000';

// ---------------------------------------------------------------------------
// (a) Origen del viajero — PUNTO DE CAMBIO
// ---------------------------------------------------------------------------
export type OrigenViajero = 'despacho' | 'empresa_xml';

/**
 * Provisional implementado: asignación del despacho en la bandeja.
 * Para tomar el viajero del XML que envía la empresa, cambiar a 'empresa_xml'.
 */
export const ORIGEN_VIAJERO_POR_DEFECTO = 'despacho' as OrigenViajero;

export type RelacionViajero = 'laboral' | 'servicios_profesionales';

export interface ViajeroAsignado {
  nombre: string;
  relacion: RelacionViajero;
  employeeId: string | null;
  origen: OrigenViajero;
}

/** Viajero declarado por la empresa en el XML (sólo se usa con origen 'empresa_xml'). */
export function viajeroDesdeEmpresaXml(rawData: unknown): ViajeroAsignado | null {
  const v = (rawData as { viajero?: { nombre?: unknown; relacion?: unknown } } | null)?.viajero;
  const nombre = String(v?.nombre ?? '').trim();
  if (!nombre) return null;
  return {
    nombre,
    relacion: v?.relacion === 'servicios_profesionales' ? 'servicios_profesionales' : 'laboral',
    employeeId: null,
    origen: 'empresa_xml',
  };
}

// ---------------------------------------------------------------------------
// Derivación del viaje desde el CFDI (puro)
// ---------------------------------------------------------------------------
export interface CfdiParaViatico {
  id: string;
  uuid: string;
  /** Fecha de emisión del CFDI (ISO); el viaje derivado dura ese día. */
  fecha: string;
  satVigente: boolean;
  lugarExpedicion: string | null;
  moneda: string;
  subtotal: number;
  iva: number;
  ieps: number;
  total: number;
  retIsr: number;
  retIva: number;
  localesTrasladados: number;
  localesRetenidos: number;
  emisorNombre: string;
  emisorRfc: string;
  rawData?: unknown;
}

export interface ConceptoParaViatico {
  claveProdServ: string | null;
  importe: number;
  cuentaId: string | null;
}

export interface ViajeDerivado {
  /** Día del gasto: la fecha del CFDI. Cada CFDI representa el gasto de un día. */
  fecha: string;
  cpDestino: string | null;
  ciudad: string | null;
  /** true/false si se pudo determinar; null = pendiente de asignar (revisión). */
  esExtranjero: boolean | null;
  /** Importe con cargos (IEPS + locales) repartidos, por tipo de viático. */
  porTipo: Array<{ tipo: TipoViatico; importe: number }>;
  /** Base del gasto: subtotal + IEPS + locales trasladados. */
  baseTotal: number;
  /** true si al menos un concepto clasifica como viático por clave_prodserv. */
  esViatico: boolean;
}

export function derivarViajeDeCfdi(
  cfdi: CfdiParaViatico,
  conceptos: ConceptoParaViatico[]
): ViajeDerivado {
  const importes = conceptos.map((c) => redondear2(Number(c.importe) || 0));
  const conCargos = repartirEnConceptos(
    importes,
    redondear2(Number(cfdi.ieps) || 0) + redondear2(Number(cfdi.localesTrasladados) || 0)
  );
  const porTipoMap = new Map<TipoViatico, number>();
  conceptos.forEach((c, i) => {
    const tipo = tipoViaticoDeClave(c.claveProdServ);
    if (!tipo || conCargos[i] <= 0) return;
    porTipoMap.set(tipo, redondear2((porTipoMap.get(tipo) ?? 0) + conCargos[i]));
  });
  const cp = String(cfdi.lugarExpedicion ?? '').trim();
  const esExtranjero = /^\d{5}$/.test(cp)
    ? false
    : String(cfdi.moneda ?? 'MXN').toUpperCase() !== 'MXN'
      ? true
      : null;
  return {
    fecha: String(cfdi.fecha ?? '').slice(0, 10),
    cpDestino: cp || null,
    ciudad: null,
    esExtranjero,
    porTipo: [...porTipoMap.entries()].map(([tipo, importe]) => ({ tipo, importe })),
    baseTotal: redondear2(
      (Number(cfdi.subtotal) || 0) + (Number(cfdi.ieps) || 0) + (Number(cfdi.localesTrasladados) || 0)
    ),
    esViatico: porTipoMap.size > 0,
  };
}

// ---------------------------------------------------------------------------
// Chequeo fiscal del contador (puro): vigente, >50 km, topes diarios
// ---------------------------------------------------------------------------
export interface ChequeoViatico {
  cumpleDistancia: boolean | null;
  distanciaKm: number | null;
  deducible: number;
  exceso: number;
  porTipo: ResultadoViatico[];
  /** Motivos de revisión: datos faltantes o criterios no cumplidos. No es una aprobación. */
  motivos: string[];
  /** true = falta un dato para cerrar el chequeo (viajero, distancia o país). */
  revision: boolean;
  /** true = no debe generarse póliza (CFDI no vigente). */
  bloqueado: boolean;
}

export function chequearViaticoCfdi(entrada: {
  viaje: ViajeDerivado;
  satVigente: boolean;
  viajeroNombre: string | null;
  distanciaKm: number | null;
}): ChequeoViatico {
  const { viaje } = entrada;
  const motivos: string[] = [];
  let revision = false;
  let bloqueado = false;

  if (!entrada.satVigente) {
    motivos.push('El CFDI no está vigente ante el SAT: no se contabiliza como viático.');
    bloqueado = true;
  }
  const viajero = String(entrada.viajeroNombre ?? '').trim();
  if (!viajero) {
    motivos.push('Falta asignar el viajero (una vez por CFDI).');
    revision = true;
  }
  if (!viaje.esViatico) {
    motivos.push('Ningún concepto clasifica como viático por clave_prodserv.');
    revision = true;
  }
  if (viaje.esExtranjero === null) {
    motivos.push('Nacional/extranjero sin determinar (sin CP mexicano ni moneda extranjera): no se aplica tope con un país incierto.');
    revision = true;
  }

  const distancia = entrada.distanciaKm;
  let cumpleDistancia: boolean | null = null;
  if (distancia === null || distancia === undefined || !Number.isFinite(distancia) || distancia <= 0) {
    motivos.push('Distancia sin calcular: usa «Leer CP» para derivarla del CFDI.');
    revision = true;
  } else {
    cumpleDistancia = distancia > DISTANCIA_MINIMA_KM;
    if (!cumpleDistancia) {
      motivos.push(
        `Distancia ${distancia.toFixed(1)} km: no supera los ${DISTANCIA_MINIMA_KM} km del establecimiento (LISR 28 V); el gasto no es deducible como viático.`
      );
    }
  }

  let porTipo: ResultadoViatico[] = [];
  let deducible = 0;
  let exceso = 0;
  if (!revision && viajero) {
    if (cumpleDistancia === false) {
      porTipo = viaje.porTipo.map((p) => ({
        fecha: viaje.fecha,
        beneficiario: viajero,
        tipo: p.tipo,
        importe: p.importe,
        deducible: 0,
        exceso: p.importe,
        limiteAplicado: limiteDiario(p.tipo, viaje.esExtranjero === true),
      }));
    } else {
      const gastos: GastoViatico[] = viaje.porTipo.map((p) => ({
        fecha: viaje.fecha,
        beneficiario: viajero,
        tipo: p.tipo,
        importe: p.importe,
        esExtranjero: viaje.esExtranjero === true,
      }));
      porTipo = evaluarViaticosDiario(gastos);
    }
    deducible = redondear2(porTipo.reduce((a, r) => a + r.deducible, 0));
    exceso = redondear2(porTipo.reduce((a, r) => a + r.exceso, 0));
  }
  return { cumpleDistancia, distanciaKm: distancia ?? null, deducible, exceso, porTipo, motivos, revision, bloqueado };
}

// ---------------------------------------------------------------------------
// Póliza (puro): deducible + IVA + no deducible (exceso) / Proveedores
// ---------------------------------------------------------------------------
export function construirLineasPolizaViatico(entrada: {
  conceptos: Array<ConceptoParaViatico & { descripcion?: string }>;
  importes: ImportesPolizaCfdi;
  viaje: ViajeDerivado;
  viajeroNombre: string;
  cuentaContraparte: string;
  cuentaIva: string;
  cuentaNoDeducible: string;
  resolverCuentaPorDefecto: (tipo: string) => string;
  contraparte: string;
  contraparteRfc: string;
}): LineaPropuesta[] {
  const imp = entrada.importes;
  const calculado = totalCalculadoCfdi(imp);
  if (Math.abs(calculado - redondear2(imp.total)) > 0.01) {
    throw new Error(
      `Los importes del CFDI no cuadran: subtotal ${fmt(imp.subtotal)} + IVA ${fmt(imp.iva)} + IEPS ${fmt(imp.ieps)} + locales trasladados ${fmt(imp.localesTrasladados)} - retenciones federales ${fmt(imp.retIsr + imp.retIva)} - retenciones locales ${fmt(imp.localesRetenidos)} = ${fmt(calculado)} pero el total es ${fmt(imp.total)}.`
    );
  }
  const viajero = String(entrada.viajeroNombre ?? '').trim();
  if (!viajero) throw new Error('Falta asignar el viajero del CFDI antes de generar la póliza.');

  const importesConceptos = entrada.conceptos.map((c) => redondear2(Number(c.importe) || 0));
  const conCargos = repartirEnConceptos(importesConceptos, redondear2(imp.ieps + imp.localesTrasladados));

  const gastos: GastoViatico[] = [];
  const indiceGasto: number[] = [];
  entrada.conceptos.forEach((c, i) => {
    const tipo = tipoViaticoDeClave(c.claveProdServ);
    if (!tipo || conCargos[i] <= 0) return;
    gastos.push({
      fecha: entrada.viaje.fecha,
      beneficiario: viajero,
      tipo,
      importe: conCargos[i],
      esExtranjero: entrada.viaje.esExtranjero === true,
    });
    indiceGasto.push(i);
  });
  const evaluados = evaluarViaticosDiario(gastos);
  const deduciblePorConcepto = new Map<number, number>();
  const excesoPorConcepto = new Map<number, number>();
  evaluados.forEach((r, j) => {
    deduciblePorConcepto.set(indiceGasto[j], r.deducible);
    excesoPorConcepto.set(indiceGasto[j], r.exceso);
  });

  const lineas: LineaPropuesta[] = [];
  let excesoTotal = 0;
  entrada.conceptos.forEach((c, i) => {
    if (conCargos[i] <= 0) return;
    const deducible = deduciblePorConcepto.get(i) ?? conCargos[i];
    const exceso = excesoPorConcepto.get(i) ?? 0;
    excesoTotal = redondear2(excesoTotal + exceso);
    if (deducible <= 0) return;
    const cuenta = c.cuentaId ? String(c.cuentaId) : entrada.resolverCuentaPorDefecto('gasto_general');
    lineas.push({
      account_id: cuenta,
      debit: fmt(deducible),
      credit: '0.00',
      rfc: entrada.contraparteRfc,
      concept: `Viáticos deducible — ${entrada.contraparte}`,
    });
  });
  if (excesoTotal > 0) {
    lineas.push({
      account_id: entrada.cuentaNoDeducible,
      debit: fmt(excesoTotal),
      credit: '0.00',
      rfc: entrada.contraparteRfc,
      concept: `Viáticos no deducible (exceso LISR 28 V) — ${viajero}`,
    });
  }
  if (redondear2(imp.iva) > 0) {
    lineas.push({
      account_id: entrada.cuentaIva,
      debit: fmt(imp.iva),
      credit: '0.00',
      rfc: entrada.contraparteRfc,
      concept: `IVA acreditable — ${entrada.contraparte}`,
    });
  }
  if (redondear2(imp.retIva) > 0) {
    lineas.push({
      account_id: entrada.resolverCuentaPorDefecto('retencion_iva'),
      debit: '0.00',
      credit: fmt(imp.retIva),
      rfc: entrada.contraparteRfc,
      concept: `IVA retenido — ${entrada.contraparte}`,
    });
  }
  if (redondear2(imp.retIsr) > 0) {
    lineas.push({
      account_id: entrada.resolverCuentaPorDefecto('retencion_isr'),
      debit: '0.00',
      credit: fmt(imp.retIsr),
      rfc: entrada.contraparteRfc,
      concept: `ISR retenido — ${entrada.contraparte}`,
    });
  }
  if (redondear2(imp.localesRetenidos) > 0) {
    lineas.push({
      account_id: entrada.resolverCuentaPorDefecto('retencion_locales'),
      debit: '0.00',
      credit: fmt(imp.localesRetenidos),
      rfc: entrada.contraparteRfc,
      concept: `Retenciones locales — ${entrada.contraparte}`,
    });
  }
  lineas.push({
    account_id: entrada.cuentaContraparte,
    debit: '0.00',
    credit: fmt(imp.total),
    rfc: entrada.contraparteRfc,
    concept: `Por pagar a ${entrada.contraparte}`,
  });

  const debe = redondear2(lineas.reduce((a, l) => a + Number(l.debit), 0));
  const haber = redondear2(lineas.reduce((a, l) => a + Number(l.credit), 0));
  if (Math.abs(debe - haber) > 0.01) {
    throw new Error(`La póliza de viáticos no cuadra: debe ${fmt(debe)} vs haber ${fmt(haber)}.`);
  }
  return lineas;
}

// ---------------------------------------------------------------------------
// Persistencia: bandeja, asignación (una vez por CFDI) y póliza draft
// ---------------------------------------------------------------------------
export interface CfdiViaticoBandeja {
  cfdi: CfdiParaViatico;
  conceptos: ConceptoParaViatico[];
  viaje: ViajeDerivado;
  asignacion: ViajeroAsignado | null;
  /** Municipio/estado del CP de expedición (SEPOMEX), para la tabla de pendientes. */
  ciudad: string | null;
}

const COLUMNAS_CFDI =
  'id, uuid, issue_date, sat_status, lugar_expedicion, currency, subtotal_amount, iva_amount, ieps_amount, total_amount, ret_isr, ret_iva, impuestos_locales_trasladados, impuestos_locales_retenidos, issuer_name, issuer_rfc, raw_data';

type FilaCfdiDb = Record<string, unknown>;

function aCfdiParaViatico(f: FilaCfdiDb): CfdiParaViatico {
  return {
    id: String(f.id),
    uuid: String(f.uuid),
    fecha: String(f.issue_date ?? ''),
    satVigente: String(f.sat_status ?? '').toLowerCase() === 'vigente',
    lugarExpedicion: f.lugar_expedicion ? String(f.lugar_expedicion) : null,
    moneda: String(f.currency ?? 'MXN'),
    subtotal: Number(f.subtotal_amount ?? 0),
    iva: Number(f.iva_amount ?? 0),
    ieps: Number(f.ieps_amount ?? 0),
    total: Number(f.total_amount ?? 0),
    retIsr: Number(f.ret_isr ?? 0),
    retIva: Number(f.ret_iva ?? 0),
    localesTrasladados: Number(f.impuestos_locales_trasladados ?? 0),
    localesRetenidos: Number(f.impuestos_locales_retenidos ?? 0),
    emisorNombre: String(f.issuer_name ?? ''),
    emisorRfc: String(f.issuer_rfc ?? ''),
    rawData: f.raw_data ?? null,
  };
}

async function cargarConceptos(cfdiId: string): Promise<ConceptoParaViatico[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('cfdi_conceptos')
    .select('clave_prodserv, importe, cuenta_id')
    .eq('cfdi_document_id', cfdiId)
    .order('numero');
  if (error) throw new Error(`Leyendo conceptos del CFDI: ${error.message}`);
  return (data ?? []).map((c) => ({
    claveProdServ: c.clave_prodserv ? String(c.clave_prodserv) : null,
    importe: Number(c.importe ?? 0),
    cuentaId: c.cuenta_id ? String(c.cuenta_id) : null,
  }));
}

/** CFDI recibidos de la bandeja que derivan un viaje (al menos un concepto viático). */
export async function listarCfdiViaticosDeBandeja(entrada: {
  organizationId: string;
  legalEntityId: string;
  rfc?: string; // Ahora es opcional
  limite?: number;
}): Promise<CfdiViaticoBandeja[]> {
  const sb = getSupabase();
  
  // Si no nos pasan el RFC, lo buscamos automáticamente en la entidad legal
  let rfcFinal = entrada.rfc;
  if (!rfcFinal) {
    const { data: entidad, error: errEntidad } = await sb
      .from('legal_entities')
      .select('rfc')
      .eq('id', entrada.legalEntityId)
      .maybeSingle();
    if (errEntidad) throw new Error(`Leyendo el RFC de la entidad: ${errEntidad.message}`);
    rfcFinal = entidad?.rfc;
  }

  if (!rfcFinal) {
    throw new Error('No se pudo determinar el RFC de la entidad legal.');
  }

  const { data, error } = await sb
    .from('cfdi_documents')
    .select(COLUMNAS_CFDI)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('receiver_rfc', rfcFinal)
    .eq('cfdi_type', 'I')
    .order('issue_date', { ascending: false })
    .limit(entrada.limite ?? 200);
    
  if (error) throw new Error(`Leyendo la bandeja de CFDI: ${error.message}`);

  let resultado: CfdiViaticoBandeja[] = [];
  for (const fila of (data ?? []) as FilaCfdiDb[]) {
    const cfdi = aCfdiParaViatico(fila);
    const conceptos = await cargarConceptos(cfdi.id);
    const viaje = derivarViajeDeCfdi(cfdi, conceptos);
    if (!viaje.esViatico) continue;
    resultado.push({ cfdi, conceptos, viaje, asignacion: null, ciudad: null });
  }
  // Anti-duplicados: un CFDI que ya tiene póliza asociada (propuesta en
  // borrador o contabilizada, source_key cfdi:<id>) ya no es pendiente.
  if (resultado.length > 0) {
    const { data: propuestas, error: errProp } = await sb
      .from('accounting_proposals')
      .select('source_key')
      .eq('legal_entity_id', entrada.legalEntityId)
      .in(
        'source_key',
        resultado.map((r) => `cfdi:${r.cfdi.id}`)
      );
    if (errProp) throw new Error(`Revisando pólizas ya asociadas: ${errProp.message}`);
    const conPoliza = new Set((propuestas ?? []).map((p) => String(p.source_key)));
    resultado = resultado.filter((r) => !conPoliza.has(`cfdi:${r.cfdi.id}`));
    // Ciudad del CP de expedición (SEPOMEX), una consulta por CP distinto.
    const cps = [...new Set(resultado.map((r) => r.viaje.cpDestino).filter(Boolean))] as string[];
    if (cps.length > 0) {
      const { data: lugares } = await sb.from('codigos_postales').select('codigo,municipio,estado').in('codigo', cps);
      const porCp = new Map((lugares ?? []).map((l) => [String(l.codigo), `${String(l.municipio)}, ${String(l.estado)}`]));
      for (const r of resultado) r.ciudad = r.viaje.cpDestino ? (porCp.get(r.viaje.cpDestino) ?? null) : null;
    }
  }

  if (resultado.length > 0) {
    const { data: asignaciones } = await sb
      .from('cfdi_viatico_asignacion')
      .select('cfdi_document_id, viajero_nombre, relacion, employee_id, origen')
      .eq('legal_entity_id', entrada.legalEntityId)
      .in(
        'cfdi_document_id',
        resultado.map((r) => r.cfdi.id)
      );
      
    const porCfdi = new Map(
      (asignaciones ?? []).map((a) => [
        String(a.cfdi_document_id),
        {
          nombre: String(a.viajero_nombre),
          relacion: String(a.relacion) as RelacionViajero,
          employeeId: a.employee_id ? String(a.employee_id) : null,
          origen: String(a.origen) as OrigenViajero,
        } as ViajeroAsignado,
      ])
    );
    
    for (const r of resultado) {
      r.asignacion =
        porCfdi.get(r.cfdi.id) ??
        ((ORIGEN_VIAJERO_POR_DEFECTO as string) === 'empresa_xml' ? viajeroDesdeEmpresaXml(r.cfdi.rawData) : null);
    }
  }
  return resultado;
}

/** Coordenadas del establecimiento de la empresa (para el criterio de 50 km). */
export async function leerCoordenadasEmpresa(
  legalEntityId: string
): Promise<{ latitud: number; longitud: number } | null> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('legal_entities')
    .select('latitud, longitud')
    .eq('id', legalEntityId)
    .maybeSingle();
  if (error) throw new Error(`Leyendo la ubicación de la empresa: ${error.message}`);
  if (data?.latitud == null || data?.longitud == null) return null;
  return { latitud: Number(data.latitud), longitud: Number(data.longitud) };
}

/** Asigna el viajero UNA vez por CFDI. En modo 'empresa_xml' no se captura aquí. */
export async function guardarAsignacionViajero(entrada: {
  organizationId: string;
  legalEntityId: string;
  cfdiDocumentId: string;
  viajeroNombre: string;
  relacion: RelacionViajero;
  employeeId?: string | null;
  origen?: OrigenViajero;
}): Promise<void> {
  const nombre = entrada.viajeroNombre.trim();
  if (!nombre) throw new Error('Falta el nombre del viajero.');
  const sb = getSupabase();
  const { data: usuario } = await sb.auth.getUser();
  const { error } = await sb.from('cfdi_viatico_asignacion').upsert(
    {
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      cfdi_document_id: entrada.cfdiDocumentId,
      viajero_nombre: nombre,
      relacion: entrada.relacion,
      employee_id: entrada.employeeId ?? null,
      origen: entrada.origen ?? ORIGEN_VIAJERO_POR_DEFECTO,
      asignado_por: usuario.user?.id ?? null,
    },
    { onConflict: 'legal_entity_id,cfdi_document_id' }
  );
  if (error) throw new Error(`Guardando la asignación del viajero: ${error.message}`);
}

async function guardarResultadoChequeo(entrada: {
  legalEntityId: string;
  cfdiDocumentId: string;
  chequeo: ChequeoViatico;
}): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb
    .from('cfdi_viatico_asignacion')
    .update({
      distancia_km: entrada.chequeo.distanciaKm,
      cumple_distancia: entrada.chequeo.cumpleDistancia,
      deducible: entrada.chequeo.deducible,
      exceso: entrada.chequeo.exceso,
      chequeo: entrada.chequeo as unknown as Record<string, unknown>,
    })
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('cfdi_document_id', entrada.cfdiDocumentId);
  if (error) throw new Error(`Guardando el chequeo del viático: ${error.message}`);
}

/**
 * Recorrido completo sin pasos manuales: CFDI → derivación → chequeo → póliza
 * draft (Debe deducible + IVA + no deducible / Haber Proveedores). No registra
 * ningún viaje manual. La contabilización sigue siendo humana (approve).
 */
export async function generarPolizaViaticoCfdi(entrada: {
  organizationId: string;
  legalEntityId: string;
  cfdiDocumentId: string;
  /** Distancia ya calculada con «Leer CP» (`distanciaEmpresaACp`). */
  distanciaKm: number;
}): Promise<{ proposalId: string; lineas: LineaPropuesta[]; chequeo: ChequeoViatico }> {
  if (!Number.isFinite(entrada.distanciaKm) || entrada.distanciaKm <= 0) {
    throw new Error(
      'Distancia sin calcular: valida primero el viaje (CFDI + distancia + topes) antes de generar la póliza.'
    );
  }
  const sb = getSupabase();
  const { data: fila, error: errCfdi } = await sb
    .from('cfdi_documents')
    .select(COLUMNAS_CFDI)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('id', entrada.cfdiDocumentId)
    .maybeSingle();
  if (errCfdi) throw new Error(`Leyendo el CFDI: ${errCfdi.message}`);
  if (!fila) throw new Error('El CFDI no existe en esta entidad.');
  const cfdi = aCfdiParaViatico(fila as FilaCfdiDb);
  // Anti-duplicados: si ya existe una póliza asociada a este CFDI, se bloquea.
  const { data: propuestaExistente, error: errDup } = await sb
    .from('accounting_proposals')
    .select('id')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('source_key', `cfdi:${cfdi.id}`)
    .maybeSingle();
  if (errDup) throw new Error(`Revisando pólizas ya asociadas: ${errDup.message}`);
  if (propuestaExistente) {
    throw new Error('Este CFDI ya tiene una póliza asociada; no se genera una duplicada.');
  }
  const conceptos = await cargarConceptos(cfdi.id);
  if (conceptos.length === 0) throw new Error('El CFDI no tiene conceptos persistidos.');
  const viaje = derivarViajeDeCfdi(cfdi, conceptos);
  if (!viaje.esViatico) throw new Error('El CFDI no deriva un viaje: ningún concepto es viático.');

  const { data: asignacionDb } = await sb
    .from('cfdi_viatico_asignacion')
    .select('viajero_nombre, relacion, employee_id, origen')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('cfdi_document_id', cfdi.id)
    .maybeSingle();
  const viajero: ViajeroAsignado | null = asignacionDb
    ? {
        nombre: String(asignacionDb.viajero_nombre),
        relacion: String(asignacionDb.relacion) as RelacionViajero,
        employeeId: asignacionDb.employee_id ? String(asignacionDb.employee_id) : null,
        origen: String(asignacionDb.origen) as OrigenViajero,
      }
    : (ORIGEN_VIAJERO_POR_DEFECTO as string) === 'empresa_xml'
      ? viajeroDesdeEmpresaXml(cfdi.rawData)
      : null;
  if (!viajero) {
    throw new Error('Asigna primero el viajero de este CFDI (una sola vez por CFDI).');
  }

  const chequeo = chequearViaticoCfdi({
    viaje,
    satVigente: cfdi.satVigente,
    viajeroNombre: viajero.nombre,
    distanciaKm: entrada.distanciaKm,
  });
  if (chequeo.bloqueado) throw new Error(chequeo.motivos.join(' '));
  if (chequeo.revision) {
    throw new Error(`Chequeo incompleto: ${chequeo.motivos.join(' ')}`);
  }

  const mapa = await obtenerCuentasPorDefecto(entrada.legalEntityId);
  const requerido = (tipo: string): string => {
    const c = mapa[tipo as keyof MapaCuentaDefecto];
    if (!c) {
      throw new Error(
        `Falta la cuenta por defecto "${tipo}". Configúrala en /configuracion/cuentas-por-defecto.`
      );
    }
    return c;
  };
  const { data: cuentaNd, error: errNd } = await sb
    .from('chart_of_accounts')
    .select('id')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('account_code', CODIGO_CUENTA_NO_DEDUCIBLE)
    .eq('is_active', true)
    .maybeSingle();
  if (errNd) throw new Error(`Leyendo la cuenta de no deducibles: ${errNd.message}`);
  if (!cuentaNd) {
    throw new Error(
      `La entidad no tiene la cuenta ${CODIGO_CUENTA_NO_DEDUCIBLE} (Gastos no deducibles). Créala en el catálogo para registrar el exceso.`
    );
  }

  const importes: ImportesPolizaCfdi = {
    subtotal: redondear2(cfdi.subtotal),
    iva: redondear2(cfdi.iva),
    ieps: redondear2(cfdi.ieps),
    total: redondear2(cfdi.total),
    retIsr: redondear2(cfdi.retIsr),
    retIva: redondear2(cfdi.retIva),
    localesTrasladados: redondear2(cfdi.localesTrasladados),
    localesRetenidos: redondear2(cfdi.localesRetenidos),
  };
  const contraparte = `${cfdi.emisorNombre} (${cfdi.emisorRfc})`.trim();
  const lineas = construirLineasPolizaViatico({
    conceptos,
    importes,
    viaje,
    viajeroNombre: viajero.nombre,
    cuentaContraparte: requerido('proveedores'),
    cuentaIva: requerido('iva_acreditable'),
    cuentaNoDeducible: String(cuentaNd.id),
    resolverCuentaPorDefecto: (tipo) => requerido(tipo as 'gasto_general'),
    contraparte,
    contraparteRfc: cfdi.emisorRfc,
  });

  const fecha = viaje.fecha;
  const { data: propuestaId, error: errProp } = await sb.rpc('save_cfdi_accounting_proposal', {
    p_entity: entrada.legalEntityId,
    p_cfdi: cfdi.id,
    p_date: fecha,
    p_concept: `Viáticos CFDI ${cfdi.uuid.slice(0, 8)} — ${viajero.nombre} — ${contraparte}`,
    p_lines: lineas,
    p_source: {
      uuid: cfdi.uuid,
      subtotal: importes.subtotal,
      iva: importes.iva,
      ieps: importes.ieps,
      total: importes.total,
      ret_isr: importes.retIsr,
      ret_iva: importes.retIva,
      impuestos_locales_trasladados: importes.localesTrasladados,
      impuestos_locales_retenidos: importes.localesRetenidos,
      metodo_pago: null,
    },
  });
  if (errProp) throw new Error(`Guardando la propuesta de viáticos: ${errProp.message}`);

  if (asignacionDb) {
    await guardarResultadoChequeo({ legalEntityId: entrada.legalEntityId, cfdiDocumentId: cfdi.id, chequeo });
  } else {
    await guardarAsignacionViajero({
      organizationId: entrada.organizationId,
      legalEntityId: entrada.legalEntityId,
      cfdiDocumentId: cfdi.id,
      viajeroNombre: viajero.nombre,
      relacion: viajero.relacion,
      employeeId: viajero.employeeId,
      origen: viajero.origen,
    });
    await guardarResultadoChequeo({ legalEntityId: entrada.legalEntityId, cfdiDocumentId: cfdi.id, chequeo });
  }
  return { proposalId: String(propuestaId), lineas, chequeo };
}

