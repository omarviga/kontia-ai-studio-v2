/**
 * KONTIA — Motor de deducibilidad fiscal (R001–R028)
 * ---------------------------------------------------------------------------
 * Un despacho contable necesita saber POR QUÉ un comprobante es deducible,
 * parcialmente deducible, observado o no deducible, con fundamento legal
 * (LISR, LIVA, CFF, RMF) y la acción concreta a ejecutar.
 *
 * Es un motor PURO: recibe hechos ya obtenidos (CFDI, conceptos, 69-B, REPs,
 * comisión, saldo de caja chica) y no consulta red ni base de datos.
 *
 * Estados principales:
 *  - DEDUCTIBLE: cumple todas las reglas fiscales aplicables (100% deducible).
 *  - PARCIALMENTE_DEDUCIBLE: existe un límite o proporción legal (ej. 8.5% restaurantes,
 *    tope de $175,000 en automóviles, límite parcial).
 *  - OBSERVADO: requiere revisión o evidencia humana (69-B presunto, retención PF→PM
 *    faltante, viático incompleto, PPD en flujo de efectivo sin REP).
 *  - NO_DEDUCTIBLE: incumple una regla fiscal crítica (cancelado, 69-B definitivo,
 *    efectivo > $2,000, combustible en efectivo, UsoCFDI S01, PUE con FormaPago 99).
 *  - NOT_APPLICABLE: nómina (N), complemento de pago (P) o traslado (T).
 */

import { validarRfcTercero, validarUuidCfdi } from "./accountingEntry";
import {
  coincideReglaPersonalizada,
  type ConfigReglasDeducibilidadCliente,
} from "./reglasDeducibilidadCliente";

export type EstadoDeducibilidad =
  "DEDUCTIBLE" | "PARCIALMENTE_DEDUCIBLE" | "OBSERVADO" | "NO_DEDUCTIBLE";

export type EstadoDeducibilidadExtendido = EstadoDeducibilidad | "NOT_APPLICABLE";

export interface ReglaAplicada {
  code: string;
  result: "PASSED" | "FAILED" | "WARNING";
  detalle?: string | undefined;
  fundamentoLegal?: string | undefined;
  accionCorrectiva?: string | undefined;
}

export interface DeducibilidadResultado {
  status: EstadoDeducibilidad;
  score: number;
  deductibleAmount: number;
  nonDeductibleAmount: number;
  ivaAccreditable: number;
  ivaNonAccreditable: number;
  ivaDiferidoPpd?: number | undefined;
  porcentajeDeducible?: number | undefined;
  tipoSupuestoEspecial?: string | null | undefined;
  fundamentosLegales?: string[] | undefined;
  accionesCorrectivas?: string[] | undefined;
  bloquearLotePorReglaCliente?: boolean | undefined;
  reglasClienteAplicadas?: string[] | undefined;
  rulesApplied: ReglaAplicada[];
  observations: string[];
}

export interface DeducibilidadCfdiResultado extends Omit<DeducibilidadResultado, "status"> {
  status: EstadoDeducibilidadExtendido;
}

export interface EntradaDeducibilidad {
  // Grupo 1 — Existencia y vigencia del CFDI
  cfdiExiste: boolean;
  cfdiVigente: boolean;
  uuid: string;
  rfcEmisor: string;
  // Grupo 2 — Materialidad
  relacionActividad: boolean;
  // Grupo 3 — Método de pago
  metodoPago: string;
  montoSujetoLimiteEfectivo: boolean;
  // Grupo 4 — Temporalidad
  fechaCfdi: string;
  periodoAbierto: boolean;
  // Grupo 5 — Gastos de viaje
  esViatico: boolean;
  distanciaKm?: number | undefined;
  comisionCompleta?: boolean | undefined;
  fechaInicioComision?: string | undefined;
  fechaFinComision?: string | undefined;
  categoriaViatico?: string | undefined;
  // Grupo 6 — Caja Chica
  esCajaChica: boolean;
  limiteCajaChica?: number | undefined;
  saldoCajaChica?: number | undefined;
  // Grupo 7 — IVA
  ivaTrasladado: number;
  // Grupo 8 — Relación laboral
  beneficiarioValido: boolean;
  // Grupo 9 — Conciliación
  anticipoConciliado?: boolean | undefined;
  // Grupo 10 — CFDI SAT
  cfdiCanceladoSat: boolean;
  cfdiSustituido?: boolean | undefined;
  // Montos
  montoTotal: number;
  montoDeduciblePorLimite?: number | undefined;
}

export interface ConceptoDeducibilidadInput {
  claveProdServ?: string | null | undefined;
  descripcion?: string | null | undefined;
  importe?: number | undefined;
  iva?: number | undefined;
  naturaleza?: "bien" | "servicio" | "indeterminado" | null | undefined;
}

export interface EntradaDeducibilidadCfdi {
  cfdiType: string;
  direccion?: "emitida" | "recibida" | undefined;
  uuid: string;
  rfcEmisor: string;
  rfcReceptor?: string | undefined;
  regimenEmisor?: string | null | undefined;
  regimenReceptor?: string | null | undefined;
  usoCfdi?: string | null | undefined;
  fechaCfdi?: string | null | undefined;
  subtotal: number;
  ivaTrasladado: number;
  total: number;
  retIsr?: number | undefined;
  retIva?: number | undefined;
  paymentMethod?: string | null | undefined;
  paymentForm?: string | null | undefined;
  cfdiCanceladoSat?: boolean | undefined;
  satStatus?: string | null | undefined;
  cfdiSustituido?: boolean | undefined;
  estado69b?: "definitivo" | "presunto" | "desvirtuado" | "sentencia_favorable" | null | undefined;
  repCount?: number | null | undefined;
  conceptos?: ConceptoDeducibilidadInput[] | undefined;
  satGroupingCode?: string | null | undefined;
  esViatico?: boolean | undefined;
  distanciaKm?: number | undefined;
  comisionCompleta?: boolean | undefined;
  fechaInicioComision?: string | undefined;
  fechaFinComision?: string | undefined;
  categoriaViatico?: string | undefined;
  esCajaChica?: boolean | undefined;
  limiteCajaChica?: number | undefined;
  saldoCajaChica?: number | undefined;
  periodoAbierto?: boolean | undefined;
  esVehiculoElectricoOHibrido?: boolean | undefined;
  diasArrendamientoVehiculo?: number | undefined;
  configCliente?: ConfigReglasDeducibilidadCliente | null | undefined;
}

export const LIMITE_EFECTIVO_MXN = 2000;
export const PORCENTAJE_DEDUCIBLE_RESTAURANTE = 0.085;
export const TOPE_AUTOMOVIL_TRADICIONAL = 175000;
export const TOPE_AUTOMOVIL_ELECTRICO = 250000;
export const TOPE_ARRENDAMIENTO_AUTO_DIA = 200;
export const TOPE_ARRENDAMIENTO_AUTO_ELECTRICO_DIA = 285;

