// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Extracción de datos de facturas extranjeras desde texto OCR.
 * Lógica pura y testeable. No guarda archivos ni crea documentos: la UI revisa.
 */
export interface FacturaExtranjeraExtraida {
  proveedor: string | null;
  pais: string | null;
  taxId: string | null;
  numeroFactura: string | null;
  fecha: string | null;
  vencimiento: string | null;
  moneda: string | null;
  importe: number | null;
  tipoCambioSugerido: number | null;
  confianza: number;
  camposDetectados: number;
  advertencias: string[];
}

const limpio = (v: string): string => v.replace(/\s+/g, ' ').trim();
const normalizar = (v: string): string => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function lineaValor(texto: string, etiquetas: string[]): string | null {
  const lineas = texto.split(/\r?\n/).map(limpio).filter(Boolean);
  for (const etiqueta of etiquetas) {
    const re = new RegExp('^\\s*' + etiqueta + '\\s*[:#-]?\\s*(.+)$', 'i');
    for (const l of lineas) {
      const m = l.match(re);
      if (m?.[1] && m[1].length <= 120) return m[1].trim();
    }
  }
  return null;
}

function parseFecha(valor: string | null): string | null {
  if (!valor) return null;
  const iso = valor.match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    const y = Number(iso[1]), m = Number(iso[2]), d = Number(iso[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }
  const us = valor.match(/(\d{1,2})[/-](\d{1,2})[/-](20\d{2})/);
  if (us) {
    let a = Number(us[1]), b = Number(us[2]);
    const y = Number(us[3]);
    // Factura extranjera: por defecto MM/DD; si el primer número > 12, es DD/MM.
    let m = a, d = b;
    if (a > 12 && b <= 12) { m = b; d = a; }
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }
  return null;
}

function parseImporte(texto: string): number | null {
  const etiquetas = ['grand total', 'total due', 'amount due', 'total a pagar', 'importe total', 'total'];
  const lineas = texto.split(/\r?\n/).map(limpio).filter(Boolean);
  for (const etiqueta of etiquetas) {
    const re = new RegExp(etiqueta + '[^\\d]{0,30}([\\d][\\d.,]*)', 'i');
    for (const linea of lineas) {
      const m = linea.match(re);
      if (m?.[1]) {
        const limpioNum = m[1].replace(/[^\d.,]/g, '');
        const normalizado = limpioNum.includes(',') && limpioNum.lastIndexOf(',') > limpioNum.lastIndexOf('.')
          ? limpioNum.replace(/\./g, '').replace(',', '.')
          : limpioNum.replace(/,/g, '');
        const n = Number(normalizado);
        if (Number.isFinite(n) && n > 0) return Math.round(n * 100) / 100;
      }
    }
  }
  return null;
}

function parseMoneda(texto: string): string | null {
  const t = texto.toUpperCase();
  const codigo = t.match(/\b(USD|EUR|GBP|CAD|AUD|CHF|JPY|CNY|MXN)\b/);
  if (codigo) return codigo[1];
  if (/€/.test(texto)) return 'EUR';
  if (/£/.test(texto)) return 'GBP';
  if (/\$/.test(texto)) return 'USD';
  return null;
}

function parsePais(texto: string): string | null {
  const t = normalizar(texto);
  const paises: Array<[RegExp, string]> = [
    [/united states|estados unidos|\busa\b/, 'US'],
    [/canada|canad[aá]/, 'CA'],
    [/spain|espa[nñ]a/, 'ES'],
    [/germany|alemania|deutschland/, 'DE'],
    [/france|francia/, 'FR'],
    [/united kingdom|reino unido|\buk\b/, 'GB'],
    [/mexico|m[eé]xico/, 'MX'],
  ];
  for (const [re, code] of paises) if (re.test(t)) return code;
  return null;
}

function parseTaxId(texto: string): string | null {
  const lineas = texto.split(/\r?\n/).map(limpio).filter(Boolean);
  const re = /(?:VAT(?:\s*ID)?|Tax\s*ID|TIN|EIN|RFC|CIF|NIF)\s*(?:No\.?|Number)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9 .-]{3,24})/i;
  for (const l of lineas) { const m = l.match(re); if (m?.[1]) return m[1].trim(); }
  return null;
}

function parseProveedor(texto: string): string | null {
  const conEtiqueta = lineaValor(texto, ['vendor', 'supplier', 'from', 'proveedor', 'emisor', 'company']);
  if (conEtiqueta) return conEtiqueta;
  const lineas = texto.split(/\r?\n/).map(limpio).filter(Boolean);
  for (const l of lineas.slice(0, 8)) {
    if (/invoice|factura|bill|tax|vat|date|fecha|total|amount|address|tel|email/i.test(l)) continue;
    if (l.length >= 3 && l.length <= 90) return l;
  }
  return null;
}

function parseNumeroFactura(texto: string): string | null {
  const v = lineaValor(texto, ['invoice no', 'invoice number', 'invoice #', 'factura no', 'factura', 'document no', 'reference', 'no.']);
  if (v && v.length <= 60) return v.replace(/^(no\.?|#)\s*/i, '').trim();
  const m = texto.match(/\b(?:INV|FAC|BILL)[-\s]?[A-Z0-9-]{3,20}\b/i);
  return m?.[0] ?? null;
}

export function extraerFacturaExtranjera(texto: string): FacturaExtranjeraExtraida {
  const t = String(texto ?? '');
  const advertencias: string[] = [];
  const proveedor = parseProveedor(t);
  const taxId = parseTaxId(t);
  const paisDetectado = parsePais(t);
  const pais = paisDetectado ?? (taxId && /^US/i.test(taxId) ? 'US' : taxId && /^ES/i.test(taxId) ? 'ES' : null);
  const numeroFactura = parseNumeroFactura(t);
  const fecha = parseFecha(lineaValor(t, ['invoice date', 'date', 'fecha', 'issue date', 'fecha de emision']));
  const vencimiento = parseFecha(lineaValor(t, ['due date', 'payment due', 'vencimiento', 'fecha de vencimiento']));
  const moneda = parseMoneda(t);
  const importe = parseImporte(t);
  if (!proveedor) advertencias.push('No se reconoció el proveedor; captúralo manualmente.');
  if (!fecha) advertencias.push('No se reconoció la fecha; captúrala manualmente.');
  if (!moneda) advertencias.push('No se reconoció la moneda; selecciónala manualmente.');
  if (!importe) advertencias.push('No se reconoció el importe total; captúralo manualmente.');
  const campos = [proveedor, taxId, numeroFactura, fecha, moneda, importe].filter(Boolean).length;
  return {
    proveedor, pais, taxId, numeroFactura, fecha, vencimiento, moneda, importe,
    tipoCambioSugerido: null,
    confianza: Math.round((campos / 6) * 100),
    camposDetectados: campos,
    advertencias,
  };
}
