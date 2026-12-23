/**
 * KONTIA — Sincronización integral desde Constancia de Situación Fiscal (CSF)
 * ---------------------------------------------------------------------------
 * Conecta una CSF parseada (`CsfExtraida`) con:
 *   1. Empresas propias (`legal_entities` + `client_profiles`)
 *   2. Regímenes fiscales (`tax_registrations`) y actividades (`economic_activities`)
 *   3. Obligaciones fiscales del período (`tax_obligations`, idempotente)
 *   4. Clientes (`customers` vía RPC `save_customer`)
 *   5. Proveedores (`providers` + expediente `provider_documents` tipo `csf`)
 *   6. Validación cruzada CFDI 4.0 contra `cfdi_documents`
 */
import { unzipSync } from "fflate";
import { getSupabase } from "@/kontia/lib/supabase";
import { fechaVencimiento } from "@/kontia/services/obligacionesService";
import type { CsfExtraida } from "./csfParser";

export type DestinoCsf = "empresa" | "cliente" | "proveedor";

export interface RolDetectadoCsf {
  rol: DestinoCsf | "nuevo";
  entityId?: string;
  customerId?: string;
  providerId?: string;
  nombreExistente?: string;
}

export interface HallazgoCfdi40 {
  campo: "razon_social" | "regimen_fiscal" | "codigo_postal";
  nivel: "ok" | "alerta";
  csfValor: string;
  cfdiValor: string;
  mensaje: string;
  cfdisAfectados: number;
}

export interface ResultadoValidacionCfdi40 {
  totalCfdisRevisados: number;
  hallazgos: HallazgoCfdi40[];
}

export interface ResultadoSincronizacionCsf {
  destino: DestinoCsf;
  rfc: string;
  entityId?: string;
  customerId?: string;
  providerId?: string;
  creado: boolean;
  regimenesSincronizados: number;
  actividadesSincronizadas: number;
  obligacionesCreadas: number;
  obligacionesExistentes: number;
  sobrantesEnKontia: string[];
  documentoProveedorRegistrado: boolean;
  advertencias: string[];
}

const REGIMENES_VALIDOS_BD = new Set([
  "601",
  "603",
  "605",
  "606",
  "607",
  "608",
  "609",
  "610",
  "611",
  "612",
  "614",
  "615",
  "616",
  "620",
  "621",
  "622",
  "623",
  "624",
  "625",
  "626",
]);

function normNombre(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[.,;:"'()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function periodoActual(): { anio: number; mes: number } {
  const hoy = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Mexico_City",
    year: "numeric",
    month: "2-digit",
  }).format(new Date());
  const [y, m] = hoy.split("-").map(Number);
  const fallback = new Date();
  return {
    anio: y ?? fallback.getFullYear(),
    mes: m ?? fallback.getMonth() + 1,
  };
}

/** Extrae archivos .pdf de un .zip en el navegador usando `fflate`. */
export function extraerPdfsDeZip(bytes: Uint8Array): File[] {
  const entradas = unzipSync(bytes);
  const files: File[] = [];
  for (const [ruta, contenido] of Object.entries(entradas)) {
    if (ruta.includes("__MACOSX/")) continue;
    if (!/\.pdf$/i.test(ruta)) continue;
    const nombre = ruta.split("/").pop() || ruta;
    const copy = new Uint8Array(contenido.byteLength);
    copy.set(contenido);
    files.push(new File([copy.buffer], nombre, { type: "application/pdf" }));
  }
  return files;
}

