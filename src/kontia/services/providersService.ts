/**
 * KONTIA — CRM Fiscal de Proveedores
 * ---------------------------------------------------------------------------
 * QUÉ RESUELVE
 *
 * Hasta ahora un proveedor era un RFC dentro de un CFDI: sin expediente, sin riesgo, sin
 * historial propio. Este servicio le da identidad y lo mantiene sincronizado con la
 * facturación recibida y con las listas del 69-B.
 *
 * DE DÓNDE SALE UN PROVEEDOR
 *
 * De los CFDI **recibidos**: el emisor de un CFDI cuyo receptor es la entidad legal. No se
 * inventan proveedores ni se piden a mano: se derivan de los documentos que ya existen.
 *
 * LAS LISTAS 69-B TIENEN CUATRO ESTADOS
 *
 *   definitivo .......... riesgo confirmado
 *   presunto ............ riesgo probable (en proceso)
 *   desvirtuado ......... el contribuyente desvirtuó la presunción → NO es riesgo
 *   sentencia_favorable . amparo ganado → NO es riesgo
 *
 * Tratar `desvirtuado` como riesgo acusa a un proveedor que ya se defendió. Por eso la
 * clasificación es explícita y hay un candado que la fija.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from './auditDecision';

export type TipoLista69B = 'definitivo' | 'presunto' | 'desvirtuado' | 'sentencia_favorable' | string;

export interface Clasificacion69B {
  /** ¿Cuenta como riesgo fiscal? Sólo definitivo y presunto. */
  esRiesgo: boolean;
  /** Riesgo confirmado (lista definitivo). */
  definitivo: boolean;
  /** Explicación para la ficha del proveedor. */
  motivo: string;
}

/**
 * Clasifica el estado de un contribuyente en las listas del 69-B.
 *
 * Regla de negocio, no técnica: sólo `definitivo` y `presunto` son riesgo. Los otros dos
 * estados significan que el contribuyente **ganó** su defensa.
 */
export function clasificar69B(tipos: TipoLista69B[]): Clasificacion69B {
  const normalizados = tipos.map((t) => String(t).toLowerCase().trim());
  if (normalizados.includes('definitivo')) {
    return {
      esRiesgo: true,
      definitivo: true,
      motivo: 'Publicado en la lista 69-B en estado DEFINITIVO: operaciones presuntamente inexistentes.',
    };
  }
  if (normalizados.includes('presunto')) {
    return {
      esRiesgo: true,
      definitivo: false,
      motivo: 'Publicado en la lista 69-B en estado PRESUNTO: el SAT lo investiga, aún no es definitivo.',
    };
  }
  if (normalizados.includes('desvirtuado')) {
    return {
      esRiesgo: false,
      definitivo: false,
      motivo: 'El contribuyente desvirtuó la presunción del SAT: NO es riesgo.',
    };
  }
  if (normalizados.includes('sentencia_favorable')) {
    return {
      esRiesgo: false,
      definitivo: false,
      motivo: 'El contribuyente obtuvo sentencia favorable: NO es riesgo.',
    };
  }
  return { esRiesgo: false, definitivo: false, motivo: 'Sin registros en las listas 69-B.' };
}

/**
 * Score de riesgo 0-100.
 *
 * Sólo se usan señales **verificadas**. Hoy la única disponible en la base es el 69-B; el
 * resto (opinión 32-D, documentos vencidos) se suma cuando existan datos reales. Inventar
 * puntos por "falta de información" convertiría el score en ruido.
 */
export function calcularRiesgo(clasificacion: Clasificacion69B): number {
  if (clasificacion.definitivo) return 100;
  if (clasificacion.esRiesgo) return 70;
  return 0;
}

export interface ResultadoSincronizacionProveedores {
  proveedores: number;
  creados: number;
  actualizados: number;
  marcados69b: number;
  definitivos: number;
  alertasCreadas: number;
  cfdisAnalizados: number;
  advertencias: string[];
}

interface CfdiRecibido {
  issuer_rfc: string | null;
  issuer_name: string | null;
  total_amount: number | string | null;
  ret_isr: number | string | null;
  ret_iva: number | string | null;
  issue_date: string | null;
}

/**
 * Sincroniza el catálogo de proveedores a partir de los CFDI recibidos y las listas 69-B.
 *
 * Idempotente: correrlo dos veces no duplica proveedores ni alertas (hay un índice único
 * parcial para las alertas activas por proveedor y tipo).
 */
