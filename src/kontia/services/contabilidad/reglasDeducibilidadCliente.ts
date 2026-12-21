/**
 * KONTIA — Reglas y políticas de deducibilidad personalizadas por cliente
 * ---------------------------------------------------------------------------
 * Permite al despacho contable adaptar el motor automático de deducibilidad
 * (R001–R028) a la realidad fiscal y operativa de cada empresa cliente
 * (`legal_entity_id`) sin comprometer los candados legales obligatorios de
 * LISR, LIVA y CFF.
 *
 * Alcance por cliente:
 *  1. Política fiscal general del cliente:
 *     - Acumulación / flujo de efectivo para ISR en PPD sin REP (ej. SC, RESICO, PF).
 *     - Proporción de acreditamiento de IVA (Art. 5, fracc. V LIVA para clientes
 *       con actos gravados y exentos).
 *     - Flotilla eléctrica/híbrida por defecto ($250,000 compra / $285 día).
 *     - Restaurantes tratados como viáticos > 50 km por defecto (sujeto a expediente).
 *     - Tope interno de caja chica y escalado estricto de retenciones PF → PM.
 *  2. Reglas personalizadas por proveedor (RFC), ClaveProdServ, UsoCFDI,
 *     FormaPago o palabra clave en concepto.
 */

export type ModoFlujoEfectivoCliente = "automatico" | "general_devengado" | "flujo_efectivo";

export type CriterioReglaPersonalizada =
  "rfc_emisor" | "clave_prodserv" | "uso_cfdi" | "forma_pago" | "concepto_texto";

export type AccionReglaPersonalizada =
  "DEDUCTIBLE_100" | "PARCIALMENTE_DEDUCIBLE" | "OBSERVADO" | "NO_DEDUCTIBLE";

export interface PoliticaDeducibilidadCliente {
  modoFlujoEfectivo: ModoFlujoEfectivoCliente;
  /** Porcentaje acreditable de IVA (Art. 5 V LIVA) para clientes con actividades mixtas (0-100). */
  porcentajeAcreditamientoIva: number;
  /** Si true, vehículos del cliente usan por defecto topes de eléctrico/híbrido ($250k / $285 día). */
  vehiculoElectricoOHibridoPorDefecto: boolean;
  /** Si true, consumos de alimentos se evalúan bajo supuesto de viático > 50 km (requiere expediente). */
  tratarRestaurantesComoViaticoPorDefecto: boolean;
  /** Tope interno opcional por comprobante para movimientos marcados en caja chica. */
  topeCajaChicaMxn: number | null;
  /** Si true, la omisión de retención PF → PM bloquea el dictamen como NO_DEDUCTIBLE hasta refacturar. */
  bloquearSinRetencionPfPm: boolean;
}

export interface ReglaPersonalizadaDeducibilidad {
  id: string;
  nombre: string;
  criterioTipo: CriterioReglaPersonalizada;
  criterioValor: string;
  accion: AccionReglaPersonalizada;
  /** Porcentaje deducible en ISR (0-100) cuando la acción es PARCIALMENTE_DEDUCIBLE. */
  porcentajeDeducible: number;
  /** Si true, en deducción parcial el IVA acreditable también se prorratea al porcentaje. */
  aplicaIvaProporcional: boolean;
  /** Si true, los CFDIs que coincidan requieren revisión individual y bloquean lotes masivos. */
  bloquearLoteMasivo: boolean;
  fundamentoONota: string;
  activa: boolean;
  creadoEn: string;
  actualizadoEn: string;
}

export interface ConfigReglasDeducibilidadCliente {
  organizationId: string;
  legalEntityId: string;
  politica: PoliticaDeducibilidadCliente;
  reglas: ReglaPersonalizadaDeducibilidad[];
  actualizadoEn: string;
  actualizadoPor: string | null;
}

export interface PlantillaReglaDespacho {
  id: string;
  etiqueta: string;
  descripcion: string;
  regla: Omit<ReglaPersonalizadaDeducibilidad, "id" | "creadoEn" | "actualizadoEn">;
}

export const POLITICA_DEDUCIBILIDAD_DEFAULT: PoliticaDeducibilidadCliente = {
  modoFlujoEfectivo: "automatico",
  porcentajeAcreditamientoIva: 100,
  vehiculoElectricoOHibridoPorDefecto: false,
  tratarRestaurantesComoViaticoPorDefecto: false,
  topeCajaChicaMxn: null,
  bloquearSinRetencionPfPm: false,
};