/** c_MetPagos permitidos para gastos que exceden el límite de efectivo. */
const METODOS_PAGO_PERMITIDOS = new Set(["02", "03", "04", "05", "06", "28", "29"]);
/** Categorías de viático autorizadas (CA-009). */
const CATEGORIAS_VIATICO = new Set([
  "hospedaje",
  "alimentacion",
  "transporte",
  "casetas",
  "arrendamiento",
]);
/** Reglas cuya falla hace el gasto NO DEDUCIBLE en el motor base. */
const REGLAS_CRITICAS = new Set(["R001", "R004", "R005", "R010", "R016", "R018"]);

const REGIMENES_MORALES = new Set(["601", "603", "620", "622", "623", "624"]);
const REGIMENES_PF_SERVICIOS = new Set(["612", "626", "606"]);
const USOS_PERSONALES_PF = new Set([
  "D01",
  "D02",
  "D03",
  "D04",
  "D05",
  "D06",
  "D07",
  "D08",
  "D09",
  "D10",
]);

const r2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

function esPersonaMoralRfc(rfc: string | undefined | null): boolean {
  const clean = String(rfc ?? "")
    .trim()
    .toUpperCase();
  return (
    /^[A-ZÑ&]{3}\d{6}[A-Z0-9]{3}$/.test(clean) &&
    !clean.startsWith("XAXX") &&
    !clean.startsWith("XEXX")
  );
}

function esPersonaFisicaRfc(rfc: string | undefined | null): boolean {
  const clean = String(rfc ?? "")
    .trim()
    .toUpperCase();
  return /^[A-ZÑ&]{4}\d{6}[A-Z0-9]{3}$/.test(clean);
}

function esCombustible(concepto: ConceptoDeducibilidadInput): boolean {
  const clave = String(concepto.claveProdServ ?? "").trim();
  if (/^1510(15|16|17|18)/.test(clave)) return true;
  const desc = String(concepto.descripcion ?? "").toLowerCase();
  return /\b(gasolina|magna|premium|di[eé]sel|combustible|combustible automotriz)\b/.test(desc);
}

function esRestauranteOAlimentos(
  concepto: ConceptoDeducibilidadInput,
  satGroupingCode?: string | null,
): boolean {
  const clave = String(concepto.claveProdServ ?? "").trim();
  if (/^9010(15|16|17|18)/.test(clave)) return true;
  if (satGroupingCode === "601.49" || satGroupingCode === "601.52") return true;
  const desc = String(concepto.descripcion ?? "").toLowerCase();
  return /\b(restaurante|consumo de alimentos|alimentos y bebidas|cafeter[ií]a|desayuno|comida|cena)\b/.test(
    desc,
  );
}

function esCompraAutomovil(concepto: ConceptoDeducibilidadInput, usoCfdi?: string | null): boolean {
  const clave = String(concepto.claveProdServ ?? "").trim();
  const uso = String(usoCfdi ?? "")
    .trim()
    .toUpperCase();
  if (uso === "I03") return true;
  if (/^251015/.test(clave)) return true;
  return false;
}

function esArrendamientoAutomovil(concepto: ConceptoDeducibilidadInput): boolean {
  const clave = String(concepto.claveProdServ ?? "").trim();
  if (clave === "78111808") return true;
  const desc = String(concepto.descripcion ?? "").toLowerCase();
  return /\b(arrendamiento|renta)\s+(de\s+)?(autom[oó]vil|veh[ií]culo|auto)\b/.test(desc);
}

function esDonativo(concepto: ConceptoDeducibilidadInput, usoCfdi?: string | null): boolean {
  const uso = String(usoCfdi ?? "")
    .trim()
    .toUpperCase();
  const clave = String(concepto.claveProdServ ?? "").trim();
  return uso === "D04" || /^931516/.test(clave);
}

function esServicioSujetoARetencionPfPm(concepto: ConceptoDeducibilidadInput): boolean {
  if (concepto.naturaleza === "bien") return false;
  if (concepto.naturaleza === "servicio") return true;
  const clave = String(concepto.claveProdServ ?? "").trim();
  // Servicios profesionales/técnicos/administrativos (80*, 81*, 82*, 84*, 85*, 86*), fletes (7810*), arrendamiento (8013*)
  if (/^(7810|8010|8011|8012|8013|8110|8111|8114|8210|8211|8411|8512)/.test(clave)) return true;
  const desc = String(concepto.descripcion ?? "").toLowerCase();
  return /\b(honorarios|servicios profesionales|asesor[ií]a|consultor[ií]a|arrendamiento|flete|autotransporte)\b/.test(
    desc,
  );
}

/**
 * Motor clásico R001–R019 (viáticos, caja chica y egresos generales).
 * Se mantiene 100% compatible con los consumidores actuales y añade fundamento legal.
 */
