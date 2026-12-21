/**
 * KONTIA — Exportación masiva (CSV y documento PDF moderno) de cobros PPD sin REP
 * ---------------------------------------------------------------------------
 * Genera:
 *   1. Archivo CSV UTF-8 (con BOM para Excel en México) con todas las columnas de
 *      validación fiscal: efectivo > $2,000 MXN, estatus Art. 69-B del SAT
 *      (incluyendo fecha de publicación y oficio) y resultado de ejecución.
 *   2. Documento PDF ejecutivo moderno (`pdfmake`) con cabecera de marca,
 *      tarjetas de resumen tabular, tabla con estatus 69-B y fundamento legal.
 */
import type { Content, CustomTableLayout, TDocumentDefinitions } from "pdfmake/interfaces";
import { construirCsvCompleto } from "@/kontia/services/reportes/exportarReporte";
import { renderPdf } from "@/kontia/services/pdfActa";
import type {
  CobroPpdEvaluado,
  EstadoEjecucionCobroPpd,
  ResultadoCobroPpdItem,
  ResultadoConfirmacionMasivaPpd,
} from "@/kontia/services/cobrosPpdMasivo";
import {
  etiquetaFuenteSat,
  type VerificacionSatContribuyente,
} from "@/kontia/services/satVerificacionService";

export interface ExportacionCobrosPpdInput {
  items: ResultadoCobroPpdItem[];
  empresaNombre?: string | undefined;
  empresaRfc?: string | undefined;
  filtroAplicado?: string | undefined;
  resumenEjecucion?: Pick<
    ResultadoConfirmacionMasivaPpd,
    "confirmados" | "omitidos" | "fallidos" | "polizasPropuestas"
  > | null;
  verificacionesSat?: Record<string, VerificacionSatContribuyente> | undefined;
  generadoEn?: string;
}

const COLOR = {
  azul: "#173b52",
  azulOscuro: "#0b2537",
  teal: "#137d75",
  tealSuave: "#d8eeea",
  tealClaro: "#a9d8d0",
  texto: "#14283c",
  mutado: "#51657a",
  borde: "#dde6ef",
  cebra: "#f8fafc",
  blanco: "#ffffff",
  rojo: "#b91c1c",
  ambar: "#b45309",
  verde: "#047857",
} as const;

