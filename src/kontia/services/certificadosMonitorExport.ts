/**
 * KONTIA — Exportación CSV y PDF del Monitor de Vencimiento de CSD y e.firma
 * ---------------------------------------------------------------------------
 * Genera calendario ejecutivo en CSV (UTF-8 BOM) y PDF (`pdfmake`) para el
 * control de renovaciones de CSD y e.firma en todas las empresas del despacho.
 */
import type {
  Content,
  CustomTableLayout,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import { construirCsvCompleto } from "@/kontia/services/reportes/exportarReporte";
import { renderPdf } from "@/kontia/services/pdfActa";
import {
  etiquetaSemaforoCertificado,
  etiquetaTipoCertificado,
  type ResumenCertificadosMultiempresa,
} from "@/kontia/services/satCertificadosMonitorService";

export interface ExportacionCertificadosInput {
  resumen: ResumenCertificadosMultiempresa;
  soloProximosOVencidos?: boolean;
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

export function construirCsvCertificados(input: ExportacionCertificadosInput): string {
  const { resumen } = input;
  const base = input.soloProximosOVencidos
    ? resumen.certificados.filter((c) => c.semaforo !== "vigente")
    : resumen.certificados;

  const encabezados: Array<string | number> = [
    "Despacho",
    "Fecha de corte",
    "Empresa cliente",
    "RFC",
    "Tipo certificado",
    "No. certificado / serie",
    "Vigencia desde",
    "Vigencia hasta",
    "Días restantes",
    "Semáforo",
    "Origen",
    "Acción recomendada",
  ];

  const filas: Array<Array<string | number>> = base.map((c) => [
    input.despachoNombre ?? "Despacho KONTIA",
    resumen.fechaCorte,
    c.empresaNombre,
    c.rfc,
    etiquetaTipoCertificado(c.tipo),
    c.noCertificado,
    c.validFrom ?? "N/D",
    c.validTo ?? "Sin fecha",
    c.diasRestantes ?? "N/D",
    etiquetaSemaforoCertificado(c.semaforo),
    c.fuente,
    c.accionSugerida,
  ]);

  const filasSinCert: Array<Array<string | number>> = input.soloProximosOVencidos
    ? []
    : resumen.empresasSinCertificado.map((emp) => [
        input.despachoNombre ?? "Despacho KONTIA",
        resumen.fechaCorte,
        emp.nombre,
        emp.rfc,
        "Sin CSD / e.firma registrado",
        "—",
        "—",
        "—",
        "—",
        "Sin registro",
        "legal_entities",
        "Registrar archivo .cer público o credencial e.firma para activar alertas.",
      ]);

  return construirCsvCompleto([encabezados, ...filas, ...filasSinCert]);
}

export function descargarCsvCertificados(input: ExportacionCertificadosInput): void {
  const csv = construirCsvCertificados(input);
  const sufijo = input.soloProximosOVencidos ? "alertas" : "completo";
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `vencimiento-csd-efirma-${input.resumen.fechaCorte}-${sufijo}.csv`;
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

export function construirDefinicionPdfCertificados(
  input: ExportacionCertificadosInput,
): TDocumentDefinitions {
  const { resumen } = input;
  const lista = input.soloProximosOVencidos
    ? resumen.certificados.filter((c) => c.semaforo !== "vigente")
    : resumen.certificados;

  const encabezados: Content[] = [
    { text: "Empresa / RFC", style: "th" },
    { text: "Tipo", style: "th" },
    { text: "No. Serie / Certificado", style: "th" },
    { text: "Vencimiento", style: "th" },
    { text: "Días", style: "th", alignment: "right" },
    { text: "Semáforo", style: "th" },
    { text: "Acción recomendada para el despacho", style: "th" },
  ];

  const filasPdf: Content[][] = lista.map((c): Content[] => {
    const colorSem =
      c.semaforo === "vencido" || c.semaforo === "critico"
        ? COLOR.rojo
        : c.semaforo === "por_vencer"
          ? COLOR.ambar
          : c.semaforo === "vigente"
            ? COLOR.verde
            : COLOR.mutado;
    return [
      {
        stack: [
          { text: c.empresaNombre, fontSize: 8.2, bold: true, color: COLOR.texto },
          { text: c.rfc, fontSize: 7.2, color: COLOR.mutado },
        ],
      },
      { text: etiquetaTipoCertificado(c.tipo), fontSize: 8, bold: true, color: COLOR.texto },
      { text: c.noCertificado, fontSize: 7.5, color: COLOR.texto },
      { text: c.validTo ?? "Sin fecha", fontSize: 8, color: COLOR.texto },
      {
        text: c.diasRestantes != null ? String(c.diasRestantes) : "—",
        fontSize: 8,
        bold: true,
        alignment: "right",
        color: colorSem,
      },
      { text: etiquetaSemaforoCertificado(c.semaforo), fontSize: 8, bold: true, color: colorSem },
      { text: c.accionSugerida, fontSize: 7.5, color: COLOR.texto },
    ];
  });

  const bodyTabla: TableCell[][] = [
    encabezados,
    ...(filasPdf.length > 0
      ? filasPdf
      : [
          [
            {
              text: "Sin certificados en alerta o vencidos bajo el criterio seleccionado.",
              colSpan: 7,
              fontSize: 8.5,
              color: COLOR.verde,
              bold: true,
            },
            { text: "" },
            { text: "" },
            { text: "" },
            { text: "" },
            { text: "" },
            { text: "" },
          ],
        ]),
  ];

  const kpis: Content = {
    margin: [0, 10, 0, 10],
    table: {
      widths: ["*", "*", "*", "*"],
      body: [
        [
          {
            stack: [
              { text: "VENCIDOS / CRÍTICOS", style: "kpiLabel", color: COLOR.rojo },
              {
                text: `${resumen.vencidos} / ${resumen.criticos}`,
                style: "kpiVal",
                color: resumen.vencidos > 0 || resumen.criticos > 0 ? COLOR.rojo : COLOR.verde,
              },
              { text: `Ventana crítica <= ${resumen.diasCriticos} días`, style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "POR VENCER", style: "kpiLabel", color: COLOR.ambar },
              {
                text: String(resumen.porVencer),
                style: "kpiVal",
                color: resumen.porVencer > 0 ? COLOR.ambar : COLOR.azul,
              },
              { text: `Ventana preventiva <= ${resumen.diasAnticipacion} días`, style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "VIGENTES", style: "kpiLabel", color: COLOR.verde },
              { text: String(resumen.vigentes), style: "kpiVal", color: COLOR.verde },
              { text: `De ${resumen.totalCertificados} certificados`, style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "SIN REGISTRO DE VIGENCIA", style: "kpiLabel", color: COLOR.azul },
              {
                text: String(resumen.empresasSinRegistro),
                style: "kpiVal",
                color: COLOR.azul,
              },
              { text: `${resumen.totalEmpresas} empresas monitoreadas`, style: "kpiSub" },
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
    pageMargins: [28, 34, 28, 32],
    defaultStyle: {
      font: "Roboto",
      fontSize: 8.5,
      color: COLOR.texto,
    },
    styles: {
      th: { fontSize: 7.5, bold: true, color: COLOR.blanco },
      kpiLabel: { fontSize: 6.8, bold: true, margin: [0, 0, 0, 2] },
      kpiVal: { fontSize: 13, bold: true },
      kpiSub: { fontSize: 7.2, color: COLOR.mutado, margin: [0, 2, 0, 0] },
    },
    footer: (currentPage: number, pageCount: number): Content => ({
      margin: [28, 4, 28, 0],
      columns: [
        {
          text: "KONTIA · Control preventivo de vigencias CSD y e.firma multiempresa (metadatos públicos .cer)",
          fontSize: 7,
          color: COLOR.mutado,
        },
        {
          text: `Página ${currentPage} de ${pageCount}`,
          fontSize: 7,
          color: COLOR.mutado,
          alignment: "right",
        },
      ],
    }),
    content: [
      {
        table: {
          widths: ["*", "auto"],
          body: [
            [
              {
                fillColor: COLOR.azulOscuro,
                border: [false, false, false, false],
                margin: [14, 12, 14, 12],
                stack: [
                  {
                    text: (input.despachoNombre ?? "DESPACHO CONTABLE KONTIA").toUpperCase(),
                    fontSize: 7.5,
                    bold: true,
                    color: COLOR.tealClaro,
                  },
                  {
                    text: "Control de Vencimientos CSD y e.firma Multiempresa",
                    fontSize: 15,
                    bold: true,
                    color: COLOR.blanco,
                    margin: [0, 2, 0, 2],
                  },
                  {
                    text: "Prevención de bloqueos de timbrado CFDI y pérdida de acceso al portal SAT",
                    fontSize: 8.5,
                    color: COLOR.tealSuave,
                  },
                ],
              },
              {
                fillColor: COLOR.azulOscuro,
                border: [false, false, false, false],
                margin: [10, 12, 14, 12],
                alignment: "right",
                stack: [
                  { text: "CORTE", fontSize: 7, bold: true, color: COLOR.tealClaro },
                  {
                    text: resumen.fechaCorte,
                    fontSize: 11,
                    bold: true,
                    color: COLOR.blanco,
                    margin: [0, 2, 0, 2],
                  },
                  {
                    text: `${resumen.totalEmpresas} clientes revisados`,
                    fontSize: 7.5,
                    color: COLOR.tealSuave,
                  },
                ],
              },
            ],
          ],
        },
        layout: "noBorders",
      },
      kpis,
      {
        table: {
          headerRows: 1,
          widths: ["*", 72, 95, 58, 36, 56, 175],
          body: bodyTabla,
        },
        layout: layoutTabla(),
      },
    ],
  };
}

export async function descargarPdfCertificados(input: ExportacionCertificadosInput): Promise<void> {
  const def = construirDefinicionPdfCertificados(input);
  const blob = await renderPdf(def);
  const sufijo = input.soloProximosOVencidos ? "alertas" : "completo";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `vencimiento-csd-efirma-${input.resumen.fechaCorte}-${sufijo}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
