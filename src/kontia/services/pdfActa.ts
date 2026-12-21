/**
 * KONTIA — PDF de actas y reportes financieros (pdfmake)
 * ---------------------------------------------------------------------------
 * Antes este módulo generaba PDF a mano (contenido de texto + Helvetica) y sufría
 * desalineación de columnas numéricas (fuente proporcional) y ausencia de tabla real.
 * Ahora construye documentos declarativos con pdfmake y los renderiza en el navegador
 * con la fuente Roboto incluida (soporta acentos y rayas), conservando el mismo
 * contrato: `generarPdfTexto` (actas) y `generarPdfReporteFinanciero` (reportes).
 *
 * La carga de pdfmake es perezosa (`import()`): el peso de la librería sólo se paga
 * cuando el usuario descarga un PDF, no en la carga inicial de la app.
 */
import type { Content, CustomTableLayout, TDocumentDefinitions } from 'pdfmake/interfaces';
import { formatoCambio, formatoPorcentaje, type IndicadoresEstadoResultados } from './contabilidad/indicadoresEstadoResultados';
import type { PuntoTendencia } from './contabilidad/tendenciaEstadoResultados';
import { etiquetaEstadoPeriodo, type TrazabilidadReporte } from './contabilidad/auditoriaReporte';
import type { RazonFinanciera } from './contabilidad/calcularRazonesFinancieras';

// Paleta de marca (src/index.css).
const AZUL = '#173b52';
const TEAL = '#137d75';
const TEAL_CLARO = '#a9d8d0';
const TEAL_SUAVE = '#d8eeea';
const TEXTO = '#14283c';
const AZUL_TEXTO = '#0b2537';
const MUTADO = '#51657a';
const BORDE = '#dde6ef';
const CEBRA = '#f8fafc';
const BLANCO = '#ffffff';

interface PdfMakeRuntime {
  addVirtualFileSystem(vfs: Record<string, string>): void;
  createPdf(doc: TDocumentDefinitions): { getBlob(): Promise<Blob>; getBase64(): Promise<string> };
}

let pdfMakePromise: Promise<PdfMakeRuntime> | null = null;

/** Carga pdfmake + las fuentes Roboto una sola vez. */
function cargarPdfMake(): Promise<PdfMakeRuntime> {
  if (!pdfMakePromise) {
    pdfMakePromise = (async () => {
      const [modulo, moduloVfs] = await Promise.all([
        import('pdfmake/build/pdfmake'),
        import('pdfmake/build/vfs_fonts'),
      ]);
      const pdfMake = (modulo as unknown as { default: PdfMakeRuntime }).default;
      const vfs = (moduloVfs as unknown as { default: Record<string, string> }).default;
      pdfMake.addVirtualFileSystem(vfs);
      return pdfMake;
    })();
  }
  return pdfMakePromise;
}

function literal(texto: string) {
  return Array.from(texto.normalize('NFC'), (caracter) => {
    const codigo = caracter.charCodeAt(0);
    if (codigo >= 160 && codigo <= 255) return '\\' + codigo.toString(8);
    if (caracter === '—') return '\\227';
    if (caracter === '–') return '\\226';
    if (codigo < 32 || codigo > 126) return ' ';
    return /[\\()]/.test(caracter) ? '\\' + caracter : caracter;
  }).join('');
}

function envolver(texto: string, limite: number): string[] {
  const palabras = texto.trim().split(/\s+/).flatMap((palabra) => {
    const partes: string[] = [];
    for (let i = 0; i < palabra.length; i += limite) partes.push(palabra.slice(i, i + limite));
    return partes;
  });
  const lineas: string[] = [];
  let actual = '';
  for (const palabra of palabras) {
    if (actual && actual.length + palabra.length + 1 > limite) {
      lineas.push(actual);
      actual = palabra;
    } else {
      actual = actual ? `${actual} ${palabra}` : palabra;
    }
  }
  return [...lineas, actual];
}

