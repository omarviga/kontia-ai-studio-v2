// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Constructor de póliza por CFDI
 * ---------------------------------------------------------------------------
 * Regla validada por Chato (2026-12-04). Lee SIEMPRE los importes guardados del
 * CFDI (no recalcula el IVA) y crea una PROPUESTA `draft` vía el RPC
 * `save_cfdi_accounting_proposal` (source_key 'cfdi:<id>' + snapshot), nunca un
 * asiento contabilizado: la contabilización es aparte y humana
 * (`approve_accounting_proposal`).
 *
 * Recibido (la entidad es receptora):
 *   Debe  cuenta del concepto (o gasto_general)   por importe + IEPS + locales trasladados
 *   Debe  IVA acreditable                          por iva_amount
 *         PPD → cuenta por defecto `iva_pendiente` (119), si está configurada;
 *         si no, IVA acreditable (comportamiento anterior).
 *   Haber retenciones (federales y locales)        por cada retención
 *   Haber Proveedores                              por total_amount
 *
 * El IEPS y los impuestos locales trasladados (ISH) son costo/gasto del concepto:
 * NO son IVA acreditable y NO entran a la base DIOT (que usa `iva_base`).
 *
 * Emitido (la entidad es emisora):
 *   Debe  Clientes                                 por total_amount
 *   Haber cuenta del concepto (o ingresos)         por el importe
 *   Haber IVA trasladado                           por iva_amount
 *         PUE → 210000200000 (IVA cobrado) o `iva_trasladado`
 *         PPD → cuenta por defecto `iva_pendiente` (119), si está configurada;
 *               si no, `iva_trasladado`
 *
 * Cuadre obligatorio:
 *   subtotal + IVA + IEPS + locales trasladados − retenciones federales y locales = total
 *
 * Emitido con retenciones, IEPS o locales se rechaza explícitamente (no se ignora).
 */
import { getSupabase } from '@/kontia/lib/supabase';

const redondear2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => redondear2(n).toFixed(2);

export interface LineaPropuesta {
  account_id: string;
  debit: string;
  credit: string;
  rfc?: string;
  concept?: string;
  uuid_cfdi?: string;
}

export interface CuentaCatalogoMin {
  id: string;
  account_code: string;
  sat_grouping_code?: string | null;
  account_name?: string | null;
  is_active?: boolean | null;
}

export interface ReglaClasificacionCfdiMin {
  product_service_prefix: string;
  match_level: string;
  direccion?: string | null;
  sat_grouping_code: string;
  priority?: number | null;
}

