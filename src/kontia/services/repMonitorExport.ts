/**
 * KONTIA — Exportación CSV y PDF de seguimiento de Complementos de Pago (REP 2.0)
 * ---------------------------------------------------------------------------
 * Genera archivo CSV (UTF-8 BOM para Excel) y reporte ejecutivo PDF (`pdfmake`)
 * separado en REPs por solicitar a proveedores (IVA por acreditar) y REPs por emitir
 * del cliente (IVA trasladado), indicando plazo legal RMF (día 5), vigencia SAT SOAP
 * y estatus en Art. 69-B.
 */
import type { Content, CustomTableLayout, TDocumentDefinitions } from "pdfmake/interfaces";
import { construirCsvCompleto } from "@/kontia/services/reportes/exportarReporte";
import { renderPdf } from "@/kontia/services/pdfActa";
import {
  etiquetaEstadoRepEvaluado,
  type CfdiPpdRepEvaluado,
  type ResumenMonitorRep,
} from "@/kontia/services/satRepMonitorService";

export interface ExportacionMonitorRepInput {
  resumen: ResumenMonitorRep;
  soloPendientes?: boolean;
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

const fmtMxn = (monto: number): string =>
  monto.toLocaleString("es-MX", {
    style: "currency",
    currency: "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

function etiquetaDireccion(item: CfdiPpdRepEvaluado): string {
  if (item.direccion === "recibida") return "Recibida (Solicitar REP al proveedor)";
  if (item.direccion === "emitida") return "Emitida (Emitir REP 2.0)";
  return "Otra";
}

function etiquetaSatRep(item: CfdiPpdRepEvaluado): string {
  if (item.canceladoEnSat) return "Cancelado en SAT";
  if (item.cfdiSat?.estado) return `${item.cfdiSat.estado} (SAT SOAP)`;
  return "Sin consulta SOAP";
}

export function construirCsvMonitorRep(input: ExportacionMonitorRepInput): string {
  const filasBase = input.soloPendientes ? input.resumen.pendientes : input.resumen.resultados;

  const encabezados: Array<string | number> = [
    "Empresa",
    "RFC Empresa",
    "UUID CFDI PPD",
    "Tipo operación",
    "Contraparte",
    "RFC Contraparte",
    "Fecha emisión",
    "Fecha pago",
    "Fecha límite RMF (día 5)",
    "Días desde pago",
    "Plazo vencido",
    "Total CFDI",
    "IVA estimado",
    "Estado REP",
    "Vigencia en SAT",
    "Estatus Art. 69-B SAT",
    "Acción recomendada",
  ];

  const matriz: Array<Array<string | number>> = [
    encabezados,
    ...filasBase.map((item) => [
      input.empresaNombre ?? input.empresaRfc ?? "",
      input.empresaRfc ?? "",
      item.uuid,
      etiquetaDireccion(item),
      item.contraparteNombre,
      item.contraparteRfc,
      item.fechaEmision,
      item.fechaPago ?? "",
      item.fechaLimiteRep ?? "",
      item.diasDesdePago,
      item.plazoVencido ? "Sí (Vencido)" : "No",
      Number(item.total.toFixed(2)),
      Number(item.ivaEstimado.toFixed(2)),
      etiquetaEstadoRepEvaluado(item.estadoEvaluado),
      etiquetaSatRep(item),
      item.estatus69b.etiqueta,
      item.accionRecomendada,
    ]),
  ];

  return construirCsvCompleto(matriz);
}

export function descargarCsvMonitorRep(input: ExportacionMonitorRepInput): void {
  const csv = construirCsvMonitorRep(input);
  const sufijo = input.soloPendientes ? "pendientes-rep" : "universo-ppd";
  const rfc = (input.empresaRfc ?? "entidad").toLowerCase();
  const fecha = input.resumen.ejecutadoEn.slice(0, 10);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `monitor-rep-sat-${rfc}-${sufijo}-${fecha}.csv`;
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
  paddingLeft: () => 6.5,
  paddingRight: () => 6.5,
  paddingTop: () => 5,
  paddingBottom: () => 5,
});

function construirSeccionTablaPdf(
  titulo: string,
  subtitulo: string,
  filas: CfdiPpdRepEvaluado[],
): Content[] {
  if (filas.length === 0) return [];

  const encabezadosPdf: Content[] = [
    { text: "Contraparte / RFC", style: "th" },
    { text: "Fecha Pago / Límite RMF", style: "th" },
    { text: "Total / IVA", style: "th", alignment: "right" },
    { text: "Estado REP y SAT", style: "th" },
    { text: "Art. 69-B", style: "th" },
    { text: "Acción para seguimiento", style: "th" },
  ];

  const filasPdf: Content[][] = filas.map((item): Content[] => {
    const colorEstado =
      item.estadoEvaluado === "pagado_sin_rep_vencido"
        ? COLOR.rojo
        : item.estadoEvaluado === "cancelado_en_sat"
          ? COLOR.mutado
          : item.estadoEvaluado === "pagado_sin_rep_en_plazo"
            ? COLOR.ambar
            : COLOR.verde;

    return [
      {
        stack: [
          { text: item.contraparteNombre, bold: true, fontSize: 8.5, color: COLOR.texto },
          {
            text: `${item.contraparteRfc} · ${item.uuid.slice(0, 14)}…`,
            fontSize: 7,
            color: COLOR.mutado,
          },
        ],
      },
      {
        stack: [
          { text: `Pago: ${item.fechaPago ?? "Sin pago"}`, bold: true, fontSize: 8 },
          {
            text: item.fechaLimiteRep
              ? `Límite RMF: ${item.fechaLimiteRep}`
              : `Emisión: ${item.fechaEmision}`,
            fontSize: 7.5,
            color: item.plazoVencido ? COLOR.rojo : COLOR.mutado,
          },
        ],
      },
      {
        stack: [
          { text: fmtMxn(item.total), bold: true, fontSize: 8.5, alignment: "right" },
          {
            text: `IVA ${fmtMxn(item.ivaEstimado)}`,
            fontSize: 7.5,
            color: COLOR.mutado,
            alignment: "right",
          },
        ],
      },
      {
        stack: [
          {
            text: etiquetaEstadoRepEvaluado(item.estadoEvaluado),
            bold: true,
            fontSize: 8,
            color: colorEstado,
          },
          { text: etiquetaSatRep(item), fontSize: 7.2, color: COLOR.mutado },
        ],
      },
      {
        text: item.estatus69b.etiqueta,
        bold: item.estatus69b.bloqueaLote,
        fontSize: 7.8,
        color:
          item.estatus69b.codigo === "definitivo"
            ? COLOR.rojo
            : item.estatus69b.codigo === "presunto"
              ? COLOR.ambar
              : COLOR.verde,
      },
      {
        text: item.accionRecomendada,
        fontSize: 7.5,
        color: COLOR.texto,
      },
    ];
  });

  const body: Content[][] = [encabezadosPdf, ...filasPdf];

  return [
    {
      text: titulo,
      fontSize: 10.5,
      bold: true,
      color: COLOR.azul,
      margin: [0, 8, 0, 2],
    },
    {
      text: subtitulo,
      fontSize: 8,
      color: COLOR.mutado,
      margin: [0, 0, 0, 5],
    },
    {
      table: {
        headerRows: 1,
        widths: [130, 102, 78, 105, 95, "*"],
        body,
      },
      layout: layoutTabla(),
    },
  ];
}

export function construirDefinicionPdfMonitorRep(
  input: ExportacionMonitorRepInput,
): TDocumentDefinitions {
  const { resumen } = input;
  const filas = input.soloPendientes ? resumen.pendientes : resumen.resultados;
  const recibidos = filas.filter((f) => f.direccion === "recibida");
  const emitidos = filas.filter((f) => f.direccion === "emitida");
  const otros = filas.filter((f) => f.direccion !== "recibida" && f.direccion !== "emitida");

  const empresaLinea =
    [input.empresaNombre, input.empresaRfc ? `RFC: ${input.empresaRfc}` : null]
      .filter(Boolean)
      .join(" · ") || "Entidad seleccionada";

  const kpis: Content = {
    margin: [0, 10, 0, 10],
    table: {
      widths: ["*", "*", "*", "*"],
      body: [
        [
          {
            stack: [
              { text: "VENCIDOS PLAZO RMF (DÍA 5)", style: "kpiLabel", color: COLOR.rojo },
              { text: String(resumen.vencidosDia5), style: "kpiVal", color: COLOR.rojo },
              { text: `${resumen.enPlazo} aún en plazo legal`, style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "IVA POR ACREDITAR PENDIENTE", style: "kpiLabel", color: COLOR.ambar },
              {
                text: fmtMxn(resumen.ivaPorAcreditarPendiente),
                style: "kpiVal",
                color: COLOR.ambar,
              },
              {
                text: `${resumen.recibidosPorSolicitar} REP(s) por solicitar a proveedores`,
                style: "kpiSub",
              },
            ],
          },
          {
            stack: [
              { text: "IVA TRASLADADO POR CAUSAR", style: "kpiLabel", color: COLOR.azul },
              { text: fmtMxn(resumen.ivaTrasladadoPorCausar), style: "kpiVal", color: COLOR.azul },
              {
                text: `${resumen.emitidosPorEmitir} REP(s) 2.0 por emitir`,
                style: "kpiSub",
              },
            ],
          },
          {
            stack: [
              { text: "CANCELADOS SAT / 69-B", style: "kpiLabel" },
              {
                text: `${resumen.canceladosEnSat} / ${resumen.contrapartes69bRiesgo}`,
                style: "kpiVal",
              },
              { text: `${resumen.totalEvaluados} PPD evaluados`, style: "kpiSub" },
            ],
          },
        ],
      ],
    },
    layout: layoutTarjeta(),
  };

  const bloquesTablas: Content[] = [
    ...construirSeccionTablaPdf(
      "1. REPs por solicitar a proveedores (CFDIs recibidos · IVA por acreditar)",
      "Facturas de gasto/compra PPD ya pagadas cuyo Complemento de Pago aún no está vinculado.",
      recibidos,
    ),
    ...construirSeccionTablaPdf(
      "2. REPs 2.0 por emitir del cliente (CFDIs emitidos · IVA trasladado)",
      "Facturas de ingreso PPD ya cobradas pendientes de emitir su Complemento de Pago antes del día 5.",
      emitidos,
    ),
    ...construirSeccionTablaPdf(
      "3. Otros CFDIs PPD evaluados",
      "Comprobantes adicionales sin dirección emitida/recibida asociada al RFC activo.",
      otros,
    ),
  ];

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
                    text: "KONTIA · CONTROL FISCAL DE COMPLEMENTOS DE PAGO (REP 2.0)",
                    fontSize: 8.5,
                    bold: true,
                    color: COLOR.tealClaro,
                  },
                  {
                    text: "Monitor Automático de CFDIs PPD y Plazos RMF Día 5 ante el SAT",
                    fontSize: 15,
                    bold: true,
                    color: COLOR.blanco,
                    margin: [0, 3, 0, 2],
                  },
                  { text: empresaLinea, fontSize: 9, color: COLOR.tealSuave },
                ],
                fillColor: COLOR.azul,
                border: [false, false, false, false],
                margin: [14, 12, 14, 12],
              },
              {
                stack: [
                  {
                    text: input.soloPendientes ? "SEGUIMIENTO PENDIENTES" : "UNIVERSO PPD",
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
      ...(bloquesTablas.length > 0
        ? bloquesTablas
        : [
            {
              text: "No existen CFDIs PPD pagados sin REP ni cancelaciones pendientes de seguimiento.",
              bold: true,
              color: COLOR.verde,
              margin: [0, 12, 0, 12] as [number, number, number, number],
            },
          ]),
    ],
    footer: (currentPage, pageCount) => ({
      margin: [28, 6, 28, 0],
      columns: [
        {
          text: "Fundamento: Regla 2.7.1.32 RMF (emisión de REP a más tardar el día 5 natural del mes siguiente) + ConsultaCFDI SOAP SAT + Art. 69-B CFF.",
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
      kpiVal: { fontSize: 12.5, bold: true, color: COLOR.texto, margin: [0, 2, 0, 1] },
      kpiSub: { fontSize: 7.5, color: COLOR.mutado },
    },
  };
}

export async function descargarPdfMonitorRep(input: ExportacionMonitorRepInput): Promise<void> {
  const def = construirDefinicionPdfMonitorRep(input);
  const blob = await renderPdf(def);
  const sufijo = input.soloPendientes ? "pendientes-rep" : "universo-ppd";
  const rfc = (input.empresaRfc ?? "entidad").toLowerCase();
  const fecha = input.resumen.ejecutadoEn.slice(0, 10);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `monitor-rep-sat-${rfc}-${sufijo}-${fecha}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