export function evaluarDeducibilidad(e: EntradaDeducibilidad): DeducibilidadResultado {
  const rules: ReglaAplicada[] = [];
  const observations: string[] = [];
  const accionesCorrectivas: string[] = [];
  const fundamentos = new Set<string>();

  const regla = (
    code: string,
    ok: boolean,
    detalle?: string,
    fundamento?: string,
    accion?: string,
  ): void => {
    rules.push({
      code,
      result: ok ? "PASSED" : "FAILED",
      detalle: ok ? undefined : detalle,
      fundamentoLegal: fundamento,
      accionCorrectiva: ok ? undefined : accion,
    });
    if (!ok && detalle) observations.push(detalle);
    if (fundamento) fundamentos.add(fundamento);
    if (!ok && accion && !accionesCorrectivas.includes(accion)) accionesCorrectivas.push(accion);
  };

  // Grupo 1 — Existencia y vigencia
  regla(
    "R001",
    e.cfdiExiste && e.cfdiVigente,
    !e.cfdiExiste ? "CFDI inexistente" : !e.cfdiVigente ? "CFDI cancelado o no vigente" : undefined,
    "Art. 27, fracc. III LISR y Art. 29-A CFF",
    "Obtener XML vigente timbrado ante el SAT o solicitar CFDI sustituto.",
  );
  regla("R002", validarUuidCfdi(e.uuid), "UUID con formato distinto al SAT", "Anexo 20 CFDI 4.0");
  regla(
    "R003",
    validarRfcTercero(e.rfcEmisor),
    "RFC del emisor con estructura inválida",
    "Art. 29-A, fracc. I CFF",
  );

  // Grupo 2 — Materialidad
  regla(
    "R004",
    e.relacionActividad,
    "Gasto sin relación con la actividad económica",
    "Art. 27, fracc. I LISR",
    "Documentar justificación comercial o reclasificar a gastos no deducibles (620000500000).",
  );

  // Grupo 3 — Método de pago
  const pagoOk = !e.montoSujetoLimiteEfectivo || METODOS_PAGO_PERMITIDOS.has(e.metodoPago);
  regla(
    "R005",
    pagoOk,
    pagoOk ? undefined : "Pago en efectivo mayor a $2,000 MXN no deducible",
    "Art. 27, fracc. III LISR y Art. 5, fracc. I LIVA",
    "Verificar si existió pago bancarizado para refacturación; en caso contrario enviar a No Deducibles.",
  );

  // Grupo 4 — Temporalidad
  regla(
    "R006",
    /^\d{4}-\d{2}-\d{2}$/.test(String(e.fechaCfdi ?? "")),
    "Fecha de CFDI inválida",
    "Art. 29-A CFF",
  );
  regla(
    "R007",
    e.periodoAbierto,
    "Periodo contable cerrado",
    "Art. 28 CFF",
    "Revisar cierre del periodo o registrar en periodo abierto conforme a política del despacho.",
  );

  // Grupo 5 — Gastos de viaje
  if (e.esViatico) {
    const distanciaOk = (e.distanciaKm ?? 0) > 50;
    regla(
      "R008",
      distanciaOk,
      distanciaOk ? undefined : "Destino menor a 50 km: no clasifica como viático",
      "Art. 28, fracc. V LISR",
      "Fuera de faja de 50 km no aplica límite de viáticos; validar regla de consumo local (8.5% restaurantes).",
    );
    regla(
      "R009",
      e.comisionCompleta !== false,
      "Comisión incompleta (empleado/fechas/destino/motivo)",
      "Art. 28, fracc. V LISR",
      "Completar expediente de comisión del trabajador antes de deducir.",
    );
    if (e.fechaInicioComision && e.fechaFinComision) {
      const dentro = e.fechaCfdi >= e.fechaInicioComision && e.fechaCfdi <= e.fechaFinComision;
      regla(
        "R010",
        dentro,
        dentro ? undefined : "Gasto fuera del periodo de la comisión",
        "Art. 28, fracc. V LISR",
        "Excluir gasto fuera de vigencia de comisión o enviarlo a No Deducibles.",
      );
    }
    regla(
      "R011",
      CATEGORIAS_VIATICO.has(e.categoriaViatico ?? ""),
      "Categoría de viático no autorizada",
      "Art. 28, fracc. V LISR",
    );
  }

  // Grupo 6 — Caja Chica
  if (e.esCajaChica) {
    const dentroLimite = e.montoTotal <= (e.limiteCajaChica ?? Number.POSITIVE_INFINITY);
    regla(
      "R012",
      dentroLimite,
      dentroLimite ? undefined : "Gasto excede el límite de caja chica",
      "Política interna de fondo fijo",
      "Requerir autorización extraordinaria o reembolso del excedente.",
    );
    const fondoOk = (e.saldoCajaChica ?? Number.POSITIVE_INFINITY) >= e.montoTotal;
    regla(
      "R013",
      fondoOk,
      fondoOk ? undefined : "Fondo de caja chica insuficiente",
      "Control de caja chica",
    );
  }

  // Grupo 8 — Relación laboral
  regla(
    "R016",
    e.beneficiarioValido,
    "Beneficiario sin relación laboral o profesional vigente",
    "Art. 28, fracc. V LISR",
  );

  // Grupo 9 — Conciliación
  if (e.anticipoConciliado !== undefined) {
    regla(
      "R017",
      e.anticipoConciliado,
      e.anticipoConciliado
        ? undefined
        : "Anticipo no conciliado con anticipo-comprobado-devuelto+reembolso",
      "Control contable de anticipos",
    );
  }

  // Grupo 10 — CFDI SAT
  regla(
    "R018",
    !e.cfdiCanceladoSat,
    e.cfdiCanceladoSat ? "CFDI cancelado en el SAT" : undefined,
    "Art. 29-A CFF y Art. 27 LISR",
    "Solicitar CFDI sustituto vigente al proveedor.",
  );
  if (e.cfdiSustituido) {
    regla("R019", true, undefined, "Art. 29-A CFF");
  }

  // Dictamen
  const criticos = rules.filter((r) => r.result === "FAILED" && REGLAS_CRITICAS.has(r.code));
  const observadas = rules.filter((r) => r.result === "FAILED" && !REGLAS_CRITICAS.has(r.code));
  const total = r2(e.montoTotal);
  let status: EstadoDeducibilidad;
  let deductibleAmount = 0;
  let nonDeductibleAmount = 0;
  let ivaAccreditable = 0;
  let ivaNonAccreditable = 0;

  if (criticos.length > 0) {
    status = "NO_DEDUCTIBLE";
    nonDeductibleAmount = total;
    ivaNonAccreditable = r2(e.ivaTrasladado);
  } else if (observadas.length > 0) {
    status = "OBSERVADO";
  } else {
    const limite = e.montoDeduciblePorLimite ?? total;
    if (limite < total) {
      status = "PARCIALMENTE_DEDUCIBLE";
      deductibleAmount = r2(limite);
      nonDeductibleAmount = r2(total - limite);
      ivaAccreditable = total > 0 ? r2(e.ivaTrasladado * (limite / total)) : 0;
      ivaNonAccreditable = r2(e.ivaTrasladado - ivaAccreditable);
    } else {
      status = "DEDUCTIBLE";
      deductibleAmount = total;
      ivaAccreditable = r2(e.ivaTrasladado);
    }
  }

  // IVA acreditable sólo si hay gasto deducible (R014/R015).
  if (status === "DEDUCTIBLE" || status === "PARCIALMENTE_DEDUCIBLE") {
    rules.push({
      code: "R014",
      result: ivaAccreditable > 0 ? "PASSED" : "FAILED",
      fundamentoLegal: "Art. 5, fracc. I LIVA",
    });
    if (ivaNonAccreditable > 0) {
      rules.push({
        code: "R015",
        result: "PASSED",
        detalle: `IVA no acreditable proporcional: $${ivaNonAccreditable.toFixed(2)}`,
        fundamentoLegal: "Art. 5, fracc. I LIVA",
      });
    }
  } else if (status === "NO_DEDUCTIBLE") {
    rules.push({
      code: "R015",
      result: "PASSED",
      detalle: "IVA enviado a no acreditable por gasto no deducible",
      fundamentoLegal: "Art. 5, fracc. I LIVA",
    });
  }

  const score =
    rules.length === 0
      ? 100
      : Math.round((rules.filter((r) => r.result === "PASSED").length / rules.length) * 100);

  return {
    status,
    score,
    deductibleAmount,
    nonDeductibleAmount,
    ivaAccreditable,
    ivaNonAccreditable,
    ivaDiferidoPpd: 0,
    porcentajeDeducible: total > 0 ? r2((deductibleAmount / total) * 100) : 0,
    fundamentosLegales: [...fundamentos],
    accionesCorrectivas,
    rulesApplied: rules,
    observations,
  };
}

/**
 * Motor fiscal integral para CFDIs (Facturas recibidas/emitidas y Bandeja Inteligente).
 * Evalúa R001–R028 conforme a LISR, LIVA, CFF y RMF sin inventar porcentajes arbitrarios.
 */