export async function sincronizarProveedores(entrada: {
  organizationId: string;
  legalEntityId: string;
  userId?: string;
}): Promise<ResultadoSincronizacionProveedores> {
  const sb = getSupabase();
  const userId = entrada.userId ?? (await sb.auth.getUser()).data.user?.id ?? '';
  const advertencias: string[] = [];

  const { data: entidad, error: errEnt } = await sb
    .from('legal_entities')
    .select('id, rfc, legal_name')
    .eq('id', entrada.legalEntityId)
    .single();
  if (errEnt || !entidad) throw new Error(`No se encontró la entidad legal: ${errEnt?.message}`);
  const rfcEntidad = String(entidad.rfc ?? '').toUpperCase();
  if (!rfcEntidad) throw new Error('La entidad legal no tiene RFC: no se pueden derivar proveedores.');

  // 1. CFDI recibidos (el emisor es el proveedor).
  const { data: cfdis, error: errCfdi } = await sb
    .from('cfdi_documents')
    .select('issuer_rfc, issuer_name, total_amount, ret_isr, ret_iva, issue_date')
    .eq('legal_entity_id', entrada.legalEntityId)
    .eq('cfdi_type', 'I')
    .eq('receiver_rfc', rfcEntidad);
  if (errCfdi) throw new Error(`Leyendo CFDI recibidos: ${errCfdi.message}`);
  const filas = (cfdis ?? []) as CfdiRecibido[];

  const porRfc = new Map<string, { nombre: string; cfdis: number; gasto: number }>();
  for (const c of filas) {
    const rfc = String(c.issuer_rfc ?? '').toUpperCase().trim();
    if (!rfc) continue;
    const actual = porRfc.get(rfc) ?? { nombre: String(c.issuer_name ?? ''), cfdis: 0, gasto: 0 };
    actual.cfdis += 1;
    actual.gasto = Math.round((actual.gasto + Number(c.total_amount ?? 0)) * 100) / 100;
    if (!actual.nombre && c.issuer_name) actual.nombre = String(c.issuer_name);
    porRfc.set(rfc, actual);
  }

  if (porRfc.size === 0) {
    advertencias.push(
      'No hay CFDI recibidos (emitidos por terceros y con la entidad como receptor): ' +
        'el catálogo de proveedores quedaría vacío.'
    );
  }

  // 2. Estado en las listas 69-B de esos RFC.
  const rfcs = [...porRfc.keys()];
  const listas = new Map<string, string[]>();
  if (rfcs.length > 0) {
    const { data: filas69b } = await sb
      .from('sat_listas_69b')
      .select('rfc, lista_type')
      .in('rfc', rfcs);
    for (const f of filas69b ?? []) {
      const rfc = String(f.rfc ?? '').toUpperCase();
      const lista = listas.get(rfc) ?? [];
      lista.push(String(f.lista_type ?? ''));
      listas.set(rfc, lista);
    }
  }

  // 3. Upsert de proveedores.
  let creados = 0;
  let actualizados = 0;
  let marcados69b = 0;
  let definitivos = 0;
  let alertasCreadas = 0;

  for (const [rfc, datos] of porRfc) {
    const clasificacion = clasificar69B(listas.get(rfc) ?? []);
    const riesgo = calcularRiesgo(clasificacion);
    if (clasificacion.esRiesgo) marcados69b++;
    if (clasificacion.definitivo) definitivos++;

    const { data: previo } = await sb
      .from('providers')
      .select('id, is_69b')
      .eq('legal_entity_id', entrada.legalEntityId)
      .eq('rfc', rfc)
      .maybeSingle();

    const { data: guardado, error: errUp } = await sb
      .from('providers')
      .upsert(
        {
          organization_id: entrada.organizationId,
          legal_entity_id: entrada.legalEntityId,
          rfc,
          legal_name: datos.nombre || rfc,
          is_69b: clasificacion.esRiesgo,
          is_69b_definitive: clasificacion.definitivo,
          is_69b_checked_at: new Date().toISOString(),
          risk_score: riesgo,
          status: clasificacion.definitivo ? 'blocked' : 'active',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'legal_entity_id,rfc', ignoreDuplicates: false }
      )
      .select('id')
      .single();
    if (errUp || !guardado) {
      advertencias.push(`No se pudo guardar el proveedor ${rfc}: ${errUp?.message}`);
      continue;
    }
    if (previo) actualizados++;
    else creados++;

    // 4. Alerta activa (no se duplica gracias al índice único parcial).
    if (clasificacion.esRiesgo) {
      const tipo = clasificacion.definitivo ? '69b_definitivo' : '69b_presunto';
      const { data: alertaExistente } = await sb
        .from('provider_alerts')
        .select('id')
        .eq('provider_id', String(guardado.id))
        .eq('alert_type', tipo)
        .eq('status', 'active')
        .maybeSingle();
      if (!alertaExistente) {
        const { error: errAlerta } = await sb.from('provider_alerts').insert({
          organization_id: entrada.organizationId,
          legal_entity_id: entrada.legalEntityId,
          provider_id: String(guardado.id),
          alert_type: tipo,
          severity: clasificacion.definitivo ? 'critical' : 'warning',
          title: clasificacion.definitivo
            ? 'Proveedor en lista 69-B definitiva'
            : 'Proveedor en lista 69-B presunta',
          message: clasificacion.motivo,
          metadata: {
            rfc,
            lista: clasificacion.definitivo ? 'definitivo' : 'presunto',
            cfdis: datos.cfdis,
            gasto: datos.gasto,
          },
        });
        if (!errAlerta) alertasCreadas++;
      }
    }
  }

  await registrarDecisionAudit({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType: 'providers_synced',
    entityType: 'provider',
    entityId: entrada.legalEntityId,
    payload: {
      cfdis_analizados: filas.length,
      proveedores: porRfc.size,
      creados,
      actualizados,
      marcados_69b: marcados69b,
      definitivos,
      alertas_creadas: alertasCreadas,
      advertencias,
    },
  });

  return {
    proveedores: porRfc.size,
    creados,
    actualizados,
    marcados69b,
    definitivos,
    alertasCreadas,
    cfdisAnalizados: filas.length,
    advertencias,
  };
}

