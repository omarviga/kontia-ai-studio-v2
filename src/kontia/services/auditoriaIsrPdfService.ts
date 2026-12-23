/**
 * KONTIA — Generador de reporte PDF de Auditoría de ISR de Nómina (Anexo 8 RMF 2026)
 * ----------------------------------------------------------------------------------
 * Construye un documento PDF horizontal con `pdfmake` (vía `renderPdf`) que resume:
 *   - Conciliación de retenciones ISR frente a las tarifas B.I–B.V del Anexo 8 RMF 2026
 *   - Acumulados de deducciones asociadas (ISR 002, IMSS 001, INFONAVIT, otras) y subsidio
 *   - Detalle por trabajador/CFDI tipo N y observaciones de integridad
 */
import type {
  Content,
  CustomTableLayout,
  TableCell,
  TDocumentDefinitions,
} from 'pdfmake/interfaces';
import { renderPdf } from '@/kontia/services/pdfActa';
import type {
  ReporteValidacionIsr,
  ResultadoValidacionIsrItem,
} from '@/kontia/services/validadorIsrNomina';

export interface MetaPdfAuditoriaIsr {
  empresaNombre?: string | null;
  empresaRfc?: string | null;
  periodoFiltro?: string | null;
  generadoEn?: string;
}

const COLOR_PDF = {
  azul: '#173b52',
  azulOscuro: '#0b2537',
  teal: '#137d75',
  tealClaro: '#a9d8d0',
  texto: '#14283c',
  mutado: '#51657a',
  borde: '#dde6ef',
  cebra: '#f8fafc',
  blanco: '#ffffff',
  verdeTexto: '#065f46',
  ambarTexto: '#92400e',
  rojoTexto: '#9f1239',
} as const;

