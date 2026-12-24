/**
 * KONTIA — Pre-validador Fiscal Profundo para DIOT (2025 · 54 campos) y Anexo 24 (XML 1.3)
 * ---------------------------------------------------------------------------
 * Realiza una auditoría previa a la generación o presentación en el portal del SAT
 * para que el despacho contable detecte bloqueos estructurales, descuadres contables,
 * pólizas en borrador, falta de código agrupador SAT, notas de crédito sin relación,
 * pagos en efectivo > $2,000 MXN y proveedores en el Art. 69-B del CFF antes de timbrar
 * o cargar archivos al SAT.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { NATURALEZA_POR_TIPO, validarRfc } from "@/kontia/services/anexo24Service";
import {
  conCompatSatPolizaType,
  resolverSatPolizaTypeOpcional,
} from "@/kontia/services/contabilidad/journalPolizaCompat";
import {
  prepararPaquete,
  centavosExactos,
  type SnapshotContable,
  type TipoArchivoSat,
} from "@/kontia/services/contabilidad/paqueteAnexo24";
import {
  construirDiot,
  generarTxtDiot,
  resumenDiot,
  validarArchivoDiot,
  validarTxtDiot,
  type CfdiParaDiot,
  type FilaDiot,
  type ResultadoValidacionTxt,
} from "@/kontia/services/diotService";
import {
  ejecutarVerificacionContribuyentesSat,
  type VerificacionSatContribuyente,
} from "@/kontia/server/satContribuyenteApi";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, "public", any>;

export type ModuloPreValidacion = "anexo24" | "diot" | "cruce_fiscal";
export type SeveridadHallazgo = "bloqueante" | "advertencia" | "informativo";
export type EstadoGlobalPreValidacion = "listo_para_sat" | "con_advertencias" | "bloqueado";

export interface HallazgoPreValidacion {
  id: string;
  modulo: ModuloPreValidacion;
  severidad: SeveridadHallazgo;
  codigo: string;
  titulo: string;
  detalle: string;
  referencia?: string | undefined;
  montoRiesgoMxn?: number | undefined;
  accionSugerida: string;
}

export interface ProveedorDiotPreValidado {
  rfc: string;
  nombre: string;
  tipoTercero: string;
  tipoOperacion: string;
  base16: number;
  iva16Acreditable: number;
  base0: number;
  baseNoClasificada: number;
  retIvaRetenido: number;
  retIsrRetenido: number;
  notasNetea: number;
  pagosPpd: number;
  estatus69b:
    | "sin_antecedentes"
    | "definitivo"
    | "presunto"
    | "desvirtuado"
    | "sentencia_favorable"
    | "no_verificado";
  etiqueta69b: string;
  semaforo69b: "cumple" | "precaucion" | "bloqueado";
  advertencias: string[];
}

export interface EstadoArchivoAnexo24 {
  tipo: TipoArchivoSat;
  nombreArchivo: string;
  listo: boolean;
  advertencias: string[];
}

export interface PreValidacionInput {
  organizationId: string;
  legalEntityId: string;
  entidadRfc: string;
  entidadNombre: string;
  regimen?: string | undefined;
  periodo: string; // YYYY-MM
  tiposAnexo24: TipoArchivoSat[];
  tipoSolicitud?: "AF" | "FC" | "DE" | "CO" | undefined;
  numOrden?: string | undefined;
  numTramite?: string | undefined;
  fechaModificacion?: string | undefined;
  accounts: Array<{
    id: string;
    account_code: string;
    account_name: string;
    account_type: string;
    sat_grouping_code: string | null;
    parent_account_id?: string | null;
    tax_role?: string | null;
    is_active?: boolean;
  }>;
  entries: Array<{
    id: string;
    entry_date: string;
    entry_number: number;
    sat_poliza_type: string | null;
    concept: string;
    status: string;
  }>;
  lines: Array<{
    journal_entry_id: string;
    line_number: number;
    account_id: string;
    debit: string | number;
    credit: string | number;
    concept?: string | null;
    uuid_cfdi?: string | null;
    rfc?: string | null;
  }>;
  cfdis: Array<{
    id?: string;
    uuid: string;
    cfdi_type: string;
    sat_status: string;
    issue_date: string;
    issuer_rfc: string;
    issuer_name: string;
    receiver_rfc: string;
    subtotal_amount: number;
    discount_amount?: number;
    ieps_amount?: number;
    iva_base?: number | null;
    iva_amount: number;
    ret_iva?: number;
    ret_isr?: number;
    total_amount: number;
    currency: string;
    payment_method?: string | null;
    payment_form?: string | null;
    relacionados?: string[];
  }>;
}

export interface ResultadoPreValidacionFiscal {
  ok: boolean;
  ejecutadoEn: string;
  duracionMs: number;
  organizationId: string;
  legalEntityId: string;
  entidadRfc: string;
  entidadNombre: string;
  periodo: string;
  estadoGlobal: EstadoGlobalPreValidacion;
  resumen: {
    bloqueantes: number;
    advertencias: number;
    informativos: number;
    anexo24Listo: boolean;
    diotListo: boolean;
    cuentasTotales: number;
    cuentasSinAgrupador: number;
    polizasContabilizadas: number;
    polizasBorrador: number;
    balanzaCuadra: boolean;
    diferenciaBalanzaMxn: number;
    diotProveedores: number;
    diotBase16Mxn: number;
    diotIvaAcreditableMxn: number;
    diotRetIvaMxn: number;
    diotRetIsrExcluidoMxn: number;
    ivaContablePeriodoMxn: number | null;
    proveedores69bDefinitivos: number;
    proveedores69bPresuntos: number;
    ivaRiesgo69bMxn: number;
    efectivoMayor2000Count: number;
  };
  archivosAnexo24: EstadoArchivoAnexo24[];
  proveedoresDiot: ProveedorDiotPreValidado[];
  hallazgos: HallazgoPreValidacion[];
  txtDiotGenerado: string | null;
  advertenciaFuente69b?: string | undefined;
}

export interface ResultadoValidacionTxtDiotCon69b extends ResultadoValidacionTxt {
  nombreArchivo: string;
  proveedoresDefinitivos69b: number;
  proveedoresPresuntos69b: number;
  ivaEnRiesgo69bMxn: number;
  proveedores: Array<{
    fila: number;
    rfc: string;
    tipoTercero: string;
    tipoOperacion: string;
    base16: number;
    iva16: number;
    retIva: number;
    base0: number;
    estatus69b: string;
    semaforo69b: "cumple" | "precaucion" | "bloqueado";
    erroresFila: string[];
  }>;
}

const MAX_ITEMS_FALLBACK = 2500;
const REGEX_NUM_ORDEN = /^[A-Z]{3}\d{7}\/\d{2}$/;
const REGEX_NUM_TRAMITE = /^[A-Z]{2}\d{12}$/;
const REGEX_PERIODO = /^\d{4}-(0[1-9]|1[0-2])$/;
const REGEX_COD_AGRUP = /^\d{3}(?:\.\d{2})?$/;

const redondear2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

function leerSupabaseEnv(): { url: string; anonKey: string; serviceKey: string } {
  const url = process.env["VITE_SUPABASE_URL"] ?? process.env["SUPABASE_URL"] ?? "";
  const anonKey =
    process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ??
    process.env["VITE_SUPABASE_ANON_KEY"] ??
    process.env["SUPABASE_ANON_KEY"] ??
    "";
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"] ?? "";
  return { url, anonKey, serviceKey };
}

function crearClienteUserSupabase(
  url: string,
  key: string,
  accessToken: string,
): AnySupabaseClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createClient<any>(url, key, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function obtenerSupabaseAdminOpcional(): Promise<AnySupabaseClient | null> {
  const { url, serviceKey } = leerSupabaseEnv();
  if (!url || !serviceKey) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return createClient<any>(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function responderJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function rangoMes(periodo: string): { desde: string; hasta: string; anio: number; mes: string } {
  const anio = Number(periodo.slice(0, 4));
  const mesNum = Number(periodo.slice(5, 7));
  const mes = String(mesNum).padStart(2, "0");
  const ultimoDia = new Date(Date.UTC(anio, mesNum, 0)).getUTCDate();
  return {
    desde: `${anio}-${mes}-01`,
    hasta: `${anio}-${mes}-${String(ultimoDia).padStart(2, "0")}`,
    anio,
    mes,
  };
}

function esCuentaIvaAcreditable(cuenta: PreValidacionInput["accounts"][number]): boolean {
  const role = String(cuenta.tax_role ?? "").toLowerCase();
  const agrup = String(cuenta.sat_grouping_code ?? "").trim();
  const nombre = String(cuenta.account_name ?? "").toLowerCase();
  if (role.includes("iva") && (role.includes("acredit") || role.includes("favor"))) return true;
  if (agrup.startsWith("118") || agrup.startsWith("119")) return true;
  return /iva\s+(?:acreditable|por\s+acreditar|pagado)/i.test(nombre);
}

/**
 * Motor puro de pre-validación DIOT + Anexo 24 + Art. 69-B SAT.
 */