export interface ProveedorListado {
  id: string;
  rfc: string;
  legalName: string;
  status: string;
  is69b: boolean;
  is69bDefinitivo: boolean;
  riskScore: number;
  cfdis: number;
  gasto: number;
  retIsr: number;
  retIva: number;
  ultimaCompra: string | null;
  documentos: number;
  alertasActivas: number;
}

/** Lista de proveedores con sus agregados de facturación recibida. */
export async function listarProveedores(legalEntityId: string): Promise<ProveedorListado[]> {
  const sb = getSupabase();
  const { data: proveedores, error } = await sb
    .from('providers')
    .select(
      'id, rfc, legal_name, status, is_69b, is_69b_definitive, risk_score, updated_at'
    )
    .eq('legal_entity_id', legalEntityId)
    .order('risk_score', { ascending: false })
    .order('legal_name', { ascending: true });
  if (error) throw new Error(`Leyendo proveedores: ${error.message}`);
  if (!proveedores || proveedores.length === 0) return [];

  const ids = proveedores.map((p) => String(p.id));
  const rfcs = proveedores.map((p) => String(p.rfc));

  // El gasto del proveedor son los CFDI RECIBIDOS: tipo ingreso ('I') y con la entidad
  // como receptora. Sin estos dos filtros se colaban los CFDI de egreso (notas de crédito),
  // que en este cliente inflaban el gasto en $293,000 — lo detectó el candado.
  const { data: entidadLegal } = await sb
    .from('legal_entities')
    .select('rfc')
    .eq('id', legalEntityId)
    .single();
  const rfcEntidad = String(entidadLegal?.rfc ?? '').toUpperCase();

  const [{ data: docs }, { data: alertas }, { data: cfdis }] = await Promise.all([
    sb.from('provider_documents').select('provider_id').in('provider_id', ids),
    sb.from('provider_alerts').select('provider_id').in('provider_id', ids).eq('status', 'active'),
    sb
      .from('cfdi_documents')
      .select('issuer_rfc, total_amount, ret_isr, ret_iva, issue_date')
      .eq('legal_entity_id', legalEntityId)
      .eq('cfdi_type', 'I')
      .eq('receiver_rfc', rfcEntidad)
      .in('issuer_rfc', rfcs),
  ]);

  const conteoDocs = new Map<string, number>();
  for (const d of docs ?? []) {
    const k = String(d.provider_id);
    conteoDocs.set(k, (conteoDocs.get(k) ?? 0) + 1);
  }
  const conteoAlertas = new Map<string, number>();
  for (const a of alertas ?? []) {
    const k = String(a.provider_id);
    conteoAlertas.set(k, (conteoAlertas.get(k) ?? 0) + 1);
  }
  const agg = new Map<
    string,
    { cfdis: number; gasto: number; retIsr: number; retIva: number; ultima: string | null }
  >();
  for (const c of cfdis ?? []) {
    const k = String(c.issuer_rfc ?? '').toUpperCase();
    const a = agg.get(k) ?? { cfdis: 0, gasto: 0, retIsr: 0, retIva: 0, ultima: null };
    a.cfdis += 1;
    a.gasto = Math.round((a.gasto + Number(c.total_amount ?? 0)) * 100) / 100;
    a.retIsr = Math.round((a.retIsr + Number(c.ret_isr ?? 0)) * 100) / 100;
    a.retIva = Math.round((a.retIva + Number(c.ret_iva ?? 0)) * 100) / 100;
    const fecha = c.issue_date ? String(c.issue_date).slice(0, 10) : null;
    if (fecha && (!a.ultima || fecha > a.ultima)) a.ultima = fecha;
    agg.set(k, a);
  }

  return proveedores.map((p) => {
    const id = String(p.id);
    const a = agg.get(String(p.rfc).toUpperCase()) ?? {
      cfdis: 0,
      gasto: 0,
      retIsr: 0,
      retIva: 0,
      ultima: null,
    };
    return {
      id,
      rfc: String(p.rfc),
      legalName: String(p.legal_name),
      status: String(p.status),
      is69b: Boolean(p.is_69b),
      is69bDefinitivo: Boolean(p.is_69b_definitive),
      riskScore: Number(p.risk_score ?? 0),
      cfdis: a.cfdis,
      gasto: a.gasto,
      retIsr: a.retIsr,
      retIva: a.retIva,
      ultimaCompra: a.ultima,
      documentos: conteoDocs.get(id) ?? 0,
      alertasActivas: conteoAlertas.get(id) ?? 0,
    };
  });
}

