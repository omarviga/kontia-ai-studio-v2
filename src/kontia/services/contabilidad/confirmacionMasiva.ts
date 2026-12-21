/**
 * KONTIA — Confirmación masiva de sugeridos similares con candados
 * ---------------------------------------------------------------------------
 * Agrupa comprobantes con sugerencia firme y contraparte/agrupador idéntico
 * para confirmar en lote sin sacrificar control contable ni fiscal.
 *
 * CANDADOS OBLIGATORIOS (nunca se saltan):
 *   1. Jamás confirma CFDIs cancelados ni ya confirmados.
 *   2. Solo CFDIs de ingreso o egreso (I/E) con dirección conocida.
 *   3. Jamás confirma CFDIs mixtos (>1 clase ClaveProdServ distinta).
 *   4. Jamás confirma sugerencias en modo sombra (catálogo semilla / texto).
 *   5. Exige status === 'suggested' y confianza >= 0.85 (`UMBRAL_AUTO_APROBACION`).
 *   6. Exige SAT group, rama contable y submódulo definidos.
 *   7. Bloquea proveedores en lista 69-B (definitivo/presunto) y pagos en
 *      efectivo > $2,000 MXN en comprobantes recibidos.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import {
  UMBRAL_AUTO_APROBACION,
  type SuggestionOrigin,
} from "@/kontia/services/motorClasificacion";
import type { BusinessContext, TargetSubmodule } from "@/kontia/services/satGroupingCatalog";
import type { FiscalDocument } from "@/kontia/services/bandejaInteligente/dfn";
import type { DfnResumen } from "@/kontia/services/bandejaInteligente/bandejaDfnService";
import type { CfdiUnificado } from "@/kontia/services/contabilidad/adaptadorCfdi";
import {
  clasificarCfdi,
  confirmarClasificacion,
} from "@/kontia/services/contabilidad/clasificacionCfdi";
import { cargarRiesgo69B, type Resultado69B } from "@/kontia/services/sat69b";
import { LIMITE_EFECTIVO_LISR } from "@/kontia/services/fiscal/escudoFiscalDrawer";
import { evaluarDeducibilidadFiscalCfdi } from "@/kontia/services/contabilidad/motorDeducibilidad";
import type { ConfigReglasDeducibilidadCliente } from "@/kontia/services/contabilidad/reglasDeducibilidadCliente";

export const UMBRAL_CONFIRMACION_MASIVA = UMBRAL_AUTO_APROBACION;

export interface CandidatoConfirmacionMasiva {
  id: string;
  uuid: string;
  direccion: "emitida" | "recibida" | "indeterminada";
  counterpartyRfc: string;
  counterpartyName: string;
  issueDate: string | null;
  total: number;
  currency: string;
  cfdiType: string;
  paymentForm: string | null;
  paymentMethod: string | null;
  cancelado: boolean;
  yaConfirmado: boolean;
  clasesDistintasCount: number;
  status: "suggested" | "review" | "ambiguous" | "routed";
  confidence: number;
  suggestionOrigin?: SuggestionOrigin;
  isShadow?: boolean;
  satGroupingCode: string | null;
  satGroupName?: string | null;
  businessContext: BusinessContext | null;
  targetSubmodule: TargetSubmodule | null;
  riesgo69b?: "definitivo" | "presunto" | null;
  ppdSinRep?: boolean;
  usoCfdi?: string | null;
  tieneCombustible?: boolean;
  esRestauranteLocal?: boolean;
  deductibilityStatus?:
    | "DEDUCTIBLE"
    | "PARCIALMENTE_DEDUCIBLE"
    | "OBSERVADO"
    | "NO_DEDUCIBLE"
    | "NO_DEDUCTIBLE"
    | "NOT_APPLICABLE"
    | null;
  porcentajeDeducible?: number | undefined;
  bloqueadoPorReglaCliente?: boolean | undefined;
}

export interface GrupoSugeridoSimilar {
  key: string;
  etiqueta: string;
  direccion: "emitida" | "recibida";
  counterpartyRfc: string;
  counterpartyName: string;
  satGroupingCode: string;
  satGroupName: string | null;
  businessContext: BusinessContext;
  targetSubmodule: TargetSubmodule;
  esGrupoSimilar: boolean;
  count: number;
  totalMonto: number;
  currency: string;
  minConfidence: number;
  advertenciasPpdCount: number;
  items: CandidatoConfirmacionMasiva[];
}

export interface CandidatoBloqueado {
  candidato: CandidatoConfirmacionMasiva;
  candados: string[];
}

export interface ResultadoAgrupacionMasiva {
  gruposSimilares: GrupoSugeridoSimilar[];
  gruposUnitarios: GrupoSugeridoSimilar[];
  bloqueados: CandidatoBloqueado[];
  yaConfirmadosCount: number;
  totalElegibles: number;
  totalBloqueados: number;
}

/**
 * Evalúa todos los candados de seguridad antes de permitir confirmación masiva.
 * Lista vacía = candidato seguro para lote.
 */
