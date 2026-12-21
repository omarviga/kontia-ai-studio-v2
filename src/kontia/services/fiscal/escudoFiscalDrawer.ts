/**
 * KONTIA — Escudo fiscal preventivo y dictamen de deducibilidad del drawer
 * ---------------------------------------------------------------------------
 * Evalúa riesgos fiscales de alto impacto y calcula el dictamen de
 * deducibilidad LISR/LIVA/CFF ANTES de que el contador confirme un CFDI:
 *   1. Pago en efectivo > $2,000 MXN (Art. 27 fracc. III LISR).
 *   2. Combustibles pagados en efectivo sin importar el monto (Art. 27 III, 2o párr. LISR).
 *   3. Emisor publicado en lista 69-B SAT (definitivo o presunto, Art. 69-B CFF).
 *   4. CFDI PPD sin Complemento de Pago (REP) vinculado (Art. 5 III LIVA).
 *   5. Consumos en restaurantes al 8.5% / 91.5% no deducible (Art. 28 XX LISR).
 *   6. UsoCFDI S01 o incompatible con Persona Moral / PUE con FormaPago 99.
 *   7. Tope de adquisición/arrendamiento de automóviles y retenciones PF→PM.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import { cargarRiesgo69B, FUNDAMENTO_69B, type Resultado69B } from "@/kontia/services/sat69b";
import type { CfdiUnificado } from "@/kontia/services/contabilidad/adaptadorCfdi";
import {
  evaluarDeducibilidadFiscalCfdi,
  LIMITE_EFECTIVO_MXN,
  type ConceptoDeducibilidadInput,
  type DeducibilidadCfdiResultado,
} from "@/kontia/services/contabilidad/motorDeducibilidad";
import type { ConfigReglasDeducibilidadCliente } from "@/kontia/services/contabilidad/reglasDeducibilidadCliente";
import { obtenerConfigDeducibilidadClienteCached } from "@/kontia/services/contabilidad/reglasDeducibilidadService";

export const LIMITE_EFECTIVO_LISR = LIMITE_EFECTIVO_MXN;

export type SeveridadEscudo = "critico" | "advertencia";

export type CodigoAlertaEscudo =
  | "EFECTIVO_MAYOR_2000"
  | "COMBUSTIBLE_EN_EFECTIVO"
  | "LISTA_69B_DEFINITIVO"
  | "LISTA_69B_PRESUNTO"
  | "PPD_SIN_REP"
  | "USO_CFDI_INVALIDO"
  | "PUE_FORMA_99"
  | "RESTAURANTE_PARCIAL_8_5"
  | "AUTOMOVIL_TOPE_LISR"
  | "RETENCION_PF_PM_OMITIDA"
  | "CFDI_CANCELADO_SAT"
  | "REGLA_CLIENTE_DEDUCIBILIDAD";

export interface AlertaEscudoFiscal {
  codigo: CodigoAlertaEscudo;
  severidad: SeveridadEscudo;
  titulo: string;
  detalle: string;
  fundamento: string;
  accionCorrectiva?: string | undefined;
  bloqueaLote: boolean;
}

export interface DiagnosticoEscudoFiscal {
  alertas: AlertaEscudoFiscal[];
  bloqueadoParaLote: boolean;
  tieneCriticos: boolean;
  tieneAdvertencias: boolean;
  repCount: number | null;
  estado69b: Resultado69B | null;
  dictamenDeducibilidad: DeducibilidadCfdiResultado;
}

export interface EvaluacionEscudoInput {
  cfdiType: string;
  direccion?: "emitida" | "recibida" | undefined;
  uuid?: string | undefined;
  paymentForm: string | null | undefined;
  paymentMethod: string | null | undefined;
  total: number;
  subtotal?: number | undefined;
  ivaTrasladado?: number | undefined;
  retIsr?: number | undefined;
  retIva?: number | undefined;
  moneda: string;
  emisorRfc: string;
  receptorRfc?: string | undefined;
  regimenEmisor?: string | null | undefined;
  regimenReceptor?: string | null | undefined;
  usoCfdi?: string | null | undefined;
  cancelado?: boolean | undefined;
  estado69b?: Resultado69B | null | undefined;
  repCount: number | null;
  conceptos?: ConceptoDeducibilidadInput[] | undefined;
  satGroupingCode?: string | null | undefined;
  esViatico?: boolean | undefined;
  distanciaKm?: number | undefined;
  configCliente?: ConfigReglasDeducibilidadCliente | null | undefined;
}

function mapearEstado69b(
  r69b: Resultado69B | null,
): "definitivo" | "presunto" | "desvirtuado" | "sentencia_favorable" | null {
  if (!r69b) return null;
  if (r69b.definitivo) return "definitivo";
  if (r69b.presunto) return "presunto";
  if (r69b.situacionVigente === "desvirtuado") return "desvirtuado";
  if (r69b.situacionVigente === "sentencia_favorable") return "sentencia_favorable";
  return null;
}

/**
 * Función pura de evaluación del escudo fiscal + dictamen de deducibilidad.
 */