export interface AlertaProveedor {
  id: string;
  providerId: string;
  providerRfc: string;
  providerName: string;
  alertType: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  status: string;
  createdAt: string;
}

/** Alertas activas de proveedores, con el proveedor resuelto. */
export async function listarAlertasProveedores(
  legalEntityId: string
): Promise<AlertaProveedor[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('provider_alerts')
    .select('id, provider_id, alert_type, severity, title, message, status, created_at, providers(rfc, legal_name)')
    .eq('legal_entity_id', legalEntityId)
    .eq('status', 'active')
    .order('created_at', { ascending: false });
  if (error) return [];

  type Fila = {
    id: string;
    provider_id: string;
    alert_type: string;
    severity: string;
    title: string;
    message: string;
    status: string;
    created_at: string;
    providers: { rfc?: string; legal_name?: string } | Array<{ rfc?: string; legal_name?: string }> | null;
  };

  return ((data ?? []) as unknown as Fila[]).map((a) => {
    const prov = Array.isArray(a.providers) ? a.providers[0] : a.providers;
    return {
      id: String(a.id),
      providerId: String(a.provider_id),
      providerRfc: String(prov?.rfc ?? ''),
      providerName: String(prov?.legal_name ?? ''),
      alertType: String(a.alert_type),
      severity: String(a.severity) as 'info' | 'warning' | 'critical',
      title: String(a.title),
      message: String(a.message),
      status: String(a.status),
      createdAt: String(a.created_at),
    };
  });
}

/** Reconoce (o resuelve) una alerta de proveedor. */
export async function actualizarAlerta(
  alertaId: string,
  estado: 'acknowledged' | 'resolved' | 'dismissed'
): Promise<void> {
  const sb = getSupabase();
  const userId = (await sb.auth.getUser()).data.user?.id ?? '';
  const { error } = await sb
    .from('provider_alerts')
    .update({
      status: estado,
      ...(estado === 'acknowledged'
        ? { acknowledged_by: userId, acknowledged_at: new Date().toISOString() }
        : { resolved_at: new Date().toISOString() }),
    })
    .eq('id', alertaId);
  if (error) throw new Error(`Actualizando la alerta: ${error.message}`);
}