export function evaluarCandadosConfirmacionMasiva(c: CandidatoConfirmacionMasiva): string[] {
  const candados: string[] = [];

  if (c.yaConfirmado) candados.push("Ya está confirmado.");
  if (c.cancelado) candados.push("CFDI cancelado en el SAT.");

  const tipo = String(c.cfdiType ?? "")
    .trim()
    .toUpperCase();
  if (tipo !== "I" && tipo !== "E") {
    candados.push("Solo aplica para CFDIs de ingreso (I) o egreso (E).");
  }

  if (c.direccion === "indeterminada") {
    candados.push("Dirección emitida/recibida indeterminada.");
  }

  if (c.clasesDistintasCount > 1) {
    candados.push("CFDI mixto (múltiples clases ClaveProdServ): requiere revisión por concepto.");
  }

  if (
    c.isShadow === true ||
    c.suggestionOrigin === "seed_catalog" ||
    c.suggestionOrigin === "assisted_description"
  ) {
    candados.push("Sugerencia en modo sombra (catálogo semilla SAT): requiere validación manual.");
  }

  if (c.status !== "suggested") {
    candados.push(`Estado "${c.status}": solo se confirman en lote sugerencias firmes.`);
  }

  if (c.confidence < UMBRAL_CONFIRMACION_MASIVA) {
    candados.push(
      `Confianza ${Math.round(c.confidence * 100)}% menor al mínimo de ${Math.round(
        UMBRAL_CONFIRMACION_MASIVA * 100,
      )}% para lote.`,
    );
  }

  if (!c.satGroupingCode || !c.businessContext || !c.targetSubmodule) {
    candados.push("Falta cuenta agrupadora SAT, rama contable o submódulo.");
  }

  if (c.riesgo69b === "definitivo") {
    candados.push("Emisor en lista 69-B DEFINITIVO del SAT: bloqueado para lote.");
  } else if (c.riesgo69b === "presunto") {
    candados.push("Emisor en lista 69-B PRESUNTO del SAT: requiere revisión individual.");
  }

  if (
    c.direccion !== "emitida" &&
    String(c.paymentForm ?? "").trim() === "01" &&
    c.tieneCombustible === true
  ) {
    candados.push(
      "Combustible pagado en efectivo (FormaPago 01): no deducible sin importar el monto (Art. 27 III LISR).",
    );
  } else if (
    c.direccion !== "emitida" &&
    String(c.paymentForm ?? "").trim() === "01" &&
    c.total > LIMITE_EFECTIVO_LISR
  ) {
    candados.push(
      `Pago en efectivo mayor a $${LIMITE_EFECTIVO_LISR.toLocaleString("es-MX")}: riesgo de no deducibilidad.`,
    );
  }

  if (
    c.direccion !== "emitida" &&
    String(c.usoCfdi ?? "")
      .trim()
      .toUpperCase() === "S01"
  ) {
    candados.push(
      "UsoCFDI S01 (Sin efectos fiscales): requiere validación manual antes de contabilizar.",
    );
  }

  if (
    c.direccion !== "emitida" &&
    String(c.paymentMethod ?? "")
      .trim()
      .toUpperCase() === "PUE" &&
    String(c.paymentForm ?? "").trim() === "99"
  ) {
    candados.push(
      "MetodoPago PUE con FormaPago 99 (Por definir): combinación inválida ante el SAT.",
    );
  }

  if (
    c.direccion !== "emitida" &&
    (c.esRestauranteLocal === true || c.deductibilityStatus === "PARCIALMENTE_DEDUCIBLE")
  ) {
    candados.push(
      "Deducibilidad parcial (ej. restaurante 8.5% o tope LISR): revisar desglose contable antes de confirmar.",
    );
  }

  const esDemoSintetico = String(c.uuid ?? "")
    .trim()
    .toLowerCase()
    .startsWith("demo-");
  if (
    c.bloqueadoPorReglaCliente === true ||
    (!esDemoSintetico &&
      (c.deductibilityStatus === "NO_DEDUCIBLE" ||
        c.deductibilityStatus === "NO_DEDUCTIBLE" ||
        c.deductibilityStatus === "OBSERVADO"))
  ) {
    candados.push(
      "Regla de deducibilidad del cliente o estatus fiscal (No deducible / Observado) exige revisión individual.",
    );
  }

  return candados;
}

