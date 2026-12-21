// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Servicio de clasificación asistida (Entregable 1B.3-B)
 * ---------------------------------------------------------------------------
 * Genera propuestas (reutilizando el motor puro `proponerClasificacion`) y PERSISTE las aprobadas
 * en `cfdi_conceptos` (cuenta_id de 0171 + naturaleza_confirmada) con auditoría. No genera pólizas,
 * no contabiliza, no determina.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { registrarDecisionAudit } from '@/kontia/services/auditDecision';
import {
  consultarCatalogo,
  consultarClasificaciones,
  type Naturaleza,
} from '@/kontia/services/clasificacionFiscal';
import {
  consultarHistorialClasificacion,
  listarReglasClasificacion,
  llaveProveedorClave,
} from './reglasClasificacionService';
import {
  proponerClasificacion,
  type ConceptoParaClasificar,
  type ContextoClasificacion,
  type PropuestaClasificacion,
} from './clasificacionAsistida';
import { decidirGastoActivo, type DecisionGastoActivo } from './gastoActivo';
import { obtenerCuentasPorDefecto } from './cuentaPorDefectoService';

/** Cuenta del catálogo contable de la entidad (para elegirla en la clasificación). */
export interface CuentaCatalogo {
  id: string;
  code: string;
  name: string;
  type: string;
}

/**
 * Lista las cuentas activas del catálogo de la entidad (para el selector de cuenta
 * de la clasificación asistida). Mismo filtro de tipos que `listarCuentasExtranjeras`:
 * los tipos a los que puede mapearse el concepto de un CFDI (activo, pasivo, gasto,
 * ingreso o costo). No inventa cuentas: solo las del catálogo real de la entidad.
 */
export async function listarCuentasCatalogo(
  organizationId: string,
  legalEntityId: string,
): Promise<CuentaCatalogo[]> {
  const sb = getSupabase();
  const { data, error } = await sb
    .from('chart_of_accounts')
    .select('id, account_code, account_name, account_type')
    .eq('organization_id', organizationId)
    .eq('legal_entity_id', legalEntityId)
    .eq('is_active', true)
    .in('account_type', ['asset', 'liability', 'expense', 'revenue', 'cost'])
    .order('account_code');
  if (error) throw new Error('Leyendo el catálogo contable: ' + error.message);
  return (data ?? []).map((c) => ({
    id: String(c.id),
    code: String(c.account_code),
    name: String(c.account_name),
    type: String(c.account_type),
  }));
}