export function evaluarPreValidacionDiotAnexo24(
  input: PreValidacionInput,
  opciones?: {
    estados69bPorRfc?: Map<string, VerificacionSatContribuyente>;
    advertenciaFuente69b?: string | undefined;
  },
): ResultadoPreValidacionFiscal {
  const inicioMs = Date.now();
  const ejecutadoEn = new Date(inicioMs).toISOString();
  const hallazgos: HallazgoPreValidacion[] = [];
  let seq = 1;
  const agregar = (h: Omit<HallazgoPreValidacion, "id">) => {
    hallazgos.push({ ...h, id: `pv-${seq++}` });
  };

  const rfcEntidad = String(input.entidadRfc ?? "")
    .trim()
    .toUpperCase();
  const periodoValido = REGEX_PERIODO.test(input.periodo);
  if (!periodoValido) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "PERIODO_INVALIDO",
      titulo: "Período fiscal con formato inválido",
      detalle: `El período «${input.periodo}» no cumple con el formato YYYY-MM.`,
      accionSugerida: "Selecciona un período mensual válido (AAAA-MM).",
    });
  }

  if (!validarRfc(rfcEntidad)) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "ENTIDAD_RFC_INVALIDO",
      titulo: "RFC de la empresa inválido ante el SAT",
      detalle: `El RFC «${rfcEntidad || "(vacío)"}» no supera la estructura oficial del SAT para Anexo 24 y DIOT.`,
      accionSugerida: "Corrige el RFC de la entidad legal antes de generar XML o TXT.",
    });
  }

  const tiposSolicitados: TipoArchivoSat[] =
    input.tiposAnexo24.length > 0 ? [...new Set(input.tiposAnexo24)] : ["CT", "BN"];
  const { desde, hasta, anio, mes } = periodoValido
    ? rangoMes(input.periodo)
    : { desde: "2026-01-01", hasta: "2026-01-31", anio: 2026, mes: "01" };

  // =========================================================================
  // 1. AUDITORÍA ANEXO 24 — CATÁLOGO DE CUENTAS (CT)
  // =========================================================================
  const cuentasActivas = input.accounts.filter((a) => a.is_active !== false);
  const cuentaPorId = new Map(input.accounts.map((a) => [a.id, a]));
  const codigosVistos = new Map<string, number>();
  let cuentasSinAgrupador = 0;
  let cuentasSinNaturaleza = 0;
  const agrupadorInvalidoCodigos: string[] = [];

  if (cuentasActivas.length === 0) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_SIN_CUENTAS",
      titulo: "Catálogo de cuentas vacío",
      detalle:
        "No hay cuentas contables activas registradas para generar el archivo CT ni mapear la balanza.",
      accionSugerida: "Importa o crea el catálogo de cuentas con código agrupador SAT.",
    });
  }

  for (const c of cuentasActivas) {
    const code = String(c.account_code ?? "").trim();
    codigosVistos.set(code, (codigosVistos.get(code) ?? 0) + 1);
    const agrup = String(c.sat_grouping_code ?? "").trim();
    if (!agrup) {
      cuentasSinAgrupador += 1;
    } else if (!REGEX_COD_AGRUP.test(agrup)) {
      agrupadorInvalidoCodigos.push(`${code} (${agrup})`);
    }
    if (!NATURALEZA_POR_TIPO[String(c.account_type ?? "")]) {
      cuentasSinNaturaleza += 1;
    }
  }

  const duplicadas = [...codigosVistos.entries()].filter(([, n]) => n > 1).map(([cod]) => cod);
  if (duplicadas.length > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_CUENTAS_DUPLICADAS",
      titulo: `${duplicadas.length} código(s) de cuenta duplicado(s)`,
      detalle: `El XSD CatalogoCuentas_1_3 exige NumCta único. Duplicados detectados: ${duplicadas.slice(0, 6).join(", ")}.`,
      referencia: duplicadas[0],
      accionSugerida: "Unifica o renombra las cuentas con código repetido.",
    });
  }

  if (cuentasSinAgrupador > 0) {
    const ejemplos = cuentasActivas
      .filter((c) => !String(c.sat_grouping_code ?? "").trim())
      .slice(0, 5)
      .map((c) => `${c.account_code} ${c.account_name}`)
      .join(", ");
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_FALTA_COD_AGRUP",
      titulo: `${cuentasSinAgrupador} cuenta(s) sin código agrupador SAT (CodAgrup)`,
      detalle: `El Anexo 24 rechaza cuentas sin CodAgrup. Ejemplos: ${ejemplos}.`,
      accionSugerida: "Asigna el Código Agrupador del SAT en el catálogo de cuentas.",
    });
  }

  if (agrupadorInvalidoCodigos.length > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "advertencia",
      codigo: "A24_COD_AGRUP_FORMATO",
      titulo: `${agrupadorInvalidoCodigos.length} cuenta(s) con formato de código agrupador atípico`,
      detalle: `Verifica contra el Anexo 24 oficial (ej. 101.01): ${agrupadorInvalidoCodigos.slice(0, 5).join(", ")}.`,
      accionSugerida: "Valida el código agrupador contra el catálogo vigente del SAT.",
    });
  }

  if (cuentasSinNaturaleza > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_SIN_NATURALEZA",
      titulo: `${cuentasSinNaturaleza} cuenta(s) sin naturaleza contable (D/A)`,
      detalle:
        "El tipo de cuenta no corresponde a activo, pasivo, capital, ingreso, costo o gasto.",
      accionSugerida:
        "Actualiza account_type para derivar correctamente naturaleza Deudora (D) o Acreedora (A).",
    });
  }

  // Jerarquía contable: padre inexistente o ciclos
  let erroresJerarquia = 0;
  const verificarJerarquia = (id: string, visitados = new Set<string>()): boolean => {
    if (visitados.has(id)) return false;
    visitados.add(id);
    const cuenta = cuentaPorId.get(id);
    if (!cuenta) return false;
    if (!cuenta.parent_account_id) return true;
    return verificarJerarquia(cuenta.parent_account_id, visitados);
  };
  for (const c of cuentasActivas) {
    if (!verificarJerarquia(c.id)) {
      erroresJerarquia += 1;
    }
  }
  if (erroresJerarquia > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_JERARQUIA_INVALIDA",
      titulo: `${erroresJerarquia} cuenta(s) con ciclo o cuenta padre inexistente`,
      detalle:
        "Existen subcuentas cuya jerarquía forma un ciclo o apunta a un parent_account_id inexistente.",
      accionSugerida: "Corrige la cuenta padre (parent_account_id) en el catálogo.",
    });
  }

  // =========================================================================
  // 2. AUDITORÍA ANEXO 24 — PÓLIZAS, BALANZA Y SOLICITUD SAT
  // =========================================================================
  const polizasPeriodo = input.entries.filter((e) => {
    const f = String(e.entry_date ?? "").slice(0, 10);
    return f >= desde && f <= hasta;
  });
  const polizasBorrador = polizasPeriodo.filter((e) => String(e.status).toLowerCase() !== "posted");
  const polizasContabilizadas = polizasPeriodo.filter(
    (e) => String(e.status).toLowerCase() === "posted",
  );

  if (polizasBorrador.length > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "advertencia",
      codigo: "A24_POLIZAS_BORRADOR",
      titulo: `${polizasBorrador.length} póliza(s) en borrador o sin contabilizar en ${input.periodo}`,
      detalle:
        "Las pólizas no contabilizadas (draft) se excluyen automáticamente del Anexo 24 (BN/PL/XC) y generan diferencias contra la DIOT.",
      accionSugerida:
        "Revisa, aprueba y contabiliza los borradores pendientes antes de generar el paquete.",
    });
  }

  const lineasPorPoliza = new Map<string, PreValidacionInput["lines"]>();
  for (const l of input.lines) {
    const arr = lineasPorPoliza.get(l.journal_entry_id) ?? [];
    arr.push(l);
    lineasPorPoliza.set(l.journal_entry_id, arr);
  }

  const cfdiPorUuid = new Map(
    input.cfdis.map((c) => [
      String(c.uuid ?? "")
        .trim()
        .toUpperCase(),
      c,
    ]),
  );

  let totalDebeCents = 0n;
  let totalHaberCents = 0n;
  let polizasDescuadradas = 0;
  let lineasInvalidas = 0;
  let cfdisSoporteFaltantes = 0;
  let cfdisSoporteCancelados = 0;

  for (const pol of polizasContabilizadas) {
    const partidas = lineasPorPoliza.get(pol.id) ?? [];
    let debePol = 0n;
    let haberPol = 0n;

    for (const p of partidas) {
      if (!cuentaPorId.has(p.account_id)) {
        lineasInvalidas += 1;
      }
      try {
        const dCents = BigInt(centavosExactos(p.debit ?? 0));
        const hCents = BigInt(centavosExactos(p.credit ?? 0));
        if (
          dCents < 0n ||
          hCents < 0n ||
          (dCents > 0n && hCents > 0n) ||
          (dCents === 0n && hCents === 0n)
        ) {
          lineasInvalidas += 1;
        }
        debePol += dCents;
        haberPol += hCents;
      } catch {
        lineasInvalidas += 1;
      }

      const uuidCfdi = String(p.uuid_cfdi ?? "")
        .trim()
        .toUpperCase();
      if (uuidCfdi) {
        const doc = cfdiPorUuid.get(uuidCfdi);
        if (!doc) {
          cfdisSoporteFaltantes += 1;
        } else if (/cancel/i.test(String(doc.sat_status ?? ""))) {
          cfdisSoporteCancelados += 1;
        }
      }
    }

    totalDebeCents += debePol;
    totalHaberCents += haberPol;
    if (partidas.length < 2 || debePol !== haberPol) {
      polizasDescuadradas += 1;
    }
  }

  const diferenciaBalanzaMxn = redondear2(Number(totalDebeCents - totalHaberCents) / 100);
  const balanzaCuadra = totalDebeCents === totalHaberCents;

  if (polizasDescuadradas > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_POLIZAS_DESCUADRADAS",
      titulo: `${polizasDescuadradas} póliza(s) contabilizada(s) descuadrada(s) o con < 2 partidas`,
      detalle: "El SAT rechaza pólizas donde la suma de cargos difiere de la suma de abonos.",
      accionSugerida: "Corrige o revierte con contrapartida las pólizas descuadradas.",
    });
  }

  if (lineasInvalidas > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_LINEAS_INVALIDAS",
      titulo: `${lineasInvalidas} partida(s) contable(s) con importe inválido o cuenta inexistente`,
      detalle:
        "Se detectaron partidas en cero, con debe y haber simultáneos o con account_id inexistente.",
      accionSugerida: "Depura las partidas inválidas en las pólizas del período.",
    });
  }

  if (!balanzaCuadra) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_BALANZA_DESCUADRADA",
      titulo: `Balanza de comprobación descuadrada (diferencia ${diferenciaBalanzaMxn.toFixed(2)} MXN)`,
      detalle: `Total Debe ${(Number(totalDebeCents) / 100).toFixed(2)} vs Total Haber ${(Number(totalHaberCents) / 100).toFixed(2)}.`,
      montoRiesgoMxn: Math.abs(diferenciaBalanzaMxn),
      accionSugerida: "Cuadra la balanza antes de generar BN/BC.",
    });
  }

  if (cfdisSoporteFaltantes > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_UUID_SOPORTE_AUSENTE",
      titulo: `${cfdisSoporteFaltantes} partida(s) referencian un UUID que no existe en la bóveda CFDI`,
      detalle:
        "El archivo PL (PólizasPeriodo_1_3) requiere el XML soporte en cfdi_documents para CompNal.",
      accionSugerida: "Sincroniza o carga los XML faltantes antes de emitir PL/XF.",
    });
  }

  if (cfdisSoporteCancelados > 0) {
    agregar({
      modulo: "anexo24",
      severidad: "advertencia",
      codigo: "A24_UUID_SOPORTE_CANCELADO",
      titulo: `${cfdisSoporteCancelados} partida(s) contable(s) vinculada(s) a CFDI cancelado en SAT`,
      detalle:
        "Existen pólizas contabilizadas en el período asociadas a CFDIs con estatus cancelado.",
      accionSugerida: "Revisa y revierte las pólizas ligadas a comprobantes cancelados.",
    });
  }

  // Solicitud SAT & Complementaria
  if (
    tiposSolicitados.includes("BC") &&
    !/^\d{4}-\d{2}-\d{2}$/.test(String(input.fechaModificacion ?? ""))
  ) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_BC_FECHA_MODIFICACION",
      titulo: "Balanza complementaria (BC) sin fecha de modificación",
      detalle:
        "El atributo FechaModBal es obligatorio en BalanzaComprobacion_1_3 cuando TipoEnvio = C.",
      accionSugerida: "Captura la fecha de última modificación contable para BC.",
    });
  }

  if (tiposSolicitados.some((t) => t === "PL" || t === "XC" || t === "XF")) {
    const tipoSol = input.tipoSolicitud;
    if (!tipoSol || !["AF", "FC", "DE", "CO"].includes(tipoSol)) {
      agregar({
        modulo: "anexo24",
        severidad: "bloqueante",
        codigo: "A24_SOLICITUD_REQUERIDA",
        titulo: "Tipo de solicitud SAT requerido para PL/XC/XF",
        detalle: "Pólizas y auxiliares requieren indicar TipoSolicitud (AF, FC, DE o CO).",
        accionSugerida: "Selecciona el tipo de solicitud oficial asignado por el SAT.",
      });
    } else if (
      (tipoSol === "AF" || tipoSol === "FC") &&
      !REGEX_NUM_ORDEN.test(String(input.numOrden ?? "").trim())
    ) {
      agregar({
        modulo: "anexo24",
        severidad: "bloqueante",
        codigo: "A24_NUM_ORDEN_INVALIDO",
        titulo: "Número de orden inválido para solicitud AF/FC",
        detalle: `El formato exigido por el XSD del SAT es ABC1234567/12 (valor actual: «${input.numOrden || "vacío"}»).`,
        accionSugerida: "Captura un NumOrden válido (3 letras + 7 dígitos + / + 2 dígitos).",
      });
    } else if (
      (tipoSol === "DE" || tipoSol === "CO") &&
      !REGEX_NUM_TRAMITE.test(String(input.numTramite ?? "").trim())
    ) {
      agregar({
        modulo: "anexo24",
        severidad: "bloqueante",
        codigo: "A24_NUM_TRAMITE_INVALIDO",
        titulo: "Número de trámite inválido para solicitud DE/CO",
        detalle: `El formato exigido por el XSD del SAT es AB123456789012 (valor actual: «${input.numTramite || "vacío"}»).`,
        accionSugerida: "Captura un NumTramite válido (2 letras + 12 dígitos).",
      });
    }
  }

  // Moneda distinta a MXN en CFDIs del período
  const cfdisPeriodo = input.cfdis.filter((c) => {
    const f = String(c.issue_date ?? "").slice(0, 10);
    return f >= desde && f <= hasta;
  });
  const cfdisExtranjerosMoneda = cfdisPeriodo.filter(
    (c) =>
      String(c.currency ?? "MXN")
        .trim()
        .toUpperCase() !== "MXN",
  );
  if (cfdisExtranjerosMoneda.length > 0 && tiposSolicitados.some((t) => t !== "CT")) {
    agregar({
      modulo: "anexo24",
      severidad: "bloqueante",
      codigo: "A24_MONEDA_NO_MXN",
      titulo: `${cfdisExtranjerosMoneda.length} CFDI(s) en moneda distinta a MXN`,
      detalle: `El empaquetador Anexo 24 exige importes convertidos a MXN; UUID ejemplo: ${cfdisExtranjerosMoneda[0]?.uuid}.`,
      accionSugerida: "Verifica el tipo de cambio aplicado en pólizas antes de empaquetar.",
    });
  }

  // Dry-run de prepararPaquete por archivo solicitado (si no faltan datos básicos)
  const archivosAnexo24: EstadoArchivoAnexo24[] = [];
  const snapshot: SnapshotContable = {
    entity: { id: input.legalEntityId, organization_id: input.organizationId, rfc: rfcEntidad },
    period: `${anio}-${mes}-01`,
    version: "1.3",
    accounts: cuentasActivas.map((c) => ({
      id: c.id,
      account_code: c.account_code,
      account_name: c.account_name,
      account_type: c.account_type,
      sat_grouping_code: String(c.sat_grouping_code ?? ""),
      parent_account_id: c.parent_account_id ?? null,
    })),
    entries: polizasContabilizadas.map((e) => ({
      id: e.id,
      entry_date: String(e.entry_date).slice(0, 10),
      entry_number: Number(e.entry_number ?? 0),
      sat_poliza_type: String(e.sat_poliza_type ?? "Dr"),
      concept: String(e.concept ?? ""),
      status: String(e.status),
    })),
    lines: input.lines
      .filter((l) => polizasContabilizadas.some((p) => p.id === l.journal_entry_id))
      .map((l) => ({
        journal_entry_id: l.journal_entry_id,
        line_number: Number(l.line_number ?? 1),
        account_id: l.account_id,
        debit: l.debit,
        credit: l.credit,
        ...(l.concept ? { concept: l.concept } : {}),
        ...(l.uuid_cfdi ? { uuid_cfdi: l.uuid_cfdi } : {}),
        ...(l.rfc ? { rfc: l.rfc } : {}),
      })),
    cfdis: input.cfdis.map((c) => ({
      uuid: c.uuid,
      total_amount: c.total_amount,
      issuer_rfc: c.issuer_rfc,
      receiver_rfc: c.receiver_rfc,
      currency: String(c.currency ?? "MXN"),
    })),
  };

  for (const tipo of tiposSolicitados) {
    const resTipo = prepararPaquete(snapshot, {
      tipos: [tipo],
      ...(input.tipoSolicitud ? { tipoSolicitud: input.tipoSolicitud } : {}),
      ...(input.numOrden ? { numOrden: input.numOrden } : {}),
      ...(input.numTramite ? { numTramite: input.numTramite } : {}),
      ...(input.fechaModificacion ? { fechaModificacion: input.fechaModificacion } : {}),
    });
    const generado = resTipo.archivos[0];
    if (resTipo.errores.length === 0 && generado) {
      archivosAnexo24.push({
        tipo,
        nombreArchivo: generado.nombre,
        listo: true,
        advertencias: generado.advertencias,
      });
    } else {
      archivosAnexo24.push({
        tipo,
        nombreArchivo: `${rfcEntidad || "RFC"}${anio}${mes}${tipo}.xml`,
        listo: false,
        advertencias: resTipo.errores,
      });
      for (const errMsg of resTipo.errores) {
        if (!hallazgos.some((h) => h.detalle.includes(errMsg))) {
          agregar({
            modulo: "anexo24",
            severidad: "bloqueante",
            codigo: `A24_${tipo}_ERROR`,
            titulo: `Archivo ${tipo} bloqueado para generación`,
            detalle: errMsg,
            referencia: tipo,
            accionSugerida: `Resuelve la observación técnica para habilitar ${tipo}.xml.`,
          });
        }
      }
    }
  }

  // =========================================================================
  // 3. AUDITORÍA DIOT (2025 · 54 CAMPOS) + ART. 69-B SAT + CRUCE CONTABLE
  // =========================================================================
  const cfdisRecibidosPeriodo = cfdisPeriodo.filter((c) => {
    const receptor = String(c.receiver_rfc ?? "")
      .trim()
      .toUpperCase();
    const emisor = String(c.issuer_rfc ?? "")
      .trim()
      .toUpperCase();
    return receptor === rfcEntidad || (rfcEntidad !== "" && emisor !== rfcEntidad);
  });

  const canceladosRecibidos = cfdisRecibidosPeriodo.filter(
    (c) => String(c.sat_status ?? "").toLowerCase() !== "vigente",
  );
  if (canceladosRecibidos.length > 0) {
    agregar({
      modulo: "diot",
      severidad: "advertencia",
      codigo: "DIOT_CFDIS_CANCELADOS",
      titulo: `${canceladosRecibidos.length} CFDI recibido(s) no vigente(s) excluido(s) de la DIOT`,
      detalle: `Se omiten automáticamente de la DIOT, pero revisa si sustituyen facturas vigentes o afectan pólizas ya contabilizadas.`,
      montoRiesgoMxn: redondear2(
        canceladosRecibidos.reduce((s, c) => s + Number(c.iva_amount ?? 0), 0),
      ),
      accionSugerida:
        "Confirma en bóveda SAT que no exista IVA acreditado sobre comprobantes cancelados.",
    });
  }

  const notasCreditoSinRelacion = cfdisRecibidosPeriodo.filter(
    (c) =>
      String(c.sat_status ?? "").toLowerCase() === "vigente" &&
      String(c.cfdi_type ?? "").toUpperCase() === "E" &&
      (!c.relacionados || c.relacionados.length === 0),
  );
  if (notasCreditoSinRelacion.length > 0) {
    agregar({
      modulo: "diot",
      severidad: "advertencia",
      codigo: "DIOT_EGRESO_SIN_RELACION",
      titulo: `${notasCreditoSinRelacion.length} nota(s) de crédito (E) sin CfdiRelacionados`,
      detalle: `Por regla fiscal, las notas de crédito sin UUID relacionado no se netean automáticamente en la DIOT (${notasCreditoSinRelacion[0]?.uuid}).`,
      montoRiesgoMxn: redondear2(
        notasCreditoSinRelacion.reduce((s, c) => s + Number(c.iva_amount ?? 0), 0),
      ),
      accionSugerida: "Vincula los UUID relacionados o ajusta el neteo antes de presentar la DIOT.",
    });
  }

  const efectivoAlto = cfdisRecibidosPeriodo.filter(
    (c) =>
      String(c.sat_status ?? "").toLowerCase() === "vigente" &&
      String(c.payment_form ?? "").trim() === "01" &&
      Number(c.total_amount ?? 0) > 2000,
  );
  if (efectivoAlto.length > 0) {
    const ivaEfectivo = redondear2(efectivoAlto.reduce((s, c) => s + Number(c.iva_amount ?? 0), 0));
    agregar({
      modulo: "cruce_fiscal",
      severidad: "advertencia",
      codigo: "DIOT_EFECTIVO_MAYOR_2000",
      titulo: `${efectivoAlto.length} gasto(s) pagado(s) en efectivo > $2,000 MXN (IVA no acreditable)`,
      detalle: `LISR Art. 27 III y LIVA Art. 5 I prohíben deducir y acreditar IVA de erogaciones en efectivo superiores a $2,000 MXN.`,
      montoRiesgoMxn: ivaEfectivo,
      accionSugerida:
        "Reclasifica este IVA como no acreditable en DIOT (campos 36-39) y contabilidad.",
    });
  }

  const paraDiot: CfdiParaDiot[] = cfdisRecibidosPeriodo.map((c) => ({
    uuid: c.uuid,
    tipo: String(c.cfdi_type ?? "I").toUpperCase(),
    estatusSat: String(c.sat_status ?? "vigente").toLowerCase(),
    fecha: String(c.issue_date ?? "").slice(0, 10),
    emisorRfc: String(c.issuer_rfc ?? ""),
    emisorNombre: String(c.issuer_name ?? ""),
    subtotal: Number(c.subtotal_amount ?? 0),
    ...(c.discount_amount != null ? { descuento: Number(c.discount_amount) } : {}),
    ...(c.ieps_amount != null ? { ieps: Number(c.ieps_amount) } : {}),
    ...(c.iva_base != null ? { ivaBase: Number(c.iva_base) } : {}),
    iva: Number(c.iva_amount ?? 0),
    ...(c.ret_iva != null ? { retencionIva: Number(c.ret_iva) } : {}),
    ...(c.ret_isr != null ? { retencionIsr: Number(c.ret_isr) } : {}),
    ...(c.payment_method ? { metodoPago: c.payment_method } : {}),
    ...(c.relacionados ? { relacionados: c.relacionados } : {}),
  }));

  const diotConstruido = construirDiot(paraDiot, { rfcReceptor: rfcEntidad });
  const resumenD = resumenDiot(diotConstruido.filas);
  const validacionDiot = validarArchivoDiot(diotConstruido.filas);

  if (!validacionDiot.valido) {
    for (const errTxt of validacionDiot.errores) {
      agregar({
        modulo: "diot",
        severidad: "bloqueante",
        codigo: "DIOT_ESTRUCTURA_54",
        titulo: "Error estructural en layout DIOT (54 campos)",
        detalle: errTxt,
        accionSugerida:
          "Corrige el RFC, tasa o base del proveedor antes de generar el TXT de carga masiva.",
      });
    }
  }

  if (resumenD.sinClasificar > 0) {
    agregar({
      modulo: "diot",
      severidad: "advertencia",
      codigo: "DIOT_BASE_SIN_CLASIFICAR",
      titulo: `Base sin clasificar en DIOT por $${resumenD.sinClasificar.toLocaleString("es-MX")} MXN`,
      detalle:
        "Existen CFDIs recibidos con tasa fronteriza 8 % o proporción de IVA distinta al 16 % / 0 %.",
      montoRiesgoMxn: resumenD.sinClasificar,
      accionSugerida:
        "Revisa estos proveedores en Declaraciones -> DIOT antes de cargar al portal del SAT.",
    });
  }

  if (resumenD.retIsr > 0) {
    agregar({
      modulo: "diot",
      severidad: "informativo",
      codigo: "DIOT_ISR_RETENIDO_EXCLUIDO",
      titulo: `ISR retenido ($${resumenD.retIsr.toLocaleString("es-MX")} MXN) excluido del TXT DIOT`,
      detalle:
        "El layout oficial DIOT 2025 solo incluye IVA retenido (campo 48); el ISR retenido va en la declaración de retenciones.",
      accionSugerida:
        "Verifica que este ISR retenido se entere en su obligación mensual de retenciones.",
    });
  }

  // Cruce DIOT vs Contabilidad (IVA acreditable en balanza)
  const cuentasIvaAcredIds = new Set(
    cuentasActivas.filter((c) => esCuentaIvaAcreditable(c)).map((c) => c.id),
  );
  let ivaContablePeriodoMxn: number | null = null;
  if (cuentasIvaAcredIds.size > 0 && polizasContabilizadas.length > 0) {
    let netoIva = 0;
    for (const pol of polizasContabilizadas) {
      for (const l of lineasPorPoliza.get(pol.id) ?? []) {
        if (cuentasIvaAcredIds.has(l.account_id)) {
          netoIva += Number(l.debit ?? 0) - Number(l.credit ?? 0);
        }
      }
    }
    ivaContablePeriodoMxn = redondear2(netoIva);
    const diotIvaTotal = redondear2(resumenD.iva16 + resumenD.ivaImportacion16);
    const diferenciaIva = redondear2(Math.abs(diotIvaTotal - ivaContablePeriodoMxn));
    if (diferenciaIva > 10) {
      agregar({
        modulo: "cruce_fiscal",
        severidad: "advertencia",
        codigo: "CRUCE_IVA_DIOT_VS_BALANZA",
        titulo: `Diferencia de IVA acreditable entre DIOT ($${diotIvaTotal.toLocaleString("es-MX")}) y Contabilidad ($${ivaContablePeriodoMxn.toLocaleString("es-MX")})`,
        detalle: `Existe una variación de $${diferenciaIva.toLocaleString("es-MX")} MXN entre el IVA de CFDIs recibidos DIOT y el movimiento neto de cuentas de IVA acreditable.`,
        montoRiesgoMxn: diferenciaIva,
        accionSugerida:
          "Revisa pólizas en borrador, CFDIs PPD aún no pagados o notas de crédito sin aplicar.",
      });
    }
  }

  // Art. 69-B SAT sobre proveedores DIOT
  let proveedores69bDefinitivos = 0;
  let proveedores69bPresuntos = 0;
  let ivaRiesgo69bMxn = 0;
  const mapa69b = opciones?.estados69bPorRfc;

  const proveedoresDiot: ProveedorDiotPreValidado[] = diotConstruido.filas.map((f: FilaDiot) => {
    const rfcProv = String(f.rfc ?? "")
      .trim()
      .toUpperCase();
    const ver = mapa69b?.get(rfcProv);
    const codigo69b = ver?.estatus69b.codigo ?? "no_verificado";
    const etiqueta69b = ver
      ? ver.estatus69b.etiqueta
      : mapa69b
        ? "Sin antecedentes 69-B"
        : "Pendiente de consulta SAT";
    const semaforo69b = ver?.semaforoFiscal ?? "cumple";

    if (codigo69b === "definitivo") {
      proveedores69bDefinitivos += 1;
      ivaRiesgo69bMxn = redondear2(ivaRiesgo69bMxn + f.iva16Acreditable);
      agregar({
        modulo: "cruce_fiscal",
        severidad: "bloqueante",
        codigo: "DIOT_PROVEEDOR_69B_DEFINITIVO",
        titulo: `Proveedor ${rfcProv} en listado DEFINITIVO Art. 69-B del SAT`,
        detalle: `La DIOT pretende declarar $${f.base16.toLocaleString("es-MX")} de base y $${f.iva16Acreditable.toLocaleString("es-MX")} MXN de IVA acreditable de un EFOS definitivo (${ver?.razonSocialSat || f.nombre}).`,
        referencia: rfcProv,
        montoRiesgoMxn: f.iva16Acreditable,
        accionSugerida:
          "Excluye este IVA acreditable o documenta materialidad antes de presentar DIOT.",
      });
    } else if (codigo69b === "presunto") {
      proveedores69bPresuntos += 1;
      ivaRiesgo69bMxn = redondear2(ivaRiesgo69bMxn + f.iva16Acreditable);
      agregar({
        modulo: "cruce_fiscal",
        severidad: "advertencia",
        codigo: "DIOT_PROVEEDOR_69B_PRESUNTO",
        titulo: `Proveedor ${rfcProv} en listado PRESUNTO Art. 69-B del SAT`,
        detalle: `Operaciones por base $${f.base16.toLocaleString("es-MX")} e IVA $${f.iva16Acreditable.toLocaleString("es-MX")} MXN con riesgo de rechazo EFOS.`,
        referencia: rfcProv,
        montoRiesgoMxn: f.iva16Acreditable,
        accionSugerida: "Solicita pruebas de materialidad y acuse de desvirtuación al proveedor.",
      });
    }

    return {
      rfc: f.rfc,
      nombre: f.nombre,
      tipoTercero: f.tipoTercero,
      tipoOperacion: f.tipoOperacion,
      base16: f.base16,
      iva16Acreditable: f.iva16Acreditable,
      base0: f.base0,
      baseNoClasificada: f.baseNoClasificada,
      retIvaRetenido: f.retIvaRetenido,
      retIsrRetenido: f.retIsrRetenido,
      notasNetea: f.notasNetea,
      pagosPpd: f.pagosPpd ?? 0,
      estatus69b: mapa69b ? (codigo69b as ProveedorDiotPreValidado["estatus69b"]) : "no_verificado",
      etiqueta69b,
      semaforo69b,
      advertencias: f.advertencias,
    };
  });

  const bloqueantes = hallazgos.filter((h) => h.severidad === "bloqueante").length;
  const advertencias = hallazgos.filter((h) => h.severidad === "advertencia").length;
  const informativos = hallazgos.filter((h) => h.severidad === "informativo").length;

  const anexo24Listo =
    archivosAnexo24.length > 0 &&
    archivosAnexo24.every((a) => a.listo) &&
    !hallazgos.some((h) => h.modulo === "anexo24" && h.severidad === "bloqueante");
  const diotListo =
    validacionDiot.valido &&
    !hallazgos.some(
      (h) =>
        (h.modulo === "diot" || h.codigo === "DIOT_PROVEEDOR_69B_DEFINITIVO") &&
        h.severidad === "bloqueante",
    );

  const estadoGlobal: EstadoGlobalPreValidacion =
    bloqueantes > 0 ? "bloqueado" : advertencias > 0 ? "con_advertencias" : "listo_para_sat";

  const txtDiotGenerado =
    diotConstruido.filas.length > 0 && validacionDiot.valido
      ? generarTxtDiot(diotConstruido.filas)
      : null;

  return {
    ok: true,
    ejecutadoEn,
    duracionMs: Math.max(1, Date.now() - inicioMs),
    organizationId: input.organizationId,
    legalEntityId: input.legalEntityId,
    entidadRfc: rfcEntidad,
    entidadNombre: input.entidadNombre,
    periodo: input.periodo,
    estadoGlobal,
    resumen: {
      bloqueantes,
      advertencias,
      informativos,
      anexo24Listo,
      diotListo,
      cuentasTotales: cuentasActivas.length,
      cuentasSinAgrupador,
      polizasContabilizadas: polizasContabilizadas.length,
      polizasBorrador: polizasBorrador.length,
      balanzaCuadra,
      diferenciaBalanzaMxn,
      diotProveedores: diotConstruido.filas.length,
      diotBase16Mxn: resumenD.base16,
      diotIvaAcreditableMxn: redondear2(resumenD.iva16 + resumenD.ivaImportacion16),
      diotRetIvaMxn: resumenD.retIva,
      diotRetIsrExcluidoMxn: resumenD.retIsr,
      ivaContablePeriodoMxn,
      proveedores69bDefinitivos,
      proveedores69bPresuntos,
      ivaRiesgo69bMxn,
      efectivoMayor2000Count: efectivoAlto.length,
    },
    archivosAnexo24,
    proveedoresDiot,
    hallazgos,
    txtDiotGenerado,
    ...(opciones?.advertenciaFuente69b
      ? { advertenciaFuente69b: opciones.advertenciaFuente69b }
      : {}),
  };
}

