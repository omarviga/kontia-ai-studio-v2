/**
 * KONTIA — Comparación cruzada IVA trasladado/acreditable vs. retenciones ISR
 * ---------------------------------------------------------------------------
 * Cruza determinísticamente en centavos enteros las cuatro fuentes fiscales
 * reales del período para detectar discrepancias antes de presentar al SAT:
 *
 *   1. Balanza de comprobación (cuentas IVA trasladado 208/203, acreditable 118/106, retenido)
 *   2. CFDI tipo I vigentes emitidos y recibidos del período (y notas sobre PPD)
 *   3. Retenciones esperadas conforme a las reglas aprobadas SAT (`analisisRetenciones`)
 *   4. Obligaciones registradas del período (`tax_obligations`)
 *
 * No presenta declaraciones ni modifica datos contables: produce hallazgos
 * auditables con fundamento legal para revisión del contador.
 */
import { getSupabase } from "@/kontia/lib/supabase";
import {
  aCentavos,
  calcularIvaSugerido,
  deCentavos,
  obtenerSaldoAFavorIvaAnterior,
  sumarCentavos,
  type CuentaFiscal,
} from "@/kontia/services/calculoImpuestosService";
import { tipoPersona } from "@/kontia/services/clasificacionFiscal";
import { calcularBalanza } from "@/kontia/services/contabilidad/calcularBalanza";
import { cargarDatosContables } from "@/kontia/services/contabilidad/cargarDatosContables";
import {
  listarObligaciones,
  type ObligacionRow,
} from "@/kontia/services/obligacionesService";
import {
  cargarAnalisisRetenciones,
  type AnalisisRetencionesPeriodo,
} from "@/kontia/services/retencionesService";

export type EstadoCruceFiscal = "correcto" | "advertencia" | "discrepancia" | "sin_datos";

export type TipoDiscrepanciaCfdi =
  | "sin_retencion_isr_pf"
  | "faltante_ret_isr"
  | "exceso_ret_isr"
  | "iva_sin_base_retencion"
  | "retencion_en_emitido"
  | "consistente";

export interface CfdiCruceEntrada {
  id: string;
  uuid: string;
  direccion: "emitido" | "recibido";
  cfdiType: string;
  satStatus: string;
  issueDate: string;
  issuerRfc: string;
  issuerName: string;
  receiverRfc: string;
  subtotalCentavos: number;
  ivaCentavos: number;
  retIsrCentavos: number;
  retIvaCentavos: number;
  paymentMethod: string | null;
  currency: string;
}

export interface EntradaComparacionCruzada {
  periodo: string; // YYYY-MM
  rfcEntidad: string;
  toleranciaCentavos?: number | undefined;
  ivaBalanza: {
    trasladadoCentavos: number;
    acreditableCentavos: number;
    retenidoCentavos: number;
    tieneCuentasTrasladado: boolean;
    tieneCuentasAcreditable: boolean;
  };
  cfdis: CfdiCruceEntrada[];
  analisisRetenciones: Pick<AnalisisRetencionesPeriodo, "documentos" | "pagosPpd" | "resumen"> | null;
  obligaciones: Array<
    Pick<
      ObligacionRow,
      "obligationKey" | "obligationName" | "status" | "calculatedAmount" | "presentedAmount"
    >
  >;
}

export interface CruceFiscalFila {
  codigo:
    | "IVA-TRAS-CFDI-VS-BAL"
    | "IVA-ACRED-CFDI-VS-BAL"
    | "RET-ISR-CFDI-VS-OBLIG"
    | "RET-ISR-ESP-VS-DECL"
    | "IVA-ACRED-PF-SIN-RET-ISR"
    | "RET-IVA-EMIT-VS-BAL"
    | "RET-IVA-CFDI-VS-OBLIG";
  titulo: string;
  categoria: "IVA trasladado" | "IVA acreditable" | "Retención ISR" | "Retención IVA";
  fuenteALabel: string;
  fuenteACentavos: number;
  fuenteBLabel: string;
  fuenteBCentavos: number;
  diferenciaCentavos: number; // fuenteA - fuenteB
  estado: EstadoCruceFiscal;
  diagnostico: string;
  fundamento: string;
}

export interface DetalleCfdiCruce {
  id: string;
  uuid: string;
  direccion: "emitido" | "recibido";
  fecha: string;
  contraparteRfc: string;
  contraparteNombre: string;
  tipoPersonaContraparte: "fisica" | "moral" | "desconocido";
  metodoPago: string;
  subtotalCentavos: number;
  ivaCentavos: number;
  retIsrDeclaradoCentavos: number;
  retIsrEsperadoCentavos: number;
  retIvaDeclaradoCentavos: number;
  diferenciaIsrCentavos: number; // declarado - esperado
  relacionRetIsrSobreIvaPct: number | null;
  tipoDiscrepancia: TipoDiscrepanciaCfdi;
  severidad: EstadoCruceFiscal;
  diagnostico: string;
  fundamento: string;
}

