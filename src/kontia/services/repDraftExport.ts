/**
 * KONTIA — Borrador REP canónico (exportación para el PAC)
 * ---------------------------------------------------------------------------
 * Regla de oro: **KONTIA no timbra**. Este módulo prepara un borrador verificable con todo lo que un
 * PAC necesita para emitir el Complemento de Pago (REP 2.0), y lo marca explícitamente como
 * `isFiscalDocument: false` y `providerCompatibility: null`: no se afirma compatibilidad con ningún
 * portal hasta probarla contra su contrato real.
 *
 * El borrador sólo se puede generar para un cobro **confirmado**, con aplicaciones cuadradas contra
 * el importe del cobro. Si algo no cuadra, `validarBorradorRep` devuelve errores y la UI bloquea la
 * descarga en lugar de producir un archivo que el PAC rechazaría.
 */
import type { CobroDetalle } from './paymentCollectionsService';

export const FORMATO_BORRADOR_REP = 'kontia.rep.draft.v1';

export interface DocumentoBorradorRep {
  cfdiUuid: string;
  cfdiDocumentId: string;
  parcialidad: number;
  importeAplicadoCentavos: number;
  saldoAnteriorCentavos: number;
  saldoInsolutoCentavos: number;
  moneda: string;
}

export interface BorradorRepV1 {
  format: typeof FORMATO_BORRADOR_REP;
  contractVersion: 1;
  documentType: 'rep-draft';
  isFiscalDocument: false;
  providerCompatibility: null;
  generadoEn: string;
  cobro: {
    collectionId: string;
    collectionNumber: string;
    clienteRfc: string;
    clienteNombre: string;
    fechaCobro: string;
    moneda: string;
    formaPago: string | null;
    referencia: string | null;
    importeCentavos: number;
    aplicacionEstado: string;
    estadoFiscal: string;
  };
  documentos: DocumentoBorradorRep[];
  totales: {
    importeCentavos: number;
    aplicadoCentavos: number;
    diferenciaCentavos: number;
    documentos: number;
  };
  advertencias: string[];
}

export interface ValidacionBorradorRep {
  ok: boolean;
  errores: string[];
  advertencias: string[];
}

const dinero = (centavos: number): string =>
  (Math.trunc(centavos) / 100).toLocaleString('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const entero = (valor: unknown): number => {
  const n = Number(valor);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};

/**
 * Valida que el cobro pueda convertirse en borrador REP. Los errores bloquean la exportación;
 * las advertencias se muestran pero no impiden continuar.
 */
export function validarBorradorRep(cobro: CobroDetalle): ValidacionBorradorRep {
  const errores: string[] = [];
  const advertencias: string[] = [];

  if (!cobro || !cobro.id) {
    return { ok: false, errores: ['El cobro no existe o no se pudo cargar.'], advertencias };
  }
  const aplicaciones = cobro.aplicaciones ?? [];
  const importe = entero(cobro.amountCents);
  const suma = aplicaciones.reduce((n, a) => n + entero(a.amountCents), 0);

  if (stringVacio(cobro.collectionNumber)) errores.push('El cobro no tiene folio.');
  if (stringVacio(cobro.customerRfc)) errores.push('El cobro no tiene RFC del cliente.');
  if (importe <= 0) errores.push('El importe del cobro debe ser mayor a cero.');
  if (stringMayus(cobro.currency) !== 'MXN') {
    errores.push('El borrador REP sólo soporta pesos (MXN); no hay conversión cambiaria.');
  }
  if (cobro.applicationStatus === 'cancelled') {
    errores.push('El cobro está cancelado y no puede generar un complemento.');
  } else if (cobro.applicationStatus !== 'confirmed') {
    errores.push('El cobro debe estar confirmado antes de exportar el borrador REP.');
  }
  if (aplicaciones.length === 0) errores.push('El cobro no tiene facturas aplicadas.');

  if (aplicaciones.length > 0 && suma !== importe) {
    errores.push(
      `La suma aplicada (${dinero(suma)}) no coincide con el importe del cobro (${dinero(importe)}); diferencia ${dinero(importe - suma)}.`
    );
  }

  const vistos = new Set<string>();
  const parcialidades = new Set<string>();
  for (const [indice, aplicacion] of aplicaciones.entries()) {
    const etiqueta = `Aplicación #${indice + 1}`;
    const uuid = String(aplicacion.cfdiUuid ?? '').trim().toUpperCase();
    const monto = entero(aplicacion.amountCents);
    const anterior = entero(aplicacion.previousBalanceCents);
    const insoluto = entero(aplicacion.resultingBalanceCents);
    const parcialidad = entero(aplicacion.partialityNumber);

    if (!uuid) errores.push(`${etiqueta}: falta el UUID del CFDI.`);
    if (monto <= 0) errores.push(`${etiqueta}: el importe aplicado debe ser mayor a cero.`);
    if (anterior < 0) errores.push(`${etiqueta}: el saldo anterior no puede ser negativo.`);
    if (monto > anterior) errores.push(`${etiqueta}: el importe aplicado excede el saldo anterior.`);
    if (insoluto < 0) errores.push(`${etiqueta}: el saldo insoluto no puede ser negativo.`);
    if (insoluto !== anterior - monto) {
      errores.push(`${etiqueta}: el saldo insoluto no cuadra (anterior − aplicado).`);
    }
    if (parcialidad <= 0) errores.push(`${etiqueta}: la parcialidad debe ser mayor a cero.`);
    if (uuid) {
      if (vistos.has(uuid)) errores.push(`${etiqueta}: el UUID ${uuid} está repetido en el cobro.`);
      vistos.add(uuid);
      const claveParcialidad = `${uuid}#${parcialidad}`;
      if (parcialidades.has(claveParcialidad)) {
        errores.push(`${etiqueta}: la parcialidad ${parcialidad} del UUID ${uuid} está repetida.`);
      }
      parcialidades.add(claveParcialidad);
    }
  }

  if (['imported', 'validated'].includes(String(cobro.fiscalStatus))) {
    advertencias.push(
      'Este cobro ya tiene un complemento importado o validado: exportar otro borrador puede duplicar el REP.'
    );
  }
  if (cobro.fiscalStatus === 'exported') {
    advertencias.push('El borrador ya se marcó como exportado; verifica que el PAC no haya timbrado antes.');
  }
  advertencias.push(
    'El borrador no es un CFDI ni un archivo timbrado: no tiene sello, no acredita pago y requiere que el PAC emita el complemento.'
  );
  advertencias.push('KONTIA no declara compatibilidad con ningún PAC; el contador elige el portal y valida el contrato.');

  return { ok: errores.length === 0, errores, advertencias };
}