/**
 * Valida un TXT DIOT externo (subido por el usuario antes de enviarlo al SAT),
 * aplicando las reglas de 54 campos + tope de 16 % de IVA + cruce 69-B SAT.
 */
export async function preValidarTxtDiotConSat(params: {
  contenido: string;
  nombreArchivo: string;
  organizationId: string;
  legalEntityId?: string | undefined;
  supabaseClient?: AnySupabaseClient | null;
  fetchImpl?: typeof fetch;
}): Promise<ResultadoValidacionTxtDiotCon69b> {
  const base = validarTxtDiot(params.contenido);
  const sinBom = params.contenido.replace(/^\uFEFF/, "");
  const lineas = sinBom.split(/\r?\n/);
  while (lineas.length > 0 && lineas[lineas.length - 1] === "") lineas.pop();

  const rfcs: string[] = [];
  const filasParsed = lineas.map((linea, idx) => {
    const campos = linea.split("|");
    const tipoTercero = campos[0] ?? "";
    const tipoOperacion = campos[1] ?? "";
    const rfc = String(campos[2] ?? "")
      .trim()
      .toUpperCase();
    const base16 = Number(campos[11] ?? 0) || 0;
    const iva16 = Number(campos[21] ?? 0) || 0;
    const retIva = Number(campos[47] ?? 0) || 0;
    const base0 = Number(campos[50] ?? 0) || 0;
    const erroresFila = [...base.errores.filter((e) => e.startsWith(`Fila ${idx + 1}:`))];

    if (base16 > 0 && iva16 > base16 * 0.16 + 1) {
      erroresFila.push(
        `Fila ${idx + 1}: el IVA acreditable (${iva16}) supera el 16 % de la base (${base16}).`,
      );
    }
    if (rfc && /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(rfc)) {
      rfcs.push(rfc);
    }

    return {
      fila: idx + 1,
      rfc,
      tipoTercero,
      tipoOperacion,
      base16,
      iva16,
      retIva,
      base0,
      erroresFila,
    };
  });

  const rfcsUnicos = [...new Set(rfcs)].slice(0, 25);
  const mapa69b = new Map<string, VerificacionSatContribuyente>();
  if (rfcsUnicos.length > 0) {
    try {
      const resp = await ejecutarVerificacionContribuyentesSat({
        contribuyentes: rfcsUnicos.map((rfc) => ({ rfc })),
        organizationId: params.organizationId,
        ...(params.legalEntityId ? { legalEntityId: params.legalEntityId } : {}),
        ...(params.supabaseClient !== undefined ? { supabaseClient: params.supabaseClient } : {}),
        ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
      });
      for (const r of resp.resultados) {
        mapa69b.set(r.rfc.toUpperCase(), r);
      }
    } catch {
      // Mantiene resultado estructural aunque falle red SAT.
    }
  }

  let proveedoresDefinitivos69b = 0;
  let proveedoresPresuntos69b = 0;
  let ivaEnRiesgo69bMxn = 0;
  const erroresTotales = [...base.errores];

  const proveedores = filasParsed.map((f) => {
    for (const errFila of f.erroresFila) {
      erroresTotales.push(errFila);
    }
    const ver = mapa69b.get(f.rfc);
    const estatus = ver?.estatus69b.codigo ?? "sin_antecedentes";
    if (estatus === "definitivo") {
      proveedoresDefinitivos69b += 1;
      ivaEnRiesgo69bMxn += f.iva16;
      const msg = `Fila ${f.fila}: proveedor ${f.rfc} en listado DEFINITIVO Art. 69-B del SAT.`;
      f.erroresFila.push(msg);
      erroresTotales.push(msg);
    } else if (estatus === "presunto") {
      proveedoresPresuntos69b += 1;
      ivaEnRiesgo69bMxn += f.iva16;
    }

    return {
      ...f,
      estatus69b: ver ? ver.estatus69b.etiqueta : "Sin antecedentes 69-B",
      semaforo69b: ver?.semaforoFiscal ?? ("cumple" as const),
    };
  });

  return {
    valido: erroresTotales.length === 0,
    registros: base.registros,
    errores: [...new Set(erroresTotales)],
    nombreArchivo: params.nombreArchivo,
    proveedoresDefinitivos69b,
    proveedoresPresuntos69b,
    ivaEnRiesgo69bMxn: redondear2(ivaEnRiesgo69bMxn),
    proveedores,
  };
}

