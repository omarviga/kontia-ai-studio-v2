// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import type { FiscalDocument, RuleResult } from "./dfn";
import type { CanonicalDocument } from "../nomina/modeloCanonico";
import {
  construirPolizaProvision,
  construirPolizaPago,
  construirExpedienteLaboral,
  plantillaPorDefecto,
} from "../nomina/motorContableNomina";
import {
  confirmarDecisionEnMemoria,
  decidirClasificacionDocumento,
  puedeMarcarClasificado,
  type ContextoClasificacionDfn,
} from "./clasificacionCanonica";
import { evaluarDeducibilidadFiscalCfdi } from "../contabilidad/motorDeducibilidad";
import type { ConfigReglasDeducibilidadCliente } from "../contabilidad/reglasDeducibilidadCliente";

/**
 * HU-INT-003: cablea el expediente laboral de la nómina al DFN.
 * Construye el expediente (RFC+CURP+NSS) y lo deja disponible para la UI y
 * para el flujo de alta automática del empleado. No crea al empleado: eso es
 * una acción humana desde la Bandeja.
 */
export function cablearExpedienteNomina(dfn: FiscalDocument): FiscalDocument {
  if (dfn.documentType !== "NOMINA") return dfn;
  const nomina = dfn.complements.nomina as CanonicalDocument | null;
  if (!nomina) return dfn;
  const expediente = construirExpedienteLaboral(nomina);
  dfn.nominaExpediente = {
    creable: expediente.creable,
    employeeRfc: expediente.empleado.rfc,
    faltantes: expediente.faltantes,
  };
  if (expediente.empleado.rfc) dfn.businessOrigin.employeeId = expediente.empleado.rfc;
  return dfn;
}
/**
 * BI-04: clasifica el DFN con el MISMO motor que Facturas.
 * Sin contexto (catálogo + reglas) el documento queda en `review` sin
 * categoría; no hay heurística paralela ni categoría por defecto.
 */
export function clasificarDocumento(
  dfn: FiscalDocument,
  contexto: ContextoClasificacionDfn | null = null,
): FiscalDocument {
  dfn.classification = decidirClasificacionDocumento(dfn, contexto);
  // El origen de negocio (reporte de gastos, viaje, fondo, empleado) es
  // contexto operativo y NO se deriva del clasificador.
  if (puedeMarcarClasificado(dfn.classification)) avanzarWorkflow(dfn, "CLASSIFIED");
  return dfn;
}

/**
 * @deprecated Usa `clasificarDocumento` con el contexto de reglas. Se conserva
 * solo para llamadas antiguas: sin contexto deja el documento en `review`.
 */
export function clasificarDfn(dfn: FiscalDocument): FiscalDocument {
  return clasificarDocumento(dfn, null);
}

/**
 * Confirma la decisión canónica en memoria. La persistencia + aprendizaje (B4)
 * viven en `src/services/contabilidad/clasificacionCfdi.ts`.
 */
export function confirmarClasificacionDfn(
  dfn: FiscalDocument,
  params: {
    satGroupingCode: string;
    businessContext?: FiscalDocument["classification"]["summary"]["businessContext"];
    targetSubmodule?: FiscalDocument["classification"]["summary"]["targetSubmodule"];
    usuario?: string;
  },
): FiscalDocument {
  confirmarDecisionEnMemoria(dfn, params);
  return avanzarWorkflow(dfn, "CLASSIFIED");
}