const normalizarCodigoSat = (codigo?: string | null): string =>
  String(codigo ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');

const soloDigitosSat = (codigo?: string | null): string =>
  normalizarCodigoSat(codigo).replace(/[^0-9]/g, '');

/**
 * Busca una cuenta activa del catálogo por código agrupador SAT o `account_code`
 * (soporta formatos con punto p. ej. `601.51` y sin punto `60151` / `601510000000`).
 */
export function buscarCuentaPorCodigoSat(
  cuentas: CuentaCatalogoMin[],
  codigoSat: string
): string | null {
  const objetivo = normalizarCodigoSat(codigoSat);
  if (!objetivo) return null;
  const objetivoDigitos = soloDigitosSat(objetivo);

  const activas = cuentas.filter((c) => c.is_active !== false);
  if (activas.length === 0) return null;

  // 1) Coincidencia exacta en sat_grouping_code (prefiere la de código más corto/directo).
  const exactSat = activas
    .filter((c) => normalizarCodigoSat(c.sat_grouping_code) === objetivo)
    .sort((a, b) => a.account_code.length - b.account_code.length);
  if (exactSat[0]) return String(exactSat[0].id);

  // 2) Coincidencia exacta en account_code.
  const exactCode = activas.find((c) => normalizarCodigoSat(c.account_code) === objetivo);
  if (exactCode) return String(exactCode.id);

  // 3) Coincidencia normalizada sin puntos (601.51 == 60151) o subcuenta (601.51.xx / 601510000000).
  if (objetivoDigitos.length >= 3) {
    const porDigitosExactos = activas
      .filter((c) => {
        const sd = soloDigitosSat(c.sat_grouping_code);
        const ad = soloDigitosSat(c.account_code);
        return (
          sd === objetivoDigitos ||
          ad === objetivoDigitos ||
          (ad.startsWith(objetivoDigitos) && /^0+$/.test(ad.slice(objetivoDigitos.length)))
        );
      })
      .sort((a, b) => a.account_code.length - b.account_code.length);
    if (porDigitosExactos[0]) return String(porDigitosExactos[0].id);

    const porPrefijo = activas
      .filter((c) => {
        const sc = normalizarCodigoSat(c.sat_grouping_code);
        const ac = normalizarCodigoSat(c.account_code);
        return sc.startsWith(`${objetivo}.`) || ac.startsWith(`${objetivo}.`);
      })
      .sort((a, b) => a.account_code.length - b.account_code.length);
    if (porPrefijo[0]) return String(porPrefijo[0].id);
  }

  return null;
}

const PESO_MATCH_LEVEL: Record<string, number> = {
  key: 4,
  clave: 4,
  class: 3,
  clase: 3,
  family: 2,
  familia: 2,
  segment: 1,
  segmento: 1,
};

/** Elige el sat_grouping_code de la regla más específica aplicable a la clave SAT. */
export function resolverCodigoSatPorRegla(
  rules: ReglaClasificacionCfdiMin[],
  claveProdServ: string | null | undefined,
  direccion: 'emitida' | 'recibida'
): string | null {
  const clave = String(claveProdServ ?? '').trim();
  if (!/^\d{4,8}$/.test(clave)) return null;

  const candidatas = rules
    .filter((r) => {
      const dir = String(r.direccion ?? 'recibida').trim().toLowerCase();
      if (dir !== direccion) return false;
      const pref = String(r.product_service_prefix ?? '').trim();
      return pref.length > 0 && clave.startsWith(pref) && Boolean(r.sat_grouping_code);
    })
    .sort((a, b) => {
      const lenDiff =
        String(b.product_service_prefix ?? '').trim().length -
        String(a.product_service_prefix ?? '').trim().length;
      if (lenDiff !== 0) return lenDiff;
      const levelDiff =
        (PESO_MATCH_LEVEL[String(b.match_level ?? '').toLowerCase()] ?? 0) -
        (PESO_MATCH_LEVEL[String(a.match_level ?? '').toLowerCase()] ?? 0);
      if (levelDiff !== 0) return levelDiff;
      return Number(a.priority ?? 100) - Number(b.priority ?? 100);
    });

  return candidatas[0] ? String(candidatas[0].sat_grouping_code).trim() : null;
}

/**
 * Resuelve (puro) la cuenta contable vigente de un concepto CFDI respetando la
 * clasificación confirmada más reciente (p. ej. 601.51) sobre un `cuenta_id` stale (602.84).
 *
 * Orden de precedencia:
 *   1) `cfdi_conceptos.cuenta_id` confirmada (`cuenta_origen = 'confirmada'`) si NO es más antigua
 *      que `cfdi_documents.classified_at`.
 *   2) `cfdi_documents.classification_reasons.perConcept` (por `numero`) → cuenta en catálogo.
 *   3) `cfdi_documents.classification_sat_group` (confirmado o cuando el concepto no está confirmado).
 *   4) Regla fija `cfdi_reglas_clasificacion` (`contraparte_rfc + clave_prodserv` → `cuenta_id`).
 *   5) Regla `classification_rules` (`client_rfc + direccion + clave_prodserv` → `sat_grouping_code`).
 *   6) `cfdi_conceptos.cuenta_id` existente (respaldo no confirmado).
 *   7) `null` → el constructor usará la cuenta por defecto (`gasto_general` / `ingresos`).
 */
export function resolverCuentaConceptoCfdi(entrada: {
  concepto: {
    numero: number | null;
    cuenta_id: string | null;
    cuenta_origen?: string | null;
    cuenta_confirmado_en?: string | null;
    clave_prodserv?: string | null;
  };
  clasificacionDoc: {
    status: string | null;
    satGroup: string | null;
    classifiedAt: string | null;
    perConcept: Array<{ numero?: number; satGroupingCode?: string }>;
  };
  reglasFijasPorClave: Map<string, string>;
  reglasClasificacion: ReglaClasificacionCfdiMin[];
  direccion: 'emitida' | 'recibida';
  cuentas: CuentaCatalogoMin[];
}): { cuentaId: string | null; origen: string; satCode?: string | undefined } {
  const { concepto, clasificacionDoc } = entrada;
  const cuentaConfirmada =
    concepto.cuenta_id && String(concepto.cuenta_origen ?? '').toLowerCase() === 'confirmada';

  const docConfirmado = String(clasificacionDoc.status ?? '').toLowerCase() === 'confirmed';
  const tsConcepto = concepto.cuenta_confirmado_en ? Date.parse(concepto.cuenta_confirmado_en) : NaN;
  const tsDoc = clasificacionDoc.classifiedAt ? Date.parse(clasificacionDoc.classifiedAt) : NaN;
  const docMasRecienteQueConcepto =
    docConfirmado &&
    Number.isFinite(tsDoc) &&
    (!Number.isFinite(tsConcepto) || tsDoc > tsConcepto);

  // 1) Confirmación explícita en el concepto más reciente o igual que el documento.
  if (cuentaConfirmada && !docMasRecienteQueConcepto) {
    return { cuentaId: String(concepto.cuenta_id), origen: 'concepto_confirmado' };
  }

  // 2) Decisión confirmada por concepto en classification_reasons.perConcept.
  const perConceptHit = clasificacionDoc.perConcept.find(
    (p) => Number(p.numero) === Number(concepto.numero) && Boolean(p.satGroupingCode)
  );
  if (perConceptHit?.satGroupingCode) {
    const code = String(perConceptHit.satGroupingCode).trim();
    const acctId = buscarCuentaPorCodigoSat(entrada.cuentas, code);
    if (!acctId) {
      throw new Error(
        `El concepto ${concepto.numero ?? '?'} está clasificado en el código SAT ${code}, pero no existe una cuenta activa con ese código/agrupador en el catálogo de esta entidad.`
      );
    }
    return { cuentaId: acctId, origen: 'doc_per_concept', satCode: code };
  }

  // 3) Clasificación global del CFDI (classification_sat_group).
  const docSat = clasificacionDoc.satGroup ? String(clasificacionDoc.satGroup).trim() : '';
  if (docSat && (docConfirmado || !concepto.cuenta_id || docMasRecienteQueConcepto)) {
    const acctId = buscarCuentaPorCodigoSat(entrada.cuentas, docSat);
    if (acctId) {
      return { cuentaId: acctId, origen: docConfirmado ? 'doc_confirmado' : 'doc_sat_group', satCode: docSat };
    }
    if (docConfirmado) {
      throw new Error(
        `El CFDI está clasificado en el código SAT ${docSat}, pero no existe una cuenta activa con ese código/agrupador en el catálogo de esta entidad.`
      );
    }
  }

  // 4) Regla fija (contraparte_rfc + clave_prodserv).
  const clave = String(concepto.clave_prodserv ?? '').trim();
  if (clave) {
    const reglaFijaCuenta = entrada.reglasFijasPorClave.get(clave);
    if (reglaFijaCuenta) {
      return { cuentaId: reglaFijaCuenta, origen: 'regla_fija_proveedor' };
    }

    // 5) Regla de clasificación (classification_rules → sat_grouping_code).
    const satDeRegla = resolverCodigoSatPorRegla(
      entrada.reglasClasificacion,
      clave,
      entrada.direccion
    );
    if (satDeRegla) {
      const acctId = buscarCuentaPorCodigoSat(entrada.cuentas, satDeRegla);
      if (acctId) {
        return { cuentaId: acctId, origen: 'classification_rule', satCode: satDeRegla };
      }
    }
  }

  // 6) Respaldo: cuenta_id previamente guardada en el concepto (no confirmada).
  if (concepto.cuenta_id) {
    return { cuentaId: String(concepto.cuenta_id), origen: 'concepto_previo' };
  }

  // 7) Sin asignación → constructor usará cuenta_por_defecto.
  return { cuentaId: null, origen: 'default' };
}

export interface ResultadoConstructor {
  proposalId: string;
  lineas: LineaPropuesta[];
  totalDebe: number;
  totalHaber: number;
}

interface FilaCfdi {
  id: string;
  uuid: string;
  issue_date: string | null;
  cfdi_type: string | null;
  payment_method: string | null;
  currency: string | null;
  sat_status: string | null;
  subtotal_amount: number | null;
  iva_amount: number | null;
  ieps_amount: number | null;
  total_amount: number | null;
  ret_isr: number | null;
  ret_iva: number | null;
  impuestos_locales_trasladados: number | null;
  impuestos_locales_retenidos: number | null;
  issuer_rfc: string | null;
  issuer_name: string | null;
  receiver_rfc: string | null;
  receiver_name: string | null;
  classification_status?: string | null;
  classification_sat_group?: string | null;
  classification_reasons?: Record<string, unknown> | null;
  classified_at?: string | null;
}

/** Importes que alimentan la póliza (siempre los guardados del CFDI, nunca recalculados). */
export interface ImportesPolizaCfdi {
  subtotal: number;
  iva: number;
  ieps: number;
  total: number;
  retIsr: number;
  retIva: number;
  localesTrasladados: number;
  localesRetenidos: number;
}

/** Regla de cuadre: subtotal + IVA + IEPS + locales trasladados − retenciones = total. */
export function totalCalculadoCfdi(i: ImportesPolizaCfdi): number {
  return redondear2(
    i.subtotal + i.iva + i.ieps + i.localesTrasladados - i.retIsr - i.retIva - i.localesRetenidos
  );
}

/**
 * Reparte un cargo extra (IEPS + locales trasladados) entre los conceptos, proporcional
 * a su importe. El último concepto positivo absorbe el residuo de centavos.
 * Devuelve el importe final de cada concepto (base + parte del extra).
 */
export function repartirEnConceptos(importesConceptos: number[], extra: number): number[] {
  const resultado = importesConceptos.map((v) => redondear2(Number(v) || 0));
  const extraR = redondear2(Number(extra) || 0);
  if (extraR === 0) return resultado;
  const positivos = resultado
    .map((importe, i) => ({ i, importe }))
    .filter((x) => x.importe > 0);
  const base = redondear2(positivos.reduce((a, x) => a + x.importe, 0));
  if (base <= 0) {
    throw new Error('El CFDI tiene IEPS/impuestos locales pero ningún concepto con importe para absorberlos.');
  }
  let asignado = 0;
  positivos.forEach((x, idx) => {
    const parte =
      idx === positivos.length - 1
        ? redondear2(extraR - asignado)
        : redondear2((extraR * x.importe) / base);
    asignado = redondear2(asignado + parte);
    resultado[x.i] = redondear2(x.importe + parte);
  });
  return resultado;
}

/**
 * Elige (puro) la cuenta de IVA de la póliza.
 *
 * Recibido: PPD → `iva_pendiente` (119, IVA aún no acreditable) si está configurada;
 * PUE o sin cuenta pendiente → `iva_acreditable`.
 * Emitido: PUE → `iva_cobrado` (210000200000) o `iva_trasladado`; PPD → `iva_pendiente`
 * (119, IVA trasladado por cobrar) si está configurada, si no `iva_trasladado`.
 *
 * Lanza error claro si la cuenta que toca no existe (nunca inventa una cuenta).
 */
export function elegirCuentaIva(opts: {
  esEmitido: boolean;
  metodoPago: string | null;
  ivaAcreditable: string | null;
  ivaPendiente: string | null;
  ivaTrasladado: string | null;
  ivaCobrado: string | null;
}): string {
  const metodo = String(opts.metodoPago ?? '').trim().toUpperCase();
  if (!opts.esEmitido) {
    if (metodo === 'PPD' && opts.ivaPendiente) return opts.ivaPendiente;
    if (opts.ivaAcreditable) return opts.ivaAcreditable;
    throw new Error(
      'Falta la cuenta por defecto "iva_acreditable". Configúrala en /configuracion/cuentas-por-defecto.'
    );
  }
  if (metodo === 'PUE') {
    if (opts.ivaCobrado) return opts.ivaCobrado;
    if (opts.ivaTrasladado) return opts.ivaTrasladado;
    throw new Error(
      'Falta la cuenta por defecto "iva_trasladado" (IVA cobrado). Configúrala en /configuracion/cuentas-por-defecto.'
    );
  }
  if (opts.ivaPendiente) return opts.ivaPendiente;
  if (opts.ivaTrasladado) return opts.ivaTrasladado;
  throw new Error(
    'Falta la cuenta por defecto "iva_trasladado". Configúrala en /configuracion/cuentas-por-defecto.'
  );
}

/**
 * Líneas de la póliza (puro, sin base de datos). Valida el cuadre del CFDI antes de
 * construir: si los importes guardados no cuadran con la regla, no hay póliza.
 */
export function construirLineasPolizaCfdi(entrada: {
  esEmitido: boolean;
  conceptos: Array<{ cuenta_id: string | null; importe: number | null }>;
  importes: ImportesPolizaCfdi;
  cuentaContraparte: string;
  /** IVA acreditable (recibido) o IVA trasladado ya resuelto (emitido). */
  cuentaIva: string;
  resolverCuentaPorDefecto: (tipo: string) => string;
  contraparte: string;
  contraparteRfc: string;
}): LineaPropuesta[] {
  const subtotal = redondear2(Number(entrada.importes.subtotal) || 0);
  const iva = redondear2(Number(entrada.importes.iva) || 0);
  const ieps = redondear2(Number(entrada.importes.ieps) || 0);
  const total = redondear2(Number(entrada.importes.total) || 0);
  const retIsr = redondear2(Number(entrada.importes.retIsr) || 0);
  const retIva = redondear2(Number(entrada.importes.retIva) || 0);
  const localesTrasladados = redondear2(Number(entrada.importes.localesTrasladados) || 0);
  const localesRetenidos = redondear2(Number(entrada.importes.localesRetenidos) || 0);
  const { contraparte, contraparteRfc } = entrada;
  const importes: ImportesPolizaCfdi = {
    subtotal,
    iva,
    ieps,
    total,
    retIsr,
    retIva,
    localesTrasladados,
    localesRetenidos,
  };

  const calculado = totalCalculadoCfdi(importes);
  if (Math.abs(calculado - total) > 0.01) {
    throw new Error(
      `Los importes del CFDI no cuadran: subtotal ${subtotal.toFixed(2)} + IVA ${iva.toFixed(2)} + IEPS ${ieps.toFixed(2)} + locales trasladados ${localesTrasladados.toFixed(2)} - retenciones federales ${(retIsr + retIva).toFixed(2)} - retenciones locales ${localesRetenidos.toFixed(2)} = ` +
        `${calculado.toFixed(2)} pero el total es ${total.toFixed(2)}. Corrige el CFDI antes de construir la póliza.`
    );
  }

  const lineas: LineaPropuesta[] = [];
  if (!entrada.esEmitido) {
    // Recibido: IEPS + ISH van dentro del gasto/costo del concepto, nunca al IVA acreditable.
    const importesConceptos = entrada.conceptos.map((c) => redondear2(Number(c.importe ?? 0)));
    const conExtras = repartirEnConceptos(importesConceptos, ieps + localesTrasladados);
    entrada.conceptos.forEach((c, idx) => {
      if (importesConceptos[idx] <= 0) return;
      const cuenta = c.cuenta_id
        ? String(c.cuenta_id)
        : entrada.resolverCuentaPorDefecto('gasto_general');
      lineas.push({
        account_id: cuenta,
        debit: fmt(conExtras[idx]),
        credit: '0.00',
        rfc: contraparteRfc,
        concept: `Gasto — ${contraparte}`,
      });
    });
    if (lineas.length === 0) {
      throw new Error('El CFDI no tiene conceptos con importe; no se puede construir la póliza.');
    }
    if (iva > 0) {
      lineas.push({
        account_id: entrada.cuentaIva,
        debit: fmt(iva),
        credit: '0.00',
        rfc: contraparteRfc,
        concept: `IVA acreditable — ${contraparte}`,
      });
    }
    if (retIva > 0) {
      lineas.push({
        account_id: entrada.resolverCuentaPorDefecto('retencion_iva'),
        debit: '0.00',
        credit: fmt(retIva),
        rfc: contraparteRfc,
        concept: `IVA retenido — ${contraparte}`,
      });
    }
    if (retIsr > 0) {
      lineas.push({
        account_id: entrada.resolverCuentaPorDefecto('retencion_isr'),
        debit: '0.00',
        credit: fmt(retIsr),
        rfc: contraparteRfc,
        concept: `ISR retenido — ${contraparte}`,
      });
    }
    if (localesRetenidos > 0) {
      lineas.push({
        account_id: entrada.resolverCuentaPorDefecto('retencion_locales'),
        debit: '0.00',
        credit: fmt(localesRetenidos),
        rfc: contraparteRfc,
        concept: `Retenciones locales — ${contraparte}`,
      });
    }
    lineas.push({
      account_id: entrada.cuentaContraparte,
      debit: '0.00',
      credit: fmt(total),
      rfc: contraparteRfc,
      concept: `Por pagar a ${contraparte}`,
    });
    return lineas;
  }

  // Emitido: las retenciones son «a favor» y el IEPS/local trasladado es un pasivo
  // fiscal propio; ambos requieren cuentas que el constructor aún no modela.
  if (retIsr > 0 || retIva > 0 || localesRetenidos > 0) {
    throw new Error(
      'CFDI emitido con retenciones: el constructor solo soporta retenciones en recibidos (pasivo). Contabilízalo manualmente.'
    );
  }
  if (ieps > 0 || localesTrasladados > 0) {
    throw new Error(
      'CFDI emitido con IEPS o impuestos locales trasladados: requieren su cuenta de pasivo fiscal. Contabilízalo manualmente.'
    );
  }
  lineas.push({
    account_id: entrada.cuentaContraparte,
    debit: fmt(total),
    credit: '0.00',
    rfc: contraparteRfc,
    concept: `Por cobrar a ${contraparte}`,
  });
  for (const c of entrada.conceptos) {
    const importe = redondear2(Number(c.importe ?? 0));
    if (importe <= 0) continue;
    const cuenta = c.cuenta_id ? String(c.cuenta_id) : entrada.resolverCuentaPorDefecto('ingresos');
    lineas.push({
      account_id: cuenta,
      debit: '0.00',
      credit: fmt(importe),
      rfc: contraparteRfc,
      concept: `Ingreso — ${contraparte}`,
    });
  }
  if (iva > 0) {
    lineas.push({
      account_id: entrada.cuentaIva,
      debit: '0.00',
      credit: fmt(iva),
      rfc: contraparteRfc,
      concept: `IVA trasladado — ${contraparte}`,
    });
  }
  return lineas;
}

export async function construirPolizaCfdi(entrada: {
  organizationId: string;
  legalEntityId: string;
  cfdiUuid: string;
}): Promise<ResultadoConstructor> {
  const sb = getSupabase();
  const { organizationId, legalEntityId, cfdiUuid } = entrada;

  // 1. El CFDI (se filtra por entidad e insensible a mayúsculas/minúsculas en UUID).
  const cfdiSelectBase =
    'id, uuid, issue_date, cfdi_type, payment_method, currency, sat_status, subtotal_amount, iva_amount, ieps_amount, total_amount, ret_isr, ret_iva, impuestos_locales_trasladados, impuestos_locales_retenidos, issuer_rfc, issuer_name, receiver_rfc, receiver_name';
  let cfdiQuery = await sb
    .from('cfdi_documents')
    .select(`${cfdiSelectBase}, classification_status, classification_sat_group, classification_reasons, classified_at`)
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .ilike('uuid', cfdiUuid.trim())
    .maybeSingle();
  if (cfdiQuery.error && /classification_|classified_at|does not exist|schema cache/i.test(cfdiQuery.error.message)) {
    cfdiQuery = await sb
      .from('cfdi_documents')
      .select(cfdiSelectBase)
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .ilike('uuid', cfdiUuid.trim())
      .maybeSingle();
  }
  if (cfdiQuery.error) throw new Error(`Leyendo el CFDI: ${cfdiQuery.error.message}`);
  if (!cfdiQuery.data) throw new Error('El CFDI no existe en esta entidad.');
  const cfdi = cfdiQuery.data as unknown as FilaCfdi;

  // v1: solo CFDI de ingreso ('I'), vigentes, en MXN y sin retenciones.
  if (String(cfdi.currency ?? 'MXN').toUpperCase() !== 'MXN') {
    throw new Error(
      `El CFDI está en ${cfdi.currency}; el constructor solo maneja MXN. Contabilízalo manualmente.`
    );
  }
  if (String(cfdi.cfdi_type ?? '').toUpperCase() !== 'I') {
    throw new Error(
      `El CFDI es tipo ${cfdi.cfdi_type} (no ingreso). Las notas de crédito/egreso no se contabilizan en v1.`
    );
  }
  if (String(cfdi.sat_status ?? '').toLowerCase() === 'cancelado') {
    throw new Error('El CFDI está cancelado ante el SAT; no se puede contabilizar.');
  }

  const retIsr = redondear2(Number(cfdi.ret_isr ?? 0));
  const retIva = redondear2(Number(cfdi.ret_iva ?? 0));
  const localesRetenidos = redondear2(Number(cfdi.impuestos_locales_retenidos ?? 0));

  // 2. Dirección contra el RFC de la entidad.
  const { data: entidad } = await sb
    .from('legal_entities')
    .select('rfc')
    .eq('id', legalEntityId)
    .maybeSingle();
  const rfcEntidad = String(entidad?.rfc ?? '').trim().toUpperCase();
  const esEmitido = String(cfdi.issuer_rfc ?? '').toUpperCase() === rfcEntidad;
  const esRecibido = String(cfdi.receiver_rfc ?? '').toUpperCase() === rfcEntidad;
  if (!esEmitido && !esRecibido) throw new Error('La entidad no es emisora ni receptora de este CFDI.');

  // Retenciones: soportadas solo en CFDI recibidos (pasivo por retener, neto en Proveedores).
  // El emitido con retenciones es «a favor» (activo) y requiere otras cuentas, aún no soportado.
  if (esEmitido && (retIsr > 0 || retIva > 0 || localesRetenidos > 0)) {
    throw new Error(
      'CFDI emitido con retenciones: el constructor solo soporta retenciones en recibidos (pasivo). Contabilízalo manualmente.'
    );
  }

  // 3. Cuentas por defecto (sin hardcodear códigos; error claro si falta).
  const { data: defaults } = await sb
    .from('cuenta_por_defecto')
    .select('tipo, cuenta_id')
    .eq('legal_entity_id', legalEntityId);
  const porTipo = new Map((defaults ?? []).map((d) => [String(d.tipo), String(d.cuenta_id)]));
  const requerido = (tipo: string): string => {
    const c = porTipo.get(tipo);
    if (!c) {
      throw new Error(
        `Falta la cuenta por defecto "${tipo}". Configúrala en /configuracion/cuentas-por-defecto.`
      );
    }
    return c;
  };
  // Resuelve temprano lo que siempre debe existir.
  const cuentaContraparte = esEmitido ? requerido('clientes') : requerido('proveedores');

  // 4. Cuenta de IVA: PUE/PUE recibido y PPD→119 según `elegirCuentaIva`.
  //    `iva_pendiente` es opcional: si la entidad no la configuró, se conserva el
  //    comportamiento anterior (IVA acreditable/trasladado) para no romper pólizas.
  const ivaAcreditable = porTipo.get('iva_acreditable') ?? null;
  const ivaPendiente = porTipo.get('iva_pendiente') ?? null;
  const ivaTrasladado = porTipo.get('iva_trasladado') ?? null;
  let ivaCobrado: string | null = null;
  if (esEmitido && String(cfdi.payment_method ?? '').toUpperCase() === 'PUE') {
    const { data: pue } = await sb
      .from('chart_of_accounts')
      .select('id')
      .eq('legal_entity_id', legalEntityId)
      .eq('account_code', '210000200000')
      .maybeSingle();
    // No toda entidad tiene la 210000200000 (p. ej. Hielo usa su propio default 218000100000).
    ivaCobrado = pue ? String(pue.id) : null;
  }
  const cuentaIva = elegirCuentaIva({
    esEmitido,
    metodoPago: cfdi.payment_method,
    ivaAcreditable,
    ivaPendiente,
    ivaTrasladado,
    ivaCobrado,
  });

  // 5. Conceptos + clasificación confirmada + reglas actuales (contraparte y classification_rules).
  let conceptosQuery = await sb
    .from('cfdi_conceptos')
    .select('numero, cuenta_id, cuenta_origen, cuenta_confirmado_en, clave_prodserv, importe')
    .eq('cfdi_document_id', cfdi.id)
    .order('numero');
  if (
    conceptosQuery.error &&
    /cuenta_origen|cuenta_confirmado_en|clave_prodserv|does not exist|schema cache/i.test(
      conceptosQuery.error.message
    )
  ) {
    conceptosQuery = await sb
      .from('cfdi_conceptos')
      .select('numero, cuenta_id, importe')
      .eq('cfdi_document_id', cfdi.id)
      .order('numero');
  }
  const conceptosRaw = (conceptosQuery.data ?? []) as Array<{
    numero: number | null;
    cuenta_id: string | null;
    cuenta_origen?: string | null;
    cuenta_confirmado_en?: string | null;
    clave_prodserv?: string | null;
    importe: number | null;
  }>;
  if (conceptosRaw.length === 0) {
    throw new Error('El CFDI no tiene conceptos persistidos; no se puede construir la póliza.');
  }

  const contraparteRfc = esEmitido ? String(cfdi.receiver_rfc ?? '') : String(cfdi.issuer_rfc ?? '');
  const contraparteRfcNorm = contraparteRfc.trim().toUpperCase();
  const direccion: 'emitida' | 'recibida' = esEmitido ? 'emitida' : 'recibida';
  const claves = Array.from(
    new Set(
      conceptosRaw
        .map((c) => String(c.clave_prodserv ?? '').trim())
        .filter((k) => /^\d{4,8}$/.test(k))
    )
  );

  // Cargar catálogo activo (incluyendo sat_grouping_code) y reglas vigentes.
  const cargarCuentasActivas = async (): Promise<CuentaCatalogoMin[]> => {
    const lista: CuentaCatalogoMin[] = [];
    for (let n = 0; ; n += 500) {
      let r = await sb
        .from('chart_of_accounts')
        .select('id, account_code, sat_grouping_code, account_name, is_active')
        .eq('legal_entity_id', legalEntityId)
        .order('account_code')
        .range(n, n + 499);
      if (r.error && /is_active|does not exist|schema cache/i.test(r.error.message)) {
        r = await sb
          .from('chart_of_accounts')
          .select('id, account_code, sat_grouping_code, account_name')
          .eq('legal_entity_id', legalEntityId)
          .order('account_code')
          .range(n, n + 499);
      }
      if (r.error) break;
      lista.push(...((r.data ?? []) as CuentaCatalogoMin[]));
      if ((r.data?.length ?? 0) < 500) break;
    }
    return lista;
  };

  const [cuentasCatalogo, reglasFijasRes, reglasClasifRes] = await Promise.all([
    cargarCuentasActivas(),
    contraparteRfcNorm && claves.length > 0
      ? sb
          .from('cfdi_reglas_clasificacion')
          .select('clave_prodserv, cuenta_id')
          .eq('organization_id', organizationId)
          .eq('legal_entity_id', legalEntityId)
          .eq('contraparte_rfc', contraparteRfcNorm)
          .eq('vigente', true)
          .in('clave_prodserv', claves)
      : Promise.resolve({ data: [], error: null }),
    rfcEntidad && claves.length > 0
      ? sb
          .from('classification_rules')
          .select('product_service_prefix, match_level, direccion, sat_grouping_code, priority')
          .eq('tenant_id', organizationId)
          .eq('client_rfc', rfcEntidad)
          .eq('is_active', true)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const reglasFijasPorClave = new Map<string, string>();
  if (!reglasFijasRes.error) {
    for (const rf of reglasFijasRes.data ?? []) {
      if (rf?.clave_prodserv && rf?.cuenta_id) {
        reglasFijasPorClave.set(String(rf.clave_prodserv).trim(), String(rf.cuenta_id));
      }
    }
  }
  const reglasClasificacion = (!reglasClasifRes.error
    ? (reglasClasifRes.data ?? [])
    : []) as ReglaClasificacionCfdiMin[];

  const reasonsObj = (cfdi.classification_reasons ?? null) as {
    perConcept?: Array<{ numero?: number; satGroupingCode?: string }>;
  } | null;
  const clasificacionDoc = {
    status: cfdi.classification_status ?? null,
    satGroup: cfdi.classification_sat_group ?? null,
    classifiedAt: cfdi.classified_at ?? null,
    perConcept: Array.isArray(reasonsObj?.perConcept) ? reasonsObj.perConcept : [],
  };

  const conceptos = conceptosRaw.map((c) => {
    const resuelto = resolverCuentaConceptoCfdi({
      concepto: c,
      clasificacionDoc,
      reglasFijasPorClave,
      reglasClasificacion,
      direccion,
      cuentas: cuentasCatalogo,
    });
    return {
      numero: c.numero,
      cuenta_id: resuelto.cuentaId,
      importe: c.importe,
    };
  });

  const subtotal = redondear2(Number(cfdi.subtotal_amount ?? 0));
  const iva = redondear2(Number(cfdi.iva_amount ?? 0));
  const ieps = redondear2(Number(cfdi.ieps_amount ?? 0));
  const total = redondear2(Number(cfdi.total_amount ?? 0));
  const localesTrasladados = redondear2(Number(cfdi.impuestos_locales_trasladados ?? 0));
  const contraparteNombre = esEmitido
    ? String(cfdi.receiver_name ?? '')
    : String(cfdi.issuer_name ?? '');
  const contraparte = `${contraparteNombre} (${contraparteRfc})`.trim();

  // 6. Líneas (el builder puro valida el cuadre completo antes de construir).
  const cfdiUuidUpper = String(cfdi.uuid).trim().toUpperCase();
  const lineas = construirLineasPolizaCfdi({
    esEmitido,
    conceptos,
    importes: {
      subtotal,
      iva,
      ieps,
      total,
      retIsr,
      retIva,
      localesTrasladados,
      localesRetenidos,
    },
    cuentaContraparte,
    cuentaIva,
    resolverCuentaPorDefecto: requerido,
    contraparte,
    contraparteRfc,
  }).map((l) => ({ ...l, uuid_cfdi: cfdiUuidUpper }));

  // 7. Cuadre exacto (centavos).
  const totalDebe = redondear2(lineas.reduce((a, l) => a + Number(l.debit), 0));
  const totalHaber = redondear2(lineas.reduce((a, l) => a + Number(l.credit), 0));
  if (totalDebe <= 0) throw new Error('La póliza no tiene importe.');
  if (Math.abs(totalDebe - totalHaber) > 0.01) {
    throw new Error(
      `La póliza no cuadra: debe ${totalDebe.toFixed(2)} vs haber ${totalHaber.toFixed(2)}. Revisa los importes del CFDI.`
    );
  }
  if (lineas.length < 2) throw new Error('La póliza necesita al menos dos partidas.');

  // 8. Propuesta (draft) con snapshot para el guard de «la fuente cambió».
  const fecha = String(cfdi.issue_date ?? '').slice(0, 10);
  if (!fecha) throw new Error('El CFDI no tiene fecha de emisión.');
  const { data: propuestaId, error: eProp } = await sb.rpc('save_cfdi_accounting_proposal', {
    p_entity: legalEntityId,
    p_cfdi: cfdi.id,
    p_date: fecha,
    p_concept: `${esEmitido ? 'Ingreso' : 'Gasto'} CFDI ${String(cfdi.uuid).slice(0, 8)} — ${contraparte}`,
    p_lines: lineas,
    p_source: {
      uuid: cfdi.uuid,
      subtotal,
      iva,
      ieps,
      total,
      ret_isr: retIsr,
      ret_iva: retIva,
      impuestos_locales_trasladados: localesTrasladados,
      impuestos_locales_retenidos: localesRetenidos,
      metodo_pago: cfdi.payment_method,
    },
  });
  if (eProp) throw new Error(`Guardando la propuesta: ${eProp.message}`);

  return { proposalId: String(propuestaId), lineas, totalDebe, totalHaber };
}

/** Construye las propuestas de varios CFDI; devuelve los errores por CFDI (sin abortar el lote). */
export async function construirPropuestasCfdiLote(entrada: {
  organizationId: string;
  legalEntityId: string;
  cfdiUuids: string[];
}): Promise<{ construidas: number; errores: Array<{ cfdi: string; mensaje: string }> }> {
  const errores: Array<{ cfdi: string; mensaje: string }> = [];
  let construidas = 0;
  for (const uuid of entrada.cfdiUuids) {
    try {
      await construirPolizaCfdi({ ...entrada, cfdiUuid: uuid });
      construidas++;
    } catch (e) {
      errores.push({ cfdi: uuid, mensaje: (e as Error).message });
    }
  }
  return { construidas, errores };
}

/** Aprueba (contabiliza) la propuesta draft de un CFDI. Requiere haberla construido antes. */
export async function contabilizarPropuestaCfdi(entrada: {
  legalEntityId: string;
  cfdiUuid: string;
}): Promise<{ entryId: string }> {
  const sb = getSupabase();
  const { data: doc } = await sb
    .from('cfdi_documents')
    .select('id')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('uuid', entrada.cfdiUuid)
    .maybeSingle();
  if (!doc) throw new Error('El CFDI no existe en esta entidad.');
  const { data: prop } = await sb
    .from('accounting_proposals')
    .select('id')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('source_key', `cfdi:${doc.id}`)
    .eq('status', 'draft')
    .maybeSingle();
  if (!prop) throw new Error('No hay una propuesta en borrador para este CFDI; constrúyela primero.');
  const { data: entryId, error } = await sb.rpc('approve_accounting_proposal', { p_id: prop.id });
  if (error) throw new Error(`Contabilizando la propuesta: ${error.message}`);
  return { entryId: String(entryId) };
}