function sanitizarFallback(
  raw: unknown,
  organizationId: string,
  legalEntityId: string,
): PreValidacionInput | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rfc =
    typeof obj["entidadRfc"] === "string"
      ? obj["entidadRfc"].trim().toUpperCase().slice(0, 15)
      : "";
  const nombre =
    typeof obj["entidadNombre"] === "string" ? obj["entidadNombre"].trim().slice(0, 160) : rfc;
  const periodo = typeof obj["periodo"] === "string" ? obj["periodo"].trim() : "";
  if (!rfc || !REGEX_PERIODO.test(periodo)) return null;

  const tiposRaw = Array.isArray(obj["tiposAnexo24"]) ? obj["tiposAnexo24"] : ["CT", "BN"];
  const tiposAnexo24 = tiposRaw.filter(
    (t): t is TipoArchivoSat =>
      typeof t === "string" && ["CT", "BN", "BC", "PL", "XC", "XF"].includes(t),
  );

  return {
    organizationId,
    legalEntityId,
    entidadRfc: rfc,
    entidadNombre: nombre,
    periodo,
    tiposAnexo24: tiposAnexo24.length > 0 ? tiposAnexo24 : ["CT", "BN"],
    ...(typeof obj["tipoSolicitud"] === "string" &&
    ["AF", "FC", "DE", "CO"].includes(obj["tipoSolicitud"])
      ? { tipoSolicitud: obj["tipoSolicitud"] as "AF" | "FC" | "DE" | "CO" }
      : {}),
    ...(typeof obj["numOrden"] === "string"
      ? { numOrden: obj["numOrden"].trim().slice(0, 30) }
      : {}),
    ...(typeof obj["numTramite"] === "string"
      ? { numTramite: obj["numTramite"].trim().slice(0, 30) }
      : {}),
    ...(typeof obj["fechaModificacion"] === "string"
      ? { fechaModificacion: obj["fechaModificacion"].trim().slice(0, 10) }
      : {}),
    accounts: Array.isArray(obj["accounts"])
      ? (obj["accounts"].slice(0, MAX_ITEMS_FALLBACK) as PreValidacionInput["accounts"])
      : [],
    entries: Array.isArray(obj["entries"])
      ? (obj["entries"].slice(0, MAX_ITEMS_FALLBACK) as PreValidacionInput["entries"])
      : [],
    lines: Array.isArray(obj["lines"])
      ? (obj["lines"].slice(0, MAX_ITEMS_FALLBACK * 4) as PreValidacionInput["lines"])
      : [],
    cfdis: Array.isArray(obj["cfdis"])
      ? (obj["cfdis"].slice(0, MAX_ITEMS_FALLBACK) as PreValidacionInput["cfdis"])
      : [],
  };
}

