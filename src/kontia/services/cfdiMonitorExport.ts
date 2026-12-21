/**
 * KONTIA — Exportación de reporte de hallazgos de CFDIs recibidos para el cliente
 * ---------------------------------------------------------------------------
 * Genera CSV (UTF-8 BOM para Excel) y documento PDF ejecutivo (`pdfmake`) con los
 * hallazgos fiscales detectados por el monitor del SAT (cancelaciones post-emisión,
 * proveedores Art. 69-B, efectivo > $2,000 MXN e impacto en IVA/deducibilidad)
 * para entregar directamente al cliente del despacho contable.
 */
import type { Content, CustomTableLayout, TDocumentDefinitions } from "pdfmake/interfaces";
import { construirCsvCompleto } from "@/kontia/services/reportes/exportarReporte";
import { renderPdf } from "@/kontia/services/pdfActa";
import type {
  CfdiRecibidoEvaluado,
  ResumenMonitorCfdi,
} from "@/kontia/services/satCfdiMonitorService";

export interface ExportacionMonitorCfdiInput {
  resumen: ResumenMonitorCfdi;
  soloHallazgos?: boolean;
  empresaNombre?: string | undefined;
  empresaRfc?: string | undefined;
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

const fmtMoneda = (monto: number, moneda = "MXN"): string =>
  monto.toLocaleString("es-MX", {
    style: "currency",
    currency: moneda || "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

function etiquetaSeveridad(item: CfdiRecibidoEvaluado): string {
  if (item.severidad === "critico") return "CRÍTICO · No deducible";
  if (item.severidad === "advertencia") return "REVISAR · Riesgo fiscal";
  return "OK · Vigente";
}

function etiquetaEstadoSat(item: CfdiRecibidoEvaluado): string {
  if (item.canceladoPostEmision) return "Cancelado en SAT (post-emisión)";
  if (item.canceladoEnSat) return "Cancelado en SAT";
  if (item.cfdiSat?.estado) return `${item.cfdiSat.estado} (SAT SOAP)`;
  return item.satStatusLocal ? `${item.satStatusLocal} (local)` : "Sin consultar SOAP";
}

export function construirCsvMonitorCfdi(input: ExportacionMonitorCfdiInput): string {
  const filasBase = input.soloHallazgos ? input.resumen.hallazgos : input.resumen.resultados;

  const encabezados: Array<string | number> = [
    "Empresa",
    "RFC Empresa",
    "Fecha emisión",
    "Serie / Folio",
    "UUID",
    "RFC Proveedor",
    "Proveedor",
    "Método pago",
    "Forma pago",
    "Subtotal",
    "IVA",
    "Total",
    "Moneda",
    "Diagnóstico",
    "Estado CFDI en SAT",
    "Estatus Art. 69-B SAT",
    "Deducible",
    "IVA en riesgo",
    "Hallazgos detectados",
    "Acción recomendada para el cliente",
  ];

  const filas: Array<Array<string | number>> = [
    encabezados,
    ...filasBase.map((item) => [
      input.empresaNombre ?? input.empresaRfc ?? "",
      input.empresaRfc ?? item.receiverRfc,
      item.issueDate,
      item.serieFolio,
      item.uuid,
      item.issuerRfc,
      item.issuerName,
      item.paymentMethod ?? "",
      item.paymentForm ?? "",
      Number(item.subtotalAmount.toFixed(2)),
      Number(item.ivaAmount.toFixed(2)),
      Number(item.totalAmount.toFixed(2)),
      item.currency,
      etiquetaSeveridad(item),
      etiquetaEstadoSat(item),
      item.estatus69b.etiqueta,
      item.deducibleFiscalmente ? "Sí" : "No",
      Number(item.ivaEnRiesgo.toFixed(2)),
      item.hallazgos.map((h) => h.titulo).join(" | ") || "Sin hallazgos",
      item.accionRecomendada,
    ]),
  ];

  return construirCsvCompleto(filas);
}

export function descargarCsvMonitorCfdi(input: ExportacionMonitorCfdiInput): void {
  const csv = construirCsvMonitorCfdi(input);
  const sufijo = input.soloHallazgos ? "hallazgos-cliente" : "auditoria-completa";
  const rfc = (input.empresaRfc ?? "entidad").toLowerCase();
  const fecha = input.resumen.ejecutadoEn.slice(0, 10);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `monitor-cfdi-recibidos-${rfc}-${sufijo}-${fecha}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const layoutTarjeta = (): CustomTableLayout => ({
  hLineWidth: () => 0.75,
  vLineWidth: () => 0.75,
  hLineColor: () => COLOR.borde,
  vLineColor: () => COLOR.borde,
  paddingLeft: () => 10,
  paddingRight: () => 10,
  paddingTop: () => 8,
  paddingBottom: () => 8,
});

const layoutTabla = (): CustomTableLayout => ({
  fillColor: (rowIndex: number) => {
    if (rowIndex === 0) return COLOR.azul;
    return rowIndex % 2 === 1 ? COLOR.blanco : COLOR.cebra;
  },
  hLineWidth: (i: number) => (i === 0 || i === 1 ? 0 : 0.5),
  vLineWidth: () => 0,
  hLineColor: () => COLOR.borde,
  paddingLeft: () => 7,
  paddingRight: () => 7,
  paddingTop: () => 5.5,
  paddingBottom: () => 5.5,
});

export function construirDefinicionPdfMonitorCfdi(
  input: ExportacionMonitorCfdiInput,
): TDocumentDefinitions {
  const { resumen } = input;
  const filas = input.soloHallazgos ? resumen.hallazgos : resumen.resultados;
  const empresaLinea =
    [input.empresaNombre, input.empresaRfc ? `RFC: ${input.empresaRfc}` : null]
      .filter(Boolean)
      .join(" · ") || "Entidad seleccionada";

  const encabezadosPdf: Content[] = [
    { text: "Fecha / Folio", style: "th" },
    { text: "Proveedor / RFC", style: "th" },
    { text: "Total / IVA", style: "th", alignment: "right" },
    { text: "Estado CFDI SAT", style: "th" },
    { text: "Estatus Art. 69-B", style: "th" },
    { text: "Acción para el cliente", style: "th" },
  ];

  const filasPdf: Content[][] = filas.map((item): Content[] => {
    const colorDiag =
      item.severidad === "critico"
        ? COLOR.rojo
        : item.severidad === "advertencia"
          ? COLOR.ambar
          : COLOR.verde;

    return [
      {
        stack: [
          { text: `${item.issueDate} · ${item.serieFolio}`, bold: true, fontSize: 8.5 },
          { text: `${item.uuid.slice(0, 18)}…`, fontSize: 7, color: COLOR.mutado },
        ],
      },
      {
        stack: [
          { text: item.issuerName, bold: true, fontSize: 8.5, color: COLOR.texto },
          { text: item.issuerRfc, fontSize: 7.5, color: COLOR.mutado },
        ],
      },
      {
        stack: [
          {
            text: fmtMoneda(item.totalAmount, item.currency),
            bold: true,
            fontSize: 8.5,
            alignment: "right",
          },
          {
            text: `IVA ${fmtMoneda(item.ivaAmount, item.currency)}`,
            fontSize: 7.5,
            color: item.ivaEnRiesgo > 0 ? COLOR.rojo : COLOR.mutado,
            alignment: "right",
          },
        ],
      },
      {
        stack: [
          {
            text: etiquetaEstadoSat(item),
            bold: true,
            fontSize: 8,
            color: item.canceladoEnSat ? COLOR.rojo : COLOR.texto,
          },
          {
            text: `${item.paymentMethod ?? "—"} · Forma ${item.paymentForm ?? "—"}`,
            fontSize: 7.5,
            color: COLOR.mutado,
          },
        ],
      },
      {
        text: item.estatus69b.etiqueta,
        bold: item.estatus69b.bloqueaLote,
        fontSize: 8,
        color:
          item.estatus69b.codigo === "definitivo"
            ? COLOR.rojo
            : item.estatus69b.codigo === "presunto"
              ? COLOR.ambar
              : COLOR.verde,
      },
      {
        stack: [
          { text: etiquetaSeveridad(item), bold: true, fontSize: 7.5, color: colorDiag },
          {
            text: item.accionRecomendada,
            fontSize: 7.5,
            color: COLOR.texto,
            margin: [0, 1, 0, 0],
          },
        ],
      },
    ];
  });

  const contenidoTabla: Content[][] = [encabezadosPdf, ...filasPdf];

  const kpis: Content = {
    margin: [0, 10, 0, 12],
    table: {
      widths: ["*", "*", "*", "*"],
      body: [
        [
          {
            stack: [
              { text: "CFDIS REVISADOS", style: "kpiLabel" },
              { text: String(resumen.totalEvaluados), style: "kpiVal" },
              { text: `${resumen.vigentesSinHallazgos} sin hallazgos`, style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "CANCELADOS EN SAT", style: "kpiLabel", color: COLOR.rojo },
              { text: String(resumen.canceladosEnSat), style: "kpiVal", color: COLOR.rojo },
              { text: `${resumen.canceladosPostEmision} post-emisión`, style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "PROVEEDORES 69-B", style: "kpiLabel", color: COLOR.ambar },
              {
                text: String(resumen.proveedores69bDefinitivos + resumen.proveedores69bPresuntos),
                style: "kpiVal",
                color: COLOR.ambar,
              },
              {
                text: `${resumen.proveedores69bDefinitivos} def. · ${resumen.proveedores69bPresuntos} pres.`,
                style: "kpiSub",
              },
            ],
          },
          {
            stack: [
              { text: "IVA EN RIESGO", style: "kpiLabel", color: COLOR.rojo },
              { text: fmtMoneda(resumen.ivaEnRiesgoTotal), style: "kpiVal", color: COLOR.rojo },
              {
                text: `Subtotal ${fmtMoneda(resumen.subtotalEnRiesgoTotal)}`,
                style: "kpiSub",
              },
            ],
          },
        ],
      ],
    },
    layout: layoutTarjeta(),
  };

  return {
    pageSize: "LETTER",
    pageOrientation: "landscape",
    pageMargins: [28, 30, 28, 34],
    defaultStyle: { font: "Roboto", fontSize: 9, color: COLOR.texto },
    content: [
      {
        table: {
          widths: ["*", "auto"],
          body: [
            [
              {
                stack: [
                  {
                    text: "KONTIA · REPORTE FISCAL PARA EL CLIENTE",
                    fontSize: 8.5,
                    bold: true,
                    color: COLOR.tealClaro,
                  },
                  {
                    text: "Revisión de CFDIs Recibidos ante el SAT (Gastos y Compras)",
                    fontSize: 15,
                    bold: true,
                    color: COLOR.blanco,
                    margin: [0, 3, 0, 2],
                  },
                  {
                    text: `${empresaLinea}${resumen.periodo ? ` · Período ${resumen.periodo}` : ""}`,
                    fontSize: 9,
                    color: COLOR.tealSuave,
                  },
                ],
                fillColor: COLOR.azul,
                border: [false, false, false, false],
                margin: [14, 12, 14, 12],
              },
              {
                stack: [
                  {
                    text: input.soloHallazgos ? "SOLO HALLAZGOS" : "AUDITORÍA COMPLETA",
                    fontSize: 8,
                    bold: true,
                    color: COLOR.tealClaro,
                    alignment: "right",
                  },
                  {
                    text: resumen.ejecutadoEn.slice(0, 16).replace("T", " "),
                    fontSize: 9,
                    color: COLOR.blanco,
                    alignment: "right",
                    margin: [0, 3, 0, 0],
                  },
                ],
                fillColor: COLOR.azulOscuro,
                border: [false, false, false, false],
                margin: [14, 12, 14, 12],
              },
            ],
          ],
        },
        layout: "noBorders",
      },
      kpis,
      filas.length > 0
        ? {
            table: {
              headerRows: 1,
              widths: [95, 130, 82, 105, 105, "*"],
              body: contenidoTabla,
            },
            layout: layoutTabla(),
          }
        : {
            text: "Todos los comprobantes recibidos evaluados se encuentran vigentes y sin hallazgos ante el SAT.",
            bold: true,
            color: COLOR.verde,
            margin: [0, 12, 0, 12],
          },
    ],
    footer: (currentPage, pageCount) => ({
      margin: [28, 6, 28, 0],
      columns: [
        {
          text: "Validación SAT: ConsultaCFDI SOAP + Listado Art. 69-B CFF + Art. 27 fracc. III LISR (Efectivo > $2,000 MXN).",
          fontSize: 7.5,
          color: COLOR.mutado,
        },
        {
          text: `Página ${currentPage} de ${pageCount}`,
          fontSize: 7.5,
          color: COLOR.mutado,
          alignment: "right",
        },
      ],
    }),
    styles: {
      th: { fontSize: 8, bold: true, color: COLOR.blanco },
      kpiLabel: { fontSize: 7.5, bold: true, color: COLOR.mutado },
      kpiVal: { fontSize: 13, bold: true, color: COLOR.texto, margin: [0, 2, 0, 1] },
      kpiSub: { fontSize: 7.5, color: COLOR.mutado },
    },
  };
}

export async function descargarPdfMonitorCfdi(input: ExportacionMonitorCfdiInput): Promise<void> {
  const def = construirDefinicionPdfMonitorCfdi(input);
  const blob = await renderPdf(def);
  const sufijo = input.soloHallazgos ? "hallazgos-cliente" : "auditoria-completa";
  const rfc = (input.empresaRfc ?? "entidad").toLowerCase();
  const fecha = input.resumen.ejecutadoEn.slice(0, 10);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `monitor-cfdi-recibidos-${rfc}-${sufijo}-${fecha}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