export function textoPdf(texto: string, x: number, y: number, size: number, bold = false) {
  return `BT /F${bold ? 2 : 1} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${literal(texto)}) Tj ET`;
}

export function generarPdfPaginas(total: number, render: (pagina: number) => string): Uint8Array {
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: total }, (_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${total} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  ];
  for (let i = 0; i < total; i++) {
    const contenido = render(i);
    objetos.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`,
      `<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`,
    );
  }

  let salida = '%PDF-1.4\n';
  const offsets = objetos.map((objeto, i) => {
    const offset = salida.length;
    salida += `${i + 1} 0 obj\n${objeto}\nendobj\n`;
    return offset;
  });
  const xref = salida.length;
  salida += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) salida += `${String(offset).padStart(10, '0')} 00000 n \n`;
  salida += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(salida);
}

/** Renderiza un documento y devuelve el Blob PDF listo para descargar. */
export async function renderPdf(doc: TDocumentDefinitions): Promise<Blob> {
  const pdfMake = await cargarPdfMake();
  return pdfMake.createPdf(doc).getBlob();
}

/** Cabecera de marca: banda azul marino con franja teal inferior. */
function banda(titulo: string, detalle?: string): Content {
  const apilado: Content[] = [
    { text: 'KONTIA', fontSize: 9, bold: true, color: TEAL_CLARO, characterSpacing: 2 },
    { text: titulo, fontSize: 22, bold: true, color: BLANCO, lineHeight: 1.12, margin: [0, 9, 0, 0] },
  ];
  if (detalle) {
    apilado.push({ text: detalle, fontSize: 10, color: TEAL_CLARO, margin: [0, 8, 0, 0] });
  }
  return {
    table: {
      widths: ['*'],
      body: [[{ stack: apilado, fillColor: AZUL }]],
    },
    layout: {
      hLineWidth: (i, node) => (i === node.table.body.length ? 3 : 0),
      vLineWidth: () => 0,
      hLineColor: () => TEAL,
      paddingLeft: () => 40,
      paddingRight: () => 40,
      paddingTop: () => 22,
      paddingBottom: () => 22,
    },
    margin: [0, 0, 0, 18],
  };
}

/** Pie de página: marca a la izquierda, paginación a la derecha. */
function pieDePagina(pagina: number, total: number): Content {
  return {
    columns: [
      { text: 'Kontia', fontSize: 8, color: MUTADO, margin: [40, 18, 0, 0] },
      { text: `Página ${pagina} de ${total}`, fontSize: 8, color: MUTADO, alignment: 'right', margin: [0, 18, 40, 0] },
    ],
  };
}

/** Acta paginada (conciliación de pagos, etc.): título + líneas con salto automático. */
export function documentoActa(titulo: string, lineas: string[]): TDocumentDefinitions {
  return {
    pageSize: 'LETTER',
    pageMargins: [40, 40, 40, 56],
    defaultStyle: { fontSize: 10, color: TEXTO, lineHeight: 1.25 },
    content: [
      banda(titulo),
      ...lineas.map((linea): Content => ({
        text: linea,
        fontSize: 10,
        color: TEXTO,
        lineHeight: 1.45,
        margin: [0, 0, 0, 4],
      })),
    ],
    footer: (pagina, total) => pieDePagina(pagina, total),
  };
}

const importe = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Layout de tabla de reporte: sin verticales, línea teal bajo el encabezado. */
const layoutReporte: CustomTableLayout = {
  hLineWidth: (i) => (i === 0 ? 0 : i === 1 ? 1.4 : 0.6),
  vLineWidth: () => 0,
  hLineColor: (i) => (i === 1 ? TEAL : BORDE),
  vLineColor: () => BORDE,
  paddingTop: () => 7,
  paddingBottom: () => 7,
  paddingLeft: () => 8,
  paddingRight: () => 8,
};

/** Tarjeta de indicador (F1): etiqueta, valor grande y variación con color. */
function celdaIndicador(
  etiqueta: string,
  valor: string,
  variacion?: { texto: string; positiva: boolean }
): Content {
  const apilado: Content[] = [
    { text: etiqueta, fontSize: 7.5, bold: true, color: MUTADO, characterSpacing: 0.4 },
    { text: valor, fontSize: 16, bold: true, color: AZUL, margin: [0, 5, 0, 0] },
  ];
  if (variacion) {
    apilado.push({
      text: variacion.texto,
      fontSize: 8,
      bold: true,
      color: variacion.positiva ? '#0b6b47' : '#b42318',
      margin: [0, 4, 0, 0],
    });
  }
  return { stack: apilado };
}

/** Fila de 4 tarjetas de indicadores (márgenes y variaciones). */
function bloqueIndicadores(indicadores: IndicadoresEstadoResultados): Content {
  const variacion = (x: number | null) =>
    x === null ? undefined : { texto: `${x >= 0 ? '▲' : '▼'} ${formatoCambio(x)} vs anterior`, positiva: x >= 0 };
  return {
    table: {
      widths: ['25%', '25%', '25%', '25%'],
      body: [[
        celdaIndicador('MARGEN BRUTO', formatoPorcentaje(indicadores.margenBruto)),
        celdaIndicador('MARGEN NETO', formatoPorcentaje(indicadores.margenNeto)),
        celdaIndicador('CREC. INGRESOS', formatoCambio(indicadores.crecimientoIngresos), variacion(indicadores.crecimientoIngresos)),
        celdaIndicador('CREC. UTIL. NETA', formatoCambio(indicadores.crecimientoUtilidadNeta), variacion(indicadores.crecimientoUtilidadNeta)),
      ]],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: (i) => (i === 0 || i === 4 ? 0 : 8),
      vLineColor: () => BLANCO,
      fillColor: () => CEBRA,
      paddingTop: () => 10,
      paddingBottom: () => 11,
      paddingLeft: () => 12,
      paddingRight: () => 12,
    },
    margin: [0, 0, 0, 16],
  };
}

/** Tabla compacta de tendencia (F2): mes × ingresos/costos/gastos. */
function bloqueTendencia(puntos: PuntoTendencia[]): Content {
  const cuerpo: Content[][] = [
    ['Mes', 'Ingresos', 'Costos', 'Gastos'].map((h, i): Content => ({
      text: h,
      bold: true,
      color: BLANCO,
      fillColor: AZUL,
      alignment: i === 0 ? 'left' : 'right',
    })),
    ...puntos.map((p): Content[] => [
      { text: p.mes, color: TEXTO, alignment: 'left' },
      { text: importe.format(p.ingresos), color: TEXTO, alignment: 'right' },
      { text: importe.format(p.costos), color: TEXTO, alignment: 'right' },
      { text: importe.format(p.gastos), color: TEXTO, alignment: 'right' },
    ]),
  ];
  return {
    stack: [
      { text: 'TENDENCIA · ÚLTIMOS MESES', fontSize: 8, bold: true, color: MUTADO, characterSpacing: 0.4, margin: [0, 0, 0, 6] },
      { table: { headerRows: 1, dontBreakRows: true, widths: ['*', 'auto', 'auto', 'auto'], body: cuerpo }, layout: layoutReporte },
    ],
    margin: [0, 0, 0, 16],
  };
}

/** Pie de trazabilidad (F3): origen, pólizas, candado de balanza y fingerprint. */
function bloqueTrazabilidad(t: TrazabilidadReporte): Content {
  const c = t.consistencia;
  return {
    stack: [
      { text: 'TRAZABILIDAD', fontSize: 8, bold: true, color: MUTADO, characterSpacing: 0.4, margin: [0, 0, 0, 5] },
      { text: `Generado ${t.generadoEn}`, fontSize: 8.5, color: MUTADO },
      { text: `Entidad ${t.nombreEntidad} · RFC ${t.rfc}`, fontSize: 8.5, color: MUTADO },
      {
        text: `Período ${t.desde ?? '—'} a ${t.hasta ?? '—'} · ${t.moneda} · ${etiquetaEstadoPeriodo(t.estadoPeriodo)} · ${t.polizasIncluidas} póliza(s)`,
        fontSize: 8.5,
        color: MUTADO,
      },
      {
        text: `Consistencia (${c.metodo}): ${c.consistente ? 'consistente' : `diferencia ${c.diferencia.toFixed(2)}`} · Fingerprint ${t.fingerprint.slice(0, 16)}…`,
        fontSize: 8.5,
        color: MUTADO,
      },
    ],
    margin: [0, 16, 0, 0],
  };
}

/** Formato del valor de una razón financiera según su unidad. */
function formatoRazon(razon: RazonFinanciera): string {
  if (razon.valor === null) return '—';
  switch (razon.unidad) {
    case '%': return `${razon.valor.toFixed(2)}%`;
    case 'veces': return razon.valor.toFixed(2);
    case 'días': return razon.valor.toFixed(0);
    case 'MXN': return importe.format(razon.valor);
  }
}

const ORDEN_GRUPOS = ['Liquidez', 'Endeudamiento', 'Rentabilidad', 'Actividad'];

/** Bloque de indicadores financieros (razones) del Balance General. */
function bloqueRazones(razones: RazonFinanciera[]): Content {
  const disponibles = razones
    .filter((r) => r.disponible)
    .sort((a, b) => ORDEN_GRUPOS.indexOf(a.grupo) - ORDEN_GRUPOS.indexOf(b.grupo));
  if (disponibles.length === 0) return { text: '' };
  const cuerpo: Content[][] = [
    ['Razón financiera', 'Valor', 'Fórmula'].map((h, i): Content => ({
      text: h,
      bold: true,
      color: BLANCO,
      fillColor: AZUL,
      alignment: i === 1 ? 'right' : 'left',
    })),
    ...disponibles.map((r): Content[] => [
      { text: r.nombre, color: TEXTO, alignment: 'left' },
      { text: formatoRazon(r), color: TEXTO, alignment: 'right', bold: true },
      { text: r.formula, color: MUTADO, alignment: 'left', fontSize: 8.5 },
    ]),
  ];
  return {
    stack: [
      { text: 'INDICADORES FINANCIEROS', fontSize: 8, bold: true, color: MUTADO, characterSpacing: 0.4, margin: [0, 0, 0, 6] },
      { table: { headerRows: 1, dontBreakRows: true, widths: ['48%', '18%', '34%'], body: cuerpo }, layout: layoutReporte },
    ],
    margin: [0, 0, 0, 16],
  };
}

export function documentoReporteFinanciero(
  contexto: {
    empresa: string;
    rfc: string;
    periodo: string;
    anterior: string;
    sinMovimientos: boolean;
    titulo?: string;
    detalle?: string;
    encabezados?: string[];
    resaltar?: (concepto: string) => boolean;
    columnasEnteras?: number[];
    indicadores?: IndicadoresEstadoResultados;
    tendencia?: PuntoTendencia[];
    razones?: RazonFinanciera[];
    trazabilidad?: TrazabilidadReporte;
  },
  filas: Array<Array<string | number>>
): TDocumentDefinitions {
  const titulo = contexto.titulo ?? 'Estado de resultados';
  const detalle = contexto.detalle ?? `Período ${contexto.periodo}`;
  // Paridad: la cabecera sale del MISMO `filas[2]` que CSV/XLSX (no de un valor aparte).
  const encabezados =
    contexto.encabezados ??
    (Array.isArray(filas[2]) ? filas[2].map(String) : ['Concepto', contexto.periodo, contexto.anterior]);
  const datos = filas.slice(3);
  const numColumnas = encabezados.length;

  const anchoConcepto = numColumnas <= 3 ? '46%' : '30%';
  const resto = (100 - parseFloat(anchoConcepto)) / Math.max(1, numColumnas - 1);
  const anchos = [anchoConcepto, ...Array.from({ length: numColumnas - 1 }, () => `${resto}%`)];

  const formatear = (valor: unknown, columna: number): string =>
    contexto.columnasEnteras?.includes(columna) ? String(valor) : importe.format(Number(valor));

  const cuerpo: Content[][] = [
    encabezados.map((h, i): Content => ({
      text: h,
      bold: true,
      color: BLANCO,
      fillColor: AZUL,
      alignment: i === 0 ? 'left' : 'right',
    })),
  ];

  for (const [indice, fila] of datos.entries()) {
    const concepto = String(fila[0] ?? '');
    const valores = fila.slice(1);
    const esTotal = contexto.resaltar?.(concepto) ?? concepto.startsWith('=');
    const relleno = esTotal ? TEAL_SUAVE : indice % 2 === 1 ? CEBRA : BLANCO;
    const colorTexto = esTotal ? AZUL_TEXTO : TEXTO;

    const celdas: Content[] = [
      { text: concepto, bold: esTotal, color: colorTexto, fillColor: relleno, alignment: 'left' },
      ...valores.map((valor, i): Content => ({
        text: formatear(valor, i),
        bold: esTotal,
        color: colorTexto,
        fillColor: relleno,
        alignment: 'right',
      })),
    ];
    while (celdas.length < numColumnas) celdas.push({ text: '', fillColor: relleno });
    cuerpo.push(celdas);
  }

  const contenido: Content[] = [
    banda(titulo, `${detalle} · Importes en MXN`),
    {
      columns: [
        { text: contexto.empresa || '—', bold: true, fontSize: 12, color: TEXTO, width: '*' },
        { text: `RFC ${contexto.rfc || '—'}`, fontSize: 10, color: MUTADO, alignment: 'right', width: 'auto' },
      ],
      margin: [0, 0, 0, 14],
    },
    ...(contexto.indicadores ? [bloqueIndicadores(contexto.indicadores)] : []),
    ...(contexto.tendencia && contexto.tendencia.length >= 2 ? [bloqueTendencia(contexto.tendencia)] : []),
    {
      table: {
        headerRows: 1,
        dontBreakRows: true,
        widths: anchos,
        body: cuerpo,
      },
      layout: layoutReporte,
    },
  ];

  if (contexto.sinMovimientos) {
    contenido.push({ text: 'Sin movimientos en el período seleccionado.', fontSize: 9, color: MUTADO, margin: [0, 10, 0, 0] });
  }

  if (contexto.razones && contexto.razones.length > 0) {
    contenido.push(bloqueRazones(contexto.razones));
  }

  if (contexto.trazabilidad) {
    contenido.push(bloqueTrazabilidad(contexto.trazabilidad));
  }

  return {
    pageSize: 'LETTER',
    pageMargins: [40, 40, 40, 56],
    defaultStyle: { fontSize: 10, color: TEXTO, lineHeight: 1.25 },
    content: contenido,
    footer: (pagina, total) => pieDePagina(pagina, total),
  };
}

/** Descarga/obtiene el acta como Blob PDF. */
export function generarPdfTexto(titulo: string, lineas: string[]): Promise<Blob> {
  return renderPdf(documentoActa(titulo, lineas));
}

/** Obtiene el reporte financiero como Blob PDF. */
export function generarPdfReporteFinanciero(
  contexto: Parameters<typeof documentoReporteFinanciero>[0],
  filas: Array<Array<string | number>>
): Promise<Blob> {
  return renderPdf(documentoReporteFinanciero(contexto, filas));
}