const fmtMoneda = (n: number): string =>
  (Number.isFinite(n) ? n : 0).toLocaleString('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const fmtDiferencia = (n: number): string =>
  `${n > 0 ? '+' : ''}${fmtMoneda(n)}`;

const etiquetaEstado = (estado: ResultadoValidacionIsrItem['estado']): string =>
  estado === 'correcto' ? 'Correcto' : estado === 'faltante' ? 'Faltante' : 'Exceso';

const colorEstado = (estado: ResultadoValidacionIsrItem['estado']): string =>
  estado === 'correcto'
    ? COLOR_PDF.verdeTexto
    : estado === 'faltante'
      ? COLOR_PDF.ambarTexto
      : COLOR_PDF.rojoTexto;

function tarjetaKpi(titulo: string, valor: string, detalle: string, colorValor?: string): Content {
  return {
    table: {
      widths: ['*'],
      body: [
        [
          {
            stack: [
              { text: titulo.toUpperCase(), fontSize: 6.2, bold: true, color: COLOR_PDF.mutado },
              {
                text: valor,
                fontSize: 10,
                bold: true,
                color: colorValor ?? COLOR_PDF.azulOscuro,
                margin: [0, 2, 0, 1],
              },
              { text: detalle, fontSize: 6, color: COLOR_PDF.mutado },
            ],
            margin: [6, 5, 6, 5],
            border: [true, true, true, true],
            borderColor: [COLOR_PDF.borde, COLOR_PDF.borde, COLOR_PDF.borde, COLOR_PDF.borde],
            fillColor: COLOR_PDF.cebra,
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

const layoutTablaAuditoria: CustomTableLayout = {
  hLineWidth: (i, node) =>
    i === 0 || i === 1 || i === node.table.body.length ? 0.8 : 0.4,
  vLineWidth: () => 0,
  hLineColor: (i) => (i === 0 || i === 1 ? COLOR_PDF.azul : COLOR_PDF.borde),
  fillColor: (rowIndex, node) => {
    if (rowIndex === 0) return COLOR_PDF.azul;
    if (rowIndex === node.table.body.length - 1) return '#eef5f4';
    return rowIndex % 2 === 0 ? COLOR_PDF.cebra : null;
  },
  paddingLeft: () => 4,
  paddingRight: () => 4,
  paddingTop: () => 3.5,
  paddingBottom: () => 3.5,
};

export function construirDefinicionPdfAuditoriaIsr(
  reporte: ReporteValidacionIsr,
  meta: MetaPdfAuditoriaIsr = {},
): TDocumentDefinitions {
  const fechaTexto =
    meta.generadoEn ??
    new Date().toLocaleString('es-MX', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });

  const subtituloPartes = [
    meta.empresaNombre?.trim() || 'Empresa activa',
    meta.empresaRfc?.trim() ? `RFC ${meta.empresaRfc.trim().toUpperCase()}` : null,
    meta.periodoFiltro?.trim() ? `Periodo: ${meta.periodoFiltro.trim()}` : 'Todos los periodos',
    `Emitido: ${fechaTexto}`,
  ].filter(Boolean);

  const encabezadoTabla: TableCell[] = [
    { text: 'Trabajador / RFC / UUID', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco },
    { text: 'Periodicidad', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco },
    { text: 'Base gravada', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    { text: 'Exento', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    { text: 'ISR decl.', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    { text: 'ISR neto RMF', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    { text: 'Diferencia', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    { text: 'Sub. UMA', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    { text: 'IMSS/INF.', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    { text: 'Total ded.', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'right' },
    { text: 'Estado', fontSize: 6.4, bold: true, color: COLOR_PDF.blanco, alignment: 'center' },
  ];

  const filasDatos: TableCell[][] = reporte.detalles.map((item) => {
    const subtituloId = [
      item.rfc || null,
      item.uuid ? item.uuid.slice(0, 14) : item.numEmpleado ? `Emp. ${item.numEmpleado}` : null,
      item.cancelado ? 'CANCELADO' : item.esManual ? 'MANUAL' : null,
    ]
      .filter(Boolean)
      .join(' · ');

    return [
      {
        stack: [
          { text: item.nombre, fontSize: 6.5, bold: true, color: COLOR_PDF.texto },
          { text: subtituloId || item.id, fontSize: 5.5, color: COLOR_PDF.mutado },
        ],
      },
      {
        stack: [
          { text: item.periodicidad, fontSize: 6.2, color: COLOR_PDF.texto },
          ...(item.periodicidadExacta
            ? []
            : [
                {
                  text: `CFDI: ${item.periodicidadOriginal ?? 'Otro'}`,
                  fontSize: 5.2,
                  color: COLOR_PDF.ambarTexto,
                },
              ]),
        ],
      },
      { text: fmtMoneda(item.baseGravada), fontSize: 6.3, alignment: 'right', color: COLOR_PDF.texto },
      { text: fmtMoneda(item.exento), fontSize: 6.3, alignment: 'right', color: COLOR_PDF.mutado },
      { text: fmtMoneda(item.isrDeclarado), fontSize: 6.3, alignment: 'right', color: COLOR_PDF.texto },
      {
        stack: [
          {
            text: fmtMoneda(item.isrNetoEsperado),
            fontSize: 6.3,
            bold: true,
            alignment: 'right',
            color: COLOR_PDF.azulOscuro,
          },
          ...(item.subsidioEsperado > 0
            ? [
                {
                  text: `Bruto ${fmtMoneda(item.isrEsperado)}`,
                  fontSize: 5,
                  alignment: 'right' as const,
                  color: COLOR_PDF.mutado,
                },
              ]
            : []),
        ],
      },
      {
        text: fmtDiferencia(item.diferencia),
        fontSize: 6.3,
        bold: item.estado !== 'correcto',
        alignment: 'right',
        color: colorEstado(item.estado),
      },
      {
        stack: [
          {
            text: fmtMoneda(item.subsidioEsperado),
            fontSize: 6.2,
            alignment: 'right',
            color: item.subsidioEsperado > 0 ? COLOR_PDF.teal : COLOR_PDF.mutado,
          },
          ...(item.subsidioEmpleo > 0
            ? [
                {
                  text: `CFDI ${fmtMoneda(item.subsidioEmpleo)}`,
                  fontSize: 5,
                  alignment: 'right' as const,
                  color: COLOR_PDF.mutado,
                },
              ]
            : []),
        ],
      },
      {
        text: fmtMoneda(item.imssObrero + item.infonavit),
        fontSize: 6.2,
        alignment: 'right',
        color: COLOR_PDF.texto,
      },
      {
        text: fmtMoneda(item.totalDeduccionesCfdi),
        fontSize: 6.3,
        alignment: 'right',
        color: COLOR_PDF.azulOscuro,
      },
      {
        text: etiquetaEstado(item.estado),
        fontSize: 6.2,
        bold: true,
        alignment: 'center',
        color: colorEstado(item.estado),
      },
    ];
  });

  const sumaBase = reporte.detalles.reduce((acc, r) => acc + r.baseGravada, 0);
  const sumaExento = reporte.detalles.reduce((acc, r) => acc + r.exento, 0);

  const filaTotal: TableCell[] = [
    {
      text: `TOTALES (${reporte.totalEvaluados} recibo(s))`,
      colSpan: 2,
      fontSize: 6.6,
      bold: true,
      color: COLOR_PDF.azulOscuro,
    },
    { text: '' },
    { text: fmtMoneda(sumaBase), fontSize: 6.4, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
    { text: fmtMoneda(sumaExento), fontSize: 6.4, bold: true, alignment: 'right', color: COLOR_PDF.mutado },
    { text: fmtMoneda(reporte.sumaIsrDeclarado), fontSize: 6.4, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
    { text: fmtMoneda(reporte.sumaIsrNetoEsperado), fontSize: 6.4, bold: true, alignment: 'right', color: COLOR_PDF.azulOscuro },
    {
      text: fmtDiferencia(reporte.diferenciaNeta),
      fontSize: 6.4,
      bold: true,
      alignment: 'right',
      color: reporte.diferenciaNeta === 0 ? COLOR_PDF.verdeTexto : COLOR_PDF.azulOscuro,
    },
    { text: fmtMoneda(reporte.sumaSubsidioEsperado), fontSize: 6.3, bold: true, alignment: 'right', color: COLOR_PDF.teal },
    {
      text: fmtMoneda(reporte.sumaImssObrero + reporte.sumaInfonavit),
      fontSize: 6.3,
      bold: true,
      alignment: 'right',
      color: COLOR_PDF.azulOscuro,
    },
    { text: fmtMoneda(reporte.sumaDeduccionesCfdi), fontSize: 6.4, bold: true, alignment: 'right', color: COLOR_PDF.teal },
    { text: `${reporte.totalCorrectos} OK`, fontSize: 6.2, bold: true, alignment: 'center', color: COLOR_PDF.verdeTexto },
  ];

  const itemsConAlertas = reporte.detalles.filter((d) => d.alertas.length > 0);
  const bloqueAlertas: Content[] =
    itemsConAlertas.length > 0
      ? [
          {
            text: `Observaciones y alertas de integridad (${itemsConAlertas.length} recibo(s))`,
            fontSize: 9,
            bold: true,
            color: COLOR_PDF.azulOscuro,
            margin: [0, 12, 0, 4],
          },
          {
            ul: itemsConAlertas.slice(0, 60).map((item) => ({
              text: `${item.nombre}${item.uuid ? ` (${item.uuid.slice(0, 14)})` : ''}: ${item.alertas.map((a) => a.mensaje).join(' ')}`,
              fontSize: 6.2,
              color: COLOR_PDF.texto,
              margin: [0, 1, 0, 1],
            })),
          },
          ...(itemsConAlertas.length > 60
            ? [
                {
                  text: `… y ${itemsConAlertas.length - 60} recibo(s) adicional(es) con observaciones (consulta el CSV completo).`,
                  fontSize: 6,
                  italics: true,
                  color: COLOR_PDF.mutado,
                  margin: [0, 2, 0, 0] as [number, number, number, number],
                },
              ]
            : []),
        ]
      : [];

  return {
    pageSize: 'LETTER',
    pageOrientation: 'landscape',
    pageMargins: [24, 24, 24, 28],
    info: {
      title: `Auditoría ISR Nómina Anexo 8 — ${meta.empresaNombre || 'KONTIA'}`,
      author: 'KONTIA',
      subject: 'Validación de retenciones ISR de nómina frente al Anexo 8 de la RMF 2026',
    },
    content: [
      {
        table: {
          widths: ['*', 'auto'],
          body: [
            [
              {
                stack: [
                  {
                    text: 'KONTIA · AUDITORÍA FISCAL DE NÓMINA',
                    fontSize: 7,
                    bold: true,
                    color: COLOR_PDF.tealClaro,
                  },
                  {
                    text: 'Auditoría de Retenciones de ISR · Anexo 8 RMF 2026',
                    fontSize: 14.5,
                    bold: true,
                    color: COLOR_PDF.blanco,
                    margin: [0, 2, 0, 2],
                  },
                  { text: subtituloPartes.join(' · '), fontSize: 7, color: '#dce6ef' },
                ],
                margin: [10, 8, 10, 8],
              },
              {
                stack: [
                  {
                    text: 'DIFERENCIA NETA ISR',
                    fontSize: 6.5,
                    bold: true,
                    color: COLOR_PDF.tealClaro,
                    alignment: 'right',
                  },
                  {
                    text: fmtDiferencia(reporte.diferenciaNeta),
                    fontSize: 14,
                    bold: true,
                    color: COLOR_PDF.blanco,
                    alignment: 'right',
                    margin: [0, 2, 0, 0],
                  },
                  {
                    text: `${reporte.totalCorrectos} correcto(s) · ${reporte.totalConDiferencia} con diferencia`,
                    fontSize: 6.5,
                    color: '#dce6ef',
                    alignment: 'right',
                  },
                ],
                margin: [10, 8, 10, 8],
              },
            ],
          ],
        },
        layout: 'noBorders',
        fillColor: COLOR_PDF.azul,
      },
      {
        margin: [0, 8, 0, 4],
        columns: [
          tarjetaKpi('Recibos evaluados', String(reporte.totalEvaluados), `${reporte.totalConAlertas} con alertas`),
          tarjetaKpi('Correctos RMF', String(reporte.totalCorrectos), 'Tolerancia ±$0.50', COLOR_PDF.verdeTexto),
          tarjetaKpi('Con diferencia', String(reporte.totalConDiferencia), `Neto esp. ${fmtMoneda(reporte.sumaIsrNetoEsperado)}`, COLOR_PDF.ambarTexto),
          tarjetaKpi('ISR retenido (002)', fmtMoneda(reporte.sumaIsrDeclarado), `Sub. UMA ${fmtMoneda(reporte.sumaSubsidioEsperado)} · CFDI ${fmtMoneda(reporte.sumaSubsidioEmpleo)}`),
          tarjetaKpi('IMSS + INFONAVIT', fmtMoneda(reporte.sumaImssObrero + reporte.sumaInfonavit), `Otras ded. ${fmtMoneda(reporte.sumaOtrasDeducciones)}`),
          tarjetaKpi(
            'Total deducciones',
            fmtMoneda(reporte.sumaDeduccionesCfdi),
            reporte.totalDescuadresDeducciones > 0
              ? `${reporte.totalDescuadresDeducciones} con descuadre`
              : 'Suma conciliada',
            COLOR_PDF.teal,
          ),
        ],
        columnGap: 5,
      },
      {
        margin: [0, 8, 0, 0],
        table: {
          headerRows: 1,
          widths: ['*', 54, 56, 48, 52, 52, 54, 48, 54, 54, 42],
          body: [encabezadoTabla, ...filasDatos, filaTotal],
        },
        layout: layoutTablaAuditoria,
      },
      ...bloqueAlertas,
      {
        text: 'Tarifas aplicadas: Anexo 8 RMF 2026 (DOF 28/12/2025) — B.I Diaria (1 día), B.II Semanal (7 días), B.III Decenal (10 días), Catorcenal (14 días, B.II × 2), B.IV Quincenal (15 días) y B.V Mensual. Subsidio para el empleo: Decreto DOF 31/12/2025 (Ene transitorio 15.59% UMA $3,439.46; Feb–Dic 15.02% UMA $3,566.22; tope mensual $11,492.66 MXN). Documento informativo de revisión fiscal.',
        fontSize: 6.2,
        color: COLOR_PDF.mutado,
        margin: [0, 12, 0, 0],
      },
    ],
    footer: (currentPage: number, pageCount: number) => ({
      margin: [24, 6, 24, 0],
      columns: [
        {
          text: `KONTIA · Auditoría ISR Anexo 8 · ${meta.empresaRfc || 'Entidad activa'}`,
          fontSize: 6.2,
          color: COLOR_PDF.mutado,
        },
        {
          text: `Página ${currentPage} de ${pageCount}`,
          fontSize: 6.2,
          color: COLOR_PDF.mutado,
          alignment: 'right',
        },
      ],
    }),
  };
}

export async function descargarAuditoriaIsrPdf(
  reporte: ReporteValidacionIsr,
  meta: MetaPdfAuditoriaIsr = {},
): Promise<string> {
  const doc = construirDefinicionPdfAuditoriaIsr(reporte, meta);
  const blob = await renderPdf(doc);
  const rfcLimpio = (meta.empresaRfc ?? 'empresa').replace(/[^A-Za-z0-9_-]/g, '');
  const nombre = `auditoria-isr-anexo8-${rfcLimpio}-${new Date().toISOString().slice(0, 10)}.pdf`;
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre;
  document.body.appendChild(enlace);
  enlace.click();
  document.body.removeChild(enlace);
  URL.revokeObjectURL(url);
  return nombre;
}