export interface ResumenComparacionCruzada {
  periodo: string;
  rfcEntidad: string;
  toleranciaCentavos: number;
  // Totales clave
  ivaTrasladadoCfdiCentavos: number;
  ivaTrasladadoBalanzaCentavos: number;
  ivaTrasladadoPpdCentavos: number;
  ivaAcreditableCfdiCentavos: number;
  ivaAcreditableBalanzaCentavos: number;
  ivaAcreditablePpdCentavos: number;
  retIsrCfdiCentavos: number;
  retIsrEsperadoCentavos: number;
  retIsrObligacionCentavos: number;
  retIvaCfdiRecibidosCentavos: number;
  retIvaObligacionCentavos: number;
  retIvaEmitidosCentavos: number;
  retIvaBalanzaCentavos: number;
  // Conteos
  cfdisEmitidosVigentes: number;
  cfdisRecibidosVigentes: number;
  totalCruces: number;
  totalCorrectos: number;
  totalAdvertencias: number;
  totalDiscrepancias: number;
  totalSinDatos: number;
  cfdisConDiscrepancia: number;
  cfdisPfSinRetencionIsr: number;
  // Salidas
  cruces: CruceFiscalFila[];
  detallesCfdi: DetalleCfdiCruce[];
  estadoGeneral: EstadoCruceFiscal;
}

function esVigente(estatus: string): boolean {
  return estatus.trim().toLowerCase() === "vigente";
}

function esPpd(metodo: string | null): boolean {
  return (metodo ?? "").trim().toUpperCase() === "PPD";
}

function montoObligacionCentavos(
  obligaciones: EntradaComparacionCruzada["obligaciones"],
  key: string,
): { encontrada: boolean; centavos: number; etiquetaOrigen: string } {
  const ob = obligaciones.find((o) => o.obligationKey === key);
  if (!ob) return { encontrada: false, centavos: 0, etiquetaOrigen: "Sin obligación" };
  if (ob.presentedAmount !== null && ob.presentedAmount !== undefined) {
    return {
      encontrada: true,
      centavos: aCentavos(ob.presentedAmount),
      etiquetaOrigen: "Presentado",
    };
  }
  if (ob.calculatedAmount !== null && ob.calculatedAmount !== undefined) {
    return {
      encontrada: true,
      centavos: aCentavos(ob.calculatedAmount),
      etiquetaOrigen: "Calculado",
    };
  }
  return { encontrada: false, centavos: 0, etiquetaOrigen: "Pendiente de importe" };
}

function evaluarDiferencia(
  diferenciaCentavos: number,
  toleranciaCentavos: number,
  hayDatos: boolean,
  severidadSiDifiere: "discrepancia" | "advertencia" = "discrepancia",
): EstadoCruceFiscal {
  if (!hayDatos) return "sin_datos";
  return Math.abs(diferenciaCentavos) <= toleranciaCentavos ? "correcto" : severidadSiDifiere;
}

function moneyTxt(centavos: number): string {
  return new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
  }).format(deCentavos(centavos));
}

/**
 * Ejecuta la comparación cruzada pura entre IVA trasladado/acreditable y
 * retenciones de ISR/IVA declaradas para un período.
 */