const RFC_RE = /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/;
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** Deducibilidad R001–R028 explicable con fundamento LISR/LIVA/CFF (sin porcentajes arbitrarios). */
export function evaluarDeducibilidad(
  dfn: FiscalDocument,
  configCliente: ConfigReglasDeducibilidadCliente | null = null,
): FiscalDocument {
  const ivaTrasladado = dfn.taxes.transferred
    .filter((t) => t.tax === "IVA")
    .reduce((a, t) => a + t.amount, 0);
  const retIsr = dfn.taxes.withheld
    .filter((t) => t.tax === "ISR")
    .reduce((a, t) => a + t.amount, 0);
  const retIva = dfn.taxes.withheld
    .filter((t) => t.tax === "IVA")
    .reduce((a, t) => a + t.amount, 0);

  const esPpd =
    String(dfn.payment.paymentMethod ?? "")
      .trim()
      .toUpperCase() === "PPD";
  const tienePagosVinculados = Boolean(dfn.complements?.pagos) ? 1 : esPpd ? 0 : null;

  const dictamen = evaluarDeducibilidadFiscalCfdi({
    cfdiType: dfn.cfdiType || (dfn.documentType === "NOMINA" ? "N" : "I"),
    direccion: "recibida",
    uuid: dfn.uuid,
    rfcEmisor: dfn.issuer.rfc,
    rfcReceptor: dfn.receiver.rfc,
    regimenEmisor: dfn.issuer.taxRegime || null,
    usoCfdi: dfn.receiver.cfdiUse || null,
    fechaCfdi: dfn.issueDate,
    subtotal: dfn.amounts.subtotal,
    ivaTrasladado,
    total: dfn.amounts.total,
    retIsr: retIsr || dfn.amounts.taxesWithheld || 0,
    retIva,
    paymentMethod: dfn.payment.paymentMethod || null,
    paymentForm: dfn.payment.paymentForm || null,
    cfdiCanceladoSat: dfn.satMetadata.isCancelled === true,
    satStatus: dfn.satMetadata.satStatus || null,
    repCount: tienePagosVinculados,
    satGroupingCode: dfn.classification.summary.satGroupingCode,
    esViatico: dfn.classification.summary.targetSubmodule === "viaticos",
    esCajaChica: dfn.classification.summary.targetSubmodule === "caja_chica",
    configCliente,
    conceptos: (dfn.concepts ?? []).map((c) => ({
      claveProdServ: c.productServiceCode,
      descripcion: c.description,
      importe: c.amount,
      naturaleza: c.naturaleza ?? null,
    })),
  });

  const rulesApplied: RuleResult[] = dictamen.rulesApplied.map((reg) => ({
    ruleCode: reg.code,
    result: reg.result === "PASSED" ? "PASS" : reg.result === "FAILED" ? "FAIL" : "WARN",
    message: reg.detalle ?? `${reg.code} validada`,
    ...(reg.fundamentoLegal ? { fundamentoLegal: reg.fundamentoLegal } : {}),
    ...(reg.accionCorrectiva ? { accionCorrectiva: reg.accionCorrectiva } : {}),
  }));

  // Trazabilidad bancaria informativa (R017) sin alterar dictamen fiscal
  if (
    dfn.documentType !== "NOMINA" &&
    dfn.documentType !== "PAGO" &&
    dfn.documentType !== "TRASLADO"
  ) {
    rulesApplied.push({
      ruleCode: "R017",
      result: "WARN",
      message:
        "Conciliación bancaria pendiente de cruce (informativo: no afecta la deducibilidad).",
    });
  }

  dfn.deductibility = {
    status: dictamen.status === "NO_DEDUCTIBLE" ? "NO_DEDUCIBLE" : dictamen.status,
    deductibleAmount: dictamen.deductibleAmount,
    nonDeductibleAmount: dictamen.nonDeductibleAmount,
    ivaAccreditable: dictamen.ivaAccreditable,
    ivaNonAccreditable: dictamen.ivaNonAccreditable,
    ivaDiferidoPpd: dictamen.ivaDiferidoPpd ?? 0,
    porcentajeDeducible: dictamen.porcentajeDeducible ?? 0,
    tipoSupuestoEspecial: dictamen.tipoSupuestoEspecial ?? null,
    fundamentosLegales: dictamen.fundamentosLegales ?? [],
    accionesCorrectivas: dictamen.accionesCorrectivas ?? [],
    rulesApplied,
    observations: dictamen.observations,
  };

  if (dictamen.status === "NOT_APPLICABLE") return dfn;
  return avanzarWorkflow(dfn, "DEDUCTIBILITY_EVALUATED");
}
/**
 * Constructor de pólizas: genera SOLO borrador DRAFT. Nada se contabiliza sin
 * aprobación humana. BI-04: la cuenta se elige por `targetSubmodule`, no por la
 * etiqueta de categoría, y sin decisión no se inventa una cuenta.
 */