/**
 * Agrupa candidatos seguros por contraparte + dirección + código SAT + rama + submódulo.
 * Separa grupos similares (2+ CFDIs) de individuales seguros y bloqueados.
 */
export function agruparSugeridosParaConfirmacionMasiva(
  candidatos: CandidatoConfirmacionMasiva[],
): ResultadoAgrupacionMasiva {
  const mapaGrupos = new Map<string, GrupoSugeridoSimilar>();
  const bloqueados: CandidatoBloqueado[] = [];
  let yaConfirmadosCount = 0;

  for (const c of candidatos) {
    if (c.yaConfirmado) {
      yaConfirmadosCount += 1;
      continue;
    }
    const candados = evaluarCandadosConfirmacionMasiva(c);
    if (candados.length > 0) {
      bloqueados.push({ candidato: c, candados });
      continue;
    }

    const dir = c.direccion === "emitida" ? "emitida" : "recibida";
    const satCode = c.satGroupingCode!;
    const bCtx = c.businessContext!;
    const subMod = c.targetSubmodule!;
    const rfcKey = (c.counterpartyRfc || "SINRFC").toUpperCase();
    const key = `${dir}|${rfcKey}|${satCode}|${bCtx}|${subMod}`;

    const existente = mapaGrupos.get(key);
    if (existente) {
      existente.items.push(c);
      existente.count += 1;
      existente.totalMonto = Math.round((existente.totalMonto + c.total) * 100) / 100;
      existente.minConfidence = Math.min(existente.minConfidence, c.confidence);
      if (c.ppdSinRep) existente.advertenciasPpdCount += 1;
      existente.esGrupoSimilar = existente.count >= 2;
    } else {
      mapaGrupos.set(key, {
        key,
        etiqueta: `${c.counterpartyName || rfcKey} · ${satCode}`,
        direccion: dir,
        counterpartyRfc: rfcKey,
        counterpartyName: c.counterpartyName || rfcKey,
        satGroupingCode: satCode,
        satGroupName: c.satGroupName ?? null,
        businessContext: bCtx,
        targetSubmodule: subMod,
        esGrupoSimilar: false,
        count: 1,
        totalMonto: Math.round(c.total * 100) / 100,
        currency: c.currency || "MXN",
        minConfidence: c.confidence,
        advertenciasPpdCount: c.ppdSinRep ? 1 : 0,
        items: [c],
      });
    }
  }

  const todos = [...mapaGrupos.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return b.totalMonto - a.totalMonto;
  });

  const gruposSimilares = todos.filter((g) => g.esGrupoSimilar);
  const gruposUnitarios = todos.filter((g) => !g.esGrupoSimilar);
  const totalElegibles = todos.reduce((acc, g) => acc + g.count, 0);

  return {
    gruposSimilares,
    gruposUnitarios,
    bloqueados,
    yaConfirmadosCount,
    totalElegibles,
    totalBloqueados: bloqueados.length,
  };
}