export function construirComparacionCruzadaIvaIsr(
  entrada: EntradaComparacionCruzada,
): ResumenComparacionCruzada {
  const tolerancia = Math.max(0, Math.round(entrada.toleranciaCentavos ?? 100));
  const rfcPropio = entrada.rfcEntidad.trim().toUpperCase();

  const emitidosVigentes = entrada.cfdis.filter(
    (c) => c.direccion === "emitido" && c.cfdiType === "I" && esVigente(c.satStatus),
  );
  const recibidosVigentes = entrada.cfdis.filter(
    (c) => c.direccion === "recibido" && c.cfdiType === "I" && esVigente(c.satStatus),
  );

  // Acumulados CFDI
  const ivaTrasladadoCfdiCentavos = sumarCentavos(...emitidosVigentes.map((c) => c.ivaCentavos));
  const ivaTrasladadoPpdCentavos = sumarCentavos(
    ...emitidosVigentes.filter((c) => esPpd(c.paymentMethod)).map((c) => c.ivaCentavos),
  );
  const ivaAcreditableCfdiCentavos = sumarCentavos(...recibidosVigentes.map((c) => c.ivaCentavos));
  const ivaAcreditablePpdCentavos = sumarCentavos(
    ...recibidosVigentes.filter((c) => esPpd(c.paymentMethod)).map((c) => c.ivaCentavos),
  );
  const retIvaEmitidosCentavos = sumarCentavos(...emitidosVigentes.map((c) => c.retIvaCentavos));

  // Retenciones practicadas en recibidos: si tenemos analisisRetenciones lo usamos
  // porque ya excluye PPD diferido e incorpora REP cobrados en el mes sin duplicar.
  const analisis = entrada.analisisRetenciones;
  const retIsrCfdiCentavos = analisis
    ? analisis.resumen.declaradoIsrCentavos
    : sumarCentavos(
        ...recibidosVigentes
          .filter((c) => !esPpd(c.paymentMethod))
          .map((c) => c.retIsrCentavos),
      );
  const retIsrEsperadoCentavos = analisis ? analisis.resumen.esperadoIsrCentavos : 0;
  const retIvaCfdiRecibidosCentavos = analisis
    ? analisis.resumen.declaradoIvaCentavos
    : sumarCentavos(
        ...recibidosVigentes
          .filter((c) => !esPpd(c.paymentMethod))
          .map((c) => c.retIvaCentavos),
      );

  // Mapa rápido por UUID desde analisisRetenciones (para detalle por CFDI)
  const retDocPorUuid = new Map(
    (analisis?.documentos ?? []).map((d) => [d.uuid.trim().toUpperCase(), d]),
  );

  // Balanza
  const ivaTrasladadoBalanzaCentavos = entrada.ivaBalanza.trasladadoCentavos;
  const ivaAcreditableBalanzaCentavos = entrada.ivaBalanza.acreditableCentavos;
  const retIvaBalanzaCentavos = entrada.ivaBalanza.retenidoCentavos;

  // Obligaciones registradas
  const obligRetIsr = montoObligacionCentavos(entrada.obligaciones, "retenciones_isr");
  const obligRetIva = montoObligacionCentavos(entrada.obligaciones, "retenciones_iva");

  // Detalle por CFDI (recibidos con IVA o retención ISR, y emitidos con retención)
  const detallesCfdi: DetalleCfdiCruce[] = [];
  let cfdisPfSinRetencionIsr = 0;

  for (const c of recibidosVigentes) {
    const uuidNorm = c.uuid.trim().toUpperCase();
    const docRet = retDocPorUuid.get(uuidNorm);
    const persona = tipoPersona(c.issuerRfc);
    const metodo = (c.paymentMethod ?? "—").toUpperCase();
    const esDocPpd = esPpd(c.paymentMethod);

    const retIsrDecl = docRet && !esDocPpd ? docRet.retIsrCentavos : esDocPpd ? 0 : c.retIsrCentavos;
    const retIsrEsp = docRet ? docRet.esperadoIsrCentavos : 0;
    const retIvaDecl = docRet && !esDocPpd ? docRet.retIvaCentavos : esDocPpd ? 0 : c.retIvaCentavos;
    const difIsr = retIsrDecl - retIsrEsp;
    const relacionPct =
      c.ivaCentavos > 0 ? Math.round((retIsrDecl / c.ivaCentavos) * 10000) / 100 : null;

    let tipoDiscrepancia: TipoDiscrepanciaCfdi = "consistente";
    let severidad: EstadoCruceFiscal = "correcto";
    let diagnostico = "Sin discrepancia entre IVA acreditable y retención de ISR.";
    let fundamento = "Art. 5 LIVA y Art. 106/113-J LISR.";

    if (esDocPpd && c.ivaCentavos > 0) {
      tipoDiscrepancia = "consistente";
      severidad = "correcto";
      diagnostico =
        "CFDI PPD: el IVA acreditable y la retención de ISR se causan hasta el pago (REP).";
      fundamento = "Art. 1-B LIVA y regla de causación de retenciones en flujo de efectivo.";
    } else if (docRet && docRet.estadoIsr === "faltante") {
      tipoDiscrepancia = "faltante_ret_isr";
      severidad = "discrepancia";
      diagnostico = `ISR retenido insuficiente frente a reglas SAT: faltan ${moneyTxt(retIsrEsp - retIsrDecl)}.`;
      fundamento = "Art. 106 / 113-J / 116 LISR y Art. 27 fr. V LISR (requisito de deducción).";
    } else if (docRet && docRet.estadoIsr === "exceso") {
      tipoDiscrepancia = "exceso_ret_isr";
      severidad = "advertencia";
      diagnostico = `ISR retenido superior al esperado por reglas SAT (+${moneyTxt(retIsrDecl - retIsrEsp)}).`;
      fundamento = "Art. 106 / 113-J / 116 LISR — verificar base y tasa aplicada.";
    } else if (
      tipoPersona(rfcPropio) === "moral" &&
      persona === "fisica" &&
      c.ivaCentavos > 0 &&
      retIsrDecl === 0 &&
      retIsrEsp === 0
    ) {
      // Operación PF -> PM con IVA acreditable pero sin retención de ISR declarada ni regla resuelta
      cfdisPfSinRetencionIsr++;
      tipoDiscrepancia = "sin_retencion_isr_pf";
      severidad = "advertencia";
      diagnostico =
        "Emisor persona física con IVA acreditable y retención ISR en $0.00. Confirmar si es servicio profesional, arrendamiento o RESICO.";
      fundamento =
        "Arts. 106, 113-J y 116 LISR — la omisión de retención pone en riesgo la deducción y el acreditamiento de IVA.";
    } else if (c.ivaCentavos === 0 && retIsrDecl > 0) {
      tipoDiscrepancia = "iva_sin_base_retencion";
      severidad = "advertencia";
      diagnostico =
        "Registra retención de ISR pero IVA trasladado en $0.00. Validar si la operación es exenta o tasa 0%.";
      fundamento = "Art. 2-A y 15 LIVA vs. retención ISR aplicable.";
    }

    detallesCfdi.push({
      id: c.id,
      uuid: c.uuid,
      direccion: "recibido",
      fecha: c.issueDate.slice(0, 10),
      contraparteRfc: c.issuerRfc,
      contraparteNombre: c.issuerName || c.issuerRfc,
      tipoPersonaContraparte: persona,
      metodoPago: metodo,
      subtotalCentavos: c.subtotalCentavos,
      ivaCentavos: c.ivaCentavos,
      retIsrDeclaradoCentavos: retIsrDecl,
      retIsrEsperadoCentavos: retIsrEsp,
      retIvaDeclaradoCentavos: retIvaDecl,
      diferenciaIsrCentavos: difIsr,
      relacionRetIsrSobreIvaPct: relacionPct,
      tipoDiscrepancia,
      severidad,
      diagnostico,
      fundamento,
    });
  }

  // Emitidos con retención de ISR/IVA (riesgo de no acreditar retenciones practicadas por clientes)
  for (const c of emitidosVigentes) {
    if (c.retIsrCentavos <= 0 && c.retIvaCentavos <= 0) continue;
    const relacionPct =
      c.ivaCentavos > 0 ? Math.round((c.retIsrCentavos / c.ivaCentavos) * 10000) / 100 : null;
    detallesCfdi.push({
      id: c.id,
      uuid: c.uuid,
      direccion: "emitido",
      fecha: c.issueDate.slice(0, 10),
      contraparteRfc: c.receiverRfc,
      contraparteNombre: `Cliente ${c.receiverRfc}`,
      tipoPersonaContraparte: tipoPersona(c.receiverRfc),
      metodoPago: (c.paymentMethod ?? "—").toUpperCase(),
      subtotalCentavos: c.subtotalCentavos,
      ivaCentavos: c.ivaCentavos,
      retIsrDeclaradoCentavos: c.retIsrCentavos,
      retIsrEsperadoCentavos: c.retIsrCentavos,
      retIvaDeclaradoCentavos: c.retIvaCentavos,
      diferenciaIsrCentavos: 0,
      relacionRetIsrSobreIvaPct: relacionPct,
      tipoDiscrepancia: "retencion_en_emitido",
      severidad: "correcto",
      diagnostico:
        "CFDI emitido con retención practicada por el cliente; verificar acreditamiento en pagos provisionales.",
      fundamento: "Art. 14 LISR y Art. 1-A / 5 LIVA.",
    });
  }

  // Ordenar: primero discrepancias, luego advertencias, luego consistentes; mayor IVA primero
  const ordenSeveridad: Record<EstadoCruceFiscal, number> = {
    discrepancia: 0,
    advertencia: 1,
    correcto: 2,
    sin_datos: 3,
  };
  detallesCfdi.sort((a, b) => {
    const s = ordenSeveridad[a.severidad] - ordenSeveridad[b.severidad];
    if (s !== 0) return s;
    return Math.abs(b.diferenciaIsrCentavos) - Math.abs(a.diferenciaIsrCentavos) || b.ivaCentavos - a.ivaCentavos;
  });

  // Matriz de cruces automáticos
  const cruces: CruceFiscalFila[] = [];

  // 1. IVA trasladado: CFDI emitidos vs Balanza
  const difIvaTras = ivaTrasladadoCfdiCentavos - ivaTrasladadoBalanzaCentavos;
  const hayIvaTras =
    emitidosVigentes.length > 0 || entrada.ivaBalanza.tieneCuentasTrasladado || ivaTrasladadoBalanzaCentavos !== 0;
  let estadoIvaTras = evaluarDiferencia(difIvaTras, tolerancia, hayIvaTras);
  let diagIvaTras = "El IVA trasladado en CFDI emitidos coincide con la balanza del período.";
  if (!hayIvaTras) {
    diagIvaTras = "Sin CFDI emitidos ni cuentas de IVA trasladado con movimiento en el período.";
  } else if (estadoIvaTras !== "correcto") {
    const explicaPpd =
      ivaTrasladadoPpdCentavos > 0 && Math.abs(difIvaTras - ivaTrasladadoPpdCentavos) <= tolerancia;
    if (explicaPpd) {
      estadoIvaTras = "advertencia";
      diagIvaTras = `Diferencia de ${moneyTxt(difIvaTras)} explicada íntegramente por IVA de facturas PPD pendientes de cobro (${moneyTxt(ivaTrasladadoPpdCentavos)}).`;
    } else {
      diagIvaTras =
        difIvaTras > 0
          ? `Los CFDI emitidos registran ${moneyTxt(difIvaTras)} más de IVA trasladado que la balanza. Revisar pólizas faltantes o cobros PPD.`
          : `La balanza refleja ${moneyTxt(-difIvaTras)} más de IVA trasladado que los CFDI emitidos del mes (posibles cobros PPD de meses previos).`;
    }
  }
  cruces.push({
    codigo: "IVA-TRAS-CFDI-VS-BAL",
    titulo: "IVA trasladado: CFDI emitidos vs. Balanza",
    categoria: "IVA trasladado",
    fuenteALabel: "CFDI emitidos vigentes",
    fuenteACentavos: ivaTrasladadoCfdiCentavos,
    fuenteBLabel: "Balanza (208 / 203)",
    fuenteBCentavos: ivaTrasladadoBalanzaCentavos,
    diferenciaCentavos: difIvaTras,
    estado: estadoIvaTras,
    diagnostico: diagIvaTras,
    fundamento: "Arts. 1 y 1-B LIVA · Anexo 24 RMF (cuenta 208 cobrado vs. 209 pendiente).",
  });

  // 2. IVA acreditable: CFDI recibidos vs Balanza
  const difIvaAcred = ivaAcreditableCfdiCentavos - ivaAcreditableBalanzaCentavos;
  const hayIvaAcred =
    recibidosVigentes.length > 0 || entrada.ivaBalanza.tieneCuentasAcreditable || ivaAcreditableBalanzaCentavos !== 0;
  let estadoIvaAcred = evaluarDiferencia(difIvaAcred, tolerancia, hayIvaAcred);
  let diagIvaAcred = "El IVA acreditable en CFDI recibidos coincide con la balanza del período.";
  if (!hayIvaAcred) {
    diagIvaAcred = "Sin CFDI recibidos ni cuentas de IVA acreditable con movimiento en el período.";
  } else if (estadoIvaAcred !== "correcto") {
    const explicaPpd =
      ivaAcreditablePpdCentavos > 0 && Math.abs(difIvaAcred - ivaAcreditablePpdCentavos) <= tolerancia;
    if (explicaPpd) {
      estadoIvaAcred = "advertencia";
      diagIvaAcred = `Diferencia de ${moneyTxt(difIvaAcred)} explicada por IVA de facturas recibidas PPD pendientes de pago (${moneyTxt(ivaAcreditablePpdCentavos)}).`;
    } else {
      diagIvaAcred =
        difIvaAcred > 0
          ? `Los CFDI recibidos superan en ${moneyTxt(difIvaAcred)} al IVA acreditable contable. Validar pagos PPD, gastos no deducibles o pólizas pendientes.`
          : `La balanza acredita ${moneyTxt(-difIvaAcred)} más que los CFDI recibidos del mes. Revisar pagos PPD anteriores o acreditamientos duplicados.`;
    }
  }
  cruces.push({
    codigo: "IVA-ACRED-CFDI-VS-BAL",
    titulo: "IVA acreditable: CFDI recibidos vs. Balanza",
    categoria: "IVA acreditable",
    fuenteALabel: "CFDI recibidos vigentes",
    fuenteACentavos: ivaAcreditableCfdiCentavos,
    fuenteBLabel: "Balanza (118 / 106)",
    fuenteBCentavos: ivaAcreditableBalanzaCentavos,
    diferenciaCentavos: difIvaAcred,
    estado: estadoIvaAcred,
    diagnostico: diagIvaAcred,
    fundamento: "Arts. 4 y 5 LIVA · Anexo 24 RMF (cuenta 118 pagado vs. 119 pendiente).",
  });

  // 3. Retenciones ISR: CFDI/REP vs Obligación registrada
  const difRetIsrOblig = retIsrCfdiCentavos - obligRetIsr.centavos;
  const hayRetIsrOblig = retIsrCfdiCentavos > 0 || obligRetIsr.encontrada;
  const estadoRetIsrOblig = !obligRetIsr.encontrada && retIsrCfdiCentavos > 0
    ? "advertencia"
    : evaluarDiferencia(difRetIsrOblig, tolerancia, hayRetIsrOblig);
  cruces.push({
    codigo: "RET-ISR-CFDI-VS-OBLIG",
    titulo: "Retenciones ISR: CFDI/REP vs. Obligación",
    categoria: "Retención ISR",
    fuenteALabel: "Retenido en CFDI/REP",
    fuenteACentavos: retIsrCfdiCentavos,
    fuenteBLabel: obligRetIsr.encontrada ? `Obligación (${obligRetIsr.etiquetaOrigen})` : "Obligación ISR ret.",
    fuenteBCentavos: obligRetIsr.centavos,
    diferenciaCentavos: difRetIsrOblig,
    estado: estadoRetIsrOblig,
    diagnostico: !hayRetIsrOblig
      ? "Sin retenciones de ISR declaradas ni obligación registrada en el período."
      : !obligRetIsr.encontrada && retIsrCfdiCentavos > 0
        ? `Los CFDI acumulan ${moneyTxt(retIsrCfdiCentavos)} de ISR retenido pero la obligación retenciones_isr no tiene importe registrado.`
        : estadoRetIsrOblig === "correcto"
          ? "El total de ISR retenido en CFDI/REP cuadra con la obligación registrada."
          : `Diferencia de ${moneyTxt(difRetIsrOblig)} entre ISR retenido en comprobantes y el importe de la obligación.`,
    fundamento: "Art. 106, 113-J y 116 LISR · Entero mensual día 17.",
  });

  // 4. Retenciones ISR: Esperado por reglas SAT vs Declarado en CFDI/REP
  const difRetIsrEsp = retIsrEsperadoCentavos - retIsrCfdiCentavos;
  const hayRetIsrEsp = Boolean(analisis) && (retIsrEsperadoCentavos > 0 || retIsrCfdiCentavos > 0);
  const estadoRetIsrEsp = !hayRetIsrEsp
    ? "sin_datos"
    : Math.abs(difRetIsrEsp) <= tolerancia
      ? "correcto"
      : difRetIsrEsp > tolerancia
        ? "discrepancia"
        : "advertencia";
  cruces.push({
    codigo: "RET-ISR-ESP-VS-DECL",
    titulo: "Retenciones ISR: Esperado SAT vs. Declarado",
    categoria: "Retención ISR",
    fuenteALabel: "Esperado (reglas SAT)",
    fuenteACentavos: retIsrEsperadoCentavos,
    fuenteBLabel: "Declarado en CFDI/REP",
    fuenteBCentavos: retIsrCfdiCentavos,
    diferenciaCentavos: difRetIsrEsp,
    estado: estadoRetIsrEsp,
    diagnostico: !hayRetIsrEsp
      ? "No hay retenciones de ISR exigibles evaluadas en el período."
      : estadoRetIsrEsp === "correcto"
        ? "Las retenciones de ISR declaradas coinciden con las reglas aprobadas SAT."
        : difRetIsrEsp > 0
          ? `Faltante acumulado de ${moneyTxt(difRetIsrEsp)} en retenciones de ISR respecto a reglas vigentes.`
          : `Exceso acumulado de ${moneyTxt(-difRetIsrEsp)} retenido sobre el importe calculado por reglas.`,
    fundamento: "Matriz sat_reglas_retencion · Arts. 106, 113-J y 116 LISR.",
  });

  // 5. Cruce directo IVA acreditable de Personas Físicas sin retención de ISR
  const pfConIva = recibidosVigentes.filter(
    (c) => tipoPersona(c.issuerRfc) === "fisica" && c.ivaCentavos > 0 && !esPpd(c.paymentMethod),
  );
  const ivaPfSinRet = sumarCentavos(
    ...pfConIva.filter((c) => c.retIsrCentavos === 0).map((c) => c.ivaCentavos),
  );
  const ivaPfConRet = sumarCentavos(
    ...pfConIva.filter((c) => c.retIsrCentavos > 0).map((c) => c.ivaCentavos),
  );
  const hayPfMoral = tipoPersona(rfcPropio) === "moral" && pfConIva.length > 0;
  const estadoPfSinRet: EstadoCruceFiscal = !hayPfMoral
    ? "sin_datos"
    : cfdisPfSinRetencionIsr > 0 || ivaPfSinRet > tolerancia
      ? "advertencia"
      : "correcto";
  cruces.push({
    codigo: "IVA-ACRED-PF-SIN-RET-ISR",
    titulo: "IVA acreditable PF vs. Cobertura retención ISR",
    categoria: "IVA acreditable",
    fuenteALabel: "IVA PF con ret. ISR",
    fuenteACentavos: ivaPfConRet,
    fuenteBLabel: "IVA PF total PUE",
    fuenteBCentavos: ivaPfConRet + ivaPfSinRet,
    diferenciaCentavos: -ivaPfSinRet,
    estado: estadoPfSinRet,
    diagnostico: !hayPfMoral
      ? "Sin CFDI PUE recibidos de personas físicas con IVA acreditable en el período."
      : ivaPfSinRet <= tolerancia
        ? "Todo el IVA acreditable de proveedores persona física (PUE) cuenta con retención de ISR."
        : `${moneyTxt(ivaPfSinRet)} de IVA acreditable de personas físicas carecen de retención ISR declarada (${cfdisPfSinRetencionIsr} CFDI por confirmar).`,
    fundamento: "Art. 5 fr. I y IV LIVA · Art. 27 fr. V LISR (acreditamiento sujeto a retención).",
  });

  // 6. Retenciones IVA: CFDI recibidos vs Obligación
  const difRetIvaOblig = retIvaCfdiRecibidosCentavos - obligRetIva.centavos;
  const hayRetIvaOblig = retIvaCfdiRecibidosCentavos > 0 || obligRetIva.encontrada;
  const estadoRetIvaOblig = !obligRetIva.encontrada && retIvaCfdiRecibidosCentavos > 0
    ? "advertencia"
    : evaluarDiferencia(difRetIvaOblig, tolerancia, hayRetIvaOblig);
  cruces.push({
    codigo: "RET-IVA-CFDI-VS-OBLIG",
    titulo: "Retenciones IVA: CFDI/REP vs. Obligación",
    categoria: "Retención IVA",
    fuenteALabel: "Retenido en CFDI/REP",
    fuenteACentavos: retIvaCfdiRecibidosCentavos,
    fuenteBLabel: obligRetIva.encontrada ? `Obligación (${obligRetIva.etiquetaOrigen})` : "Obligación IVA ret.",
    fuenteBCentavos: obligRetIva.centavos,
    diferenciaCentavos: difRetIvaOblig,
    estado: estadoRetIvaOblig,
    diagnostico: !hayRetIvaOblig
      ? "Sin retenciones de IVA declaradas ni obligación registrada en el período."
      : !obligRetIva.encontrada && retIvaCfdiRecibidosCentavos > 0
        ? `Los CFDI acumulan ${moneyTxt(retIvaCfdiRecibidosCentavos)} de IVA retenido pero la obligación retenciones_iva no tiene importe.`
        : estadoRetIvaOblig === "correcto"
          ? "El IVA retenido en CFDI/REP cuadra con la obligación registrada."
          : `Diferencia de ${moneyTxt(difRetIvaOblig)} entre IVA retenido en comprobantes y el importe de la obligación.`,
    fundamento: "Art. 1-A y Art. 3 LIVA · Entero mensual día 17.",
  });

  // 7. Retenciones IVA en emitidos vs Balanza (iva_retenido)
  const difRetIvaEmit = retIvaEmitidosCentavos - retIvaBalanzaCentavos;
  const hayRetIvaEmit = retIvaEmitidosCentavos > 0 || retIvaBalanzaCentavos !== 0;
  cruces.push({
    codigo: "RET-IVA-EMIT-VS-BAL",
    titulo: "IVA retenido por clientes: Emitidos vs. Balanza",
    categoria: "Retención IVA",
    fuenteALabel: "ret_iva en emitidos",
    fuenteACentavos: retIvaEmitidosCentavos,
    fuenteBLabel: "Balanza (iva_retenido)",
    fuenteBCentavos: retIvaBalanzaCentavos,
    diferenciaCentavos: difRetIvaEmit,
    estado: evaluarDiferencia(difRetIvaEmit, tolerancia, hayRetIvaEmit, "advertencia"),
    diagnostico: !hayRetIvaEmit
      ? "Sin retenciones de IVA practicadas por clientes en el período."
      : Math.abs(difRetIvaEmit) <= tolerancia
        ? "Las retenciones de IVA en facturas emitidas coinciden con la cuenta contable iva_retenido."
        : `Diferencia de ${moneyTxt(difRetIvaEmit)} entre ret_iva en emitidos y el saldo contable acreditable de IVA retenido.`,
    fundamento: "Art. 1-A y Art. 5-D LIVA — disminuible del IVA a cargo del período.",
  });

  const totalCorrectos = cruces.filter((c) => c.estado === "correcto").length;
  const totalAdvertencias = cruces.filter((c) => c.estado === "advertencia").length;
  const totalDiscrepancias = cruces.filter((c) => c.estado === "discrepancia").length;
  const totalSinDatos = cruces.filter((c) => c.estado === "sin_datos").length;
  const cfdisConDiscrepancia = detallesCfdi.filter(
    (d) => d.severidad === "discrepancia" || d.severidad === "advertencia",
  ).length;

  const estadoGeneral: EstadoCruceFiscal =
    totalDiscrepancias > 0
      ? "discrepancia"
      : totalAdvertencias > 0
        ? "advertencia"
        : totalCorrectos > 0
          ? "correcto"
          : "sin_datos";

  return {
    periodo: entrada.periodo,
    rfcEntidad: rfcPropio,
    toleranciaCentavos: tolerancia,
    ivaTrasladadoCfdiCentavos,
    ivaTrasladadoBalanzaCentavos,
    ivaTrasladadoPpdCentavos,
    ivaAcreditableCfdiCentavos,
    ivaAcreditableBalanzaCentavos,
    ivaAcreditablePpdCentavos,
    retIsrCfdiCentavos,
    retIsrEsperadoCentavos,
    retIsrObligacionCentavos: obligRetIsr.centavos,
    retIvaCfdiRecibidosCentavos,
    retIvaObligacionCentavos: obligRetIva.centavos,
    retIvaEmitidosCentavos,
    retIvaBalanzaCentavos,
    cfdisEmitidosVigentes: emitidosVigentes.length,
    cfdisRecibidosVigentes: recibidosVigentes.length,
    totalCruces: cruces.length,
    totalCorrectos,
    totalAdvertencias,
    totalDiscrepancias,
    totalSinDatos,
    cfdisConDiscrepancia,
    cfdisPfSinRetencionIsr,
    cruces,
    detallesCfdi,
    estadoGeneral,
  };
}