export function evaluarEscudoFiscalPuro(input: EvaluacionEscudoInput): DiagnosticoEscudoFiscal {
  const alertas: AlertaEscudoFiscal[] = [];
  const tipo = String(input.cfdiType ?? "")
    .trim()
    .toUpperCase();
  const forma = String(input.paymentForm ?? "").trim();
  const metodo = String(input.paymentMethod ?? "")
    .trim()
    .toUpperCase();
  const total = Number(input.total ?? 0);
  const direccion = input.direccion ?? "recibida";
  const r69b = input.estado69b ?? null;

  const dictamenDeducibilidad = evaluarDeducibilidadFiscalCfdi({
    cfdiType: tipo,
    direccion,
    uuid: input.uuid ?? "00000000-0000-4000-8000-000000000000",
    rfcEmisor: input.emisorRfc || "XAXX010101000",
    rfcReceptor: input.receptorRfc,
    regimenEmisor: input.regimenEmisor,
    regimenReceptor: input.regimenReceptor,
    usoCfdi: input.usoCfdi,
    subtotal: input.subtotal ?? total,
    ivaTrasladado: input.ivaTrasladado ?? 0,
    total,
    retIsr: input.retIsr,
    retIva: input.retIva,
    paymentMethod: metodo || null,
    paymentForm: forma || null,
    cfdiCanceladoSat: input.cancelado === true,
    estado69b: mapearEstado69b(r69b),
    repCount: input.repCount,
    conceptos: input.conceptos,
    satGroupingCode: input.satGroupingCode,
    esViatico: input.esViatico,
    distanciaKm: input.distanciaKm,
    configCliente: input.configCliente ?? null,
  });

  const reglaPorCodigo = new Map(dictamenDeducibilidad.rulesApplied.map((r) => [r.code, r]));

  // 0. CFDI cancelado en el SAT
  if (input.cancelado === true) {
    alertas.push({
      codigo: "CFDI_CANCELADO_SAT",
      severidad: "critico",
      titulo: "CFDI cancelado en el SAT",
      detalle:
        "El comprobante se encuentra cancelado ante el SAT. No produce efectos fiscales para deducción ni acreditamiento.",
      fundamento: "Art. 27, fracc. III LISR y Art. 29-A CFF",
      accionCorrectiva: "Solicitar CFDI sustituto vigente o rechazar póliza.",
      bloqueaLote: true,
    });
  }

  // 1a. Combustible pagado en efectivo (aplica incluso <= $2,000 MXN)
  const rCombustible = reglaPorCodigo.get("R020");
  if (direccion !== "emitida" && rCombustible?.result === "FAILED") {
    alertas.push({
      codigo: "COMBUSTIBLE_EN_EFECTIVO",
      severidad: "critico",
      titulo: "Combustible pagado en efectivo (no deducible sin importar el monto)",
      detalle:
        rCombustible.detalle ??
        "La compra de combustibles pagada con FormaPago 01 no es deducible aunque no exceda de $2,000 MXN.",
      fundamento:
        rCombustible.fundamentoLegal ??
        "Art. 27, fracc. III, 2o párrafo LISR y Art. 5, fracc. I LIVA",
      accionCorrectiva: rCombustible.accionCorrectiva,
      bloqueaLote: true,
    });
  }

  // 1b. Efectivo mayor a $2,000 MXN en comprobantes recibidos (no duplicar si ya marcó combustible)
  if (
    direccion !== "emitida" &&
    (tipo === "I" || tipo === "E") &&
    forma === "01" &&
    total > LIMITE_EFECTIVO_LISR &&
    rCombustible?.result !== "FAILED"
  ) {
    const montoTexto = total.toLocaleString("es-MX", {
      style: "currency",
      currency: input.moneda || "MXN",
      maximumFractionDigits: 2,
    });
    alertas.push({
      codigo: "EFECTIVO_MAYOR_2000",
      severidad: "advertencia",
      titulo: `Pago en efectivo mayor a $${LIMITE_EFECTIVO_LISR.toLocaleString("es-MX")} (${montoTexto})`,
      detalle:
        "El comprobante declara FormaPago 01 (Efectivo) por encima del tope deducible. " +
        "Riesgo de no deducibilidad en ISR y pérdida del IVA acreditable si no cuenta con excepción expresa.",
      fundamento:
        "Art. 27, fracc. III de la LISR y Art. 5, fracc. I de la LIVA — pagos superiores a $2,000 deben realizarse por transferencia, cheque nominativo o tarjeta.",
      accionCorrectiva:
        "Confirmar si existió pago bancario para refacturación; en su defecto registrar en No Deducibles (620000500000).",
      bloqueaLote: true,
    });
  }

  // 2. Lista 69-B SAT (solo definitivo o presunto; desvirtuado/sentencia favorable no generan falso positivo)
  if (direccion !== "emitida" && r69b) {
    if (r69b.definitivo) {
      alertas.push({
        codigo: "LISTA_69B_DEFINITIVO",
        severidad: "critico",
        titulo: `Emisor ${r69b.rfc} publicado en 69-B DEFINITIVO`,
        detalle:
          r69b.explicacion ||
          "El emisor aparece como definitivo en los listados del Art. 69-B CFF. " +
            "La operación carece de efectos fiscales para deducción y acreditamiento de IVA.",
        fundamento: FUNDAMENTO_69B["69B-DEFINITIVO"],
        accionCorrectiva: "Enviar a No Deducibles y valorar autocorrección o pruebas ante el SAT.",
        bloqueaLote: true,
      });
    } else if (r69b.presunto) {
      alertas.push({
        codigo: "LISTA_69B_PRESUNTO",
        severidad: "advertencia",
        titulo: `Emisor ${r69b.rfc} publicado en 69-B PRESUNTO`,
        detalle:
          r69b.explicacion ||
          "El emisor figura en el listado de presuntos del Art. 69-B CFF. " +
            "Verifica materialidad y estatus vigente antes de deducir o acreditar IVA.",
        fundamento: FUNDAMENTO_69B["69B-PRESUNTO"],
        accionCorrectiva:
          "Integrar carpeta de materialidad (contratos, entregables, transferencias).",
        bloqueaLote: true,
      });
    }
  }

  // 3. PPD sin REP vinculado
  if (tipo === "I" && metodo === "PPD" && input.repCount === 0) {
    alertas.push({
      codigo: "PPD_SIN_REP",
      severidad: "advertencia",
      titulo: "Factura PPD sin Complemento de Pago (REP) vinculado",
      detalle:
        direccion === "emitida"
          ? "Este CFDI emitido tiene MetodoPago PPD y aún no registra ningún REP asociado. El IVA trasladado no es exigible hasta emitir el complemento de pago."
          : "Este CFDI recibido tiene MetodoPago PPD y aún no cuenta con REP vinculado. El gasto/compra puede clasificarse contablemente, pero el IVA no es acreditable hasta recibir el REP.",
      fundamento:
        "Art. 1-B y Art. 5, fracc. III de la LIVA — en pagos diferidos el IVA se causa/acredita hasta el cobro o pago efectivo amparado por su REP.",
      accionCorrectiva:
        "Dejar IVA en cuenta puente (119.01 IVA pendiente de acreditar) hasta recibir el REP.",
      bloqueaLote: false,
    });
  }

  // 4. UsoCFDI sin efectos fiscales o incompatible con PM
  const rUso = reglaPorCodigo.get("R022");
  if (direccion !== "emitida" && rUso && rUso.result !== "PASSED") {
    alertas.push({
      codigo: "USO_CFDI_INVALIDO",
      severidad: rUso.result === "FAILED" ? "critico" : "advertencia",
      titulo: "UsoCFDI sin efectos fiscales o incompatible",
      detalle: rUso.detalle ?? "El UsoCFDI del comprobante impide su deducción.",
      fundamento: rUso.fundamentoLegal ?? "Art. 27 LISR y Anexo 20 CFDI 4.0",
      accionCorrectiva: rUso.accionCorrectiva,
      bloqueaLote: rUso.result === "FAILED",
    });
  }

  // 5. PUE con FormaPago 99 (Por definir)
  const rPue99 = reglaPorCodigo.get("R025");
  if (direccion !== "emitida" && rPue99?.result === "FAILED") {
    alertas.push({
      codigo: "PUE_FORMA_99",
      severidad: "critico",
      titulo: "Método PUE con FormaPago 99 (Por definir)",
      detalle:
        rPue99.detalle ??
        "La combinación MetodoPago PUE y FormaPago 99 es inconsistente ante el SAT.",
      fundamento: rPue99.fundamentoLegal ?? "Art. 29-A CFF y Regla 2.7.1.32 RMF",
      accionCorrectiva: rPue99.accionCorrectiva,
      bloqueaLote: true,
    });
  }

  // 6. Consumos en restaurantes (8.5% deducible / 91.5% no deducible)
  const rRest = reglaPorCodigo.get("R021");
  if (direccion !== "emitida" && rRest && rRest.result !== "PASSED") {
    alertas.push({
      codigo: "RESTAURANTE_PARCIAL_8_5",
      severidad: "advertencia",
      titulo: "Consumo en restaurante: solo 8.5% deducible (91.5% no deducible)",
      detalle:
        rRest.detalle ??
        "Aplicando Art. 28 XX LISR, solo 8.5% es deducible y el IVA acreditable es proporcional al 8.5%.",
      fundamento: rRest.fundamentoLegal ?? "Art. 28, fracc. XX LISR y Art. 5, fracc. I LIVA",
      accionCorrectiva: rRest.accionCorrectiva,
      bloqueaLote: true,
    });
  }

  // 7. Topes de automóviles (Art. 36 II / Art. 28 XIII LISR)
  const rAuto = reglaPorCodigo.get("R026");
  if (direccion !== "emitida" && rAuto && rAuto.result !== "PASSED") {
    alertas.push({
      codigo: "AUTOMOVIL_TOPE_LISR",
      severidad: "advertencia",
      titulo: "Vehículo sujeto a tope fiscal LISR",
      detalle: rAuto.detalle ?? "Aplica tope fiscal para deducción e IVA de automóviles.",
      fundamento: rAuto.fundamentoLegal ?? "Art. 36, fracc. II y Art. 28, fracc. XIII LISR",
      accionCorrectiva: rAuto.accionCorrectiva,
      bloqueaLote: true,
    });
  }

  // 8. Retenciones PF → PM omitidas
  const rRet = reglaPorCodigo.get("R027");
  if (direccion !== "emitida" && rRet && rRet.result !== "PASSED") {
    alertas.push({
      codigo: "RETENCION_PF_PM_OMITIDA",
      severidad: "advertencia",
      titulo: "Revisar retención PF → PM sin retención declarada",
      detalle:
        rRet.detalle ??
        "Servicio/arrendamiento/flete emitido por Persona Física a Persona Moral sin retenciones.",
      fundamento: rRet.fundamentoLegal ?? "Art. 27, fracc. V LISR y Art. 1-A LIVA",
      accionCorrectiva: rRet.accionCorrectiva,
      bloqueaLote: false,
    });
  }

  // 9. Reglas personalizadas y políticas del cliente (R029 prorrateo IVA, R012 caja chica, REG-CLI-*)
  if (direccion !== "emitida") {
    const reglasCliente = dictamenDeducibilidad.rulesApplied.filter(
      (r) =>
        (r.code.startsWith("REG-CLI-") && r.result !== "PASSED") ||
        r.code === "R029" ||
        (r.code === "R012" && r.result !== "PASSED"),
    );
    for (const reg of reglasCliente) {
      alertas.push({
        codigo: "REGLA_CLIENTE_DEDUCIBILIDAD",
        severidad: reg.result === "FAILED" ? "critico" : "advertencia",
        titulo:
          reg.code === "R029"
            ? "Prorrateo de IVA por actividades mixtas del cliente"
            : reg.code === "R012"
              ? "Tope interno de caja chica del cliente excedido"
              : "Regla personalizada de deducibilidad del cliente",
        detalle: reg.detalle ?? "Aplica criterio fiscal personalizado del cliente.",
        fundamento: reg.fundamentoLegal ?? "Política fiscal del cliente",
        accionCorrectiva: reg.accionCorrectiva,
        bloqueaLote: Boolean(dictamenDeducibilidad.bloquearLotePorReglaCliente),
      });
    }
  }

  const tieneCriticos = alertas.some((a) => a.severidad === "critico");
  const tieneAdvertencias = alertas.some((a) => a.severidad === "advertencia");
  const bloqueadoParaLote =
    alertas.some((a) => a.bloqueaLote) ||
    Boolean(dictamenDeducibilidad.bloquearLotePorReglaCliente);

  return {
    alertas,
    bloqueadoParaLote,
    tieneCriticos,
    tieneAdvertencias,
    repCount: input.repCount,
    estado69b: r69b,
    dictamenDeducibilidad,
  };
}