function riesgoDesde69B(res?: Resultado69B | null): "definitivo" | "presunto" | null {
  if (!res) return null;
  if (res.definitivo) return "definitivo";
  if (res.presunto) return "presunto";
  return null;
}

/** Convierte un FiscalDocument (DFN en memoria) en candidato para confirmación masiva. */
export function candidatoDesdeFiscalDocument(
  doc: FiscalDocument,
  empresaRfc?: string,
  riesgo69bMap?: Map<string, Resultado69B>,
): CandidatoConfirmacionMasiva {
  const emp = String(empresaRfc ?? "")
    .trim()
    .toUpperCase();
  const emisor = String(doc.issuer.rfc ?? "")
    .trim()
    .toUpperCase();
  const receptor = String(doc.receiver.rfc ?? "")
    .trim()
    .toUpperCase();
  const direccion: CandidatoConfirmacionMasiva["direccion"] =
    emp && emisor === emp
      ? "emitida"
      : emp && receptor === emp && emisor !== emp
        ? "recibida"
        : emisor && !emp
          ? "recibida"
          : "indeterminada";

  const counterpartyRfc = direccion === "emitida" ? receptor : emisor;
  const counterpartyName =
    direccion === "emitida" ? doc.receiver.name || receptor : doc.issuer.name || emisor;

  const clases = new Set(
    (doc.concepts ?? [])
      .map((c) =>
        String(c.productServiceCode ?? "")
          .trim()
          .slice(0, 6),
      )
      .filter((x) => x.length === 6),
  );
  const perConcept = doc.classification.perConcept ?? [];
  const anyShadow =
    doc.classification.summary.isShadow === true ||
    perConcept.some((l) => l.decision.isShadow === true);
  const firstOrigin = perConcept.find((l) => l.decision.suggestionOrigin)?.decision
    .suggestionOrigin;

  const tieneCombustible = (doc.concepts ?? []).some((con) =>
    /^1510(15|16|17|18)/.test(String(con.productServiceCode ?? "").trim()),
  );
  const esRestauranteLocal =
    doc.classification.summary.targetSubmodule !== "viaticos" &&
    (doc.concepts ?? []).some((con) =>
      /^9010(15|16|17|18)/.test(String(con.productServiceCode ?? "").trim()),
    );

  return {
    id: doc.id,
    uuid: doc.uuid,
    direccion,
    counterpartyRfc,
    counterpartyName,
    issueDate: doc.issueDate || null,
    total: Number(doc.amounts.total ?? 0),
    currency: doc.amounts.currency || "MXN",
    cfdiType: doc.cfdiType,
    paymentForm: doc.payment.paymentForm || null,
    paymentMethod: doc.payment.paymentMethod || null,
    cancelado: doc.satMetadata.isCancelled === true,
    yaConfirmado:
      doc.classification.summary.confirmedByUser === true ||
      doc.workflow.currentStatus === "REJECTED",
    clasesDistintasCount: clases.size,
    status: doc.classification.summary.status,
    confidence: doc.classification.summary.confidence,
    ...(firstOrigin ? { suggestionOrigin: firstOrigin } : {}),
    isShadow: anyShadow,
    satGroupingCode: doc.classification.summary.satGroupingCode,
    satGroupName: perConcept[0]?.decision.satGroup?.name ?? null,
    businessContext: doc.classification.summary.businessContext,
    targetSubmodule: doc.classification.summary.targetSubmodule,
    riesgo69b: direccion !== "emitida" ? riesgoDesde69B(riesgo69bMap?.get(emisor)) : null,
    usoCfdi: doc.receiver?.cfdiUse || null,
    tieneCombustible,
    esRestauranteLocal,
    deductibilityStatus: doc.deductibility?.status ?? null,
    porcentajeDeducible: doc.deductibility?.porcentajeDeducible,
  };
}