/** Carga datos reales desde Supabase y construye la comparación cruzada del período. */
export async function cargarComparacionCruzadaIvaIsr(params: {
  organizationId: string;
  legalEntityId: string;
  rfcEntidad: string;
  anio: number;
  mes: number;
  obligaciones?: EntradaComparacionCruzada["obligaciones"] | undefined;
  toleranciaCentavos?: number | undefined;
}): Promise<ResumenComparacionCruzada> {
  const sb = getSupabase();
  const periodo = `${params.anio}-${String(params.mes).padStart(2, "0")}`;
  const inicio = new Date(Date.UTC(params.anio, params.mes - 1, 1)).toISOString();
  const fin = new Date(Date.UTC(params.anio, params.mes, 1)).toISOString();
  const desde = `${periodo}-01`;
  const hasta = new Date(Date.UTC(params.anio, params.mes, 0)).toISOString().slice(0, 10);
  const rfcPropio = params.rfcEntidad.trim().toUpperCase();

  const [datosContables, saldoFavorAnterior, cfdisRes, analisisRet, obligacionesCargadas] =
    await Promise.all([
      cargarDatosContables(params.legalEntityId),
      obtenerSaldoAFavorIvaAnterior({
        organizationId: params.organizationId,
        legalEntityId: params.legalEntityId,
        anio: params.anio,
        mes: params.mes,
      }).catch(() => 0),
      sb
        .from("cfdi_documents")
        .select(
          "id, uuid, cfdi_type, sat_status, issue_date, issuer_rfc, issuer_name, receiver_rfc, subtotal_amount, iva_amount, ret_isr, ret_iva, payment_method, currency",
        )
        .eq("organization_id", params.organizationId)
        .eq("legal_entity_id", params.legalEntityId)
        .gte("issue_date", inicio)
        .lt("issue_date", fin)
        .order("issue_date", { ascending: true }),
      cargarAnalisisRetenciones({
        organizationId: params.organizationId,
        legalEntityId: params.legalEntityId,
        anio: params.anio,
        mes: params.mes,
      }).catch(() => null),
      params.obligaciones !== undefined
        ? Promise.resolve(params.obligaciones)
        : listarObligaciones({
            organizationId: params.organizationId,
            legalEntityId: params.legalEntityId,
            anio: params.anio,
            mes: params.mes,
          }).catch(() => [] as EntradaComparacionCruzada["obligaciones"]),
    ]);

  if (cfdisRes.error) {
    throw new Error(`Leyendo CFDI del período para cruce fiscal: ${cfdisRes.error.message}`);
  }

  const filasMes = calcularBalanza(datosContables, { desde, hasta }).filas as CuentaFiscal[];
  const ivaCalc = calcularIvaSugerido({
    filas: filasMes,
    saldoAFavorAnteriorCentavos: saldoFavorAnterior,
  });

  const tieneCuentasTrasladado = ivaCalc.detalles.some((d) => d.rol === "iva_trasladado");
  const tieneCuentasAcreditable = ivaCalc.detalles.some((d) => d.rol === "iva_acreditable");

  interface CfdiRawRow {
    id: string | number;
    uuid: string | null;
    cfdi_type: string | null;
    sat_status: string | null;
    issue_date: string | null;
    issuer_rfc: string | null;
    issuer_name: string | null;
    receiver_rfc: string | null;
    subtotal_amount: number | string | null;
    iva_amount: number | string | null;
    ret_isr: number | string | null;
    ret_iva: number | string | null;
    payment_method: string | null;
    currency: string | null;
  }

  const cfdis: CfdiCruceEntrada[] = [];
  for (const raw of (cfdisRes.data ?? []) as CfdiRawRow[]) {
    const issuerRfc = String(raw.issuer_rfc ?? "").trim().toUpperCase();
    const receiverRfc = String(raw.receiver_rfc ?? "").trim().toUpperCase();
    const direccion: "emitido" | "recibido" | null =
      issuerRfc === rfcPropio ? "emitido" : receiverRfc === rfcPropio ? "recibido" : null;
    if (!direccion) continue;

    cfdis.push({
      id: String(raw.id),
      uuid: String(raw.uuid ?? ""),
      direccion,
      cfdiType: String(raw.cfdi_type ?? "").toUpperCase(),
      satStatus: String(raw.sat_status ?? ""),
      issueDate: String(raw.issue_date ?? ""),
      issuerRfc,
      issuerName: String(raw.issuer_name ?? ""),
      receiverRfc,
      subtotalCentavos: aCentavos(raw.subtotal_amount),
      ivaCentavos: aCentavos(raw.iva_amount),
      retIsrCentavos: aCentavos(raw.ret_isr),
      retIvaCentavos: aCentavos(raw.ret_iva),
      paymentMethod: raw.payment_method ? String(raw.payment_method) : null,
      currency: String(raw.currency ?? "MXN"),
    });
  }

  return construirComparacionCruzadaIvaIsr({
    periodo,
    rfcEntidad: rfcPropio,
    toleranciaCentavos: params.toleranciaCentavos,
    ivaBalanza: {
      trasladadoCentavos: ivaCalc.trasladadoCentavos,
      acreditableCentavos: ivaCalc.acreditableCentavos,
      retenidoCentavos: ivaCalc.retenidoCuentasCentavos,
      tieneCuentasTrasladado,
      tieneCuentasAcreditable,
    },
    cfdis,
    analisisRetenciones: analisisRet,
    obligaciones: obligacionesCargadas,
  });
}

