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

  // 1. El CFDI (se filtra por entidad: el UUID puede repetirse entre entidades).
  const { data: cfdiRaw, error: eCfdi } = await sb
    .from('cfdi_documents')
    .select(
      'id, uuid, issue_date, cfdi_type, payment_method, currency, sat_status, subtotal_amount, iva_amount, ieps_amount, total_amount, ret_isr, ret_iva, impuestos_locales_trasladados, impuestos_locales_retenidos, issuer_rfc, issuer_name, receiver_rfc, receiver_name'
    )
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .eq('uuid', cfdiUuid)
    .maybeSingle();
  if (eCfdi) throw new Error(`Leyendo el CFDI: ${eCfdi.message}`);
  if (!cfdiRaw) throw new Error('El CFDI no existe en esta entidad.');
  const cfdi = cfdiRaw as unknown as FilaCfdi;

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

  // 5. Conceptos y su cuenta.
  const { data: conceptosRaw } = await sb
    .from('cfdi_conceptos')
    .select('numero, cuenta_id, importe')
    .eq('cfdi_document_id', cfdi.id)
    .order('numero');
  const conceptos = (conceptosRaw ?? []) as Array<{
    numero: number | null;
    cuenta_id: string | null;
    importe: number | null;
  }>;
  if (conceptos.length === 0) {
    throw new Error('El CFDI no tiene conceptos persistidos; no se puede construir la póliza.');
  }

  const subtotal = redondear2(Number(cfdi.subtotal_amount ?? 0));
  const iva = redondear2(Number(cfdi.iva_amount ?? 0));
  const ieps = redondear2(Number(cfdi.ieps_amount ?? 0));
  const total = redondear2(Number(cfdi.total_amount ?? 0));
  const localesTrasladados = redondear2(Number(cfdi.impuestos_locales_trasladados ?? 0));
  const contraparteRfc = esEmitido ? String(cfdi.receiver_rfc ?? '') : String(cfdi.issuer_rfc ?? '');
  const contraparteNombre = esEmitido
    ? String(cfdi.receiver_name ?? '')
    : String(cfdi.issuer_name ?? '');
  const contraparte = `${contraparteNombre} (${contraparteRfc})`.trim();

  // 6. Líneas (el builder puro valida el cuadre completo antes de construir).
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
  });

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