export function crearConfigDeducibilidadDefault(
  organizationId: string,
  legalEntityId: string,
): ConfigReglasDeducibilidadCliente {
  return {
    organizationId: organizationId.trim(),
    legalEntityId: legalEntityId.trim(),
    politica: { ...POLITICA_DEDUCIBILIDAD_DEFAULT },
    reglas: [],
    actualizadoEn: new Date().toISOString(),
    actualizadoPor: null,
  };
}

export const PLANTILLAS_REGLAS_DESPACHO: PlantillaReglaDespacho[] = [
  {
    id: "tpl_no_indispensable_rfc",
    etiqueta: "Proveedor no indispensable",
    descripcion: "Marca un RFC emisor específico como No Deducible por no corresponder al giro.",
    regla: {
      nombre: "Proveedor ajeno al objeto social",
      criterioTipo: "rfc_emisor",
      criterioValor: "",
      accion: "NO_DEDUCTIBLE",
      porcentajeDeducible: 0,
      aplicaIvaProporcional: true,
      bloquearLoteMasivo: true,
      fundamentoONota:
        "Art. 27, fracc. I LISR — Gasto no estrictamente indispensable para el giro.",
      activa: true,
    },
  },
  {
    id: "tpl_materialidad_servicios",
    etiqueta: "Materialidad consultoría (8010)",
    descripcion: "Deja en OBSERVADO cualquier servicio de consultoría para recabar entregables.",
    regla: {
      nombre: "Validar materialidad en servicios de consultoría",
      criterioTipo: "clave_prodserv",
      criterioValor: "8010",
      accion: "OBSERVADO",
      porcentajeDeducible: 0,
      aplicaIvaProporcional: true,
      bloquearLoteMasivo: true,
      fundamentoONota:
        "Política de materialidad del despacho — Adjuntar contrato, cotización y entregables.",
      activa: true,
    },
  },
  {
    id: "tpl_deduccion_parcial_50",
    etiqueta: "Gasto compartido al 50%",
    descripcion: "Aplica 50% deducible e IVA proporcional a una ClaveProdServ o concepto mixto.",
    regla: {
      nombre: "Uso mixto autorizado al 50%",
      criterioTipo: "clave_prodserv",
      criterioValor: "7818",
      accion: "PARCIALMENTE_DEDUCIBLE",
      porcentajeDeducible: 50,
      aplicaIvaProporcional: true,
      bloquearLoteMasivo: true,
      fundamentoONota:
        "Política interna del cliente — Deducción e IVA acreditable limitados al 50% por uso compartido.",
      activa: true,
    },
  },
  {
    id: "tpl_uso_cfdi_g03_autorizado",
    etiqueta: "Validar UsoCFDI G03 operativo",
    descripcion: "Documenta criterio aprobado para gastos operativos estándar con UsoCFDI G03.",
    regla: {
      nombre: "Gastos generales G03 autorizados",
      criterioTipo: "uso_cfdi",
      criterioValor: "G03",
      accion: "DEDUCTIBLE_100",
      porcentajeDeducible: 100,
      aplicaIvaProporcional: true,
      bloquearLoteMasivo: false,
      fundamentoONota:
        "Criterio fiscal del despacho — Sujeto a cumplimiento previo de candados SAT/LISR.",
      activa: true,
    },
  },
];