/** Detecta si el RFC de la CSF ya existe como empresa, cliente o proveedor. */
export async function detectarRolCsf(
  organizationId: string,
  legalEntityIdActiva: string | null,
  rfc: string,
): Promise<RolDetectadoCsf> {
  const sb = getSupabase();
  const rfcNorm = rfc.trim().toUpperCase();
  if (!rfcNorm) return { rol: "nuevo" };

  try {
    const { data: ent } = await sb
      .from("legal_entities")
      .select("id,legal_name")
      .eq("organization_id", organizationId)
      .eq("rfc", rfcNorm)
      .maybeSingle();
    if (ent?.id) {
      return {
        rol: "empresa",
        entityId: String(ent.id),
        nombreExistente: String(ent.legal_name ?? ""),
      };
    }
  } catch {
    // Continuar buscando en clientes/proveedores
  }

  if (legalEntityIdActiva) {
    try {
      const { data: cust } = await sb
        .from("customers")
        .select("id,legal_name")
        .eq("organization_id", organizationId)
        .eq("legal_entity_id", legalEntityIdActiva)
        .eq("rfc", rfcNorm)
        .maybeSingle();
      if (cust?.id) {
        return {
          rol: "cliente",
          customerId: String(cust.id),
          nombreExistente: String(cust.legal_name ?? ""),
        };
      }
    } catch {
      // Continuar
    }

    try {
      const { data: prov } = await sb
        .from("providers")
        .select("id,legal_name")
        .eq("organization_id", organizationId)
        .eq("legal_entity_id", legalEntityIdActiva)
        .eq("rfc", rfcNorm)
        .maybeSingle();
      if (prov?.id) {
        return {
          rol: "proveedor",
          providerId: String(prov.id),
          nombreExistente: String(prov.legal_name ?? ""),
        };
      }
    } catch {
      // Continuar
    }
  }

  return { rol: "nuevo" };
}

/**
 * Compara los datos fiscales de la CSF contra los CFDI 4.0 reales almacenados
 * en `cfdi_documents` para detectar discrepancias de razón social, régimen o CP.
 */
