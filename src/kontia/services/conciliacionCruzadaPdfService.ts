/**
 * KONTIA — Reporte PDF de Conciliación Fiscal Cruzada (IVA vs. Retenciones ISR)
 * ---------------------------------------------------------------------------
 * Genera un informe ejecutivo horizontal en PDF (`pdfmake` vía `renderPdf`) con:
 *   - Encabezado de entidad, período, RFC, tolerancia aplicada y estado global
 *   - Resumen de 4 KPIs (IVA trasladado, IVA acreditable, retención ISR, retención IVA)
 *   - Matriz completa de los 7 cruces automáticos con diagnóstico y fundamento legal
 *   - Detalle de CFDI con discrepancias o alertas (ej. PF→PM sin retención de ISR)
 *
 * Documento informativo de auditoría interna. KONTIA no presenta declaraciones al SAT.
 */
import type {
  Content,
  CustomTableLayout,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import { deCentavos } from "@/kontia/services/calculoImpuestosService";
import type {
  EstadoCruceFiscal,
  ResumenComparacionCruzada,
} from "@/kontia/services/comparacionCruzadaIvaIsrService";
import { renderPdf } from "@/kontia/services/pdfActa";

export interface MetaPdfConciliacionCruzada {
  empresaNombre?: string | null | undefined;
  generadoEn?: string | undefined;
}

const COLOR_PDF = {
  azul: "#173b52",
  azulOscuro: "#0b2537",
  teal: "#137d75",
  tealClaro: "#a9d8d0",
  texto: "#14283c",
  mutado: "#51657a",
  borde: "#dde6ef",
  cebra: "#f8fafc",
  blanco: "#ffffff",
  verdeTexto: "#065f46",
  ambarTexto: "#92400e",
  rojoTexto: "#9f1239",
} as const;

const ETIQUETA_ESTADO: Record<EstadoCruceFiscal, string> = {
  correcto: "Correcto",
  advertencia: "Advertencia",
  discrepancia: "Discrepancia",
  sin_datos: "Sin datos",
};

const COLOR_ESTADO: Record<EstadoCruceFiscal, string> = {
  correcto: COLOR_PDF.verdeTexto,
  advertencia: COLOR_PDF.ambarTexto,
  discrepancia: COLOR_PDF.rojoTexto,
  sin_datos: COLOR_PDF.mutado,
};

const fmtMxn = (centavos: number): string =>
  new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(deCentavos(centavos));

const fmtDif = (centavos: number): string => {
  if (centavos === 0) return "$0.00";
  return `${centavos > 0 ? "+" : "−"}${fmtMxn(Math.abs(centavos))}`;
};

const LAYOUT_TABLA: CustomTableLayout = {
  hLineWidth: (i, node) => (i === 0 || i === 1 || i === node.table.body.length ? 0.6 : 0.35),
  vLineWidth: () => 0,
  hLineColor: (i) => (i === 1 ? COLOR_PDF.azul : COLOR_PDF.borde),
  paddingLeft: () => 4,
  paddingRight: () => 4,
  paddingTop: () => 3.5,
  paddingBottom: () => 3.5,
  fillColor: (rowIndex) => (rowIndex > 0 && rowIndex % 2 === 0 ? COLOR_PDF.cebra : null),
};

function tarjetaKpi(titulo: string, valor: string, detalle: string, colorValor?: string): Content {
  return {
    table: {
      widths: ["*"],
      body: [
        [
          {
            stack: [
              { text: titulo.toUpperCase(), fontSize: 6.2, bold: true, color: COLOR_PDF.mutado },
              {
                text: valor,
                fontSize: 9.8,
                bold: true,
                color: colorValor ?? COLOR_PDF.azulOscuro,
                margin: [0, 2, 0, 1],
              },
              { text: detalle, fontSize: 6, color: COLOR_PDF.mutado },
            ],
            margin: [6, 5, 6, 5],
            border: [true, true, true, true],
            borderColor: [COLOR_PDF.borde, COLOR_PDF.borde, COLOR_PDF.borde, COLOR_PDF.borde],
            fillColor: COLOR_PDF.blanco,
          },
        ],
      ],
    },
    layout: {
      hLineWidth: () => 0.6,
      vLineWidth: () => 0.6,
      hLineColor: () => COLOR_PDF.borde,
      vLineColor: () => COLOR_PDF.borde,
    },
  };
}

export function construirDefinicionPdfConciliacionCruzada(
  resumen: ResumenComparacionCruzada,
  meta: MetaPdfConciliacionCruzada = {},
): TDocumentDefinitions {
  const generado = meta.generadoEn ?? new Date().toLocaleString("es-MX");
  const rfc = resumen.rfcEntidad || "Sin RFC";
  const nombreEmpresa = meta.empresaNombre?.trim() || `Entidad ${rfc}`;

  const difTras = resumen.ivaTrasladadoCfdiCentavos - resumen.ivaTrasladadoBalanzaCentavos;
  const difAcred = resumen.ivaAcreditableCfdiCentavos - resumen.ivaAcreditableBalanzaCentavos;
  const difRetIsr = resumen.retIsrCfdiCentavos - resumen.retIsrObligacionCentavos;
  const difRetIva = resumen.retIvaCfdiRecibidosCentavos - resumen.retIvaObligacionCentavos;

  const cuerpoCruces: TableCell[][] = [
    [
      { text: "Cruce / Concepto", bold: true, fontSize: 6.8, color: COLOR_PDF.azulOscuro },
      { text: "Fuente A", bold: true, fontSize: 6.8, color: COLOR_PDF.azulOscuro, alignment: "right" },
      { text: "Fuente B", bold: true, fontSize: 6.8, color: COLOR_PDF.azulOscuro, alignment: "right" },
      { text: "Diferencia", bold: true, fontSize: 6.8, color: COLOR_PDF.azulOscuro, alignment: "right" },
      { text: "Estado", bold: true, fontSize: 6.8, color: COLOR_PDF.azulOscuro, alignment: "center" },
      { text: "Diagnóstico y fundamento", bold: true, fontSize: 6.8, color: COLOR_PDF.azulOscuro },
    ],
    ...resumen.cruces.map((c) => [
      {
        stack: [
          { text: c.titulo, fontSize: 6.8, bold: true, color: COLOR_PDF.texto },
          { text: `${c.codigo} · ${c.categoria}`, fontSize: 5.8, color: COLOR_PDF.mutado },
        ],
      },
      {
        stack: [
          { text: fmtMxn(c.fuenteACentavos), fontSize: 6.8, alignment: "right" as const },
          { text: c.fuenteALabel, fontSize: 5.6, color: COLOR_PDF.mutado, alignment: "right" as const },
        ],
      },
      {
        stack: [
          { text: fmtMxn(c.fuenteBCentavos), fontSize: 6.8, alignment: "right" as const },
          { text: c.fuenteBLabel, fontSize: 5.6, color: COLOR_PDF.mutado, alignment: "right" as const },
        ],
      },
      {
        text: fmtDif(c.diferenciaCentavos),
        fontSize: 6.8,
        bold: c.diferenciaCentavos !== 0,
        color:
          c.estado === "discrepancia"
            ? COLOR_PDF.rojoTexto
            : c.estado === "advertencia"
              ? COLOR_PDF.ambarTexto
              : COLOR_PDF.texto,
        alignment: "right" as const,
      },
      {
        text: ETIQUETA_ESTADO[c.estado],
        fontSize: 6.5,
        bold: true,
        color: COLOR_ESTADO[c.estado],
        alignment: "center" as const,
      },
      {
        stack: [
          { text: c.diagnostico, fontSize: 6.3, color: COLOR_PDF.texto },
          { text: c.fundamento, fontSize: 5.6, color: COLOR_PDF.mutado, italics: true },
        ],
      },
    ]),
  ];

  const hallazgosCfdi = resumen.detallesCfdi.filter((d) => d.severidad !== "correcto");
  const LIMITE_FILAS_PDF = 80;
  const visibles = hallazgosCfdi.slice(0, LIMITE_FILAS_PDF);

  const bloqueCfdi: Content[] =
    visibles.length === 0
      ? [
          {
            text: "No se detectaron discrepancias individuales a nivel de CFDI en el período.",
            fontSize: 7.5,
            color: COLOR_PDF.verdeTexto,
            margin: [0, 4, 0, 0],
          },
        ]
      : [
          {
            table: {
              headerRows: 1,
              widths: [62, 48, 86, 52, 52, 52, 52, "*"],
              body: [
                [
                  { text: "UUID", bold: true, fontSize: 6.5, color: COLOR_PDF.azulOscuro },
                  { text: "Fecha / Dir.", bold: true, fontSize: 6.5, color: COLOR_PDF.azulOscuro },
                  { text: "Contraparte", bold: true, fontSize: 6.5, color: COLOR_PDF.azulOscuro },
                  { text: "IVA", bold: true, fontSize: 6.5, color: COLOR_PDF.azulOscuro, alignment: "right" },
                  { text: "ISR decl.", bold: true, fontSize: 6.5, color: COLOR_PDF.azulOscuro, alignment: "right" },
                  { text: "ISR esp.", bold: true, fontSize: 6.5, color: COLOR_PDF.azulOscuro, alignment: "right" },
                  { text: "Dif. ISR", bold: true, fontSize: 6.5, color: COLOR_PDF.azulOscuro, alignment: "right" },
                  { text: "Diagnóstico", bold: true, fontSize: 6.5, color: COLOR_PDF.azulOscuro },
                ],
                ...visibles.map((d) => [
                  { text: d.uuid.slice(0, 13), fontSize: 6, color: COLOR_PDF.texto },
                  {
                    text: `${d.fecha}\n${d.direccion === "emitido" ? "Emitido" : "Recibido"} · ${d.metodoPago || "—"}`,
                    fontSize: 5.8,
                    color: COLOR_PDF.mutado,
                  },
                  {
                    text: `${d.contraparteRfc}\n${d.contraparteNombre.slice(0, 32)}`,
                    fontSize: 5.9,
                    color: COLOR_PDF.texto,
                  },
                  { text: fmtMxn(d.ivaCentavos), fontSize: 6.2, alignment: "right" as const },
                  {
                    text: fmtMxn(d.retIsrDeclaradoCentavos),
                    fontSize: 6.2,
                    alignment: "right" as const,
                  },
                  {
                    text: fmtMxn(d.retIsrEsperadoCentavos),
                    fontSize: 6.2,
                    alignment: "right" as const,
                  },
                  {
                    text: fmtDif(d.diferenciaIsrCentavos),
                    fontSize: 6.2,
                    bold: true,
                    color: COLOR_ESTADO[d.severidad],
                    alignment: "right" as const,
                  },
                  {
                    text: d.diagnostico,
                    fontSize: 5.9,
                    color: COLOR_PDF.texto,
                  },
                ]),
              ],
            },
            layout: LAYOUT_TABLA,
          },
          ...(hallazgosCfdi.length > LIMITE_FILAS_PDF
            ? [
                {
                  text: `Se muestran los primeros ${LIMITE_FILAS_PDF} de ${hallazgosCfdi.length} CFDI con alerta. Exporta el CSV para revisar la lista completa.`,
                  fontSize: 6.5,
                  color: COLOR_PDF.mutado,
                  margin: [0, 4, 0, 0] as [number, number, number, number],
                },
              ]
            : []),
        ];

  return {
    pageSize: "A4",
    pageOrientation: "landscape",
    pageMargins: [24, 24, 24, 28],
    defaultStyle: { font: "Roboto", color: COLOR_PDF.texto },
    content: [
      {
        table: {
          widths: ["*", 170],
          body: [
            [
              {
                stack: [
                  {
                    text: "CONCILIACIÓN FISCAL CRUZADA · IVA VS. RETENCIONES ISR",
                    fontSize: 7.2,
                    bold: true,
                    color: COLOR_PDF.tealClaro,
                  },
                  {
                    text: nombreEmpresa,
                    fontSize: 13.5,
                    bold: true,
                    color: COLOR_PDF.blanco,
                    margin: [0, 2, 0, 1],
                  },
                  {
                    text: `RFC ${rfc} · Período ${resumen.periodo} · Tolerancia ±${fmtMxn(resumen.toleranciaCentavos)}`,
                    fontSize: 7.5,
                    color: "#d9e7f1",
                  },
                ],
                fillColor: COLOR_PDF.azulOscuro,
                margin: [10, 8, 10, 8],
                border: [false, false, false, false],
              },
              {
                stack: [
                  {
                    text: "ESTADO GLOBAL",
                    fontSize: 6.2,
                    bold: true,
                    color: COLOR_PDF.tealClaro,
                    alignment: "right",
                  },
                  {
                    text: ETIQUETA_ESTADO[resumen.estadoGeneral].toUpperCase(),
                    fontSize: 11.5,
                    bold: true,
                    color: COLOR_PDF.blanco,
                    alignment: "right",
                    margin: [0, 2, 0, 2],
                  },
                  {
                    text: `${resumen.totalCorrectos} OK · ${resumen.totalAdvertencias} adv. · ${resumen.totalDiscrepancias} disc.`,
                    fontSize: 6.8,
                    color: "#d9e7f1",
                    alignment: "right",
                  },
                  {
                    text: `Generado: ${generado}`,
                    fontSize: 5.8,
                    color: "#a8c1d4",
                    alignment: "right",
                    margin: [0, 2, 0, 0],
                  },
                ],
                fillColor: COLOR_PDF.azul,
                margin: [10, 8, 10, 8],
                border: [false, false, false, false],
              },
            ],
          ],
        },
        layout: "noBorders",
        margin: [0, 0, 0, 10],
      },
      {
        columns: [
          tarjetaKpi(
            "IVA trasladado (CFDI vs. balanza)",
            fmtMxn(resumen.ivaTrasladadoCfdiCentavos),
            `Balanza ${fmtMxn(resumen.ivaTrasladadoBalanzaCentavos)} · Dif. ${fmtDif(difTras)}`,
            Math.abs(difTras) > resumen.toleranciaCentavos ? COLOR_PDF.rojoTexto : COLOR_PDF.verdeTexto,
          ),
          tarjetaKpi(
            "IVA acreditable (CFDI vs. balanza)",
            fmtMxn(resumen.ivaAcreditableCfdiCentavos),
            `Balanza ${fmtMxn(resumen.ivaAcreditableBalanzaCentavos)} · Dif. ${fmtDif(difAcred)}`,
            Math.abs(difAcred) > resumen.toleranciaCentavos ? COLOR_PDF.rojoTexto : COLOR_PDF.verdeTexto,
          ),
          tarjetaKpi(
            "Ret. ISR (CFDI vs. oblig. SAT)",
            fmtMxn(resumen.retIsrCfdiCentavos),
            `Oblig. ${fmtMxn(resumen.retIsrObligacionCentavos)} · Dif. ${fmtDif(difRetIsr)}`,
            Math.abs(difRetIsr) > resumen.toleranciaCentavos ? COLOR_PDF.rojoTexto : COLOR_PDF.verdeTexto,
          ),
          tarjetaKpi(
            "Ret. IVA prov. (CFDI vs. oblig.)",
            fmtMxn(resumen.retIvaCfdiRecibidosCentavos),
            `Oblig. ${fmtMxn(resumen.retIvaObligacionCentavos)} · Dif. ${fmtDif(difRetIva)}`,
            Math.abs(difRetIva) > resumen.toleranciaCentavos ? COLOR_PDF.rojoTexto : COLOR_PDF.verdeTexto,
          ),
        ],
        columnGap: 8,
        margin: [0, 0, 0, 10],
      },
      {
        text: "MATRIZ DE CRUCES FISCALES AUTOMÁTICOS",
        fontSize: 7.8,
        bold: true,
        color: COLOR_PDF.azulOscuro,
        margin: [0, 2, 0, 4],
      },
      {
        table: {
          headerRows: 1,
          widths: [132, 82, 82, 68, 62, "*"],
          body: cuerpoCruces,
        },
        layout: LAYOUT_TABLA,
        margin: [0, 0, 0, 10],
      },
      {
        text: `CFDI CON DISCREPANCIAS O ALERTAS (${hallazgosCfdi.length}) · PF→PM SIN RET. ISR: ${resumen.cfdisPfSinRetencionIsr}`,
        fontSize: 7.8,
        bold: true,
        color: COLOR_PDF.azulOscuro,
        margin: [0, 2, 0, 4],
      },
      ...bloqueCfdi,
      {
        text: "Fuentes cruzadas: Balanza de comprobación, CFDI tipo I vigentes (con nota PPD separada), reglas de retención SAT y obligaciones registradas del período. Documento interno de revisión: KONTIA no presenta declaraciones ni sustituye el criterio del contador.",
        fontSize: 6.2,
        color: COLOR_PDF.mutado,
        margin: [0, 12, 0, 0],
      },
    ],
    footer: (currentPage: number, pageCount: number) => ({
      margin: [24, 6, 24, 0],
      columns: [
        {
          text: `KONTIA · Conciliación fiscal IVA vs. ISR · ${rfc} · ${resumen.periodo}`,
          fontSize: 6.2,
          color: COLOR_PDF.mutado,
        },
        {
          text: `Página ${currentPage} de ${pageCount}`,
          fontSize: 6.2,
          color: COLOR_PDF.mutado,
          alignment: "right",
        },
      ],
    }),
  };
}

export async function descargarPdfConciliacionCruzada(
  resumen: ResumenComparacionCruzada,
  meta: MetaPdfConciliacionCruzada = {},
): Promise<string> {
  const doc = construirDefinicionPdfConciliacionCruzada(resumen, meta);
  const blob = await renderPdf(doc);
  const rfcLimpio = (resumen.rfcEntidad || "entidad").replace(/[^A-Za-z0-9_-]/g, "");
  const nombre = `conciliacion-iva-isr-${rfcLimpio}-${resumen.periodo}.pdf`;
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement("a");
  enlace.href = url;
  enlace.download = nombre;
  document.body.appendChild(enlace);
  enlace.click();
  document.body.removeChild(enlace);
  URL.revokeObjectURL(url);
  return nombre;
}