export function sanitizarPoliticaDeducibilidad(raw: unknown): PoliticaDeducibilidadCliente {
  if (!raw || typeof raw !== "object") {
    return { ...POLITICA_DEDUCIBILIDAD_DEFAULT };
  }
  const obj = raw as Record<string, unknown>;
  const modoRaw = String(obj["modoFlujoEfectivo"] ?? "automatico").trim();
  const modoFlujoEfectivo: ModoFlujoEfectivoCliente =
    modoRaw === "general_devengado" || modoRaw === "flujo_efectivo" ? modoRaw : "automatico";

  const pctNum = Number(obj["porcentajeAcreditamientoIva"]);
  const porcentajeAcreditamientoIva = Number.isFinite(pctNum)
    ? Math.max(0, Math.min(100, Math.round(pctNum * 100) / 100))
    : 100;

  const topeRaw = obj["topeCajaChicaMxn"];
  let topeCajaChicaMxn: number | null = null;
  if (topeRaw !== null && topeRaw !== undefined && topeRaw !== "") {
    const parsed = Number(topeRaw);
    if (Number.isFinite(parsed) && parsed > 0) {
      topeCajaChicaMxn = Math.round(parsed * 100) / 100;
    }
  }

  return {
    modoFlujoEfectivo,
    porcentajeAcreditamientoIva,
    vehiculoElectricoOHibridoPorDefecto: obj["vehiculoElectricoOHibridoPorDefecto"] === true,
    tratarRestaurantesComoViaticoPorDefecto:
      obj["tratarRestaurantesComoViaticoPorDefecto"] === true,
    topeCajaChicaMxn,
    bloquearSinRetencionPfPm: obj["bloquearSinRetencionPfPm"] === true,
  };
}

export function normalizarCriterioValor(tipo: CriterioReglaPersonalizada, valor: string): string {
  const clean = valor.trim();
  if (tipo === "rfc_emisor" || tipo === "uso_cfdi") {
    return clean.toUpperCase();
  }
  if (tipo === "clave_prodserv") {
    return clean.replace(/\s+/g, "");
  }
  if (tipo === "forma_pago") {
    return clean.replace(/\D/g, "").padStart(2, "0").slice(0, 2);
  }
  return clean.toLowerCase();
}

export function validarReglaPersonalizada(
  regla: Partial<ReglaPersonalizadaDeducibilidad>,
): string | null {
  const nombre = String(regla.nombre ?? "").trim();
  if (nombre.length < 3) {
    return "El nombre de la regla debe tener al menos 3 caracteres.";
  }
  const tipo = regla.criterioTipo;
  if (
    tipo !== "rfc_emisor" &&
    tipo !== "clave_prodserv" &&
    tipo !== "uso_cfdi" &&
    tipo !== "forma_pago" &&
    tipo !== "concepto_texto"
  ) {
    return "Selecciona un criterio de evaluación válido.";
  }
  const valor = normalizarCriterioValor(tipo, String(regla.criterioValor ?? ""));
  if (!valor) {
    return "Captura el valor del criterio (ej. RFC, ClaveProdServ, UsoCFDI o texto).";
  }
  if (tipo === "rfc_emisor" && !/^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(valor)) {
    return "El RFC del emisor debe tener formato válido del SAT (12 o 13 caracteres).";
  }
  if (tipo === "clave_prodserv" && !/^\d{2,8}$/.test(valor)) {
    return "La ClaveProdServ o prefijo debe contener entre 2 y 8 dígitos (ej. 8010 u 80101500).";
  }
  if (tipo === "uso_cfdi" && !/^[A-Z][0-9]{2}$/.test(valor)) {
    return "El UsoCFDI debe seguir el catálogo c_UsoCFDI (ej. G03, I04, D01).";
  }
  if (tipo === "forma_pago" && !/^\d{2}$/.test(valor)) {
    return "La FormaPago debe ser una clave de 2 dígitos (ej. 01, 03, 04, 28).";
  }
  if (tipo === "concepto_texto" && valor.length < 3) {
    return "La palabra o frase del concepto debe tener al menos 3 caracteres.";
  }

  const pct = Number(regla.porcentajeDeducible ?? 0);
  if (
    regla.accion === "PARCIALMENTE_DEDUCIBLE" &&
    (!Number.isFinite(pct) || pct <= 0 || pct >= 100)
  ) {
    return "En deducción parcial el porcentaje debe ser mayor a 0% y menor a 100%.";
  }
  return null;
}