async function contarRepsVinculados(cfdi: CfdiUnificado): Promise<number | null> {
  if (cfdi.cfdiType.toUpperCase() !== "I") return null;
  if (String(cfdi.paymentMethod ?? "").toUpperCase() !== "PPD") return null;

  try {
    const sb = getSupabase();
    if (cfdi.uuid) {
      const { count, error } = await sb
        .from("payment_complement_documents")
        .select("id", { count: "exact", head: true })
        .eq("related_cfdi_uuid", cfdi.uuid);
      if (!error && count !== null) {
        if (count > 0 || !cfdi.id) return count;
      }
    }
    if (cfdi.id) {
      const { count, error } = await sb
        .from("payment_complement_documents")
        .select("id", { count: "exact", head: true })
        .eq("cfdi_document_id", cfdi.id);
      if (!error && count !== null) return count;
    }
    return 0;
  } catch {
    return null;
  }
}

/**
 * Evalúa el escudo fiscal y el dictamen completo de deducibilidad para un CFDI
 * abierto en el drawer, cruzando 69-B y complementos de pago (REP) en Supabase.
 */
export async function evaluarEscudoFiscalCfdi(
  cfdi: CfdiUnificado,
  direccion?: "emitida" | "recibida",
  contextoCliente?: { organizationId?: string | null; legalEntityId?: string | null },
): Promise<DiagnosticoEscudoFiscal> {
  const emisorRfc = String(cfdi.emisor.rfc ?? "")
    .trim()
    .toUpperCase();
  const dirEfectiva: "emitida" | "recibida" = direccion ?? "recibida";
  const orgId = String(contextoCliente?.organizationId ?? "").trim();
  const entId = String(contextoCliente?.legalEntityId ?? "").trim();

  const [res69b, repCount, configCliente] = await Promise.all([
    dirEfectiva !== "emitida" && emisorRfc
      ? cargarRiesgo69B([emisorRfc]).catch(() => new Map<string, Resultado69B>())
      : Promise.resolve(new Map<string, Resultado69B>()),
    contarRepsVinculados(cfdi),
    orgId && entId
      ? obtenerConfigDeducibilidadClienteCached(orgId, entId).catch(() => null)
      : Promise.resolve(null),
  ]);

  const estado69b = emisorRfc ? (res69b.get(emisorRfc) ?? null) : null;

  return evaluarEscudoFiscalPuro({
    cfdiType: cfdi.cfdiType,
    direccion: dirEfectiva,
    uuid: cfdi.uuid,
    paymentForm: cfdi.paymentForm ?? null,
    paymentMethod: cfdi.paymentMethod ?? null,
    total: cfdi.total,
    subtotal: cfdi.subtotal,
    ivaTrasladado: cfdi.impuestos.trasladados.iva,
    retIsr: cfdi.impuestos.retenidos.isr,
    retIva: cfdi.impuestos.retenidos.iva,
    moneda: cfdi.moneda,
    emisorRfc,
    receptorRfc: cfdi.receptor.rfc,
    regimenEmisor: cfdi.emisorRegimen,
    regimenReceptor: cfdi.receptorRegimen,
    usoCfdi: cfdi.usoCfdi ?? null,
    cancelado: cfdi.cancelado === true,
    estado69b,
    repCount,
    configCliente,
    conceptos: cfdi.conceptos.map((c) => ({
      claveProdServ: c.claveProdServ,
      descripcion: c.descripcion,
      importe: c.importe,
      iva: c.iva,
      naturaleza: c.fiscal?.naturaleza ?? null,
    })),
  });
}
