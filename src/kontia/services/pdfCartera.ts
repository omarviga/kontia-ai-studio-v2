import { generarPdfPaginas, textoPdf } from './pdfActa';

export interface PdfCarteraExpedienteFila {
  cliente: string;
  rfc: string;
  importe: number;
  metodo: string;
  forma: string;
  prioridad: string;
  responsable: string;
  plazo: string;
  estado: string;
}

export interface PdfCarteraExpedienteGrupo {
  cliente: string;
  rfc: string;
  total: number;
  vencidos: number;
  corregidos: number;
  monto: number;
}

export interface PdfCarteraExpedientesContexto {
  organizacion: string;
  entidad: string;
  vista: string;
  generadoEn: string;
}

const TINTA = '0.07 0.11 0.16';
const GRIS = '0.40 0.46 0.52';
const TEAL = '0.10 0.64 0.55';
const FONDO = '0.96 0.97 0.97';
const AMBAR = '0.84 0.56 0.10';
const ROJO = '0.78 0.20 0.20';
const importeFmt = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function recortar(texto: string, limite: number): string {
  const limpio = String(texto ?? '').replace(/\s+/g, ' ').trim();
  return limpio.length <= limite ? limpio : limpio.slice(0, Math.max(0, limite - 1)) + '…';
}
function rect(x: number, y: number, ancho: number, alto: number, color: string) {
  return color + ' rg ' + x + ' ' + y + ' ' + ancho + ' ' + alto + ' re f';
}
function linea(x1: number, y1: number, x2: number, y2: number) {
  return '0.85 0.88 0.90 RG 0.6 w ' + x1 + ' ' + y1 + ' m ' + x2 + ' ' + y2 + ' l S';
}