/** Convierte un DfnResumen persistido en candidato para confirmación masiva. */
export function candidatoDesdeDfnResumen(
  res: DfnResumen,
  empresaRfc?: string,
  riesgo69bMap?: Map<string, Resultado69B>,
): CandidatoConfirmacionMasiva {
  const emp = String(empresaRfc ?? "")
    .trim()
    .toUpperCase();
  const emisor = String(res.issuerRfc ?? "")
    .trim()
    .toUpperCase();
  const receptor = String(res.receiverRfc ?? "")
    .trim()
    .toUpperCase();
  const direccion: CandidatoConfirmacionMasiva["direccion"] =
    emp && emisor === emp
      ? "emitida"
      : emp && receptor === emp && emisor !== emp
        ? "recibida"
        : "indeterminada";

  const summary = res.classification?.summary;
  const perConcept = res.classification?.perConcept ?? [];
  const clases = new Set(
    perConcept
      .map((l) =>
        String(l.code ?? "")
          .trim()
          .slice(0, 6),
      )
      .filter((x) => x.length === 6),
  );
  const firstOrigin = perConcept.find((l) => l.decision.suggestionOrigin)?.decision
    .suggestionOrigin;

  return {
    id: res.id,
    uuid: res.uuid,
    direccion,
    counterpartyRfc: direccion === "emitida" ? receptor : emisor,
    counterpartyName: direccion === "emitida" ? receptor : res.issuerName || emisor,
    issueDate: res.issueDate,
    total: Number(res.total ?? 0),
    currency: res.currency || "MXN",
    cfdiType: res.cfdiType,
    paymentForm: null,
    paymentMethod: null,
    cancelado: false,
    yaConfirmado:
      summary?.confirmedByUser === true ||
      res.workflowStatus === "POSTED" ||
      res.workflowStatus === "REJECTED",
    clasesDistintasCount: clases.size,
    status: summary?.status ?? "review",
    confidence: summary?.confidence ?? 0,
    ...(firstOrigin ? { suggestionOrigin: firstOrigin } : {}),
    isShadow: summary?.isShadow === true || perConcept.some((l) => l.decision.isShadow === true),
    satGroupingCode: summary?.satGroupingCode ?? null,
    satGroupName: perConcept[0]?.decision.satGroup?.name ?? null,
    businessContext: summary?.businessContext ?? null,
    targetSubmodule: summary?.targetSubmodule ?? null,
    riesgo69b: direccion !== "emitida" ? riesgoDesde69B(riesgo69bMap?.get(emisor)) : null,
  };
}

/**
 * Analiza un conjunto de `CfdiUnificado` pendientes desde FacturasPage,
 * cruzando motor de clasificación + lista 69-B + PPD sin REP.
 */
