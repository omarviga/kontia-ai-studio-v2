/**
 * KONTIA — Exportación CSV y PDF del Pre-validador Fiscal DIOT y Anexo 24
 * ---------------------------------------------------------------------------
 * Genera el papel de trabajo ejecutivo para el despacho contable antes de
 * emitir los XML del Anexo 24 o cargar el TXT masivo de la DIOT en el SAT.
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
  etiquetaEstadoGlobal,
  etiquetaModuloPreValidacion,
  type ResultadoPreValidacionFiscal,
} from "@/kontia/services/preValidadorFiscalService";

export interface ExportacionPreValidadorInput {
  resultado: ResultadoPreValidacionFiscal;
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

const monedaMxn = (n: number | null | undefined): string =>
  typeof n === "number" && Number.isFinite(n)
    ? n.toLocaleString("es-MX", { style: "currency", currency: "MXN" })
    : "—";

const etiquetaSeveridad = (sev: "bloqueante" | "advertencia" | "informativo"): string => {
  if (sev === "bloqueante") return "Bloqueante";
  if (sev === "advertencia") return "Advertencia";
  return "Informativo";
};

export function construirCsvPreValidacion(input: ExportacionPreValidadorInput): string {
  const { resultado } = input;
  const encabezados: Array<string | number> = [
    "Despacho",
    "Empresa",
    "RFC empresa",
    "Período",
    "Estado global",
    "Sección",
    "Severidad / Estatus 69-B",
    "Código / RFC proveedor",
    "Título / Proveedor",
    "Detalle / Base 16% + IVA",
    "Monto riesgo MXN",
    "Acción sugerida",
  ];

  const filasHallazgos: Array<Array<string | number>> = resultado.hallazgos.map((h) => [
    input.despachoNombre ?? "Despacho KONTIA",
    resultado.entidadNombre,
    resultado.entidadRfc,
    resultado.periodo,
    etiquetaEstadoGlobal(resultado.estadoGlobal),
    etiquetaModuloPreValidacion(h.modulo),
    etiquetaSeveridad(h.severidad),
    h.codigo,
    h.titulo,
    h.detalle,
    h.montoRiesgoMxn ?? 0,
    h.accionSugerida,
  ]);

  const filasProveedores: Array<Array<string | number>> = resultado.proveedoresDiot.map((p) => [
    input.despachoNombre ?? "Despacho KONTIA",
    resultado.entidadNombre,
    resultado.entidadRfc,
    resultado.periodo,
    etiquetaEstadoGlobal(resultado.estadoGlobal),
    "DIOT proveedor",
    p.etiqueta69b,
    p.rfc,
    p.nombre || p.rfc,
    `Base 16%: ${p.base16} | IVA acred.: ${p.iva16Acreditable} | Base 0%: ${p.base0} | Ret. IVA: ${p.retIvaRetenido}`,
    p.semaforo69b === "bloqueado" || p.semaforo69b === "precaucion" ? p.iva16Acreditable : 0,
    p.advertencias.join(" · ") || "Validado para TXT DIOT 54 campos",
  ]);

  return construirCsvCompleto([encabezados, ...filasHallazgos, ...filasProveedores]);
}

export function descargarCsvPreValidacion(input: ExportacionPreValidadorInput): void {
  const csv = construirCsvPreValidacion(input);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pre-validacion-diot-anexo24-${input.resultado.entidadRfc}-${input.resultado.periodo}.csv`;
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

export function construirDefinicionPdfPreValidacion(
  input: ExportacionPreValidadorInput,
): TDocumentDefinitions {
  const { resultado } = input;
  const r = resultado.resumen;

  const encabezadosHallazgos: Content[] = [
    { text: "Módulo", style: "th" },
    { text: "Severidad", style: "th" },
    { text: "Hallazgo detectado", style: "th" },
    { text: "Riesgo MXN", style: "th", alignment: "right" },
    { text: "Acción sugerida antes del SAT", style: "th" },
  ];

  const filasHallazgosPdf: Content[][] = resultado.hallazgos.map((h): Content[] => {
    const colorSev =
      h.severidad === "bloqueante"
        ? COLOR.rojo
        : h.severidad === "advertencia"
          ? COLOR.ambar
          : COLOR.azul;
    return [
      { text: etiquetaModuloPreValidacion(h.modulo), fontSize: 8, bold: true, color: COLOR.texto },
      { text: etiquetaSeveridad(h.severidad), fontSize: 8, bold: true, color: colorSev },
      {
        stack: [
          { text: h.titulo, fontSize: 8.2, bold: true, color: COLOR.texto },
          { text: h.detalle, fontSize: 7.4, color: COLOR.mutado },
        ],
      },
      {
        text: h.montoRiesgoMxn != null && h.montoRiesgoMxn > 0 ? monedaMxn(h.montoRiesgoMxn) : "—",
        fontSize: 8,
        alignment: "right",
        color: h.severidad === "bloqueante" ? COLOR.rojo : COLOR.texto,
      },
      { text: h.accionSugerida, fontSize: 7.6, color: COLOR.texto },
    ];
  });

  const bodyHallazgos: TableCell[][] = [
    encabezadosHallazgos,
    ...(filasHallazgosPdf.length > 0
      ? filasHallazgosPdf
      : [
          [
            {
              text: "Sin errores ni advertencias fiscales detectadas para este período.",
              colSpan: 5,
              color: COLOR.verde,
              bold: true,
              fontSize: 8.5,
            },
            { text: "" },
            { text: "" },
            { text: "" },
            { text: "" },
          ],
        ]),
  ];

  const encabezadosDiot: Content[] = [
    { text: "Proveedor / RFC", style: "th" },
    { text: "Tercero / Op.", style: "th" },
    { text: "Base 16%", style: "th", alignment: "right" },
    { text: "IVA acred.", style: "th", alignment: "right" },
    { text: "Ret. IVA", style: "th", alignment: "right" },
    { text: "Estatus 69-B SAT", style: "th" },
  ];

  const filasDiotPdf: Content[][] = resultado.proveedoresDiot.slice(0, 40).map((p): Content[] => {
    const color69b =
      p.semaforo69b === "bloqueado"
        ? COLOR.rojo
        : p.semaforo69b === "precaucion"
          ? COLOR.ambar
          : COLOR.verde;
    return [
      {
        stack: [
          { text: p.nombre || p.rfc, fontSize: 8, bold: true, color: COLOR.texto },
          { text: p.rfc, fontSize: 7.2, color: COLOR.mutado },
        ],
      },
      { text: `${p.tipoTercero} / ${p.tipoOperacion}`, fontSize: 8, color: COLOR.texto },
      { text: monedaMxn(p.base16), fontSize: 8, alignment: "right", color: COLOR.texto },
      { text: monedaMxn(p.iva16Acreditable), fontSize: 8, alignment: "right", color: COLOR.texto },
      { text: monedaMxn(p.retIvaRetenido), fontSize: 8, alignment: "right", color: COLOR.texto },
      { text: p.etiqueta69b, fontSize: 7.8, bold: true, color: color69b },
    ];
  });

  const bodyDiot: TableCell[][] = [
    encabezadosDiot,
    ...(filasDiotPdf.length > 0
      ? filasDiotPdf
      : [
          [
            {
              text: "Sin proveedores DIOT acumulados en el período.",
              colSpan: 6,
              fontSize: 8,
              color: COLOR.mutado,
            },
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
              {
                text: "DICTAMEN PRE-VALIDACIÓN",
                style: "kpiLabel",
                color:
                  resultado.estadoGlobal === "bloqueado"
                    ? COLOR.rojo
                    : resultado.estadoGlobal === "con_advertencias"
                      ? COLOR.ambar
                      : COLOR.verde,
              },
              {
                text: `${r.bloqueantes} bloq. / ${r.advertencias} adv.`,
                style: "kpiVal",
                color: r.bloqueantes > 0 ? COLOR.rojo : COLOR.azul,
              },
              { text: etiquetaEstadoGlobal(resultado.estadoGlobal), style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "ANEXO 24 (CT / BN / PL)", style: "kpiLabel", color: COLOR.azul },
              {
                text: r.anexo24Listo ? "Listo" : "Bloqueado",
                style: "kpiVal",
                color: r.anexo24Listo ? COLOR.verde : COLOR.rojo,
              },
              {
                text: `${r.polizasContabilizadas} pólizas · ${r.cuentasSinAgrupador} s/CodAgrup`,
                style: "kpiSub",
              },
            ],
          },
          {
            stack: [
              { text: "DIOT 2025 (54 CAMPOS)", style: "kpiLabel", color: COLOR.teal },
              { text: `${r.diotProveedores} prov.`, style: "kpiVal", color: COLOR.teal },
              { text: `IVA acred. ${monedaMxn(r.diotIvaAcreditableMxn)}`, style: "kpiSub" },
            ],
          },
          {
            stack: [
              { text: "RIESGO ART. 69-B SAT", style: "kpiLabel", color: COLOR.rojo },
              {
                text: `${r.proveedores69bDefinitivos} def. / ${r.proveedores69bPresuntos} pres.`,
                style: "kpiVal",
                color:
                  r.proveedores69bDefinitivos > 0
                    ? COLOR.rojo
                    : r.proveedores69bPresuntos > 0
                      ? COLOR.ambar
                      : COLOR.verde,
              },
              { text: `IVA expuesto ${monedaMxn(r.ivaRiesgo69bMxn)}`, style: "kpiSub" },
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
      kpiVal: { fontSize: 12.5, bold: true },
      kpiSub: { fontSize: 7.2, color: COLOR.mutado, margin: [0, 2, 0, 0] },
    },
    footer: (currentPage: number, pageCount: number): Content => ({
      margin: [28, 4, 28, 0],
      columns: [
        {
          text: "KONTIA · Papel de trabajo de pre-validación DIOT (54 campos) y Anexo 24 (XML 1.3)",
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
                    text: "Pre-validación Fiscal DIOT 2025 y Anexo 24",
                    fontSize: 15,
                    bold: true,
                    color: COLOR.blanco,
                    margin: [0, 2, 0, 2],
                  },
                  {
                    text: `${resultado.entidadNombre} (${resultado.entidadRfc}) · Período ${resultado.periodo}`,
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
                  {
                    text: "ESTADO SAT",
                    fontSize: 7,
                    bold: true,
                    color: COLOR.tealClaro,
                  },
                  {
                    text: etiquetaEstadoGlobal(resultado.estadoGlobal),
                    fontSize: 9.5,
                    bold: true,
                    color: COLOR.blanco,
                    margin: [0, 2, 0, 2],
                  },
                  {
                    text: `Corte: ${new Date(resultado.ejecutadoEn).toLocaleString("es-MX")}`,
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
        text: "1. Hallazgos fiscales y técnicos previos a generación / portal SAT",
        fontSize: 10,
        bold: true,
        color: COLOR.azul,
        margin: [0, 4, 0, 6],
      },
      {
        table: {
          headerRows: 1,
          widths: [68, 58, "*", 72, 165],
          body: bodyHallazgos,
        },
        layout: layoutTabla(),
      },
      {
        text: "2. Detalle DIOT de proveedores y validación Art. 69-B del CFF",
        fontSize: 10,
        bold: true,
        color: COLOR.azul,
        margin: [0, 12, 0, 6],
      },
      {
        table: {
          headerRows: 1,
          widths: ["*", 62, 74, 74, 70, 118],
          body: bodyDiot,
        },
        layout: layoutTabla(),
      },
    ],
  };
}

export async function descargarPdfPreValidacion(
  input: ExportacionPreValidadorInput,
): Promise<void> {
  const def = construirDefinicionPdfPreValidacion(input);
  const blob = await renderPdf(def);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `papel-trabajo-pre-validacion-${input.resultado.entidadRfc}-${input.resultado.periodo}.pdf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