const stringVacio = (valor: unknown): boolean => String(valor ?? '').trim().length === 0;
const stringMayus = (valor: unknown): string => String(valor ?? '').trim().toUpperCase();

/** Construye el borrador canónico (aun con errores, para diagnóstico) y su validación. */
export function construirBorradorRep(
  cobro: CobroDetalle,
  opciones: { generadoEn?: string } = {}
): { borrador: BorradorRepV1; validacion: ValidacionBorradorRep } {
  const validacion = validarBorradorRep(cobro);
  const aplicaciones = cobro?.aplicaciones ?? [];
  const documentos: DocumentoBorradorRep[] = aplicaciones.map((a) => ({
    cfdiUuid: String(a.cfdiUuid ?? '').toUpperCase(),
    cfdiDocumentId: String(a.cfdiDocumentId ?? ''),
    parcialidad: entero(a.partialityNumber),
    importeAplicadoCentavos: entero(a.amountCents),
    saldoAnteriorCentavos: entero(a.previousBalanceCents),
    saldoInsolutoCentavos: entero(a.resultingBalanceCents),
    moneda: stringMayus(cobro?.currency) || 'MXN',
  }));
  const importe = entero(cobro?.amountCents);
  const aplicado = documentos.reduce((n, d) => n + d.importeAplicadoCentavos, 0);
  const borrador: BorradorRepV1 = {
    format: FORMATO_BORRADOR_REP,
    contractVersion: 1,
    documentType: 'rep-draft',
    isFiscalDocument: false,
    providerCompatibility: null,
    generadoEn: opciones.generadoEn ?? new Date().toISOString(),
    cobro: {
      collectionId: String(cobro?.id ?? ''),
      collectionNumber: String(cobro?.collectionNumber ?? ''),
      clienteRfc: stringMayus(cobro?.customerRfc),
      clienteNombre: String(cobro?.customerName ?? ''),
      fechaCobro: String(cobro?.collectionDate ?? '').slice(0, 10),
      moneda: stringMayus(cobro?.currency) || 'MXN',
      formaPago: cobro?.paymentForm ?? null,
      referencia: cobro?.reference ?? null,
      importeCentavos: importe,
      aplicacionEstado: String(cobro?.applicationStatus ?? ''),
      estadoFiscal: String(cobro?.fiscalStatus ?? ''),
    },
    documentos,
    totales: {
      importeCentavos: importe,
      aplicadoCentavos: aplicado,
      diferenciaCentavos: importe - aplicado,
      documentos: documentos.length,
    },
    advertencias: validacion.advertencias,
  };
  return { borrador, validacion };
}

/** Nombre de archivo estable y seguro para el borrador. */
export function nombreArchivoBorrador(cobro: CobroDetalle): string {
  const folio = String(cobro?.collectionNumber ?? 'cobro')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return `BORRADOR_REP_${folio || 'cobro'}.json`;
}

/** Serialización determinista del borrador (JSON legible). */
export function serializarBorradorRep(borrador: BorradorRepV1): string {
  return JSON.stringify(borrador, null, 2);
}