export async function analizarLotesMasivosDesdeCfdis(params: {
  cfdis: CfdiUnificado[];
  entityRfc: string;
  maxAnalizar?: number;
  configCliente?: ConfigReglasDeducibilidadCliente | null | undefined;
}): Promise<ResultadoAgrupacionMasiva> {
  const empRfc = String(params.entityRfc ?? "")
    .trim()
    .toUpperCase();
  const max = params.maxAnalizar ?? 40;
  const pendientes = params.cfdis
    .filter((c) => c.estadoCierre.contable !== "contabilizada")
    .slice(0, max);

  if (pendientes.length === 0) {
    return agruparSugeridosParaConfirmacionMasiva([]);
  }

  const emisoresRecibidos = [
    ...new Set(
      pendientes
        .filter((c) => c.emisor.rfc.toUpperCase() !== empRfc)
        .map((c) => c.emisor.rfc.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];

  const ppdUuids = pendientes
    .filter((c) => c.cfdiType === "I" && String(c.paymentMethod ?? "").toUpperCase() === "PPD")
    .map((c) => c.uuid);

  const [riesgo69bMap, repConUuid] = await Promise.all([
    cargarRiesgo69B(emisoresRecibidos).catch(() => new Map<string, Resultado69B>()),
    ppdUuids.length > 0
      ? (async () => {
          try {
            const { data } = await getSupabase()
              .from("payment_complement_documents")
              .select("related_cfdi_uuid")
              .in("related_cfdi_uuid", ppdUuids);
            return new Set((data ?? []).map((r) => String(r.related_cfdi_uuid)));
          } catch {
            return new Set<string>();
          }
        })()
      : Promise.resolve(new Set<string>()),
  ]);

  const candidatos: CandidatoConfirmacionMasiva[] = [];
  for (const cfdi of pendientes) {
    const emisor = cfdi.emisor.rfc.trim().toUpperCase();
    const receptor = cfdi.receptor.rfc.trim().toUpperCase();
    const direccion: CandidatoConfirmacionMasiva["direccion"] =
      empRfc && emisor === empRfc
        ? "emitida"
        : empRfc && receptor === empRfc && emisor !== empRfc
          ? "recibida"
          : "indeterminada";

    let status: CandidatoConfirmacionMasiva["status"] = "review";
    let confidence = 0;
    let satGroupingCode: string | null = null;
    let satGroupName: string | null = null;
    let businessContext: BusinessContext | null = null;
    let targetSubmodule: TargetSubmodule | null = null;
    let suggestionOrigin: SuggestionOrigin | undefined;
    let isShadow = false;
    let clasesDistintas = new Set(
      cfdi.conceptos
        .map((x) =>
          String(x.claveProdServ ?? "")
            .trim()
            .slice(0, 6),
        )
        .filter((x) => x.length === 6),
    ).size;

    try {
      const res = await clasificarCfdi(cfdi.uuid);
      status = res.classification.status;
      confidence = res.classification.confidence;
      satGroupingCode = res.classification.satGroup?.code ?? null;
      satGroupName = res.classification.satGroup?.name ?? null;
      businessContext = res.classification.businessContext ?? null;
      targetSubmodule = res.classification.targetSubmodule ?? null;
      suggestionOrigin = res.classification.suggestionOrigin;
      isShadow = res.classification.isShadow === true;
      if (res.concepts && res.concepts.length > 0) {
        clasesDistintas = new Set(
          res.concepts
            .map((x) =>
              String(x.code ?? "")
                .trim()
                .slice(0, 6),
            )
            .filter((x) => x.length === 6),
        ).size;
      }
    } catch {
      status = "review";
      confidence = 0;
    }

    const isPpd = cfdi.cfdiType === "I" && String(cfdi.paymentMethod ?? "").toUpperCase() === "PPD";
    const tieneCombustible = (cfdi.conceptos ?? []).some((x) =>
      /^1510(15|16|17|18)/.test(String(x.claveProdServ ?? "").trim()),
    );
    const esRestauranteLocal =
      targetSubmodule !== "viaticos" &&
      (cfdi.conceptos ?? []).some((x) =>
        /^9010(15|16|17|18)/.test(String(x.claveProdServ ?? "").trim()),
      );

    const riesgo69b = direccion !== "emitida" ? riesgoDesde69B(riesgo69bMap.get(emisor)) : null;
    const ppdSinRep = isPpd && !repConUuid.has(cfdi.uuid);
    let deductibilityStatus: CandidatoConfirmacionMasiva["deductibilityStatus"] = null;
    let porcentajeDeducible: number | undefined;
    let bloqueadoPorReglaCliente = false;

    if (params.configCliente) {
      const dictamen = evaluarDeducibilidadFiscalCfdi({
        cfdiType: cfdi.cfdiType,
        direccion: direccion === "emitida" ? "emitida" : "recibida",
        uuid: cfdi.uuid,
        rfcEmisor: emisor,
        rfcReceptor: receptor,
        regimenEmisor: cfdi.emisorRegimen,
        regimenReceptor: cfdi.receptorRegimen,
        usoCfdi: cfdi.usoCfdi ?? null,
        fechaCfdi: cfdi.fecha,
        subtotal: cfdi.subtotal,
        ivaTrasladado: cfdi.impuestos.trasladados.iva,
        total: cfdi.total,
        retIsr: cfdi.impuestos.retenidos.isr,
        retIva: cfdi.impuestos.retenidos.iva,
        paymentMethod: cfdi.paymentMethod ?? null,
        paymentForm: cfdi.paymentForm ?? null,
        cfdiCanceladoSat: cfdi.cancelado === true,
        estado69b: riesgo69b,
        repCount: isPpd ? (ppdSinRep ? 0 : 1) : null,
        satGroupingCode,
        esViatico: targetSubmodule === "viaticos",
        esCajaChica: targetSubmodule === "caja_chica",
        configCliente: params.configCliente,
        conceptos: (cfdi.conceptos ?? []).map((x) => ({
          claveProdServ: x.claveProdServ,
          descripcion: x.descripcion,
          importe: x.importe,
          iva: x.iva,
          naturaleza: x.fiscal?.naturaleza ?? null,
        })),
      });
      deductibilityStatus = dictamen.status;
      porcentajeDeducible = dictamen.porcentajeDeducible;
      bloqueadoPorReglaCliente = Boolean(dictamen.bloquearLotePorReglaCliente);
    }

    candidatos.push({
      id: cfdi.id,
      uuid: cfdi.uuid,
      direccion,
      counterpartyRfc: direccion === "emitida" ? receptor : emisor,
      counterpartyName:
        direccion === "emitida" ? cfdi.receptor.nombre || receptor : cfdi.emisor.nombre || emisor,
      issueDate: cfdi.fecha,
      total: Number(cfdi.total ?? 0),
      currency: cfdi.moneda || "MXN",
      cfdiType: cfdi.cfdiType,
      paymentForm: cfdi.paymentForm ?? null,
      paymentMethod: cfdi.paymentMethod ?? null,
      cancelado: cfdi.cancelado === true,
      yaConfirmado: cfdi.estadoCierre.contable === "contabilizada",
      clasesDistintasCount: clasesDistintas,
      status,
      confidence,
      ...(suggestionOrigin ? { suggestionOrigin } : {}),
      isShadow,
      satGroupingCode,
      satGroupName,
      businessContext,
      targetSubmodule,
      riesgo69b,
      ppdSinRep,
      usoCfdi: cfdi.usoCfdi ?? null,
      tieneCombustible,
      esRestauranteLocal,
      ...(deductibilityStatus ? { deductibilityStatus } : {}),
      ...(porcentajeDeducible !== undefined ? { porcentajeDeducible } : {}),
      ...(bloqueadoPorReglaCliente ? { bloqueadoPorReglaCliente } : {}),
    });
  }

  return agruparSugeridosParaConfirmacionMasiva(candidatos);
}

/**
 * Confirma en base de datos un grupo/lote ya validado por los candados.
 */
export async function confirmarGrupoMasivoEnBd(params: {
  items: CandidatoConfirmacionMasiva[];
  organizationId: string;
  legalEntityId: string;
  userId: string;
}): Promise<{ confirmados: number; fallidos: number; detalleRegla: string | null }> {
  let confirmados = 0;
  let fallidos = 0;
  let detalleRegla: string | null = null;

  for (const item of params.items) {
    const candados = evaluarCandadosConfirmacionMasiva(item);
    if (candados.length > 0 || !item.satGroupingCode) {
      fallidos += 1;
      continue;
    }
    try {
      const res = await confirmarClasificacion({
        uuid: item.uuid,
        organizationId: params.organizationId,
        legalEntityId: params.legalEntityId,
        ...(item.id ? { cfdiId: item.id } : {}),
        satGroupingCode: item.satGroupingCode,
        businessContext: item.businessContext,
        targetSubmodule: item.targetSubmodule,
        userId: params.userId,
      });
      if (res.aplicado) {
        confirmados += 1;
        if (res.aprendida && res.detalle) detalleRegla = res.detalle;
      } else {
        fallidos += 1;
      }
    } catch {
      fallidos += 1;
    }
  }

  return { confirmados, fallidos, detalleRegla };
}