const CUENTAS_POR_SUBMODULO: Record<string, { cuenta: string; nombre: string; plantilla: string }> =
  {
    gastos: { cuenta: "601.01", nombre: "Gastos generales", plantilla: "TPL_GASTO" },
    viaticos: { cuenta: "603.01", nombre: "Viáticos", plantilla: "TPL_VIATICO" },
    caja_chica: { cuenta: "603.02", nombre: "Caja chica", plantilla: "TPL_CAJA_CHICA" },
    compras: { cuenta: "601.03", nombre: "Compras", plantilla: "TPL_COMPRA" },
    nomina: { cuenta: "602.01", nombre: "Sueldos y salarios", plantilla: "TPL_NOMINA" },
    activos_fijos: { cuenta: "151.01", nombre: "Activo fijo", plantilla: "TPL_ACTIVO" },
    inventarios: { cuenta: "115.01", nombre: "Inventario", plantilla: "TPL_INVENTARIO" },
    ventas: { cuenta: "401.01", nombre: "Ventas", plantilla: "TPL_VENTA" },
  };
export function construirPolizaDraft(dfn: FiscalDocument): FiscalDocument {
  // Integración nómina: el borrador de un CFDI tipo N sale del motor contable
  // de nómina (accountingEvents del modelo canónico), no del borrador genérico.
  if (dfn.documentType === "NOMINA") {
    const nomina = dfn.complements.nomina as CanonicalDocument | null;
    if (nomina?.accountingEvents?.length) {
      try {
        const plantilla = plantillaPorDefecto(dfn.issuer.rfc);
        const draft = construirPolizaProvision(nomina, plantilla);
        dfn.policyDraft = {
          status: "DRAFT",
          templateCode: "TPL_NOMINA",
          entries: draft.entries.map((e) => ({
            account: e.cuenta,
            accountName: e.descripcion,
            debit: e.debe,
            credit: e.haber,
            description: e.concepto,
          })),
        };
        // CA-INT-004: borrador de pago (Dr Sueldos por pagar / Cr Bancos).
        const pago = construirPolizaPago(nomina, plantilla);
        dfn.paymentDraft = pago
          ? {
              status: "DRAFT",
              templateCode: "TPL_NOMINA_PAGO",
              entries: pago.entries.map((e) => ({
                account: e.cuenta,
                accountName: e.descripcion,
                debit: e.debe,
                credit: e.haber,
                description: e.concepto,
              })),
            }
          : null;
        return avanzarWorkflow(dfn, "POLICY_DRAFTED");
      } catch {
        // Si el motor de nómina no puede construir el borrador, cae al genérico.
      }
    }
  }
  const submodulo = dfn.classification.summary.targetSubmodule;
  const c = submodulo ? CUENTAS_POR_SUBMODULO[submodulo] : undefined;
  // Sin decisión canónica no hay borrador: no se inventa una cuenta por defecto.
  if (!c) return dfn;
  const iva = dfn.deductibility.ivaAccreditable;
  const ivaDiferido = dfn.deductibility.ivaDiferidoPpd ?? 0;
  const evaluado = dfn.deductibility.status !== null;
  const base = evaluado ? dfn.deductibility.deductibleAmount : dfn.amounts.subtotal;
  const noDeducible = evaluado ? dfn.deductibility.nonDeductibleAmount : 0;
  const ivaNoAcreditable = evaluado ? dfn.deductibility.ivaNonAccreditable : 0;
  // El borrador cubre el total del CFDI: deducible + IVA acreditable + IVA pendiente (PPD) +
  // porción no deducible e IVA no acreditable (620000500000) = total.
  const entries = [
    ...(base > 0
      ? [
          {
            account: c.cuenta,
            accountName: c.nombre,
            debit: base,
            credit: 0,
            description:
              (dfn.classification.summary.satGroupingCode ?? submodulo) +
              " " +
              dfn.uuid.slice(0, 8),
          },
        ]
      : []),
    ...(iva > 0
      ? [
          {
            account: "118.01",
            accountName: "IVA acreditable pagado",
            debit: iva,
            credit: 0,
            description: "IVA acreditable " + dfn.uuid.slice(0, 8),
          },
        ]
      : []),
    ...(ivaDiferido > 0
      ? [
          {
            account: "119.01",
            accountName: "IVA pendiente de acreditar",
            debit: ivaDiferido,
            credit: 0,
            description: "IVA diferido PPD (sin REP) " + dfn.uuid.slice(0, 8),
          },
        ]
      : []),
    ...(noDeducible + ivaNoAcreditable > 0
      ? [
          {
            account: "620000500000",
            accountName: "Gastos no deducibles",
            debit: Math.round((noDeducible + ivaNoAcreditable) * 100) / 100,
            credit: 0,
            description: "Porción no deducible + IVA no acreditable " + dfn.uuid.slice(0, 8),
          },
        ]
      : []),
    {
      account: "201.01",
      accountName: "Proveedores",
      debit: 0,
      credit:
        dfn.amounts.total > 0
          ? dfn.amounts.total
          : Math.round((base + iva + ivaDiferido + noDeducible + ivaNoAcreditable) * 100) / 100,
      description: dfn.issuer.name || dfn.issuer.rfc,
    },
  ];
  dfn.policyDraft = { status: "DRAFT", templateCode: c.plantilla, entries };
  return avanzarWorkflow(dfn, "POLICY_DRAFTED");
}
export function avanzarWorkflow(
  dfn: FiscalDocument,
  nuevo: FiscalDocument["workflow"]["currentStatus"],
  por?: string,
  comentarios?: string,
): FiscalDocument {
  const orden = [
    "NEW",
    "CLASSIFIED",
    "DEDUCTIBILITY_EVALUATED",
    "POLICY_DRAFTED",
    "APPROVED",
    "POSTED",
  ];
  const actual = dfn.workflow.currentStatus;
  if (nuevo !== "REJECTED" && actual !== "REJECTED" && orden.indexOf(nuevo) < orden.indexOf(actual))
    return dfn;
  dfn.workflow.history.push({
    status: nuevo,
    timestamp: new Date().toISOString(),
    by: por,
    comments: comentarios,
  });
  dfn.workflow.currentStatus = nuevo;
  return dfn;
}
/** Paso 1 de 2: aprobación humana. Sin `por` no avanza y nunca contabiliza. */
export function aprobarDfn(dfn: FiscalDocument, por: string): FiscalDocument {
  if (!por) throw new Error("Se requiere aprobación humana: falta el usuario que aprueba.");
  if (dfn.workflow.currentStatus !== "POLICY_DRAFTED")
    throw new Error("Solo se aprueba desde POLICY_DRAFTED.");
  avanzarWorkflow(dfn, "APPROVED", por);
  dfn.policyDraft.status = "APPROVED";
  return dfn;
}
/** Paso 2 de 2: contabilización, solo desde APPROVED y con humano. */
export function contabilizarDfn(dfn: FiscalDocument, por: string): FiscalDocument {
  if (!por) throw new Error("Se requiere aprobación humana: falta el usuario que contabiliza.");
  if (dfn.workflow.currentStatus !== "APPROVED")
    throw new Error("Solo se contabiliza desde APPROVED: falta la aprobación previa.");
  avanzarWorkflow(dfn, "POSTED", por);
  dfn.policyDraft.status = "POSTED";
  return dfn;
}
/** Compatibilidad: ejecuta los dos pasos en orden. La UI usa los pasos separados. */
export function aprobarYContabilizar(dfn: FiscalDocument, por: string): FiscalDocument {
  return contabilizarDfn(aprobarDfn(dfn, por), por);
}
export function rechazarDfn(dfn: FiscalDocument, por: string, motivo: string): FiscalDocument {
  avanzarWorkflow(dfn, "REJECTED", por, motivo);
  if (dfn.policyDraft.status) dfn.policyDraft.status = "REJECTED";
  return dfn;
}
/** HU-004: cola de excepciones. */
export function esExcepcion(dfn: FiscalDocument): { es: boolean; motivos: string[] } {
  const motivos: string[] = [];
  if (dfn.satMetadata.isCancelled) motivos.push("CFDI cancelado");
  if (dfn.deductibility.status === "OBSERVADO" || dfn.deductibility.status === "NO_DEDUCIBLE")
    motivos.push("Deducibilidad: " + dfn.deductibility.status);
  if (!RFC_RE.test(dfn.issuer.rfc)) motivos.push("RFC inválido");
  if (!UUID_RE.test(dfn.uuid)) motivos.push("UUID inválido");
  if (dfn.workflow.currentStatus === "POLICY_DRAFTED" && !dfn.policyDraft.templateCode)
    motivos.push("Sin plantilla contable");
  if (
    dfn.classification.summary.targetSubmodule === "viaticos" &&
    dfn.deductibility.status === "OBSERVADO"
  )
    motivos.push("Viático inválido");
  // Cola de excepciones del encargo: sin decisión canónica y póliza pendiente.
  if (!dfn.classification.summary.satGroupingCode && dfn.classification.summary.status !== "routed")
    motivos.push("Sin clasificación");
  if (
    (dfn.workflow.currentStatus === "CLASSIFIED" ||
      dfn.workflow.currentStatus === "DEDUCTIBILITY_EVALUATED") &&
    dfn.policyDraft.entries.length === 0
  )
    motivos.push("Póliza pendiente");
  // Retenciones PF→PM (corrección 2026-12-13): SOLO CFDI de ingreso vigente,
  // emisor persona física y receptor persona moral, y sin retención declarada.
  // Es un AVISO para que el contador revise; no afirma faltante, porque eso
  // exige subtipo confirmado y el motor de retenciones. Bienes 612, receptores
  // persona física y ventas propias de persona moral NO entran.
  const regimenEmisor = String(dfn.issuer.taxRegime ?? "");
  const esIngreso = String(dfn.cfdiType ?? "") === "I";
  const vigente = !dfn.satMetadata.isCancelled;
  const emisorFisica =
    /^[A-ZÑ&]{3,4}\d{6}[A-Z0-9]{3}$/.test(dfn.issuer.rfc) && !dfn.issuer.rfc.startsWith("XAXX");
  const receptorMoral =
    /^[A-ZÑ&]{3}\d{6}[A-Z0-9]{3}$/.test(dfn.receiver.rfc) && dfn.issuer.rfc !== dfn.receiver.rfc;
  const sinRetencion = (dfn.amounts.taxesWithheld ?? 0) === 0;
  // CORRECCIÓN 3: solo señala cuando NO hay un bien confirmado que lo descarte.
  // Un CFDI de ingreso PF→PM 612/626 que trae conceptos de BIEN confirmado no
  // entra (compresores, mercancía). Si hay un servicio indeterminado, el aviso
  // es de revisión y de menor severidad; aquí solo se agrega cuando no hay
  // bien confirmado que domine el documento.
  const conceptosBien = (dfn.concepts ?? []).filter((con) => con.naturaleza === "bien").length;
  const conceptosServicio = (dfn.concepts ?? []).filter(
    (con) => con.naturaleza === "servicio",
  ).length;
  if (
    esIngreso &&
    vigente &&
    emisorFisica &&
    receptorMoral &&
    sinRetencion &&
    (regimenEmisor === "612" || regimenEmisor === "626") &&
    conceptosBien === 0 &&
    conceptosServicio > 0
  ) {
    motivos.push("Revisar retención PF→PM: sin retención declarada");
  }
  return { es: motivos.length > 0, motivos };
}