async function recolectarInputDesdeDb(params: {
  supabaseClient: AnySupabaseClient;
  organizationId: string;
  legalEntityId: string;
  periodo: string;
  tiposAnexo24: TipoArchivoSat[];
  tipoSolicitud?: "AF" | "FC" | "DE" | "CO" | undefined;
  numOrden?: string | undefined;
  numTramite?: string | undefined;
  fechaModificacion?: string | undefined;
}): Promise<PreValidacionInput> {
  const { desde, hasta } = rangoMes(params.periodo);
  const sb = params.supabaseClient;

  const { data: entidad, error: errEnt } = await sb
    .from("legal_entities")
    .select("id, organization_id, rfc, legal_name, tax_regime")
    .eq("organization_id", params.organizationId)
    .eq("id", params.legalEntityId)
    .maybeSingle();

  if (errEnt || !entidad) {
    throw new Error("La entidad legal no existe o no pertenece a la organización.");
  }

  const [{ data: cuentas }, { data: polizas }, { data: cfdis }] = await Promise.all([
    sb
      .from("chart_of_accounts")
      .select(
        "id, account_code, account_name, account_type, sat_grouping_code, parent_account_id, tax_role, is_active",
      )
      .eq("organization_id", params.organizationId)
      .eq("legal_entity_id", params.legalEntityId)
      .order("account_code")
      .limit(MAX_ITEMS_FALLBACK),
    conCompatSatPolizaType(
      () =>
        sb
          .from("journal_entries")
          .select("id, entry_date, entry_number, sat_poliza_type, concept, status")
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId)
          .gte("entry_date", desde)
          .lte("entry_date", hasta)
          .limit(MAX_ITEMS_FALLBACK),
      () =>
        sb
          .from("journal_entries")
          .select("id, entry_date, entry_number, entry_type, concept, status")
          .eq("organization_id", params.organizationId)
          .eq("legal_entity_id", params.legalEntityId)
          .gte("entry_date", desde)
          .lte("entry_date", hasta)
          .limit(MAX_ITEMS_FALLBACK),
    ),
    sb
      .from("cfdi_documents")
      .select(
        "id, uuid, cfdi_type, sat_status, issue_date, issuer_rfc, issuer_name, receiver_rfc, subtotal_amount, discount_amount, ieps_amount, iva_base, iva_amount, ret_iva, ret_isr, total_amount, currency, payment_method, payment_form",
      )
      .eq("organization_id", params.organizationId)
      .eq("legal_entity_id", params.legalEntityId)
      .gte("issue_date", desde)
      .lte("issue_date", hasta)
      .limit(MAX_ITEMS_FALLBACK),
  ]);

  const polizaIds = (polizas ?? []).map((p) => String(p.id));
  const { data: lineas } =
    polizaIds.length > 0
      ? await sb
          .from("journal_lines")
          .select(
            "journal_entry_id, line_number, account_id, debit, credit, concept, uuid_cfdi, rfc",
          )
          .in("journal_entry_id", polizaIds)
      : { data: [] as Array<Record<string, unknown>> };

  // Relaciones CfdiRelacionados de notas de crédito E del período
  const relacionadasPorUuid = new Map<string, string[]>();
  const idsE = (cfdis ?? [])
    .filter((c) => String(c.cfdi_type ?? "").toUpperCase() === "E")
    .map((c) => String(c.id));
  if (idsE.length > 0) {
    const { data: rels } = await sb
      .from("cfdi_relations")
      .select("source_cfdi_id, related_cfdi_uuid")
      .in("source_cfdi_id", idsE);
    const uuidPorId = new Map(
      (cfdis ?? []).map((c) => [String(c.id), String(c.uuid).toUpperCase()]),
    );
    for (const rel of rels ?? []) {
      const uuid = uuidPorId.get(String(rel.source_cfdi_id));
      if (!uuid) continue;
      const arr = relacionadasPorUuid.get(uuid) ?? [];
      arr.push(String(rel.related_cfdi_uuid).toUpperCase());
      relacionadasPorUuid.set(uuid, arr);
    }
  }

  return {
    organizationId: params.organizationId,
    legalEntityId: params.legalEntityId,
    entidadRfc: String(entidad.rfc ?? ""),
    entidadNombre: String(entidad.legal_name ?? entidad.rfc ?? ""),
    regimen: entidad.tax_regime ? String(entidad.tax_regime) : "601",
    periodo: params.periodo,
    tiposAnexo24: params.tiposAnexo24,
    ...(params.tipoSolicitud ? { tipoSolicitud: params.tipoSolicitud } : {}),
    ...(params.numOrden ? { numOrden: params.numOrden } : {}),
    ...(params.numTramite ? { numTramite: params.numTramite } : {}),
    ...(params.fechaModificacion ? { fechaModificacion: params.fechaModificacion } : {}),
    accounts: (cuentas ?? []).map((c) => ({
      id: String(c.id),
      account_code: String(c.account_code),
      account_name: String(c.account_name),
      account_type: String(c.account_type),
      sat_grouping_code: c.sat_grouping_code === null ? null : String(c.sat_grouping_code),
      parent_account_id: c.parent_account_id ? String(c.parent_account_id) : null,
      tax_role: c.tax_role ? String(c.tax_role) : null,
      is_active: c.is_active !== false,
    })),
    entries: (polizas ?? []).map((p) => ({
      id: String(p.id),
      entry_date: String(p.entry_date),
      entry_number: Number(p.entry_number ?? 0),
      sat_poliza_type: resolverSatPolizaTypeOpcional(p as Record<string, unknown>),
      concept: String(p.concept ?? ""),
      status: String(p.status ?? "draft"),
    })),
    lines: (lineas ?? []).map((l) => ({
      journal_entry_id: String(l.journal_entry_id),
      line_number: Number(l.line_number ?? 1),
      account_id: String(l.account_id),
      debit: Number(l.debit ?? 0),
      credit: Number(l.credit ?? 0),
      concept: l.concept ? String(l.concept) : null,
      uuid_cfdi: l.uuid_cfdi ? String(l.uuid_cfdi) : null,
      rfc: l.rfc ? String(l.rfc) : null,
    })),
    cfdis: (cfdis ?? []).map((c) => ({
      id: String(c.id),
      uuid: String(c.uuid),
      cfdi_type: String(c.cfdi_type ?? "I"),
      sat_status: String(c.sat_status ?? "vigente"),
      issue_date: String(c.issue_date ?? ""),
      issuer_rfc: String(c.issuer_rfc ?? ""),
      issuer_name: String(c.issuer_name ?? ""),
      receiver_rfc: String(c.receiver_rfc ?? ""),
      subtotal_amount: Number(c.subtotal_amount ?? 0),
      discount_amount: Number(c.discount_amount ?? 0),
      ieps_amount: Number(c.ieps_amount ?? 0),
      iva_base: c.iva_base == null ? null : Number(c.iva_base),
      iva_amount: Number(c.iva_amount ?? 0),
      ret_iva: Number(c.ret_iva ?? 0),
      ret_isr: Number(c.ret_isr ?? 0),
      total_amount: Number(c.total_amount ?? 0),
      currency: String(c.currency ?? "MXN"),
      payment_method: c.payment_method ? String(c.payment_method) : null,
      payment_form: c.payment_form ? String(c.payment_form) : null,
      relacionados: relacionadasPorUuid.get(String(c.uuid).toUpperCase()) ?? [],
    })),
  };
}

