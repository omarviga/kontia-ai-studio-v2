// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Vigencia de certificados e.firma (.cer)
 * ---------------------------------------------------------------------------
 * Lee la fecha de vencimiento (notAfter) del X.509 en DER sin dependencias.
 * Permite avisar al usuario ANTES de guardar una e.firma vencida y rechazar la descarga.
 */

export interface VigenciaCertificado {
  notBefore: Date;
  notAfter: Date;
}

/** Decodifica una fecha ASN.1 (UTCTime `YYMMDDHHMMSSZ` o GeneralizedTime `YYYYMMDDHHMMSSZ`). */
function parseAsn1Time(texto: string): Date | null {
  const t = texto.trim();
  if (/^\d{12}Z$/.test(t)) {
    const yy = Number(t.slice(0, 2));
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return construir(year, t.slice(2, 4), t.slice(4, 6), t.slice(6, 8), t.slice(8, 10), t.slice(10, 12));
  }
  if (/^\d{14}Z$/.test(t)) {
    return construir(Number(t.slice(0, 4)), t.slice(4, 6), t.slice(6, 8), t.slice(8, 10), t.slice(10, 12), t.slice(12, 14));
  }
  return null;
}

function construir(y: number, mo: string, d: string, h: string, mi: string, s: string): Date | null {
  const fecha = new Date(Date.UTC(y, Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

/** Extrae notBefore/notAfter del DER del certificado. Devuelve null si no se puede leer. */
export function leerVigenciaCer(bytes: ArrayBuffer | Uint8Array): VigenciaCertificado | null {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const tiempos: Date[] = [];
  for (let i = 0; i + 2 < b.length; i++) {
    const tag = b[i];
    if (tag !== 0x17 && tag !== 0x18) continue;
    const len = b[i + 1];
    if (len !== 0x0d && len !== 0x0f) continue;
    if (i + 2 + len > b.length) continue;
    let texto = '';
    for (let k = 0; k < len; k++) texto += String.fromCharCode(b[i + 2 + k]);
    const fecha = parseAsn1Time(texto);
    if (fecha) tiempos.push(fecha);
  }
  if (tiempos.length < 2) return null;
  return { notBefore: tiempos[tiempos.length - 2], notAfter: tiempos[tiempos.length - 1] };
}

export type EstadoVigencia = 'vigente' | 'por_vencer' | 'vencida';

/** Clasifica la vigencia: vencida si pasó, por vencer en 30 días o menos. */
export function estadoVigencia(notAfter: Date, hoy: Date = new Date()): EstadoVigencia {
  const vence = new Date(notAfter.getTime());
  vence.setUTCHours(23, 59, 59, 999);
  if (vence.getTime() < hoy.getTime()) return 'vencida';
  const en30 = new Date(hoy.getTime());
  en30.setUTCDate(en30.getUTCDate() + 30);
  return vence.getTime() <= en30.getTime() ? 'por_vencer' : 'vigente';
}

/** Texto de aviso para la UI (vacío si está vigente). */
export function avisoVigencia(notAfter: Date, hoy: Date = new Date()): string {
  const estado = estadoVigencia(notAfter, hoy);
  const fecha = notAfter.toISOString().slice(0, 10);
  if (estado === 'vencida') return `La e.firma VENCIÓ el ${fecha}. El SAT rechazará la descarga; regenera tu e.firma.`;
  if (estado === 'por_vencer') return `La e.firma vence el ${fecha} (menos de 30 días).`;
  return '';
}