export async function validarCsfContraCfdi(
  organizationId: string,
  legalEntityId: string,
  csf: CsfExtraida,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sbOverride?: any,
): Promise<ResultadoValidacionCfdi40> {
  const sb = sbOverride ?? getSupabase();
  const rfcNorm = csf.rfc.trim().toUpperCase();
  if (!rfcNorm) return { totalCfdisRevisados: 0, hallazgos: [] };

  const [emitidosRes, recibidosRes] = await Promise.all([
    sb
      .from("cfdi_documents")
      .select(
        "issuer_rfc,issuer_name,issuer_tax_regime,lugar_expedicion,receiver_rfc,receiver_name,receiver_tax_regime,receiver_domicilio_cp",
      )
      .eq("organization_id", organizationId)
      .eq("legal_entity_id", legalEntityId)
      .eq("issuer_rfc", rfcNorm)
      .limit(50),
    sb
      .from("cfdi_documents")
      .select(
        "issuer_rfc,issuer_name,issuer_tax_regime,lugar_expedicion,receiver_rfc,receiver_name,receiver_tax_regime,receiver_domicilio_cp",
      )
      .eq("organization_id", organizationId)
      .eq("legal_entity_id", legalEntityId)
      .eq("receiver_rfc", rfcNorm)
      .limit(50),
  ]);

  const rows = [
    ...((emitidosRes?.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      nombre: String(r["issuer_name"] ?? ""),
      regimen: String(r["issuer_tax_regime"] ?? ""),
      cp: String(r["lugar_expedicion"] ?? ""),
    })),
    ...((recibidosRes?.data ?? []) as Array<Record<string, unknown>>).map((r) => ({
      nombre: String(r["receiver_name"] ?? ""),
      regimen: String(r["receiver_tax_regime"] ?? ""),
      cp: String(r["receiver_domicilio_cp"] ?? ""),
    })),
  ];

  if (rows.length === 0) {
    return { totalCfdisRevisados: 0, hallazgos: [] };
  }

  const hallazgos: HallazgoCfdi40[] = [];
  const nombreCsf = normNombre(csf.razonSocial);
  const regimenesCsf = new Set(csf.regimenes.map((r) => r.codigoSat).filter(Boolean) as string[]);
  const cpCsf = csf.domicilio.codigoPostal.trim();

  if (nombreCsf) {
    const difNombre = rows.filter((r) => r.nombre && normNombre(r.nombre) !== nombreCsf);
    if (difNombre.length > 0) {
      hallazgos.push({
        campo: "razon_social",
        nivel: "alerta",
        csfValor: csf.razonSocial,
        cfdiValor: difNombre[0]?.nombre ?? "",
        mensaje: `${difNombre.length} CFDI con razón social distinta a la CSF (CFDI 4.0 exige coincidencia exacta sin régimen de capital).`,
        cfdisAfectados: difNombre.length,
      });
    } else {
      hallazgos.push({
        campo: "razon_social",
        nivel: "ok",
        csfValor: csf.razonSocial,
        cfdiValor: csf.razonSocial,
        mensaje: "Razón social coincide en todos los CFDI revisados.",
        cfdisAfectados: 0,
      });
    }
  }

  if (regimenesCsf.size > 0) {
    const difReg = rows.filter((r) => r.regimen && !regimenesCsf.has(r.regimen.trim()));
    if (difReg.length > 0) {
      hallazgos.push({
        campo: "regimen_fiscal",
        nivel: "alerta",
        csfValor: [...regimenesCsf].join(", "),
        cfdiValor: difReg[0]?.regimen ?? "",
        mensaje: `${difReg.length} CFDI con régimen fiscal distinto al de la CSF.`,
        cfdisAfectados: difReg.length,
      });
    } else {
      hallazgos.push({
        campo: "regimen_fiscal",
        nivel: "ok",
        csfValor: [...regimenesCsf].join(", "),
        cfdiValor: [...regimenesCsf].join(", "),
        mensaje: "Régimen fiscal coincide con los CFDI revisados.",
        cfdisAfectados: 0,
      });
    }
  }

  if (cpCsf) {
    const difCp = rows.filter((r) => r.cp && r.cp.trim() !== cpCsf);
    if (difCp.length > 0) {
      hallazgos.push({
        campo: "codigo_postal",
        nivel: "alerta",
        csfValor: cpCsf,
        cfdiValor: difCp[0]?.cp ?? "",
        mensaje: `${difCp.length} CFDI con código postal distinto al domicilio fiscal (${cpCsf}).`,
        cfdisAfectados: difCp.length,
      });
    } else {
      hallazgos.push({
        campo: "codigo_postal",
        nivel: "ok",
        csfValor: cpCsf,
        cfdiValor: cpCsf,
        mensaje: "Código postal coincide con los CFDI revisados.",
        cfdisAfectados: 0,
      });
    }
  }

  return { totalCfdisRevisados: rows.length, hallazgos };
}

/**
 * Sincroniza `tax_registrations` y `economic_activities` desde una CSF real.
 * Idempotente por `(legal_entity_id, regime_code, valid_from)` y `(registration_id, name, valid_from)`.
 */