export async function ejecutarPreValidacionFiscal(params: {
  organizationId: string;
  legalEntityId: string;
  periodo: string;
  tiposAnexo24?: TipoArchivoSat[] | undefined;
  tipoSolicitud?: "AF" | "FC" | "DE" | "CO" | undefined;
  numOrden?: string | undefined;
  numTramite?: string | undefined;
  fechaModificacion?: string | undefined;
  verificar69bSat?: boolean | undefined;
  datosFallback?: PreValidacionInput | null | undefined;
  supabaseClient?: AnySupabaseClient | null;
  supabaseAdminClient?: AnySupabaseClient | null;
  fetchImpl?: typeof fetch;
}): Promise<ResultadoPreValidacionFiscal> {
  const iniciadoEn = new Date().toISOString();
  const tipos: TipoArchivoSat[] =
    params.tiposAnexo24 && params.tiposAnexo24.length > 0 ? params.tiposAnexo24 : ["CT", "BN"];

  const input: PreValidacionInput = params.supabaseClient
    ? await recolectarInputDesdeDb({
        supabaseClient: params.supabaseClient,
        organizationId: params.organizationId,
        legalEntityId: params.legalEntityId,
        periodo: params.periodo,
        tiposAnexo24: tipos,
        tipoSolicitud: params.tipoSolicitud,
        numOrden: params.numOrden,
        numTramite: params.numTramite,
        fechaModificacion: params.fechaModificacion,
      })
    : (params.datosFallback ?? {
        organizationId: params.organizationId,
        legalEntityId: params.legalEntityId,
        entidadRfc: "",
        entidadNombre: "",
        periodo: params.periodo,
        tiposAnexo24: tipos,
        accounts: [],
        entries: [],
        lines: [],
        cfdis: [],
      });

  // Extraer RFCs únicos de proveedores DIOT para cruce Art. 69-B SAT
  const estados69bPorRfc = new Map<string, VerificacionSatContribuyente>();
  let advertenciaFuente69b: string | undefined;

  if (params.verificar69bSat !== false) {
    const rfcEnt = String(input.entidadRfc ?? "")
      .trim()
      .toUpperCase();
    const rfcsProveedores = [
      ...new Set(
        input.cfdis
          .filter(
            (c) =>
              String(c.issuer_rfc ?? "")
                .trim()
                .toUpperCase() !== rfcEnt,
          )
          .map((c) =>
            String(c.issuer_rfc ?? "")
              .trim()
              .toUpperCase(),
          )
          .filter((r) => /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(r)),
      ),
    ];

    for (let i = 0; i < rfcsProveedores.length; i += 25) {
      const lote = rfcsProveedores.slice(i, i + 25);
      try {
        const res = await ejecutarVerificacionContribuyentesSat({
          contribuyentes: lote.map((rfc) => ({ rfc })),
          organizationId: params.organizationId,
          legalEntityId: params.legalEntityId,
          ...(params.supabaseClient !== undefined ? { supabaseClient: params.supabaseClient } : {}),
          ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
        });
        for (const r of res.resultados) {
          estados69bPorRfc.set(r.rfc.toUpperCase(), r);
        }
        if (res.metadata.advertencia) {
          advertenciaFuente69b = res.metadata.advertencia;
        }
      } catch {
        advertenciaFuente69b =
          "No se pudo consultar el listado 69-B del SAT en tiempo real; revisa conexión.";
      }
    }
  }

  const resultado = evaluarPreValidacionDiotAnexo24(input, {
    ...(estados69bPorRfc.size > 0 ? { estados69bPorRfc } : {}),
    advertenciaFuente69b,
  });

  const sbAdmin = params.supabaseAdminClient ?? (await obtenerSupabaseAdminOpcional());
  if (sbAdmin) {
    try {
      await sbAdmin.from("monitoring_job_runs").insert({
        organization_id: params.organizationId,
        legal_entity_id: params.legalEntityId,
        job_name: "pre_validador_diot_anexo24",
        status: resultado.estadoGlobal === "bloqueado" ? "warning" : "ok",
        summary: {
          periodo: resultado.periodo,
          estado_global: resultado.estadoGlobal,
          bloqueantes: resultado.resumen.bloqueantes,
          advertencias: resultado.resumen.advertencias,
          proveedores_69b_definitivos: resultado.resumen.proveedores69bDefinitivos,
          anexo24_listo: resultado.resumen.anexo24Listo,
          diot_listo: resultado.resumen.diotListo,
        },
        started_at: iniciadoEn,
        finished_at: resultado.ejecutadoEn,
      });

      const cacheKey = `pre_validador_diot_anexo24:${params.organizationId}:${params.legalEntityId}`;
      await sbAdmin.from("sat_consulta_cache").upsert(
        {
          consulta_type: "rfc",
          query_key: cacheKey,
          result: {
            ejecutadoEn: resultado.ejecutadoEn,
            periodo: resultado.periodo,
            estadoGlobal: resultado.estadoGlobal,
            resumen: resultado.resumen,
            archivosAnexo24: resultado.archivosAnexo24,
            hallazgos: resultado.hallazgos.slice(0, 60),
            proveedoresDiot: resultado.proveedoresDiot.slice(0, 80),
          },
          expires_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        },
        { onConflict: "consulta_type,query_key" },
      );

      if (resultado.resumen.bloqueantes > 0) {
        const resumenTitulos = resultado.hallazgos
          .filter((h) => h.severidad === "bloqueante")
          .slice(0, 3)
          .map((h) => h.titulo)
          .join("; ");
        await sbAdmin.rpc("record_monitoring_alert", {
          p_org: params.organizationId,
          p_entity: params.legalEntityId,
          p_fingerprint: `pre_validador:${resultado.periodo}:${params.legalEntityId}:${resultado.resumen.bloqueantes}`,
          p_kind: "pre_validador_diot_anexo24",
          p_severity: "critical",
          p_title: `Pre-validador DIOT/Anexo 24 ${resultado.periodo} bloqueado (${resultado.entidadRfc})`,
          p_detail:
            resumenTitulos || "Se detectaron errores bloqueantes antes de generar archivos SAT.",
        });
      }
    } catch {
      // Bitácora opcional; no bloquea al contador.
    }
  }

  return resultado;
}