export function generarPdfCarteraExpedientes(
  contexto: PdfCarteraExpedientesContexto,
  resumen: { total: number; vencidos: number; proximos: number; monto: number },
  cartera: PdfCarteraExpedienteGrupo[],
  filas: PdfCarteraExpedienteFila[],
): Uint8Array {
  const prioridadAlta = filas.filter((f) => f.prioridad === 'alta').length;
  const sinResponsable = filas.filter((f) => !f.responsable || f.responsable === 'Sin asignar').length;
  const clientesVencidos = cartera.filter((g) => g.vencidos > 0).length;
  const filasPorPagina = 22;
  const paginasDetalle = filas.length ? Math.ceil(filas.length / filasPorPagina) : 0;
  const total = 1 + paginasDetalle;

  const pie = (pagina: number) => [
    linea(36, 46, 576, 46),
    GRIS + ' rg',
    textoPdf('KONTIA · Cartera de expedientes fiscales', 36, 30, 8),
    textoPdf('Documento confidencial · No sustituye asesoría fiscal', 300, 30, 8),
    textoPdf('Página ' + (pagina + 1) + ' de ' + total, 520, 30, 8),
  ];

  return generarPdfPaginas(total, (pagina) => {
    if (pagina === 0) {
      const maxMonto = Math.max(1, ...cartera.map((g) => g.monto));
      const topCartera = cartera.slice(0, 5);
      const barras = topCartera.flatMap((g, i) => {
        const y = 466 - i * 31;
        const ancho = Math.max(2, Math.round(250 * (g.monto / maxMonto)));
        return [
          GRIS + ' rg',
          textoPdf(recortar(g.cliente || g.rfc, 30), 36, y, 8),
          rect(36, y - 10, 250, 5, '0.90 0.93 0.94'),
          rect(36, y - 10, ancho, 5, TEAL),
          TINTA + ' rg',
          textoPdf(importeFmt.format(g.monto), 294, y, 8),
          GRIS + ' rg',
          textoPdf(String(g.total) + ' exp. · ' + String(g.vencidos) + ' vencidos', 365, y, 7.5),
        ];
      });
      return [
        rect(0, 640, 612, 202, TINTA),
        rect(0, 640, 612, 4, TEAL),
        '1 1 1 rg',
        textoPdf('KONTIA', 36, 812, 9, true),
        '0.64 0.80 0.76 rg',
        textoPdf('REPORTE EJECUTIVO · RIESGO FISCAL', 36, 786, 7),
        '1 1 1 rg',
        textoPdf('Cartera de expedientes', 36, 752, 25, true),
        textoPdf('fiscales', 36, 724, 25, true),
        '0.78 0.85 0.86 rg',
        textoPdf(contexto.organizacion || 'Organización', 36, 690, 10),
        textoPdf(contexto.entidad + ' · ' + contexto.vista, 36, 675, 8.5),
        textoPdf(contexto.generadoEn, 500, 812, 8),
        textoPdf('Corte ejecutivo', 500, 798, 7),

        TINTA + ' rg',
        textoPdf('Indicadores de la selección', 36, 612, 12, true),
        rect(36, 530, 126, 66, FONDO), rect(36, 593, 126, 3, TEAL),
        rect(174, 530, 126, 66, '0.99 0.94 0.93'), rect(174, 593, 126, 3, ROJO),
        rect(312, 530, 126, 66, '0.99 0.96 0.90'), rect(312, 593, 126, 3, AMBAR),
        rect(450, 530, 126, 66, '0.92 0.95 0.98'), rect(450, 593, 126, 3, '0.30 0.45 0.62'),
        GRIS + ' rg',
        textoPdf('Expedientes', 48, 577, 7.5), textoPdf('Vencidos', 186, 577, 7.5), textoPdf('Próximos 7 días', 324, 577, 7.5), textoPdf('Importe observado', 462, 577, 7.5),
        TINTA + ' rg',
        textoPdf(String(resumen.total), 48, 548, 20, true), textoPdf(String(resumen.vencidos), 186, 548, 20, true), textoPdf(String(resumen.proximos), 324, 548, 20, true),
        textoPdf(importeFmt.format(resumen.monto), 462, 552, 13, true),

        TINTA + ' rg',
        textoPdf('Concentración por cliente', 36, 505, 12, true),
        GRIS + ' rg',
        textoPdf('Por importe observado · top ' + Math.min(5, cartera.length), 36, 491, 7.5),
        ...barras,
        ...(cartera.length === 0 ? [textoPdf('Sin expedientes en la selección.', 36, 470, 9)] : []),
        ...(cartera.length > 5 ? [textoPdf('Se muestran 5 de ' + cartera.length + ' clientes; el detalle completo está en las páginas siguientes.', 36, 318, 7.5)] : []),

        TINTA + ' rg',
        textoPdf('Puntos de atención', 36, 300, 10, true),
        rect(36, 240, 170, 52, '0.96 0.97 0.97'), rect(36, 289, 170, 3, ROJO),
        rect(220, 240, 170, 52, '0.96 0.97 0.97'), rect(220, 289, 170, 3, AMBAR),
        rect(404, 240, 172, 52, '0.96 0.97 0.97'), rect(404, 289, 172, 3, TEAL),
        GRIS + ' rg',
        textoPdf('Prioridad alta', 48, 275, 7), textoPdf('Sin responsable', 232, 275, 7), textoPdf('Clientes con vencidos', 416, 275, 7),
        TINTA + ' rg',
        textoPdf(String(prioridadAlta), 48, 250, 16, true), textoPdf(String(sinResponsable), 232, 250, 16, true), textoPdf(String(clientesVencidos), 416, 250, 16, true),

        rect(36, 185, 540, 44, FONDO),
        rect(36, 185, 3, 44, TEAL),
        TINTA + ' rg',
        textoPdf('Lectura ejecutiva', 48, 213, 8, true),
        GRIS + ' rg',
        textoPdf(
          resumen.total === 0
            ? 'No hay expedientes en la selección. La cartera está limpia para este corte.'
            : String(resumen.vencidos) + ' de ' + String(resumen.total) + ' expedientes están vencidos. Prioriza los de mayor importe y los de prioridad alta.',
          48, 197, 7.5,
        ),
        rect(36, 158, 540, 20, '0.99 0.96 0.90'),
        '0.50 0.35 0.08 rg',
        textoPdf('El importe observado no es una deuda determinada. Los plazos son compromisos internos del despacho.', 44, 165, 7.2),
        GRIS + ' rg',
        textoPdf('Este reporte es una herramienta de gestión. No sustituye asesoría fiscal ni una determinación de la autoridad.', 36, 140, 7.2),
        ...pie(0),
      ].join('\n');
    }

    const inicio = (pagina - 1) * filasPorPagina;
    const lote = filas.slice(inicio, inicio + filasPorPagina);
    return [
      rect(0, 700, 612, 142, TINTA),
      rect(0, 700, 612, 4, TEAL),
      '1 1 1 rg',
      textoPdf('KONTIA', 36, 812, 9, true),
      '0.64 0.80 0.76 rg',
      textoPdf('DETALLE DE EXPEDIENTES', 36, 788, 7),
      '1 1 1 rg',
      textoPdf('Expedientes fiscales', 36, 758, 20, true),
      '0.78 0.85 0.86 rg',
      textoPdf(contexto.organizacion + ' · ' + contexto.entidad, 36, 735, 8.5),
      textoPdf(contexto.vista, 36, 722, 8.5),
      textoPdf('Página ' + (pagina + 1) + ' de ' + total, 500, 812, 8),

      rect(36, 660, 540, 26, '0.93 0.95 0.96'),
      TINTA + ' rg',
      textoPdf('Cliente', 44, 669, 7.5, true),
      textoPdf('Importe', 215, 669, 7.5, true),
      textoPdf('Método', 280, 669, 7.5, true),
      textoPdf('Prioridad', 345, 669, 7.5, true),
      textoPdf('Responsable', 407, 669, 7.5, true),
      textoPdf('Plazo', 480, 669, 7.5, true),
      textoPdf('Estado', 530, 669, 7.5, true),
      ...lote.flatMap((r, i) => {
        const y = 630 - i * 22;
        const estadoColor = r.estado === 'Corregido' ? TEAL : r.estado === 'Descartado' ? GRIS : TINTA;
        return [
          i % 2 === 1 ? rect(36, y - 7, 540, 22, '0.975 0.98 0.98') : linea(36, y - 7, 576, y - 7),
          TINTA + ' rg',
          textoPdf(recortar(r.cliente || r.rfc, 28), 44, y, 7.5),
          textoPdf(importeFmt.format(r.importe), 215, y, 7.5),
          textoPdf(recortar((r.metodo || '—') + '/' + (r.forma || '—'), 11), 280, y, 7.5),
          textoPdf(recortar(r.prioridad, 9), 345, y, 7.5),
          textoPdf(recortar(r.responsable, 15), 407, y, 7.5),
          textoPdf(recortar(r.plazo, 10), 480, y, 7.5),
          estadoColor + ' rg',
          textoPdf(recortar(r.estado, 10), 530, y, 7.5),
        ];
      }),
      ...pie(pagina),
    ].join('\n');
  });
}