export function evaluarDeducibilidadFiscalCfdi(
  e: EntradaDeducibilidadCfdi,
): DeducibilidadCfdiResultado {
  const tipo = String(e.cfdiType ?? "")
    .trim()
    .toUpperCase();
  const direccion = e.direccion ?? "recibida";
  const subtotal = r2(e.subtotal);
  const iva = r2(e.ivaTrasladado);
  const total = r2(e.total);

  // Nómina (N), Complemento de pago (P) y Traslado (T) no pasan por deducibilidad de gastos generales
  if (tipo === "N" || tipo === "P" || tipo === "T") {
    const etiqueta =
      tipo === "N"
        ? "La nómina sigue reglas laborales/timbrado (Art. 28 XXX LISR), no deducibilidad de gastos generales."
        : tipo === "P"
          ? "El complemento de pago (REP) acredita flujo de efectivo de CFDIs PPD, no es un gasto independiente."
          : "El CFDI de traslado ampara mercancía en tránsito sin valor fiscal de gasto.";
    return {
      status: "NOT_APPLICABLE",
      score: 100,
      deductibleAmount: 0,
      nonDeductibleAmount: 0,
      ivaAccreditable: 0,
      ivaNonAccreditable: 0,
      ivaDiferidoPpd: 0,
      porcentajeDeducible: 0,
      tipoSupuestoEspecial: null,
      fundamentosLegales: [],
      accionesCorrectivas: [],
      rulesApplied: [{ code: tipo, result: "PASSED", detalle: etiqueta }],
      observations: [etiqueta],
    };
  }

  // Comprobantes emitidos (ingresos del contribuyente) no son deducciones de gastos
  if (direccion === "emitida") {
    const cancelado =
      e.cfdiCanceladoSat === true || String(e.satStatus ?? "").toLowerCase() === "cancelado";
    const metodo = String(e.paymentMethod ?? "")
      .trim()
      .toUpperCase();
    const ppdSinRep = tipo === "I" && metodo === "PPD" && e.repCount === 0;
    const rulesEmitida: ReglaAplicada[] = [
      {
        code: "R018",
        result: cancelado ? "FAILED" : "PASSED",
        detalle: cancelado ? "CFDI emitido cancelado en el SAT" : "CFDI emitido vigente",
        fundamentoLegal: "Art. 29-A CFF",
      },
    ];
    const obsEmitida: string[] = [];
    const accionesEmitida: string[] = [];
    if (ppdSinRep) {
      rulesEmitida.push({
        code: "R024",
        result: "WARNING",
        detalle: "Ingreso PPD sin REP vinculado: IVA trasladado no exigible hasta cobro.",
        fundamentoLegal: "Art. 1-B LIVA",
        accionCorrectiva: "Emitir Complemento de Recepción de Pagos (REP 2.0) al recibir el cobro.",
      });
      obsEmitida.push("Ingreso PPD sin REP vinculado: IVA trasladado pendiente de cobro.");
      accionesEmitida.push(
        "Emitir Complemento de Recepción de Pagos (REP 2.0) al recibir el cobro.",
      );
    }
    return {
      status: "NOT_APPLICABLE",
      score: cancelado ? 50 : 100,
      deductibleAmount: 0,
      nonDeductibleAmount: 0,
      ivaAccreditable: 0,
      ivaNonAccreditable: 0,
      ivaDiferidoPpd: ppdSinRep ? iva : 0,
      porcentajeDeducible: 0,
      tipoSupuestoEspecial: ppdSinRep ? "ppd_sin_rep" : null,
      fundamentosLegales: ppdSinRep ? ["Art. 29-A CFF", "Art. 1-B LIVA"] : ["Art. 29-A CFF"],
      accionesCorrectivas: accionesEmitida,
      rulesApplied: rulesEmitida,
      observations: obsEmitida,
    };
  }

  const rules: ReglaAplicada[] = [];
  const observations: string[] = [];
  const acciones: string[] = [];
  const fundamentos = new Set<string>();
  const criticasFallidas = new Set<string>();
  const observadasFallidas = new Set<string>();

  const registrar = (
    code: string,
    result: ReglaAplicada["result"],
    opts: {
      critica?: boolean;
      observa?: boolean;
      detalle?: string | undefined;
      fundamento?: string | undefined;
      accion?: string | undefined;
    } = {},
  ) => {
    rules.push({
      code,
      result,
      detalle: opts.detalle,
      fundamentoLegal: opts.fundamento,
      accionCorrectiva: opts.accion,
    });
    if (opts.fundamento) fundamentos.add(opts.fundamento);
    if (result !== "PASSED") {
      if (opts.detalle) observations.push(opts.detalle);
      if (opts.accion && !acciones.includes(opts.accion)) acciones.push(opts.accion);
      if (result === "FAILED" && opts.critica) criticasFallidas.add(code);
      else if (opts.observa) observadasFallidas.add(code);
    }
  };

  const metodo = String(e.paymentMethod ?? "")
    .trim()
    .toUpperCase();
  const forma = String(e.paymentForm ?? "").trim();
  const uso = String(e.usoCfdi ?? "")
    .trim()
    .toUpperCase();
  const conceptos = e.conceptos ?? [];
  const cancelado =
    e.cfdiCanceladoSat === true || String(e.satStatus ?? "").toLowerCase() === "cancelado";

  // R001 / R018 — Vigencia y cancelación SAT
  registrar("R018", cancelado ? "FAILED" : "PASSED", {
    critica: true,
    detalle: cancelado ? "CFDI cancelado en el SAT: sin efectos fiscales." : undefined,
    fundamento: "Art. 27, fracc. III LISR y Art. 29-A CFF",
    accion: "Solicitar CFDI sustituto vigente al proveedor y evitar su acreditamiento.",
  });

  // R002 / R003 — UUID y RFC válidos
  registrar("R002", validarUuidCfdi(e.uuid) ? "PASSED" : "FAILED", {
    critica: true,
    detalle: validarUuidCfdi(e.uuid) ? undefined : "UUID ausente o con formato distinto al SAT.",
    fundamento: "Anexo 20 CFDI 4.0",
    accion: "Reimportar XML timbrado completo antes de contabilizar.",
  });
  registrar("R003", validarRfcTercero(e.rfcEmisor) ? "PASSED" : "FAILED", {
    critica: true,
    detalle: validarRfcTercero(e.rfcEmisor) ? undefined : "RFC del emisor con estructura inválida.",
    fundamento: "Art. 29-A, fracc. I CFF",
  });

  // R023 — Lista 69-B SAT
  if (e.estado69b === "definitivo") {
    registrar("R023", "FAILED", {
      critica: true,
      detalle: `Emisor ${e.rfcEmisor} publicado en lista 69-B DEFINITIVO del SAT (EFOS).`,
      fundamento: "Art. 69-B CFF",
      accion:
        "Operación sin efectos fiscales: enviar a Gastos No Deducibles (620000500000), revertir IVA acreditado y revisar aclaración ante el SAT.",
    });
  } else if (e.estado69b === "presunto") {
    registrar("R023", "WARNING", {
      observa: true,
      detalle: `Emisor ${e.rfcEmisor} publicado en lista 69-B PRESUNTO del SAT.`,
      fundamento: "Art. 69-B, primer párrafo CFF",
      accion:
        "Recabar expediente de materialidad (contrato, cotización, entregables, estado de cuenta) y vigilar publicación definitiva.",
    });
  } else {
    registrar("R023", "PASSED", { fundamento: "Art. 69-B CFF" });
  }

  // R022 — UsoCFDI (S01 / deducciones personales en Persona Moral)
  const receptorEsMoral =
    esPersonaMoralRfc(e.rfcReceptor) ||
    REGIMENES_MORALES.has(String(e.regimenReceptor ?? "").trim());
  if (uso === "S01") {
    registrar("R022", "FAILED", {
      critica: true,
      detalle:
        'UsoCFDI S01 ("Sin efectos fiscales"): el comprobante no es deducible ni acreditable.',
      fundamento: "Art. 27 LISR y Guía de llenado Anexo 20 CFDI 4.0",
      accion: "Solicitar cancelación y reemisión del CFDI con UsoCFDI G01, G03 o I01–I08.",
    });
  } else if (receptorEsMoral && USOS_PERSONALES_PF.has(uso)) {
    registrar("R022", "FAILED", {
      critica: true,
      detalle: `UsoCFDI ${uso} (deducción personal de Persona Física) incompatible con Persona Moral.`,
      fundamento: "Art. 151 y Art. 27 LISR",
      accion: "Solicitar refacturación con UsoCFDI G01/G03 o reclasificar a No Deducibles.",
    });
  } else if (uso === "CP01" || uso === "CN01") {
    registrar("R022", "WARNING", {
      observa: true,
      detalle: `UsoCFDI ${uso} inconsistente con CFDI de gasto (${tipo}).`,
      fundamento: "Anexo 20 CFDI 4.0",
      accion: "Validar si corresponde refacturación con UsoCFDI de gasto o inversión.",
    });
  } else if (uso) {
    registrar("R022", "PASSED", { fundamento: "Art. 27 LISR y Anexo 20 CFDI 4.0" });
  }

  // R020 — Combustibles en efectivo (aplica incluso <= $2,000 MXN)
  const tieneCombustible = conceptos.some(esCombustible) || e.satGroupingCode === "601.50";
  const esCombustibleEnEfectivo =
    tieneCombustible &&
    (conceptos.some(esCombustible) || e.satGroupingCode === "601.50") &&
    forma === "01";
  if (esCombustibleEnEfectivo) {
    registrar("R020", "FAILED", {
      critica: true,
      detalle:
        "Adquisición de combustible pagada en efectivo (FormaPago 01): no deducible sin importar el monto (aplica aun debajo de $2,000 MXN).",
      fundamento: "Art. 27, fracc. III, 2o párrafo LISR y Art. 5, fracc. I LIVA",
      accion:
        "Si se pagó con tarjeta, transferencia o monedero electrónico autorizado, solicitar refacturación; si fue en efectivo, enviar 100% a No Deducibles.",
    });
  }

  // R005 — Pago en efectivo > $2,000 MXN
  if (!esCombustibleEnEfectivo && forma === "01" && total > LIMITE_EFECTIVO_MXN) {
    registrar("R005", "FAILED", {
      critica: true,
      detalle: `Pago en efectivo mayor a $${LIMITE_EFECTIVO_MXN.toLocaleString("es-MX")} MXN ($${total.toLocaleString("es-MX", { minimumFractionDigits: 2 })}): no deducible.`,
      fundamento: "Art. 27, fracc. III LISR y Art. 5, fracc. I LIVA",
      accion:
        "Validar medio de pago bancario para sustitución; de haberse pagado en efectivo, registrar 100% en Gastos no deducibles (620000500000).",
    });
  } else if (!esCombustibleEnEfectivo) {
    registrar("R005", "PASSED", { fundamento: "Art. 27, fracc. III LISR" });
  }

  // R025 — PUE con FormaPago 99 ("Por definir")
  if (metodo === "PUE" && forma === "99") {
    registrar("R025", "FAILED", {
      critica: true,
      detalle:
        "CFDI con MetodoPago PUE y FormaPago 99 (Por definir): combinación inválida ante el SAT que impide deducción y acreditamiento.",
      fundamento: "Art. 29-A, fracc. VII CFF y Regla 2.7.1.32 RMF",
      accion:
        "Solicitar cancelación y reemisión indicando la forma de pago real o MetodoPago PPD + REP.",
    });
  }

  // Determinar límites legales parciales (R021 Restaurantes 8.5%, R026 Automóviles)
  const politicaCliente = e.configCliente?.politica;
  let ratioDeducible = 1;
  let ratioIvaPorcentaje = 1;
  let tipoSupuestoEspecial: string | null = null;
  let bloquearLotePorReglaCliente = false;
  const reglasClienteAplicadas: string[] = [];

  // Priorizar etiqueta de supuesto crítico si ya falló
  if (cancelado) tipoSupuestoEspecial = "cfdi_cancelado";
  else if (e.estado69b === "definitivo") tipoSupuestoEspecial = "efos_69b";
  else if (esCombustibleEnEfectivo) tipoSupuestoEspecial = "combustible_efectivo";
  else if (uso === "S01" || (receptorEsMoral && USOS_PERSONALES_PF.has(uso)))
    tipoSupuestoEspecial = "uso_cfdi_invalido";
  else if (metodo === "PUE" && forma === "99") tipoSupuestoEspecial = "pue_forma_99";
  else if (forma === "01" && total > LIMITE_EFECTIVO_MXN)
    tipoSupuestoEspecial = "efectivo_mayor_2000";

  // R021 — Consumos en restaurantes (8.5% deducible / 91.5% no deducible, salvo viático > 50 km)
  const hayRestaurante = conceptos.some((c) => esRestauranteOAlimentos(c, e.satGroupingCode));
  const esViaticoValidoDistancia = Boolean(e.esViatico && (e.distanciaKm ?? 0) > 50);
  const aplicaViaticoPorPolitica =
    hayRestaurante &&
    !esViaticoValidoDistancia &&
    politicaCliente?.tratarRestaurantesComoViaticoPorDefecto === true;
  if (hayRestaurante && !esViaticoValidoDistancia && !aplicaViaticoPorPolitica) {
    ratioDeducible = Math.min(ratioDeducible, PORCENTAJE_DEDUCIBLE_RESTAURANTE);
    ratioIvaPorcentaje = Math.min(ratioIvaPorcentaje, PORCENTAJE_DEDUCIBLE_RESTAURANTE);
    if (!tipoSupuestoEspecial) tipoSupuestoEspecial = "restaurante_8_5";
    registrar("R021", "WARNING", {
      detalle:
        "Consumo en restaurante fuera de viáticos (>50 km): solo 8.5% es deducible y 91.5% no deducible; el IVA acreditable es proporcional (8.5%).",
      fundamento: "Art. 28, fracc. XX LISR y Art. 5, fracc. I LIVA",
      accion:
        "Desglosar en póliza: 8.5% a gasto deducible + IVA acreditable proporcional, y 91.5% (+ IVA no acreditable) a Gastos no deducibles (620000500000). Si corresponde a viaje >50 km, vincular expediente de viáticos.",
    });
  } else if (aplicaViaticoPorPolitica) {
    registrar("R021", "PASSED", {
      detalle:
        "Política del cliente: consumo de alimentos evaluado como viático (>50 km); conservar bitácora y motivo de comisión.",
      fundamento: "Art. 28, fracc. V LISR · Política del cliente",
    });
  }

  // R026 — Automóviles: tope compra $175,000 ($250,000 eléctrico/híbrido) o renta $200/día
  const esAutoElectrico = Boolean(
    e.esVehiculoElectricoOHibrido ?? politicaCliente?.vehiculoElectricoOHibridoPorDefecto,
  );
  const hayCompraAuto = conceptos.some((c) => esCompraAutomovil(c, uso));
  const hayRentaAuto = conceptos.some(esArrendamientoAutomovil);
  if (hayCompraAuto) {
    const topeAuto = esAutoElectrico ? TOPE_AUTOMOVIL_ELECTRICO : TOPE_AUTOMOVIL_TRADICIONAL;
    if (subtotal > topeAuto) {
      const ratioAuto = subtotal > 0 ? topeAuto / subtotal : 1;
      ratioDeducible = Math.min(ratioDeducible, ratioAuto);
      ratioIvaPorcentaje = Math.min(ratioIvaPorcentaje, ratioAuto);
      if (!tipoSupuestoEspecial) tipoSupuestoEspecial = "automovil_tope";
      registrar("R026", "WARNING", {
        detalle: `Adquisición de automóvil excede el tope de $${topeAuto.toLocaleString("es-MX")} MXN: deducibilidad e IVA acreditable proporcionales (${r2(ratioAuto * 100)}%).`,
        fundamento: "Art. 36, fracc. II LISR y Art. 5, fracc. I LIVA",
        accion:
          "Aplicar depreciación fiscal solo hasta el monto deducible permitido y registrar el excedente de activo/IVA como no deducible.",
      });
    } else {
      registrar("R026", "PASSED", { fundamento: "Art. 36, fracc. II LISR" });
    }
  } else if (hayRentaAuto) {
    const topeDia = esAutoElectrico
      ? TOPE_ARRENDAMIENTO_AUTO_ELECTRICO_DIA
      : TOPE_ARRENDAMIENTO_AUTO_DIA;
    if (e.diasArrendamientoVehiculo && e.diasArrendamientoVehiculo > 0) {
      const topeTotal = topeDia * e.diasArrendamientoVehiculo;
      if (subtotal > topeTotal) {
        const ratioRenta = subtotal > 0 ? topeTotal / subtotal : 1;
        ratioDeducible = Math.min(ratioDeducible, ratioRenta);
        ratioIvaPorcentaje = Math.min(ratioIvaPorcentaje, ratioRenta);
        if (!tipoSupuestoEspecial) tipoSupuestoEspecial = "automovil_tope";
        registrar("R026", "WARNING", {
          detalle: `Arrendamiento de automóvil excede tope de $${topeDia}/día (${e.diasArrendamientoVehiculo} días = $${topeTotal.toLocaleString("es-MX")}): deducibilidad proporcional (${r2(ratioRenta * 100)}%).`,
          fundamento: "Art. 28, fracc. XIII LISR y Art. 5, fracc. I LIVA",
          accion: "Enviar el excedente diario e IVA proporcional a No Deducibles.",
        });
      }
    } else {
      registrar("R026", "WARNING", {
        observa: true,
        detalle: `Arrendamiento de automóvil sujeto a tope de $${topeDia} MXN diarios ($${TOPE_ARRENDAMIENTO_AUTO_ELECTRICO_DIA}/día eléctrico).`,
        fundamento: "Art. 28, fracc. XIII LISR",
        accion:
          "Capturar los días de renta en contrato para calcular la proporción deducible exacta.",
      });
    }
  }

  // R024 — PPD sin REP (IVA pendiente de pago efectivo; ISR si es PF o flujo de efectivo del cliente)
  const ppdSinRep = tipo === "I" && metodo === "PPD" && e.repCount === 0;
  const regEmisor = String(e.regimenEmisor ?? "").trim();
  const emisorEsMoralExplicito = REGIMENES_MORALES.has(regEmisor);
  const emisorEsPfServicios =
    !emisorEsMoralExplicito &&
    (esPersonaFisicaRfc(e.rfcEmisor) || REGIMENES_PF_SERVICIOS.has(regEmisor));
  const receptorFlujoEfectivoPorRegimen = ["612", "606", "626"].includes(
    String(e.regimenReceptor ?? "").trim(),
  );
  const receptorFlujoEfectivo =
    politicaCliente?.modoFlujoEfectivo === "flujo_efectivo"
      ? true
      : politicaCliente?.modoFlujoEfectivo === "general_devengado"
        ? false
        : receptorFlujoEfectivoPorRegimen;
  if (ppdSinRep) {
    const requiereFlujoIsr = emisorEsPfServicios || receptorFlujoEfectivo;
    registrar("R024", "WARNING", {
      observa: requiereFlujoIsr,
      detalle: requiereFlujoIsr
        ? "CFDI PPD sin REP vinculado: IVA no acreditable ni deducible en ISR hasta el pago efectivo amparado por REP."
        : "CFDI PPD sin REP vinculado: el IVA trasladado queda diferido (pendiente de acreditar) hasta recibir el complemento de pago.",
      fundamento: requiereFlujoIsr
        ? "Art. 1-B y 5, fracc. III LIVA; Art. 27, fracc. VIII / Art. 210 LISR"
        : "Art. 1-B y Art. 5, fracc. III LIVA",
      accion:
        "Mantener IVA en cuenta puente (119.01 IVA pendiente de acreditar) y reclamar el REP 2.0 al proveedor cuando se liquide.",
    });
    if (!tipoSupuestoEspecial) tipoSupuestoEspecial = "ppd_sin_rep";
  }

  // R027 — Retenciones obligatorias PF → PM (escalable a bloqueo estricto por política del cliente)
  const sinRetenciones = (e.retIsr ?? 0) === 0 && (e.retIva ?? 0) === 0;
  const hayServicioRetencion = conceptos.some(esServicioSujetoARetencionPfPm);
  const hayBienPredominante =
    conceptos.length > 0 && conceptos.every((c) => c.naturaleza === "bien");
  if (
    tipo === "I" &&
    !cancelado &&
    receptorEsMoral &&
    emisorEsPfServicios &&
    REGIMENES_PF_SERVICIOS.has(String(e.regimenEmisor ?? "").trim()) &&
    sinRetenciones &&
    hayServicioRetencion &&
    !hayBienPredominante
  ) {
    const bloqueoEstrictoRetencion = politicaCliente?.bloquearSinRetencionPfPm === true;
    registrar("R027", bloqueoEstrictoRetencion ? "FAILED" : "WARNING", {
      critica: bloqueoEstrictoRetencion,
      observa: !bloqueoEstrictoRetencion,
      detalle: bloqueoEstrictoRetencion
        ? "Política estricta del cliente: CFDI de Persona Física a Persona Moral por servicios/flete/arrendamiento sin retenciones declaradas se bloquea como No Deducible."
        : "CFDI emitido por Persona Física a Persona Moral por servicios/flete/arrendamiento sin retenciones de ISR o IVA declaradas.",
      fundamento: "Art. 27, fracc. V y Art. 106/113-J LISR; Art. 1-A LIVA",
      accion:
        "Verificar si corresponde retención (1.25% RESICO / 10% honorarios ISR / 2/3 partes o 4% IVA); el incumplimiento condiciona la deducción.",
    });
    if (bloqueoEstrictoRetencion) {
      bloquearLotePorReglaCliente = true;
    }
    if (!tipoSupuestoEspecial) tipoSupuestoEspecial = "retencion_pf_pm";
  }

  // R028 — Donativos
  if (conceptos.some((c) => esDonativo(c, uso))) {
    registrar("R028", "WARNING", {
      observa: true,
      detalle:
        "Donativo: deducible únicamente si el emisor es Donataria Autorizada vigente y hasta el 7% de la utilidad fiscal del ejercicio anterior.",
      fundamento: "Art. 27, fracc. I LISR",
      accion: "Validar autorización de donataria en el Anexo 14 del SAT y tope anual del 7%.",
    });
  }

  // Reglas de viáticos y caja chica si vienen informadas o por tope configurado del cliente
  if (e.esViatico) {
    const distOk = (e.distanciaKm ?? 0) > 50;
    registrar("R008", distOk ? "PASSED" : "WARNING", {
      observa: !distOk,
      detalle: distOk ? undefined : "Viático a distancia <= 50 km de la base del establecimiento.",
      fundamento: "Art. 28, fracc. V LISR",
    });
    if (e.comisionCompleta === false) {
      registrar("R009", "WARNING", {
        observa: true,
        detalle: "Falta completar comisión de viaje (motivo, destino, fechas).",
        fundamento: "Art. 28, fracc. V LISR",
      });
    }
    if (e.fechaInicioComision && e.fechaFinComision && e.fechaCfdi) {
      const dentro = e.fechaCfdi >= e.fechaInicioComision && e.fechaCfdi <= e.fechaFinComision;
      registrar("R010", dentro ? "PASSED" : "FAILED", {
        critica: !dentro,
        detalle: dentro ? undefined : "Gasto realizado fuera de las fechas de comisión.",
        fundamento: "Art. 28, fracc. V LISR",
      });
    }
  }

  const topeCajaCliente = politicaCliente?.topeCajaChicaMxn ?? null;
  const limiteCajaEfectivo = e.limiteCajaChica ?? topeCajaCliente ?? undefined;
  const evaluaTopeCaja = Boolean(e.esCajaChica) || (forma === "01" && topeCajaCliente !== null);
  if (evaluaTopeCaja) {
    if (limiteCajaEfectivo !== undefined && total > limiteCajaEfectivo) {
      registrar("R012", "WARNING", {
        observa: true,
        detalle: `Gasto ($${total.toLocaleString("es-MX", { minimumFractionDigits: 2 })}) excede el límite interno autorizado de caja chica del cliente ($${limiteCajaEfectivo.toLocaleString("es-MX", { minimumFractionDigits: 2 })}).`,
        fundamento: "Política interna de caja chica del cliente",
        accion: "Solicitar autorización de excepción o reembolso bancario antes de contabilizar.",
      });
      if (topeCajaCliente !== null && forma === "01") {
        bloquearLotePorReglaCliente = true;
      }
    }
    if (e.esCajaChica && e.saldoCajaChica !== undefined && total > e.saldoCajaChica) {
      registrar("R013", "WARNING", {
        observa: true,
        detalle: "Saldo de fondo fijo insuficiente para cubrir este comprobante.",
        fundamento: "Control de fondo fijo",
      });
    }
  }

  // R006 / R007 — Temporalidad
  if (e.fechaCfdi && !/^\d{4}-\d{2}-\d{2}/.test(e.fechaCfdi)) {
    registrar("R006", "FAILED", {
      critica: true,
      detalle: "Fecha de emisión de CFDI inválida.",
      fundamento: "Art. 29-A CFF",
    });
  }
  if (e.periodoAbierto === false) {
    registrar("R007", "WARNING", {
      observa: true,
      detalle: "El comprobante corresponde a un periodo contable cerrado.",
      fundamento: "Art. 28 CFF",
    });
  }

  // Reglas personalizadas por cliente (sin vulnerar candados legales obligatorios)
  const hayImpedimentoLegalCriticoPrevio = criticasFallidas.size > 0;
  const reglasCliente = e.configCliente?.reglas ?? [];
  reglasCliente.forEach((regla, idx) => {
    if (
      !coincideReglaPersonalizada(regla, {
        rfcEmisor: e.rfcEmisor,
        usoCfdi: uso,
        paymentForm: forma,
        conceptos,
      })
    ) {
      return;
    }

    const code = `REG-CLI-${idx + 1}`;
    reglasClienteAplicadas.push(regla.nombre);
    const fundamento = regla.fundamentoONota || "Política fiscal personalizada del cliente";

    if (hayImpedimentoLegalCriticoPrevio) {
      if (regla.accion === "DEDUCTIBLE_100" || regla.accion === "PARCIALMENTE_DEDUCIBLE") {
        registrar(code, "WARNING", {
          detalle: `Regla personalizada "${regla.nombre}" omitida: prevalece candado legal obligatorio del SAT/LISR.`,
          fundamento,
        });
      } else {
        registrar(code, regla.accion === "NO_DEDUCTIBLE" ? "FAILED" : "WARNING", {
          detalle: `Regla del cliente "${regla.nombre}" también coincide (${regla.criterioTipo}: ${regla.criterioValor}).`,
          fundamento,
        });
      }
      if (regla.bloquearLoteMasivo) bloquearLotePorReglaCliente = true;
      return;
    }

    if (regla.accion === "NO_DEDUCTIBLE") {
      registrar(code, "FAILED", {
        critica: true,
        detalle: `Regla del cliente "${regla.nombre}": marcado como No Deducible (${regla.criterioTipo} = ${regla.criterioValor}).`,
        fundamento,
        accion:
          regla.fundamentoONota ||
          "Enviar 100% a Gastos no deducibles (620000500000) conforme a política del cliente.",
      });
      if (regla.bloquearLoteMasivo) bloquearLotePorReglaCliente = true;
      if (!tipoSupuestoEspecial) tipoSupuestoEspecial = "regla_cliente_no_deducible";
      return;
    }

    if (regla.accion === "OBSERVADO") {
      registrar(code, "WARNING", {
        observa: true,
        detalle: `Regla del cliente "${regla.nombre}": requiere revisión manual (${regla.criterioTipo} = ${regla.criterioValor}).`,
        fundamento,
        accion:
          regla.fundamentoONota || "Validar expediente de soporte antes de confirmar deducción.",
      });
      bloquearLotePorReglaCliente = true;
      if (!tipoSupuestoEspecial) tipoSupuestoEspecial = "regla_cliente_observado";
      return;
    }

    if (regla.accion === "PARCIALMENTE_DEDUCIBLE") {
      const ratioRegla = regla.porcentajeDeducible / 100;
      ratioDeducible = Math.min(ratioDeducible, ratioRegla);
      if (regla.aplicaIvaProporcional) {
        ratioIvaPorcentaje = Math.min(ratioIvaPorcentaje, ratioRegla);
      }
      if (regla.bloquearLoteMasivo) bloquearLotePorReglaCliente = true;
      if (!tipoSupuestoEspecial) tipoSupuestoEspecial = "regla_cliente_parcial";
      registrar(code, "WARNING", {
        detalle: `Regla del cliente "${regla.nombre}": deducibilidad parcial configurada al ${regla.porcentajeDeducible}%${regla.aplicaIvaProporcional ? " con IVA proporcional" : ""}.`,
        fundamento,
        accion: `Aplicar ${regla.porcentajeDeducible}% deducible y registrar el excedente en No Deducibles.`,
      });
      return;
    }

    // DEDUCTIBLE_100
    if (regla.bloquearLoteMasivo) bloquearLotePorReglaCliente = true;
    registrar(code, "PASSED", {
      detalle: `Regla del cliente "${regla.nombre}" aplicada (${regla.criterioTipo} = ${regla.criterioValor}).`,
      fundamento,
    });
  });

  // Cálculo final del dictamen e importes
  let status: EstadoDeducibilidadExtendido;
  let deductibleAmount = 0;
  let nonDeductibleAmount = 0;
  let ivaAccreditable = 0;
  let ivaNonAccreditable = 0;
  let ivaDiferidoPpd = 0;

  if (criticasFallidas.size > 0) {
    status = "NO_DEDUCTIBLE";
    deductibleAmount = 0;
    nonDeductibleAmount = subtotal;
    ivaAccreditable = 0;
    ivaNonAccreditable = iva;
  } else if (observadasFallidas.size > 0) {
    status = "OBSERVADO";
    deductibleAmount = 0;
    nonDeductibleAmount = 0;
    ivaAccreditable = 0;
    ivaNonAccreditable = 0;
    if (ppdSinRep) {
      ivaDiferidoPpd = r2(iva * ratioIvaPorcentaje);
    }
  } else if (ratioDeducible < 1) {
    status = "PARCIALMENTE_DEDUCIBLE";
    deductibleAmount = r2(subtotal * ratioDeducible);
    nonDeductibleAmount = r2(subtotal - deductibleAmount);
    const ivaProp = r2(iva * ratioIvaPorcentaje);
    ivaNonAccreditable = r2(iva - ivaProp);
    if (ppdSinRep) {
      ivaAccreditable = 0;
      ivaDiferidoPpd = ivaProp;
    } else {
      ivaAccreditable = ivaProp;
    }
  } else {
    status = "DEDUCTIBLE";
    deductibleAmount = subtotal;
    nonDeductibleAmount = 0;
    if (ppdSinRep) {
      ivaAccreditable = 0;
      ivaNonAccreditable = 0;
      ivaDiferidoPpd = iva;
    } else {
      ivaAccreditable = iva;
      ivaNonAccreditable = 0;
    }
  }

  // R029 — Prorrateo de IVA por proporción de actividades gravadas/exentas del cliente (Art. 5 V LIVA)
  const pctAcredIvaCliente = politicaCliente?.porcentajeAcreditamientoIva ?? 100;
  if (
    pctAcredIvaCliente < 100 &&
    (status === "DEDUCTIBLE" || status === "PARCIALMENTE_DEDUCIBLE" || ppdSinRep) &&
    (ivaAccreditable > 0 || ivaDiferidoPpd > 0)
  ) {
    const factorIvaCliente = Math.max(0, Math.min(1, pctAcredIvaCliente / 100));
    if (ivaAccreditable > 0) {
      const nuevoAcred = r2(ivaAccreditable * factorIvaCliente);
      ivaNonAccreditable = r2(ivaNonAccreditable + (ivaAccreditable - nuevoAcred));
      ivaAccreditable = nuevoAcred;
    }
    if (ivaDiferidoPpd > 0) {
      const nuevoDif = r2(ivaDiferidoPpd * factorIvaCliente);
      ivaNonAccreditable = r2(ivaNonAccreditable + (ivaDiferidoPpd - nuevoDif));
      ivaDiferidoPpd = nuevoDif;
    }
    registrar("R029", "WARNING", {
      detalle: `Prorrateo de IVA del cliente al ${pctAcredIvaCliente}% (Art. 5, fracc. V LIVA): IVA no acreditable enviado al costo/gasto ($${ivaNonAccreditable.toFixed(2)}).`,
      fundamento: "Art. 5, fracc. V LIVA",
      accion:
        "Registrar la proporción no acreditable del IVA como gasto deducible o costo según corresponda.",
    });
  }

  const porcentajeDeducible =
    status === "NO_DEDUCTIBLE" || status === "OBSERVADO" ? 0 : r2(ratioDeducible * 100);

  if (status === "DEDUCTIBLE" || status === "PARCIALMENTE_DEDUCIBLE") {
    rules.push({
      code: "R014",
      result: ivaAccreditable > 0 ? "PASSED" : ppdSinRep ? "WARNING" : "PASSED",
      detalle: ppdSinRep
        ? "IVA acreditable diferido hasta cobro/pago con REP (Art. 5 III LIVA)."
        : `IVA acreditable determinado: $${ivaAccreditable.toFixed(2)}`,
      fundamentoLegal: "Art. 5, fracc. I y III LIVA",
    });
    if (ivaNonAccreditable > 0) {
      rules.push({
        code: "R015",
        result: "WARNING",
        detalle: `IVA no acreditable determinado por límite o prorrateo: $${ivaNonAccreditable.toFixed(2)}`,
        fundamentoLegal: "Art. 5, fracc. I y V LIVA",
      });
    }
  } else if (status === "NO_DEDUCTIBLE") {
    rules.push({
      code: "R015",
      result: "PASSED",
      detalle: "IVA clasificado como no acreditable por gasto no deducible.",
      fundamentoLegal: "Art. 5, fracc. I LIVA",
    });
  }

  const passedCount = rules.filter((r) => r.result === "PASSED").length;
  const score = rules.length === 0 ? 100 : Math.round((passedCount / rules.length) * 100);

  return {
    status,
    score,
    deductibleAmount,
    nonDeductibleAmount,
    ivaAccreditable,
    ivaNonAccreditable,
    ivaDiferidoPpd,
    porcentajeDeducible,
    tipoSupuestoEspecial,
    fundamentosLegales: [...fundamentos],
    accionesCorrectivas: acciones,
    ...(bloquearLotePorReglaCliente ? { bloquearLotePorReglaCliente: true } : {}),
    ...(reglasClienteAplicadas.length > 0 ? { reglasClienteAplicadas } : {}),
    rulesApplied: rules,
    observations,
  };
}