async function autenticarUsuarioOrganizacion(params: {
  request: Request;
  organizationId: string;
  legalEntityId?: string | undefined;
  requerirRolGestion: boolean;
}): Promise<{ ok: true; sbUser: AnySupabaseClient | null } | { ok: false; response: Response }> {
  const { url, anonKey, serviceKey } = leerSupabaseEnv();
  if (!url || (!anonKey && !serviceKey)) {
    return { ok: true, sbUser: null };
  }

  const authHeader = params.request.headers.get("authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return {
      ok: false,
      response: responderJson(401, {
        error: "Se requiere iniciar sesión para ejecutar el pre-validador DIOT / Anexo 24.",
      }),
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const verifyClient = createClient<any>(url, anonKey || serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await verifyClient.auth.getUser(token);
  if (userErr || !userData?.user) {
    return {
      ok: false,
      response: responderJson(401, { error: "Sesión expirada o token inválido." }),
    };
  }

  const clienteAuthed = crearClienteUserSupabase(url, anonKey || serviceKey, token);

  const { data: membresia, error: errMem } = await clienteAuthed
    .from("memberships")
    .select("id, role")
    .eq("organization_id", params.organizationId)
    .eq("user_id", userData.user.id)
    .eq("status", "active")
    .maybeSingle();

  if (errMem || !membresia) {
    return {
      ok: false,
      response: responderJson(403, { error: "Sin acceso activo a la organización solicitada." }),
    };
  }

  if (params.requerirRolGestion) {
    const rolesPermitidos = new Set(["owner", "admin", "accountant", "treasury"]);
    const rolActual = String(membresia.role ?? "")
      .trim()
      .toLowerCase();
    if (!rolActual || !rolesPermitidos.has(rolActual)) {
      return {
        ok: false,
        response: responderJson(403, {
          error: "Tu rol no tiene permisos para ejecutar el pre-validador fiscal.",
        }),
      };
    }
  }

  if (params.legalEntityId) {
    const { data: ent, error: errEnt } = await clienteAuthed
      .from("legal_entities")
      .select("id")
      .eq("organization_id", params.organizationId)
      .eq("id", params.legalEntityId)
      .maybeSingle();
    if (errEnt || !ent) {
      return {
        ok: false,
        response: responderJson(403, {
          error: "La entidad legal no existe o no pertenece a la organización.",
        }),
      };
    }
  }

  return { ok: true, sbUser: clienteAuthed };
}

export async function manejarPeticionPreValidador(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const subruta = url.pathname.replace(/^\/api\/sat\/pre-validador\/?/, "").replace(/\/+$/, "");

  if (subruta === "status") {
    if (request.method !== "GET") {
      return responderJson(405, { error: "Método no permitido. Usa GET." });
    }
    const organizationId = url.searchParams.get("organizationId")?.trim() ?? "";
    const legalEntityId = url.searchParams.get("legalEntityId")?.trim() ?? "";
    if (!organizationId || !legalEntityId) {
      return responderJson(400, {
        error: "Los parámetros organizationId y legalEntityId son obligatorios.",
      });
    }

    const auth = await autenticarUsuarioOrganizacion({
      request,
      organizationId,
      legalEntityId,
      requerirRolGestion: false,
    });
    if (!auth.ok) return auth.response;

    const sbAdmin = await obtenerSupabaseAdminOpcional();
    if (sbAdmin) {
      try {
        const { data } = await sbAdmin
          .from("sat_consulta_cache")
          .select("result")
          .eq("consulta_type", "rfc")
          .eq("query_key", `pre_validador_diot_anexo24:${organizationId}:${legalEntityId}`)
          .maybeSingle();
        if (data?.result && typeof data.result === "object") {
          return responderJson(200, { ok: true, ultimoResultado: data.result });
        }
      } catch {
        // Sin caché previo.
      }
    }
    return responderJson(200, { ok: true, ultimoResultado: null });
  }

  if (subruta === "run") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return responderJson(400, { error: "Cuerpo JSON inválido." });
    }

    const organizationId =
      typeof body["organizationId"] === "string" ? body["organizationId"].trim() : "";
    const legalEntityId =
      typeof body["legalEntityId"] === "string" ? body["legalEntityId"].trim() : "";
    const periodo = typeof body["periodo"] === "string" ? body["periodo"].trim() : "";

    if (!organizationId || !legalEntityId || !REGEX_PERIODO.test(periodo)) {
      return responderJson(400, {
        error: "Se requieren organizationId, legalEntityId y periodo (AAAA-MM).",
      });
    }

    const auth = await autenticarUsuarioOrganizacion({
      request,
      organizationId,
      legalEntityId,
      requerirRolGestion: true,
    });
    if (!auth.ok) return auth.response;

    const tiposRaw = Array.isArray(body["tiposAnexo24"]) ? body["tiposAnexo24"] : ["CT", "BN"];
    const tiposAnexo24 = tiposRaw.filter(
      (t): t is TipoArchivoSat =>
        typeof t === "string" && ["CT", "BN", "BC", "PL", "XC", "XF"].includes(t),
    );
    const tipoSolicitud =
      typeof body["tipoSolicitud"] === "string" &&
      ["AF", "FC", "DE", "CO"].includes(body["tipoSolicitud"])
        ? (body["tipoSolicitud"] as "AF" | "FC" | "DE" | "CO")
        : undefined;
    const numOrden = typeof body["numOrden"] === "string" ? body["numOrden"].trim() : undefined;
    const numTramite =
      typeof body["numTramite"] === "string" ? body["numTramite"].trim() : undefined;
    const fechaModificacion =
      typeof body["fechaModificacion"] === "string" ? body["fechaModificacion"].trim() : undefined;
    const verificar69bSat = body["verificar69bSat"] !== false;
    const datosFallback = sanitizarFallback(body["datosFallback"], organizationId, legalEntityId);

    try {
      const resultado = await ejecutarPreValidacionFiscal({
        organizationId,
        legalEntityId,
        periodo,
        tiposAnexo24,
        tipoSolicitud,
        numOrden,
        numTramite,
        fechaModificacion,
        verificar69bSat,
        datosFallback,
        supabaseClient: auth.sbUser,
      });
      return responderJson(200, resultado);
    } catch (err) {
      return responderJson(422, {
        error:
          err instanceof Error
            ? err.message
            : "No se pudo completar la pre-validación DIOT y Anexo 24.",
      });
    }
  }

  if (subruta === "validar-txt") {
    if (request.method !== "POST") {
      return responderJson(405, { error: "Método no permitido. Usa POST." });
    }
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return responderJson(400, { error: "Cuerpo JSON inválido." });
    }

    const organizationId =
      typeof body["organizationId"] === "string" ? body["organizationId"].trim() : "";
    const legalEntityId =
      typeof body["legalEntityId"] === "string" ? body["legalEntityId"].trim() : undefined;
    const contenido = typeof body["contenido"] === "string" ? body["contenido"] : "";
    const nombreArchivo =
      typeof body["nombreArchivo"] === "string" && body["nombreArchivo"].trim()
        ? body["nombreArchivo"].trim().slice(0, 120)
        : "DIOT.txt";

    if (!organizationId || !contenido.trim()) {
      return responderJson(400, {
        error: "Se requieren organizationId y el contenido del archivo TXT DIOT.",
      });
    }
    if (contenido.length > 2 * 1024 * 1024) {
      return responderJson(413, {
        error: "El archivo TXT DIOT excede el límite de 2 MB para pre-validación.",
      });
    }

    const auth = await autenticarUsuarioOrganizacion({
      request,
      organizationId,
      legalEntityId,
      requerirRolGestion: true,
    });
    if (!auth.ok) return auth.response;

    const resultado = await preValidarTxtDiotConSat({
      contenido,
      nombreArchivo,
      organizationId,
      legalEntityId,
      supabaseClient: auth.sbUser,
    });
    return responderJson(200, { ok: true, resultado });
  }

  return responderJson(404, { error: "Ruta de pre-validador fiscal no encontrada." });
}