/** Genera propuestas para los conceptos de un CFDI (contexto desde el catálogo + confirmaciones + memoria). */
export async function generarPropuestasParaConceptos(
  organizationId: string,
  legalEntityId: string,
  conceptos: ConceptoParaClasificar[]
): Promise<PropuestaClasificacion[]> {
  const sb = getSupabase();
  const claves = [...new Set(conceptos.map((c) => c.claveProdServ))].filter((c) => /^\d{8}$/.test(c));
  const uuids = [...new Set(conceptos.map((c) => c.cfdiUuid))];

  const [catalogo, clasificaciones, { data: docs }, { data: entidad }, cuentasDefecto] = await Promise.all([
    consultarCatalogo(claves),
    consultarClasificaciones(claves),
    sb.from('cfdi_documents').select('id, uuid, cfdi_type, issuer_rfc, receiver_rfc, receiver_uso_cfdi')
      .eq('organization_id', organizationId).in('uuid', uuids),
    sb.from('legal_entities').select('rfc').eq('id', legalEntityId).maybeSingle(),
    obtenerCuentasPorDefecto(legalEntityId),
  ]);

  const rfcEntidad = String(entidad?.rfc ?? '').trim().toUpperCase();
  const idPorUuid = new Map<string, string>();
  const contrapartePorUuid = new Map<string, string>();
  const recibidoPorUuid = new Map<string, boolean>();
  const tipoPorUuid = new Map<string, string>();
  const usoCfdiPorUuid = new Map<string, string | null>();
  for (const d of docs ?? []) {
    const uuid = String(d.uuid);
    idPorUuid.set(uuid, String(d.id));
    // Contraparte = proveedor en un CFDI recibido, cliente en uno emitido.
    const emisor = String(d.issuer_rfc ?? '').trim().toUpperCase();
    const receptor = String(d.receiver_rfc ?? '').trim().toUpperCase();
    const recibido = receptor === rfcEntidad && emisor !== rfcEntidad;
    const contraparte = emisor === rfcEntidad ? receptor : emisor;
    if (contraparte) contrapartePorUuid.set(uuid, contraparte);
    recibidoPorUuid.set(uuid, recibido);
    tipoPorUuid.set(uuid, String(d.cfdi_type ?? '').toUpperCase());
    usoCfdiPorUuid.set(uuid, d.receiver_uso_cfdi === null ? null : String(d.receiver_uso_cfdi));
  }
  const ids = [...idPorUuid.values()];

  const { data: confirmados } = await sb.from('cfdi_conceptos')
    .select('cfdi_document_id, numero, naturaleza_confirmada, cuenta_id, clave_unidad, importe')
    .eq('organization_id', organizationId)
    .in('cfdi_document_id', ids);

  const uuidPorId = new Map<string, string>();
  for (const [uuid, id] of idPorUuid) uuidPorId.set(id, uuid);

  const cuentaConfirmada = new Map<string, string>();
  const naturalezaConfirmada = new Map<string, Naturaleza>();
  // Insumos de la decisión gasto vs activo, por concepto (`${uuid}:${numero}`).
  const claveUnidadPorConcepto = new Map<string, string | null>();
  const importePorConcepto = new Map<string, number>();
  for (const c of confirmados ?? []) {
    const uuid = uuidPorId.get(String(c.cfdi_document_id));
    if (!uuid) continue;
    const clave = `${uuid}:${c.numero}`;
    if (c.cuenta_id) cuentaConfirmada.set(clave, String(c.cuenta_id));
    if (c.naturaleza_confirmada) naturalezaConfirmada.set(clave, c.naturaleza_confirmada as Naturaleza);
    claveUnidadPorConcepto.set(clave, c.clave_unidad === null ? null : String(c.clave_unidad));
    importePorConcepto.set(clave, Number(c.importe ?? 0));
  }

  // Enriquecer con la contraparte antes de cargar la memoria contable.
  const conceptosConContraparte = conceptos.map((c) => ({
    ...c,
    contraparteRfc: contrapartePorUuid.get(c.cfdiUuid) ?? c.contraparteRfc ?? null,
  }));
  const contrapartes = [...new Set(
    conceptosConContraparte.map((c) => c.contraparteRfc).filter((r): r is string => Boolean(r))
  )];

  const [reglas, historial] = await Promise.all([
    listarReglasClasificacion(organizationId, legalEntityId, { claves, contrapartes }),
    consultarHistorialClasificacion({ organizationId, legalEntityId, claves, contrapartes }),
  ]);

  // Regla fija: (contraparte + clave) → cuenta.
  const reglaPorProveedorClave = new Map<string, string>();
  for (const r of reglas) {
    reglaPorProveedorClave.set(llaveProveedorClave(r.contraparteRfc, r.claveProdserv), r.cuentaId);
  }

  // Historial por contraparte y, como respaldo, por clave sola.
  const cuentaPorProveedorClave = new Map<string, string>();
  const cuentaPorClave = new Map<string, string>();
  for (const h of historial) {
    const llave = llaveProveedorClave(h.contraparteRfc, h.claveProdserv);
    if (!cuentaPorProveedorClave.has(llave)) cuentaPorProveedorClave.set(llave, h.cuentaId);
    if (!cuentaPorClave.has(h.claveProdserv)) cuentaPorClave.set(h.claveProdserv, h.cuentaId);
  }

  const contexto: ContextoClasificacion = {
    catalogo,
    clasificaciones,
    naturalezaConfirmadaPorConcepto: naturalezaConfirmada,
    cuentaPorClave,
    reglaPorProveedorClave,
    cuentaPorProveedorClave,
    cuentaConfirmadaPorConcepto: cuentaConfirmada,
  };

  // Primera pasada: resuelve naturaleza fiscal (insumo de gasto vs activo).
  const base = conceptosConContraparte.map((concepto) => proponerClasificacion(concepto, contexto));

  // Fase 2: en CFDI de ingreso recibidos, decidir gasto vs activo con UsoCFDI,
  // ClaveUnidad y monto. Solo la decisión `activo` propone cuenta (activo_fijo);
  // `gasto` deja que mande la memoria o el default del constructor, y `revision`
  // se muestra como aviso sin imponer cuenta.
  const reglaContablePorConcepto = new Map<string, string>();
  const gastoActivoPorConcepto = new Map<string, DecisionGastoActivo>();
  const cuentaActivoFijo = cuentasDefecto.activo_fijo;
  conceptosConContraparte.forEach((concepto, i) => {
    const uuid = concepto.cfdiUuid;
    if (!recibidoPorUuid.get(uuid) || tipoPorUuid.get(uuid) !== 'I') return;
    const clave = base[i].clave;
    const decision = decidirGastoActivo({
      usoCfdi: usoCfdiPorUuid.get(uuid) ?? null,
      claveUnidad: claveUnidadPorConcepto.get(clave) ?? null,
      naturaleza: base[i].naturalezaSugerida,
      importe: importePorConcepto.get(clave) ?? 0,
    });
    gastoActivoPorConcepto.set(clave, decision);
    if (decision.destino === 'activo' && cuentaActivoFijo) {
      reglaContablePorConcepto.set(clave, cuentaActivoFijo);
    }
  });

  if (reglaContablePorConcepto.size === 0) {
    return base.map((p) => ({ ...p, gastoActivo: gastoActivoPorConcepto.get(p.clave) ?? null }));
  }

  // Segunda pasada con la regla contable (respeta la precedencia del motor).
  return conceptosConContraparte.map((concepto, i) => {
    const p = proponerClasificacion(concepto, { ...contexto, reglaContablePorConcepto });
    return { ...p, gastoActivo: gastoActivoPorConcepto.get(p.clave) ?? null };
  });
}