const fmtMoneda = (cents: number, moneda = "MXN"): string =>
  (cents / 100).toLocaleString("es-MX", {
    style: "currency",
    currency: moneda || "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const etiquetaFormaPago = (forma: string | null): string => {
  const f = String(forma ?? "").trim();
  if (f === "01") return "01 · Efectivo";
  if (f === "02") return "02 · Cheque";
  if (f === "03") return "03 · Transferencia";
  if (f === "04") return "04 · Tarjeta crédito";
  if (f === "28") return "28 · Tarjeta débito";
  return f || "Sin forma";
};

const etiquetaResultadoEjecucion = (estado: EstadoEjecucionCobroPpd): string => {
  switch (estado) {
    case "confirmado":
      return "Confirmado en lote";
    case "confirmado_sin_banco":
      return "Confirmado (excepción sin banco)";
    case "omitido_filtro":
      return "Omitido por filtros automáticos";
    case "error":
      return "Error al confirmar";
    default:
      return "Evaluado (pendiente de confirmar)";
  }
};

const etiquetaDictamenValidacion = (ev: CobroPpdEvaluado): string => {
  if (ev.bloqueadoFiscal) return "Bloqueado fiscal";
  if (ev.elegible) return "Elegible";
  if (ev.elegibleConExcepcionBanco) return "Elegible con excepción sin banco";
  return "Excluido";
};

export function itemsExportacionDesdeEvaluados(
  evaluados: CobroPpdEvaluado[],
): ResultadoCobroPpdItem[] {
  return evaluados.map((evaluado) => ({
    evaluado,
    resultadoEjecucion: "pendiente",
    mensajeEjecucion:
      evaluado.motivosBloqueo.map((m) => m.titulo).join(" · ") || "Aprobado para confirmación",
  }));
}

/**
 * Construye la matriz tabular para exportación masiva a CSV (con encabezados completos).
 */
export function construirFilasCsvCobrosPpd(
  input: ExportacionCobrosPpdInput,
): Array<Array<string | number>> {
  const encabezados = [
    "Folio cobro",
    "Fecha cobro",
    "RFC cliente",
    "Razón social",
    "Forma de pago",
    "Importe",
    "Moneda",
    "Facturas aplicadas",
    "Referencia",
    "Estatus REP",
    "Respaldo bancario",
    "Estatus Art. 69-B SAT",
    "Fecha publicación 69-B",
    "Oficio 69-B",
    "Verificación API SAT",
    "Filtro efectivo > $2,000 MXN",
    "Dictamen validación",
    "Resultado ejecución",
    "Detalle / Fundamento",
  ];

  const filas: Array<Array<string | number>> = [encabezados];

  for (const item of input.items) {
    const ev = item.evaluado;
    const c = ev.cobro;
    const verSat =
      input.verificacionesSat?.[c.id] ??
      input.verificacionesSat?.[c.customerRfc.trim().toUpperCase()];
    const textoApiSat = verSat
      ? [
          etiquetaFuenteSat(verSat.fuente),
          verSat.detalleEstructura,
          verSat.cfdiSat ? `CFDI ${verSat.cfdiSat.estado}` : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "Pendiente de consulta en vivo";
    const importeDecimal = Number((c.amountCents / 100).toFixed(2));
    const respaldoBanco = c.tieneBanco
      ? "Con movimiento bancario"
      : c.tieneExcepcionBanco
        ? "Excepción sin banco aprobada"
        : "Sin respaldo bancario";
    const detalleMotivos = [
      item.mensajeEjecucion,
      ...ev.motivosBloqueo.map((m) => m.fundamento).filter(Boolean),
    ]
      .filter(Boolean)
      .join(" | ");

    filas.push([
      c.collectionNumber,
      c.collectionDate,
      c.customerRfc,
      c.customerName,
      etiquetaFormaPago(c.paymentForm),
      importeDecimal,
      c.currency || "MXN",
      c.facturasCount,
      c.reference ?? "",
      c.tieneRep ? "Con REP" : "Sin REP",
      respaldoBanco,
      ev.estatus69b.etiqueta,
      ev.estatus69b.fechaPublicacion ?? "",
      ev.estatus69b.oficio ?? "",
      textoApiSat,
      ev.bloqueadoEfectivo ? "Bloqueado (> $2,000 MXN en efectivo)" : "Cumple",
      etiquetaDictamenValidacion(ev),
      etiquetaResultadoEjecucion(item.resultadoEjecucion),
      detalleMotivos,
    ]);
  }

  return filas;
}

export function construirCsvCobrosPpd(input: ExportacionCobrosPpdInput): string {
  return construirCsvCompleto(construirFilasCsvCobrosPpd(input));
}

function dispararDescargaBlob(blob: Blob, nombreArchivo: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombreArchivo;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function descargarCsvCobrosPpd(
  input: ExportacionCobrosPpdInput,
  nombreArchivo?: string,
): void {
  const fecha = (input.generadoEn ?? new Date().toISOString()).slice(0, 10);
  const archivo = nombreArchivo ?? `confirmacion-masiva-cobros-ppd-${fecha}.csv`;
  const csv = construirCsvCobrosPpd(input);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  dispararDescargaBlob(blob, archivo);
}

const layoutModernoTabla: CustomTableLayout = {
  hLineWidth: (i, node) => (i === 0 || i === 1 || i === node.table.body.length ? 1 : 0.5),
  vLineWidth: () => 0,
  hLineColor: (i) => (i === 1 ? COLOR.teal : COLOR.borde),
  fillColor: (rowIndex) => {
    if (rowIndex === 0) return COLOR.azul;
    return rowIndex % 2 === 1 ? COLOR.blanco : COLOR.cebra;
  },
  paddingLeft: () => 6,
  paddingRight: () => 6,
  paddingTop: () => 5,
  paddingBottom: () => 5,
};

function colorEstatus69bPdf(codigo: CobroPpdEvaluado["estatus69b"]["codigo"]): string {
  if (codigo === "definitivo") return COLOR.rojo;
  if (codigo === "presunto") return COLOR.ambar;
  return COLOR.verde;
}

/**
 * Construye el documento ejecutivo moderno (pdfmake) con los resultados de
 * validación y confirmación masiva de cobros PPD sin REP y el estatus Art. 69-B SAT.
 */
export function construirDefinicionPdfCobrosPpd(
  input: ExportacionCobrosPpdInput,
): TDocumentDefinitions {
  const fechaHora = (input.generadoEn ?? new Date().toISOString()).replace("T", " ").slice(0, 16);
  const total = input.items.length;
  const bloqueadosEfectivo = input.items.filter((i) => i.evaluado.bloqueadoEfectivo).length;
  const bloqueados69b = input.items.filter((i) => i.evaluado.bloqueado69b).length;
  const elegiblesOConfirmados = input.resumenEjecucion
    ? input.resumenEjecucion.confirmados
    : input.items.filter((i) => i.evaluado.elegibleConExcepcionBanco).length;
  const montoTotalCents = input.items.reduce((acc, i) => acc + i.evaluado.cobro.amountCents, 0);

  const subtitulo = [
    input.empresaNombre || "Entidad fiscal activa",
    input.empresaRfc ? `RFC ${input.empresaRfc}` : null,
    `Generado ${fechaHora}`,
    input.filtroAplicado ? `Vista: ${input.filtroAplicado}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const tarjetaKpi = (
    titulo: string,
    valor: string,
    detalle: string,
    acento?: string,
  ): Content => ({
    stack: [
      { text: titulo.toUpperCase(), fontSize: 7.5, bold: true, color: COLOR.mutado },
      {
        text: valor,
        fontSize: 15,
        bold: true,
        color: acento ?? COLOR.azulOscuro,
        margin: [0, 3, 0, 1],
      },
      { text: detalle, fontSize: 7.5, color: COLOR.mutado },
    ],
    fillColor: COLOR.cebra,
    margin: [4, 4, 4, 4],
  });

  const encabezadosPdf: Content[] = [
    { text: "Folio / Fecha", fontSize: 8, bold: true, color: COLOR.blanco },
    { text: "Cliente / RFC", fontSize: 8, bold: true, color: COLOR.blanco },
    { text: "Forma", fontSize: 8, bold: true, color: COLOR.blanco },
    { text: "Importe", fontSize: 8, bold: true, color: COLOR.blanco, alignment: "right" },
    { text: "Estatus Art. 69-B SAT", fontSize: 8, bold: true, color: COLOR.blanco },
    { text: "Efectivo > $2,000", fontSize: 8, bold: true, color: COLOR.blanco },
    { text: "Dictamen / Resultado", fontSize: 8, bold: true, color: COLOR.blanco },
  ];

  const filasPdf: Content[][] = input.items.map((item) => {
    const ev = item.evaluado;
    const c = ev.cobro;
    const meta69b = [
      ev.estatus69b.fechaPublicacion ? `Pub. ${ev.estatus69b.fechaPublicacion}` : null,
      ev.estatus69b.oficio ? `Of. ${ev.estatus69b.oficio}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const textoDictamen =
      item.resultadoEjecucion !== "pendiente"
        ? `${etiquetaResultadoEjecucion(item.resultadoEjecucion)}\n${item.mensajeEjecucion}`
        : etiquetaDictamenValidacion(ev);

    return [
      {
        stack: [
          { text: c.collectionNumber, fontSize: 8, bold: true, color: COLOR.texto },
          {
            text: `${c.collectionDate} · ${c.facturasCount} fact.`,
            fontSize: 7,
            color: COLOR.mutado,
          },
        ],
      },
      {
        stack: [
          { text: c.customerName, fontSize: 8, color: COLOR.texto },
          { text: c.customerRfc, fontSize: 7, color: COLOR.mutado },
        ],
      },
      { text: etiquetaFormaPago(c.paymentForm), fontSize: 7.5, color: COLOR.texto },
      {
        text: fmtMoneda(c.amountCents, c.currency),
        fontSize: 8,
        bold: true,
        alignment: "right",
        color: COLOR.texto,
      },
      {
        stack: [
          {
            text: ev.estatus69b.etiqueta,
            fontSize: 7.5,
            bold: true,
            color: colorEstatus69bPdf(ev.estatus69b.codigo),
          },
          ...(meta69b ? [{ text: meta69b, fontSize: 6.5, color: COLOR.mutado }] : []),
        ],
      },
      {
        text: ev.bloqueadoEfectivo ? "Bloqueado (> $2,000)" : "Cumple",
        fontSize: 7.5,
        bold: ev.bloqueadoEfectivo,
        color: ev.bloqueadoEfectivo ? COLOR.ambar : COLOR.verde,
      },
      {
        text: textoDictamen,
        fontSize: 7.5,
        color: ev.bloqueadoFiscal ? COLOR.rojo : COLOR.texto,
      },
    ];
  });

  return {
    pageSize: "A4",
    pageOrientation: "landscape",
    pageMargins: [28, 28, 28, 34],
    defaultStyle: { font: "Roboto", fontSize: 8.5, color: COLOR.texto },
    content: [
      {
        table: {
          widths: ["*"],
          body: [
            [
              {
                stack: [
                  {
                    text: "KONTIA · DICTAMEN FISCAL DE COBRANZA",
                    fontSize: 8,
                    bold: true,
                    color: COLOR.tealClaro,
                    characterSpacing: 1.5,
                  },
                  {
                    text: "Confirmación masiva de cobros PPD sin REP",
                    fontSize: 18,
                    bold: true,
                    color: COLOR.blanco,
                    margin: [0, 4, 0, 0],
                  },
                  {
                    text: subtitulo,
                    fontSize: 9,
                    color: COLOR.tealClaro,
                    margin: [0, 4, 0, 0],
                  },
                ],
                fillColor: COLOR.azul,
                margin: [12, 10, 12, 10],
              },
            ],
          ],
        },
        layout: {
          hLineWidth: (i, node) => (i === node.table.body.length ? 3 : 0),
          vLineWidth: () => 0,
          hLineColor: () => COLOR.teal,
        },
        margin: [0, 0, 0, 12],
      },
      {
        table: {
          widths: ["*", "*", "*", "*"],
          body: [
            [
              tarjetaKpi(
                "Cobros evaluados",
                String(total),
                `Importe total ${fmtMoneda(montoTotalCents)}`,
              ),
              tarjetaKpi(
                input.resumenEjecucion ? "Confirmados en lote" : "Elegibles sin bloqueo",
                String(elegiblesOConfirmados),
                input.resumenEjecucion
                  ? `${input.resumenEjecucion.polizasPropuestas} póliza(s) propuesta(s)`
                  : "Listos para confirmar",
                COLOR.verde,
              ),
              tarjetaKpi(
                "Efectivo > $2,000 MXN",
                String(bloqueadosEfectivo),
                "Art. 27 fracc. III LISR",
                bloqueadosEfectivo > 0 ? COLOR.ambar : COLOR.azulOscuro,
              ),
              tarjetaKpi(
                "Lista negra 69-B SAT",
                String(bloqueados69b),
                "Art. 69-B CFF (Definitivo/Presunto)",
                bloqueados69b > 0 ? COLOR.rojo : COLOR.azulOscuro,
              ),
            ],
          ],
        },
        layout: {
          hLineWidth: () => 0.75,
          vLineWidth: () => 0.75,
          hLineColor: () => COLOR.borde,
          vLineColor: () => COLOR.borde,
        },
        margin: [0, 0, 0, 12],
      },
      {
        table: {
          headerRows: 1,
          widths: [74, "*", 72, 72, 118, 72, 130],
          body: [encabezadosPdf, ...filasPdf],
        },
        layout: layoutModernoTabla,
      },
      {
        text:
          "Nota de cumplimiento: Este dictamen refleja el cruce en tiempo real contra los listados públicos del Art. 69-B del CFF " +
          "(excluyendo estatus Desvirtuado y Sentencia Favorable de bloqueos activos) y el límite de $2,000.00 MXN en efectivo del Art. 27 fracc. III de la LISR.",
        fontSize: 7.5,
        color: COLOR.mutado,
        margin: [0, 10, 0, 0],
      },
    ],
    footer: (currentPage, pageCount) => ({
      text: `KONTIA · Cobranza PPD sin REP · Página ${currentPage} de ${pageCount}`,
      alignment: "right",
      fontSize: 7.5,
      color: COLOR.mutado,
      margin: [0, 8, 28, 0],
    }),
  };
}

export async function generarPdfDocumentoCobrosPpd(
  input: ExportacionCobrosPpdInput,
): Promise<Blob> {
  return renderPdf(construirDefinicionPdfCobrosPpd(input));
}

export async function descargarPdfDocumentoCobrosPpd(
  input: ExportacionCobrosPpdInput,
  nombreArchivo?: string,
): Promise<void> {
  const fecha = (input.generadoEn ?? new Date().toISOString()).slice(0, 10);
  const archivo = nombreArchivo ?? `dictamen-cobros-ppd-69b-${fecha}.pdf`;
  const blob = await generarPdfDocumentoCobrosPpd(input);
  dispararDescargaBlob(blob, archivo);
}