export function sanitizarReglasPersonalizadas(raw: unknown): ReglaPersonalizadaDeducibilidad[] {
  if (!Array.isArray(raw)) return [];
  const ahora = new Date().toISOString();
  const out: ReglaPersonalizadaDeducibilidad[] = [];
  const idsVistos = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const tipo = obj["criterioTipo"] as CriterioReglaPersonalizada;
    const accionRaw = String(obj["accion"] ?? "OBSERVADO");
    const accion: AccionReglaPersonalizada =
      accionRaw === "DEDUCTIBLE_100" ||
      accionRaw === "PARCIALMENTE_DEDUCIBLE" ||
      accionRaw === "OBSERVADO" ||
      accionRaw === "NO_DEDUCTIBLE"
        ? accionRaw
        : "OBSERVADO";

    const porcentajeRaw = Number(obj["porcentajeDeducible"] ?? 100);
    const porcentajeDeducible =
      accion === "DEDUCTIBLE_100"
        ? 100
        : accion === "NO_DEDUCTIBLE" || accion === "OBSERVADO"
          ? 0
          : Number.isFinite(porcentajeRaw)
            ? Math.max(1, Math.min(99, Math.round(porcentajeRaw * 100) / 100))
            : 50;

    const candidata: ReglaPersonalizadaDeducibilidad = {
      id:
        typeof obj["id"] === "string" && obj["id"].trim()
          ? obj["id"].trim().slice(0, 64)
          : `regla-${out.length + 1}-${Date.now()}`,
      nombre: String(obj["nombre"] ?? "")
        .trim()
        .slice(0, 120),
      criterioTipo: tipo,
      criterioValor: normalizarCriterioValor(tipo, String(obj["criterioValor"] ?? "")),
      accion,
      porcentajeDeducible,
      aplicaIvaProporcional: obj["aplicaIvaProporcional"] !== false,
      bloquearLoteMasivo:
        obj["bloquearLoteMasivo"] !== undefined
          ? obj["bloquearLoteMasivo"] === true
          : accion !== "DEDUCTIBLE_100",
      fundamentoONota: String(obj["fundamentoONota"] ?? "")
        .trim()
        .slice(0, 300),
      activa: obj["activa"] !== false,
      creadoEn: typeof obj["creadoEn"] === "string" ? obj["creadoEn"] : ahora,
      actualizadoEn: typeof obj["actualizadoEn"] === "string" ? obj["actualizadoEn"] : ahora,
    };

    if (validarReglaPersonalizada(candidata) !== null) continue;
    if (idsVistos.has(candidata.id)) continue;
    idsVistos.add(candidata.id);
    out.push(candidata);
    if (out.length >= 100) break;
  }

  return out;
}

export function sanitizarConfigDeducibilidadCliente(params: {
  organizationId: string;
  legalEntityId: string;
  raw: unknown;
  actualizadoPor?: string | null;
}): ConfigReglasDeducibilidadCliente {
  const obj =
    params.raw && typeof params.raw === "object" ? (params.raw as Record<string, unknown>) : {};
  return {
    organizationId: params.organizationId.trim(),
    legalEntityId: params.legalEntityId.trim(),
    politica: sanitizarPoliticaDeducibilidad(obj["politica"]),
    reglas: sanitizarReglasPersonalizadas(obj["reglas"]),
    actualizadoEn: new Date().toISOString(),
    actualizadoPor:
      params.actualizadoPor ??
      (typeof obj["actualizadoPor"] === "string" ? obj["actualizadoPor"] : null),
  };
}

export function coincideReglaPersonalizada(
  regla: ReglaPersonalizadaDeducibilidad,
  datos: {
    rfcEmisor: string;
    usoCfdi?: string | null | undefined;
    paymentForm?: string | null | undefined;
    conceptos?:
      | Array<{
          claveProdServ?: string | null | undefined;
          descripcion?: string | null | undefined;
        }>
      | undefined;
  },
): boolean {
  if (!regla.activa) return false;
  const valor = normalizarCriterioValor(regla.criterioTipo, regla.criterioValor);
  if (!valor) return false;

  switch (regla.criterioTipo) {
    case "rfc_emisor":
      return (
        String(datos.rfcEmisor ?? "")
          .trim()
          .toUpperCase() === valor
      );
    case "uso_cfdi":
      return (
        String(datos.usoCfdi ?? "")
          .trim()
          .toUpperCase() === valor
      );
    case "forma_pago": {
      const fp = String(datos.paymentForm ?? "").trim();
      const normFp = /^\d+$/.test(fp) ? fp.padStart(2, "0") : fp;
      return normFp === valor;
    }
    case "clave_prodserv":
      return (datos.conceptos ?? []).some((c) => {
        const clave = String(c.claveProdServ ?? "").trim();
        return clave !== "" && clave.startsWith(valor);
      });
    case "concepto_texto":
      return (datos.conceptos ?? []).some((c) =>
        String(c.descripcion ?? "")
          .toLowerCase()
          .includes(valor),
      );
    default:
      return false;
  }
}
