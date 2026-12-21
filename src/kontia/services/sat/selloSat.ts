/**
 * KONTIA — Verificación offline de SelloSAT (Hito 2)
 * ---------------------------------------------------------------------------
 * QUÉ VERIFICA
 *  · La firma RSA-SHA256 de `SelloSAT` sobre la cadena original del TimbreFiscalDigital:
 *      ||Version|UUID|FechaTimbrado|RfcProvCertif|SelloCFD|NoCertificadoSAT||
 *  · Que el certificado corresponda al `NoCertificadoSAT`.
 *  · Que el certificado estuviera vigente en la FechaTimbrado.
 *
 * QUÉ NO VERIFICA
 *  · El `SelloCFD` del emisor: el certificado del emisor no viene en el XML. Solo se valida
 *    su estructura; NUNCA se reporta como "verificado".
 *  · El estado actual del CFDI ni la cadena de confianza/revocación: requieren SAT en línea.
 *
 * ESTADOS (explícitos, sin verde genérico)
 *   valido · invalido · no_verificable · no_revisado
 *
 * Implementado con `node:crypto` (X509Certificate) porque corre del lado servidor/offline:
 * no se necesita el paquete `node-forge` ni cargar una CA completa en el navegador.
 */
import { createHash, createVerify, X509Certificate } from 'node:crypto';

export type EstadoSello = 'valido' | 'invalido' | 'no_verificable' | 'no_revisado';

export interface TfdParaValidar {
  version?: string | null;
  uuid: string;
  fechaTimbrado: string;
  rfcProvCertif?: string | null;
  selloCfd?: string | null;
  selloSat?: string | null;
  noCertificadoSat: string;
}

export interface CertificadoSatPem {
  noCertificado: string;
  pem: string;
}

export interface ResultadoSello {
  status: EstadoSello;
  reason: string;
  cadenaHash?: string;
  selloCfdEstructura: 'valida' | 'invalida' | 'ausente';
}

export function parseFechaTimbrado(fecha: string): Date {
  const valor = String(fecha ?? '').trim();
  if (!valor) return new Date(Number.NaN);
  // El CFDI expresa hora local de México; sin zona explícita se interpreta como -06:00.
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(valor)) return new Date(valor);
  return new Date(`${valor}-06:00`);
}

export function cadenaOriginalTfd(tfd: TfdParaValidar): string {
  return `||${tfd.version ?? '1.1'}|${tfd.uuid}|${tfd.fechaTimbrado}|${tfd.rfcProvCertif ?? ''}|${tfd.selloCfd ?? ''}|${tfd.noCertificadoSat}||`;
}

export function validarEstructuraSelloCfd(sello: string | null | undefined): ResultadoSello['selloCfdEstructura'] {
  if (!sello || !sello.trim()) return 'ausente';
  try {
    const bytes = Buffer.from(sello.trim(), 'base64');
    return bytes.length >= 128 ? 'valida' : 'invalida';
  } catch {
    return 'invalida';
  }
}

/**
 * Normaliza el serial del certificado a "número de certificado" comparable.
 * Algunos certificados del SAT traen el serial DER como cadena ASCII de dígitos; convertirlo con
 * BigInt produce un número sin relación con el NoCertificado del CFDI.
 */
export function normalizarSerialCertificado(serialHex: string): string {
  const limpio = String(serialHex ?? '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (!limpio) return '';
  let ascii = '';
  for (let i = 0; i + 1 < limpio.length; i += 2) {
    ascii += String.fromCharCode(parseInt(limpio.slice(i, i + 2), 16));
  }
  if (/^\d+$/.test(ascii)) return ascii.replace(/^0+/, '') || '0';
  try {
    return BigInt('0x' + limpio).toString(10).replace(/^0+/, '') || '0';
  } catch {
    return '';
  }
}

const serialDecimal = (hex: string): string => normalizarSerialCertificado(hex);

export function verificarSelloSat(
  tfd: TfdParaValidar,
  certificado: CertificadoSatPem | null | undefined
): ResultadoSello {
  const estructura = validarEstructuraSelloCfd(tfd.selloCfd);
  if (!tfd.selloSat || !tfd.selloSat.trim()) {
    return {
      status: 'no_verificable',
      reason: 'El CFDI no tiene SelloSAT almacenado; reimporta el XML para validarlo.',
      selloCfdEstructura: estructura,
    };
  }
  if (!certificado?.pem) {
    return {
      status: 'no_verificable',
      reason: 'Certificado del SAT no encontrado para este NoCertificadoSAT. Actualizar la lista de certificados.',
      selloCfdEstructura: estructura,
    };
  }

  let x509: X509Certificate;
  try {
    x509 = new X509Certificate(certificado.pem);
  } catch {
    return { status: 'no_verificable', reason: 'Certificado SAT mal formado (PEM inválido).', selloCfdEstructura: estructura };
  }

  const serie = serialDecimal(String(x509.serialNumber ?? ''));
  if (serie && serie !== String(tfd.noCertificadoSat).replace(/^0+/, '')) {
    return {
      status: 'invalido',
      reason: `El certificado no corresponde al NoCertificadoSAT (${tfd.noCertificadoSat}).`,
      selloCfdEstructura: estructura,
    };
  }

  const fecha = parseFechaTimbrado(tfd.fechaTimbrado);
  if (!Number.isFinite(fecha.getTime())) {
    return { status: 'invalido', reason: 'FechaTimbrado inválida; no se puede validar.', selloCfdEstructura: estructura };
  }
  if (fecha < new Date(x509.validFrom) || fecha > new Date(x509.validTo)) {
    return {
      status: 'no_verificable',
      reason: 'Certificado del SAT fuera de vigencia en la FechaTimbrado.',
      selloCfdEstructura: estructura,
    };
  }

  const cadena = cadenaOriginalTfd(tfd);
  const cadenaHash = createHash('sha256').update(cadena, 'utf8').digest('hex');
  try {
    const verificador = createVerify('RSA-SHA256');
    verificador.update(cadena, 'utf8');
    const valido = verificador.verify(x509.publicKey, Buffer.from(tfd.selloSat.trim(), 'base64'));
    return valido
      ? { status: 'valido', reason: 'SelloSAT verificado criptográficamente.', cadenaHash, selloCfdEstructura: estructura }
      : {
          status: 'invalido',
          reason: 'La firma SelloSAT no coincide con la cadena original del TFD.',
          cadenaHash,
          selloCfdEstructura: estructura,
        };
  } catch {
    return { status: 'invalido', reason: 'No se pudo verificar la firma SelloSAT.', cadenaHash, selloCfdEstructura: estructura };
  }
}