export async function sincronizarRegimenesYActividadesDesdeCsf(
  opts: {
    organizationId: string;
    legalEntityId: string;
    actorId: string;
    csf: CsfExtraida;
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sbOverride?: any,
): Promise<{
  regimenesSincronizados: number;
  actividadesSincronizadas: number;
  advertencias: string[];
}> {
  const sb = sbOverride ?? getSupabase();
  const advertencias: string[] = [];
  let regimenesSincronizados = 0;
  let actividadesSincronizadas = 0;
  let primaryRegistrationId: string | null = null;
  const hoyIso = new Date().toISOString().slice(0, 10);

  for (const reg of opts.csf.regimenes) {
    const codigo = reg.codigoSat;
    if (!codigo || !REGIMENES_VALIDOS_BD.has(codigo)) {
      advertencias.push(`Régimen «${reg.descripcion}» omitido (sin código SAT válido).`);
      continue;
    }
    const validFrom = reg.fechaInicio || opts.csf.fechaInicioOperaciones || hoyIso;
    const payload = {
      organization_id: opts.organizationId,
      legal_entity_id: opts.legalEntityId,
      regime_code: codigo,
      valid_from: validFrom,
      valid_to: reg.fechaFin || null,
      source: "sat",
      review_status: "confirmada",
      reviewed_by: opts.actorId,
      reviewed_at: new Date().toISOString(),
      notes: opts.csf.idCif
        ? `Sincronizado desde CSF idCIF ${opts.csf.idCif} (${opts.csf.fechaEmision ?? hoyIso})`
        : `Sincronizado desde CSF (${opts.csf.fechaEmision ?? hoyIso})`,
      created_by: opts.actorId,
    };

    const { data: existing } = await sb
      .from("tax_registrations")
      .select("id")
      .eq("organization_id", opts.organizationId)
      .eq("legal_entity_id", opts.legalEntityId)
      .eq("regime_code", codigo)
      .eq("valid_from", validFrom)
      .maybeSingle();

    if (existing?.id) {
      primaryRegistrationId ??= String(existing.id);
      const { error: updErr } = await sb
        .from("tax_registrations")
        .update({
          valid_to: payload.valid_to,
          review_status: "confirmada",
          source: "sat",
          notes: payload.notes,
        })
        .eq("id", String(existing.id));
      if (updErr) advertencias.push(`Régimen ${codigo}: ${updErr.message}`);
      else regimenesSincronizados++;
    } else {
      const { data: ins, error: insErr } = await sb
        .from("tax_registrations")
        .insert(payload)
        .select("id")
        .single();
      if (insErr) {
        advertencias.push(`Régimen ${codigo}: ${insErr.message}`);
      } else if (ins?.id) {
        primaryRegistrationId ??= String(ins.id);
        regimenesSincronizados++;
      }
    }
  }

  if (primaryRegistrationId && opts.csf.actividades.length > 0) {
    for (const act of opts.csf.actividades) {
      const validFrom = act.fechaInicio || opts.csf.fechaInicioOperaciones || hoyIso;
      const nombre = act.descripcion.trim();
      if (!nombre) continue;

      const { data: exAct } = await sb
        .from("economic_activities")
        .select("id")
        .eq("registration_id", primaryRegistrationId)
        .eq("name", nombre)
        .eq("valid_from", validFrom)
        .maybeSingle();

      if (exAct?.id) {
        const { error: updErr } = await sb
          .from("economic_activities")
          .update({
            valid_to: act.fechaFin || null,
            description: `${act.porcentaje}% de ingresos (CSF)`,
            review_status: "confirmada",
            source: "sat",
          })
          .eq("id", String(exAct.id));
        if (updErr) advertencias.push(`Actividad «${nombre}»: ${updErr.message}`);
        else actividadesSincronizadas++;
      } else {
        const { error: insErr } = await sb.from("economic_activities").insert({
          organization_id: opts.organizationId,
          legal_entity_id: opts.legalEntityId,
          registration_id: primaryRegistrationId,
          activity_code: String(act.orden),
          name: nombre,
          description: `${act.porcentaje}% de ingresos (CSF)`,
          valid_from: validFrom,
          valid_to: act.fechaFin || null,
          source: "sat",
          review_status: "confirmada",
          reviewed_by: opts.actorId,
          reviewed_at: new Date().toISOString(),
          created_by: opts.actorId,
        });
        if (insErr) advertencias.push(`Actividad «${nombre}»: ${insErr.message}`);
        else actividadesSincronizadas++;
      }
    }
  }

  return { regimenesSincronizados, actividadesSincronizadas, advertencias };
}

/**
 * Sincroniza de forma idempotente las obligaciones fiscales activas de la CSF
 * en `public.tax_obligations` para el período indicado (`anio`/`mes`).
 */
export async function sincronizarObligacionesDesdeCsf(
  opts: {
    organizationId: string;
    legalEntityId: string;
    actorId: string;
    csf: CsfExtraida;
    anio?: number;
    mes?: number;
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sbOverride?: any,
): Promise<{
  creadas: number;
  existentes: number;
  sobrantesEnKontia: string[];
  advertencias: string[];
}> {
  const sb = sbOverride ?? getSupabase();
  const actual = periodoActual();
  const anio = opts.anio ?? actual.anio;
  const mes = opts.mes ?? actual.mes;
  const advertencias: string[] = [];

  const { data: existentesRows, error: errRead } = await sb
    .from("tax_obligations")
    .select("obligation_key,obligation_name")
    .eq("organization_id", opts.organizationId)
    .eq("legal_entity_id", opts.legalEntityId)
    .eq("period_year", anio)
    .eq("period_month", mes);

  if (errRead) {
    return {
      creadas: 0,
      existentes: 0,
      sobrantesEnKontia: [],
      advertencias: [`No se pudieron leer las obligaciones actuales: ${errRead.message}`],
    };
  }

  const yaEstan = new Set(
    ((existentesRows ?? []) as Array<{ obligation_key: string }>).map((r) =>
      String(r.obligation_key),
    ),
  );

  // Deduplicamos por `claveKontia` quedándonos con obligaciones mensuales activas.
  const activasMensuales = new Map<string, CsfExtraida["obligaciones"][number]>();
  for (const ob of opts.csf.obligaciones) {
    if (!ob.activa) continue;
    if (ob.periodicidad !== "mensual") continue;
    if (!activasMensuales.has(ob.claveKontia)) {
      activasMensuales.set(ob.claveKontia, ob);
    }
  }

  const nuevas = [...activasMensuales.values()].filter((ob) => !yaEstan.has(ob.claveKontia));
  let creadas = 0;

  if (nuevas.length > 0) {
    const payload = nuevas.map((ob) => ({
      organization_id: opts.organizationId,
      legal_entity_id: opts.legalEntityId,
      period_year: anio,
      period_month: mes,
      obligation_key: ob.claveKontia,
      obligation_name: ob.nombreKontia,
      fundamento: ob.fundamento,
      due_date: fechaVencimiento(anio, mes, ob.diaVencimiento, ob.mesesDespues),
      status: "pendiente",
      created_by: opts.actorId,
    }));
    const { error: errIns } = await sb.from("tax_obligations").insert(payload);
    if (errIns) {
      advertencias.push(`No se pudieron insertar las obligaciones: ${errIns.message}`);
    } else {
      creadas = payload.length;
    }
  }

  const clavesCsf = new Set(activasMensuales.keys());
  const sobrantesEnKontia = (
    (existentesRows ?? []) as Array<{
      obligation_key: string;
      obligation_name: string;
    }>
  )
    .filter((r) => !clavesCsf.has(String(r.obligation_key)))
    .map((r) => String(r.obligation_name));

  return {
    creadas,
    existentes: yaEstan.size,
    sobrantesEnKontia,
    advertencias,
  };
}

/**
 * Orquesta la sincronización completa de una CSF como Empresa, Cliente o Proveedor.
 */
export async function sincronizarCsfEnKontia(opts: {
  organizationId: string;
  legalEntityIdActiva: string | null;
  actorId: string;
  csf: CsfExtraida;
  destino: DestinoCsf;
  sincronizarRegimenes?: boolean;
  sincronizarObligaciones?: boolean;
  anioObligaciones?: number;
  mesObligaciones?: number;
  diasCreditoCliente?: number;
  emailCliente?: string;
}): Promise<ResultadoSincronizacionCsf> {
  const sb = getSupabase();
  const rfc = opts.csf.rfc.trim().toUpperCase();
  const regimenPrincipal =
    opts.csf.regimenes.find((r) => r.codigoSat && REGIMENES_VALIDOS_BD.has(r.codigoSat))
      ?.codigoSat ?? "601";
  const advertencias: string[] = [...opts.csf.advertencias];

  if (!rfc || !opts.csf.razonSocial) {
    throw new Error("La CSF debe contener RFC y razón social antes de sincronizar.");
  }

  if (opts.destino === "empresa") {
    const { data: existing } = await sb
      .from("legal_entities")
      .select("id")
      .eq("organization_id", opts.organizationId)
      .eq("rfc", rfc)
      .maybeSingle();

    let entityId = existing?.id ? String(existing.id) : "";
    let creado = false;

    if (!entityId) {
      const rpc = await sb.rpc("create_onboarding_entity", {
        p_org: opts.organizationId,
        p_rfc: rfc,
        p_name: opts.csf.razonSocial,
        p_regime: regimenPrincipal,
      });
      if (rpc.error) throw new Error(`Creando empresa desde CSF: ${rpc.error.message}`);
      entityId = String(rpc.data ?? "");
      creado = true;
    }

    const perfilPayload: Record<string, unknown> = {
      status: opts.csf.estatusNormalizado === "cancelled" ? "inactive" : "active",
    };
    if (opts.csf.nombreComercial) perfilPayload["commercial_name"] = opts.csf.nombreComercial;
    if (opts.csf.domicilio.codigoPostal)
      perfilPayload["postal_code"] = opts.csf.domicilio.codigoPostal;
    if (opts.csf.domicilio.calleYNumero) perfilPayload["street"] = opts.csf.domicilio.calleYNumero;
    if (opts.csf.domicilio.colonia) perfilPayload["colony"] = opts.csf.domicilio.colonia;
    if (opts.csf.domicilio.municipio) perfilPayload["municipality"] = opts.csf.domicilio.municipio;
    if (opts.csf.domicilio.entidadFederativa)
      perfilPayload["state"] = opts.csf.domicilio.entidadFederativa;
    if (opts.csf.actividades[0]?.descripcion) {
      perfilPayload["economic_activity"] = opts.csf.actividades[0].descripcion;
    }
    if (opts.csf.fechaInicioOperaciones) {
      perfilPayload["operations_start"] = opts.csf.fechaInicioOperaciones;
    }

    const perfil = await sb.rpc("save_client_profile", {
      p_entity: entityId,
      p_payload: perfilPayload,
    });
    if (perfil.error) {
      advertencias.push(`Ficha extendida no actualizada: ${perfil.error.message}`);
    }

    let regCount = 0;
    let actCount = 0;
    if (opts.sincronizarRegimenes !== false) {
      const regRes = await sincronizarRegimenesYActividadesDesdeCsf({
        organizationId: opts.organizationId,
        legalEntityId: entityId,
        actorId: opts.actorId,
        csf: opts.csf,
      });
      regCount = regRes.regimenesSincronizados;
      actCount = regRes.actividadesSincronizadas;
      advertencias.push(...regRes.advertencias);
    }

    let obCreadas = 0;
    let obExistentes = 0;
    let sobrantes: string[] = [];
    if (opts.sincronizarObligaciones !== false) {
      const obRes = await sincronizarObligacionesDesdeCsf({
        organizationId: opts.organizationId,
        legalEntityId: entityId,
        actorId: opts.actorId,
        csf: opts.csf,
        ...(opts.anioObligaciones !== undefined ? { anio: opts.anioObligaciones } : {}),
        ...(opts.mesObligaciones !== undefined ? { mes: opts.mesObligaciones } : {}),
      });
      obCreadas = obRes.creadas;
      obExistentes = obRes.existentes;
      sobrantes = obRes.sobrantesEnKontia;
      advertencias.push(...obRes.advertencias);
    }

    return {
      destino: "empresa",
      rfc,
      entityId,
      creado,
      regimenesSincronizados: regCount,
      actividadesSincronizadas: actCount,
      obligacionesCreadas: obCreadas,
      obligacionesExistentes: obExistentes,
      sobrantesEnKontia: sobrantes,
      documentoProveedorRegistrado: false,
      advertencias,
    };
  }

  if (!opts.legalEntityIdActiva) {
    throw new Error("Selecciona una empresa activa antes de guardar clientes o proveedores.");
  }

  if (opts.destino === "cliente") {
    const rpc = await sb.rpc("save_customer", {
      p_entity: opts.legalEntityIdActiva,
      p_rfc: rfc,
      p_name: opts.csf.razonSocial,
      p_terms: opts.diasCreditoCliente ?? 30,
      p_email: opts.emailCliente?.trim() || null,
    });
    if (rpc.error) throw new Error(`Guardando cliente desde CSF: ${rpc.error.message}`);
    return {
      destino: "cliente",
      rfc,
      customerId: String(rpc.data ?? ""),
      creado: true,
      regimenesSincronizados: 0,
      actividadesSincronizadas: 0,
      obligacionesCreadas: 0,
      obligacionesExistentes: 0,
      sobrantesEnKontia: [],
      documentoProveedorRegistrado: false,
      advertencias,
    };
  }

  // destino === 'proveedor'
  const { data: exProv } = await sb
    .from("providers")
    .select("id")
    .eq("organization_id", opts.organizationId)
    .eq("legal_entity_id", opts.legalEntityIdActiva)
    .eq("rfc", rfc)
    .maybeSingle();

  let providerId = exProv?.id ? String(exProv.id) : "";
  let creado = false;
  const provPayload = {
    organization_id: opts.organizationId,
    legal_entity_id: opts.legalEntityIdActiva,
    rfc,
    legal_name: opts.csf.razonSocial,
    commercial_name: opts.csf.nombreComercial || null,
    tax_regime: regimenPrincipal,
    sat_status: opts.csf.estatusNormalizado,
    sat_status_checked_at: new Date().toISOString(),
    notes: opts.csf.idCif
      ? `CSF idCIF ${opts.csf.idCif} · CP ${opts.csf.domicilio.codigoPostal}`
      : `CP ${opts.csf.domicilio.codigoPostal}`,
  };

  if (providerId) {
    const { error: updErr } = await sb.from("providers").update(provPayload).eq("id", providerId);
    if (updErr) throw new Error(`Actualizando proveedor desde CSF: ${updErr.message}`);
  } else {
    const { data: ins, error: insErr } = await sb
      .from("providers")
      .insert(provPayload)
      .select("id")
      .single();
    if (insErr || !ins?.id) {
      throw new Error(`Creando proveedor desde CSF: ${insErr?.message ?? "sin id"}`);
    }
    providerId = String(ins.id);
    creado = true;
  }

  let docRegistrado = false;
  if (opts.csf.fechaEmision) {
    const hash = `csf:${opts.csf.idCif || rfc}:${opts.csf.fechaEmision}`;
    const { error: docErr } = await sb.from("provider_documents").insert({
      organization_id: opts.organizationId,
      legal_entity_id: opts.legalEntityIdActiva,
      provider_id: providerId,
      document_type: "csf",
      file_storage_path: `local-csf/${opts.csf.archivo || `${rfc}.pdf`}`,
      file_hash: hash,
      valid_from: opts.csf.fechaEmision,
      valid_to: opts.csf.vigencia.fechaVencimientoSugerida,
      status: opts.csf.vigencia.vigente === false ? "expired" : "valid",
      reviewed_by: opts.actorId,
      reviewed_at: new Date().toISOString(),
    });
    if (docErr) {
      advertencias.push(`No se pudo registrar vigencia en expediente: ${docErr.message}`);
    } else {
      docRegistrado = true;
    }
  }

  return {
    destino: "proveedor",
    rfc,
    providerId,
    creado,
    regimenesSincronizados: 0,
    actividadesSincronizadas: 0,
    obligacionesCreadas: 0,
    obligacionesExistentes: 0,
    sobrantesEnKontia: [],
    documentoProveedorRegistrado: docRegistrado,
    advertencias,
  };
}
