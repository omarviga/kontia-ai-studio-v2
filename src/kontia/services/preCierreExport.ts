/**
 * KONTIA — Exportación CSV y PDF del Pre-cierre Multiempresa (Rumbo al Día 17)
 * ---------------------------------------------------------------------------
 * Genera reporte ejecutivo en CSV (UTF-8 BOM para Excel) y PDF (`pdfmake`)
 * para la junta de seguimiento del despacho contable antes del vencimiento
 * mensual del día 17.
 */
import type { Content, CustomTableLayout, TDocumentDefinitions } from "pdfmake/interfaces";
import { construirCsvCompleto } from "@/kontia/services/reportes/exportarReporte";
import { renderPdf } from "@/kontia/services/pdfActa";
import {
  etiquetaSemaforoPreCierre,
  type EmpresaPreCierreEvaluada,
  type ResumenPreCierreMultiempresa,
} from "@/kontia/services/satPreCierreService";

export interface ExportacionPreCierreInput {
  resumen: ResumenPreCierreMultiempresa;
  soloPendientes?: boolean;
  despachoNombre?: string | undefined;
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

export function construirCsvPreCierre(input: ExportacionPreCierreInput): string {
  const { resumen } = input;
  const filasBase = input.soloPendientes
    ? resumen.empresas.filter((e) => e.semaforo !== "listo")
    : resumen.empresas;

  const encabezados: Array<string | number> = [
    "Despacho",
    "Período fiscal",
    "Límite legal día 17",
    "Días restantes",
    "Empresa cliente",
    "RFC",
    "Régimen",
    "Semáforo",
    "Avance (%)",
    "CFDI totales",
    "CFDI sin clasificar",
    "Bancos pendientes",
    "Pólizas borrador",
    "Pólizas contabilizadas",
    "PPD sin REP",
    "CFDI cancelados SAT",
    "Efectivo > $2,000",
    "Obligaciones pendientes",
    "Bloqueos detectados",
    "Acción prioritaria",
  ];

  const matriz: Array<Array<string | number>> = [
    encabezados,
    ...filasBase.map((emp) => [
      input.despachoNombre ?? "Despacho KONTIA",
      resumen.periodo,
      resumen.fechaLimiteDia17,
      resumen.diasRestantesDia17,
      emp.nombre,
      emp.rfc,
      emp.regimen,
      etiquetaSemaforoPreCierre(emp.semaforo),
      emp.puntajeListo,
      emp.cfdiTotal,
      emp.cfdiSinClasificar,
      emp.bancoPendiente,
      emp.polizasBorrador,
      emp.polizasContabilizadas,
      emp.ppdSinRep,
      emp.cfdisCancelados,
      emp.efectivoMayor2000,
      emp.obligacionesPendientes,
      emp.bloqueos.join(" | ") || "Sin bloqueos",
      emp.accionPrioritaria,
    ]),
  ];

  return construirCsvCompleto(matriz);
}

export function descargarCsvPreCierre(input: ExportacionPreCierreInput): void {
  const csv = construirCsvPreCierre(input);
  const sufijo = input.soloPendientes ? "pendientes" : "completo";
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pre-cierre-dia17-${input.resumen.periodo}-${sufijo}.csv`;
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

export function construirDefinicionPdfPreCierre(
  input: ExportacionPreCierreInput,
): TDocumentDefinitions {
  const { resumen } = input;
  const filas: EmpresaPreCierreEvaluada[] = input.soloPendientes
    ? resumen.empresas.filter((e) => e.semaforo !== "listo")
    : resumen.empresas;

  const encabezadosPdf: Content[] = [
    { text: "Cliente / RFC", style: "th" },
    { text: "Semáforo / Avance", style: "th" },
    { text: "CFDI s/clasif.", style: "th", alignment: "right" },
    { text: "Banco pend.", style: "th", alignment: "right" },
    { text: "Pól. borr. / REP", style: "th", alignment: "right" },
    { text: "Oblig. pend.", style: "th", alignment: "right" },
    { text: "Acción prioritaria antes del día 17", style: "th" },
  ];

  const filasPdf: Content[][] = filas.map((emp): Content[] => {
    const colorSem =
      emp.semaforo === "critico"
        ? COLOR.rojo
        : emp.semaforo === "atencion"
          ? COLOR.ambar
          : emp.semaforo === "listo"
            ? COLOR.verde
            : COLOR.azul;

    return [
      {
        stack: [
          { text: emp.nombre, bold: true, fontSize: 8.5, color: COLOR.texto },
          { text: `${emp.rfc} · Rég. ${emp.regimen}`, fontSize: 7.2, color: COLOR.mutado },
        ],
      },
      {
        stack: [
          {
            text: etiquetaSemaforoPreCierre(emp.semaforo),
            bold: true,
            fontSize: 8,
            color: colorSem,
          },
          { text: `${emp.puntajeListo}% preparado`, fontSize: 7.2, color: COLOR.mutado },
        ],
      },
      {
        text: String(emp.cfdiSinClasificar),
        bold: emp.cfdiSinClasificar > 0,
        color: emp.cfdiSinClasificar > 0 ? COLOR.rojo : COLOR.texto,
        alignment: "right",
        fontSize: 8.5,
      },
      {
        text: String(emp.bancoPendiente),
        bold: emp.bancoPendiente > 0,
        color: emp.bancoPendiente > 0 ? COLOR.ambar : COLOR.texto,
        alignment: "right",
        fontSize: 8.5,
      },
      {
        text: `${emp.polizasBorrador} / ${emp.ppdSinRep}`,
        bold: emp.polizasBorrador > 0 || emp.ppdSinRep > 0,
        color: emp.polizasBorrador > 0 || emp.ppdSinRep > 0 ? COLOR.ambar : COLOR.texto,
        alignment: "right",
        fontSize: 8.5,
      },
      {
        text: String(emp.obligacionesPendientes),
        bold: emp.obligacionesPendientes > 0,
        color: emp.obligacionesPendientes > 0 ? COLOR.rojo : COLOR.verde,
        alignment: "right",
        fontSize: 8.5,
      },
      {
        stack: [
          { text: emp.accionPrioritaria, fontSize: 7.8, color: COLOR.texto },
          ...(emp.bloqueos.length > 0
            ? [
                {
                  text: emp.bloqueos.join(" · "),
                  fontSize: 7,
                  color: COLOR.mutado,
                  margin: [0, 1, 0, 0] as [number, number, number, number],
                },
              ]
            : []),
        ],
      },
    ];
  });

  const bodyTabla: Content[][] = [encabezadosPdf, ...filasPdf];

  const kpis: Content = {
    margin: [0, 10, 0, 10],
    table: {
      widths: ["*", "*", "*", "*"],
      body: [
        [
          {
            stack: [
              { text: "VENCIMIENTO DÍA 17", style: "kpiLabel", color: COLOR.azul },
              { text: resumen.fechaLimiteDia17, style: "kpiVal", color: COLOR.azul },
              {
                text:
                  resumen.diasRestantesDia17 >= 0
                    ? `Faltan ${resumen.diasRestantesDia17} día(s)`
                    : `Vencido hace ${Math.abs(resumen.diasRestantesDia17)} día(s)`,
                style: "kpiSub",
              },
            ],
          },
          {
            stack: [
              { text: "CLIENTES CRÍTICOS / ATENCIÓN", style: "kpiLabel", color: COLOR.rojo },
              {
                text: `${resumen.empresasCriticas} / ${resumen.empresasAtencion}`,
                style: "kpiVal",
                color: COLOR.rojo,
              },
              { text: `${resumen.totalEmpresas} empresas monitoreadas`, style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "EMPRESAS LISTAS", style: "kpiLabel", color: COLOR.verde },
              {
                text: `${resumen.empresasListas} de ${resumen.totalEmpresas}`,
                style: "kpiVal",
                color: COLOR.verde,
              },
              {
                text: `Avance global del despacho: ${resumen.avanceGlobalPorcentaje}%`,
                style: "kpiSub",
              },
            ],
          },
          {
            stack: [
              { text: "PENDIENTES ACUMULADOS", style: "kpiLabel", color: COLOR.ambar },
              {
                text: String(
                  resumen.totalCfdiSinClasificar +
                    resumen.totalBancoPendiente +
                    resumen.totalObligacionesPendientes,
                ),
                style: "kpiVal",
                color: COLOR.ambar,
              },
              {
                text: `${resumen.totalCfdiSinClasificar} CFDI · ${resumen.totalBancoPendiente} bancos · ${resumen.totalPpdSinRep} REP`,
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
                    text: "KONTIA · TABLERO EJECUTIVO DE PRE-CIERRE MULTIEMPRESA",
                    fontSize: 8.5,
                    bold: true,
                    color: COLOR.tealClaro,
                  },
                  {
                    text: `Control de Cumplimiento Rumbo al Día 17 (Período ${resumen.periodo})`,
                    fontSize: 15,
                    bold: true,
                    color: COLOR.blanco,
                    margin: [0, 3, 0, 2],
                  },
                  {
                    text: input.despachoNombre ?? "Despacho Contable · Todas las empresas activas",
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
                    text: input.soloPendientes ? "CLIENTES CON PENDIENTES" : "CARTERA COMPLETA",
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
              widths: [130, 95, 55, 55, 65, 55, "*"],
              body: bodyTabla,
            },
            layout: layoutTabla(),
          }
        : {
            text: "Todas las empresas activas del despacho están listas para presentar sus declaraciones del día 17.",
            bold: true,
            color: COLOR.verde,
            margin: [0, 12, 0, 12],
          },
    ],
    footer: (currentPage, pageCount) => ({
      margin: [28, 6, 28, 0],
      columns: [
        {
          text: "Fundamento: CFF art. 12 (día hábil siguiente), LISR art. 14, LIVA art. 5-D. Medición basada en evidencia contable y fiscal real.",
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
      th: { fontSize: 7.8, bold: true, color: COLOR.blanco },
      kpiLabel: { fontSize: 7.5, bold: true, color: COLOR.mutado },
      kpiVal: { fontSize: 12.5, bold: true, color: COLOR.texto, margin: [0, 2, 0, 1] },
      kpiSub: { fontSize: 7.5, color: COLOR.mutado },
    },
  };
}

export async function descargarPdfPreCierre(input: ExportacionPreCierreInput): Promise<void> {
  const def = construirDefinicionPdfPreCierre(input);
  const blob = await renderPdf(def);
  const sufijo = input.soloPendientes ? "pendientes" : "completo";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pre-cierre-dia17-${input.resumen.periodo}-${sufijo}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