/** Persiste las propuestas aprobadas en `cfdi_conceptos` + auditoría (sin pólizas). */
export async function persistirClasificacionesAprobadas(opts: {
  organizationId: string;
  legalEntityId: string;
  aprobadas: Array<{ cfdiUuid: string; numero: number; cuentaId: string | null; naturaleza: Naturaleza | null }>;
}): Promise<{ actualizados: number; auditados: number; errores: string[] }> {
  const sb = getSupabase();
  const uuids = [...new Set(opts.aprobadas.map((a) => a.cfdiUuid))];
  const { data: docs } = await sb.from('cfdi_documents').select('id, uuid')
    .eq('organization_id', opts.organizationId).in('uuid', uuids);
  const idPorUuid = new Map((docs ?? []).map((d) => [String(d.uuid), String(d.id)]));

  let actualizados = 0;
  let auditados = 0;
  const errores: string[] = [];

  for (const a of opts.aprobadas) {
    const cfdiId = idPorUuid.get(a.cfdiUuid);
    if (!cfdiId) { errores.push(`${a.cfdiUuid} no encontrado`); continue; }
    const patch: Record<string, unknown> = {};
    if (a.cuentaId) {
      patch.cuenta_id = a.cuentaId;
      patch.cuenta_origen = 'confirmada';
      patch.cuenta_confirmado_en = new Date().toISOString();
    }
    if (a.naturaleza) patch.naturaleza_confirmada = a.naturaleza;
    if (Object.keys(patch).length === 0) continue;

    const { error } = await sb.from('cfdi_conceptos')
      .update(patch)
      .eq('organization_id', opts.organizationId)
      .eq('cfdi_document_id', cfdiId)
      .eq('numero', a.numero);
    if (error) { errores.push(`${a.cfdiUuid}:${a.numero} → ${error.message}`); continue; }
    actualizados++;

    const audit = await registrarDecisionAudit({
      organizationId: opts.organizationId,
      legalEntityId: opts.legalEntityId,
      eventType: 'cfdi_classification_approved',
      entityType: 'cfdi_concepto',
      entityId: `${cfdiId}:${a.numero}`,
      payload: { cuentaId: a.cuentaId, naturaleza: a.naturaleza },
    });
    if (audit.ok) auditados++;
  }

  return { actualizados, auditados, errores };
}