function escaparCsv(valor: string | number): string {
  const txt = String(valor ?? "");
  if (/[",\n\r]/.test(txt)) {
    return `"${txt.replace(/"/g, '""')}"`;
  }
  return txt;
}

/** Genera CSV UTF-8 con BOM listo para abrir en Excel. */
export function generarCsvComparacionCruzada(resumen: ResumenComparacionCruzada): string {
  const lineas: string[] = [];
  lineas.push(
    [
      "Seccion",
      "Codigo/UUID",
      "Concepto/Contraparte",
      "Direccion/RFC",
      "MetodoPago",
      "FuenteA/IVA",
      "FuenteB/ISRDeclarado",
      "ISREsperado",
      "Diferencia",
      "Estado",
      "Diagnostico",
      "Fundamento",
    ]
      .map(escaparCsv)
      .join(","),
  );

  for (const c of resumen.cruces) {
    lineas.push(
      [
        "CRUCE",
        c.codigo,
        c.titulo,
        c.categoria,
        "",
        deCentavos(c.fuenteACentavos).toFixed(2),
        deCentavos(c.fuenteBCentavos).toFixed(2),
        "",
        deCentavos(c.diferenciaCentavos).toFixed(2),
        c.estado,
        c.diagnostico,
        c.fundamento,
      ]
        .map(escaparCsv)
        .join(","),
    );
  }

  for (const d of resumen.detallesCfdi) {
    lineas.push(
      [
        "CFDI",
        d.uuid,
        d.contraparteNombre,
        `${d.direccion}:${d.contraparteRfc}`,
        d.metodoPago,
        deCentavos(d.ivaCentavos).toFixed(2),
        deCentavos(d.retIsrDeclaradoCentavos).toFixed(2),
        deCentavos(d.retIsrEsperadoCentavos).toFixed(2),
        deCentavos(d.diferenciaIsrCentavos).toFixed(2),
        d.severidad,
        d.diagnostico,
        d.fundamento,
      ]
        .map(escaparCsv)
        .join(","),
    );
  }

  return `\uFEFF${lineas.join("\n")}`;
}
