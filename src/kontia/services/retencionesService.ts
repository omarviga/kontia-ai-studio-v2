// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Motor de retenciones y consistencia DIOT
 * ---------------------------------------------------------------------------
 * QUÉ RESUELVE
 *
 *  · Calcula la retención de ISR e IVA que CORRESPONDE a cada CFDI de ingreso
 *    recibido, concepto por concepto, con las reglas aprobadas y vigentes de
 *    `sat_reglas_retencion`.
 *  · Compara lo esperado contra lo que el emisor ya retuvo en el CFDI
 *    (`ret_isr` / `ret_iva`) y clasifica la diferencia: consistente, faltante,
 *    exceso, indeterminado o no aplica.
 *  · Revisa que la DIOT sea coherente con esas retenciones: campo 48 (IVA),
 *    ISR fuera del layout y estado de las obligaciones de retenciones.
 *
 * LÍMITE DELIBERADO
 *
 * KONTIA NO determina impuestos ni presenta declaraciones. El resultado es una
 * SUGERENCIA auditable: si falta clasificar un concepto o la regla está en
 * borrador, el estado es `indeterminado`; nunca se inventa una tasa.
 *
 * FUENTE ÚNICA DE TASAS
 *
 * No hay tasas escritas aquí. Se reutiliza `evaluarRetencionesConcepto` y la
 * matriz versionada `sat_reglas_retencion` (migración 0022). Sólo una regla
 * `aprobada` y vigente en la fecha del CFDI produce importe exigible.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import {
  clasificarConcepto,
  consultarCatalogo,
  consultarClasificaciones,
  evaluarRetencionesConcepto,
  tipoPersona,
  type ConceptoClasificado,
  type Naturaleza,
  type ReglaRetencion,
} from '@/kontia/services/clasificacionFiscal';
import { centavosANumeric } from '@/kontia/services/calculoImpuestosService';
import { GENESIS_HASH, persistAuditEvent } from '@/kontia/services/auditService';
import type { FilaDiot } from '@/kontia/services/diotService';

export type ImpuestoRetencion = 'ISR' | 'IVA';

export type EstadoConciliacionRetencion =
  | 'consistente'
  | 'faltante'
  | 'exceso'
  | 'indeterminado'
  | 'no_aplica';

export interface ConceptoRetencionPeriodo {
  numero: number;
  claveProdServ: string;
  descripcion: string;
  importeCentavos: number;
  ivaCentavos: number;
  naturaleza: Naturaleza;
  /**
   * Subtipo confirmado (profesional, arrendamiento, autotransporte, comercial,
   * bien, indeterminado). Sirve para que una regla `profesional` no atrape un
   * servicio `comercial`. NULL/ausente = el subtipo no sobrevivió.
   */
  subtipo?: string | null;
}

export interface CfdiRetencionPeriodo {
  id: string;
  uuid: string;
  tipo: string;
  estatusSat: string;
  fecha: string;
  emisorRfc: string;
  emisorNombre: string;
  emisorRegimen: string | null;
  receptorRfc: string;
  subtotalCentavos: number;
  ivaCentavos: number;
  retIsrCentavos: number;
  retIvaCentavos: number;
  /** PUE / PPD. En PPD la retención no nace en el CFDI sino en cada REP. */
  metodoPago?: string | null;
  /** UUIDs relacionados: una nota de crédito sólo se netea si los tiene. */
  relacionados: string[];
  conceptos: ConceptoRetencionPeriodo[];
}

export type OrigenRetencionPpd = 'rep' | 'factura' | 'desconocido';

/**
 * Un pago aplicado a una factura PPD, con lo necesario para calcular la
 * retención en la fecha del cobro. `saldoAnt - saldoInsoluto` es el importe
 * bruto aplicado al documento: incluye la retención aunque el REP reporte
 * `ImpPagado` neto.
 */
export interface PagoPpdRetencionPeriodo {
  id: string;
  /** UUID del complemento de pago (REP). */
  uuid: string;
  cfdiId: string;
  cfdiUuid: string;
  fechaPago: string;
  emisorRfc: string;
  emisorNombre: string;
  emisorRegimen: string | null;
  receptorRfc: string;
  numeroParcialidad: number;
  impPagadoCentavos: number;
  saldoAntCentavos: number;
  saldoInsolutoCentavos: number;
  subtotalFacturaCentavos: number;
  ivaFacturaCentavos: number;
  moneda: string;
  monedaPago: string;
  /** De dónde salió la retención declarada: REP, CFDI de respaldo o desconocida. */
  origenRetencion: OrigenRetencionPpd;
  retIsrCentavos: number;
  retIvaCentavos: number;
  conceptos: ConceptoRetencionPeriodo[];
  advertencias: string[];
}

export interface DetalleConceptoRetencion {
  numero: number;
  claveProdServ: string;
  descripcion: string;
  naturaleza: Naturaleza;
  importeCentavos: number;
  ivaCentavos: number;
  esperadoIsrCentavos: number;
  esperadoIvaCentavos: number;
  observadoIsrCentavos: number;
  observadoIvaCentavos: number;
  reglas: string[];
}

export interface ResultadoRetencionDocumento {
  id: string;
  uuid: string;
  tipo: string;
  estatusSat: string;
  fecha: string;
  emisorRfc: string;
  emisorNombre: string;
  emisorRegimen: string | null;
  receptorRfc: string;
  metodoPago: string | null;
  /** true en PPD: la retención se difiere al REP y no se exige sobre la factura. */
  retencionDiferida: boolean;
  /** El documento entra al análisis de retenciones (ingreso vigente). */
  incluido: boolean;
  motivoExclusion: string | null;
  subtotalCentavos: number;
  ivaCentavos: number;
  retIsrCentavos: number;
  retIvaCentavos: number;
  relacionados: string[];
  baseServiciosCentavos: number;
  ivaServiciosCentavos: number;
  esperadoIsrCentavos: number;
  esperadoIvaCentavos: number;
  /** Importes observados por reglas no aprobadas: se muestran, no se exigen. */
  observadoIsrCentavos: number;
  observadoIvaCentavos: number;
  diferenciaIsrCentavos: number;
  diferenciaIvaCentavos: number;
  estadoIsr: EstadoConciliacionRetencion;
  estadoIva: EstadoConciliacionRetencion;
  estado: EstadoConciliacionRetencion;
  requiereRevisionIsr: boolean;
  requiereRevisionIva: boolean;
  reglas: string[];
  conceptos: DetalleConceptoRetencion[];
  advertencias: string[];
}

export interface ResultadoRetencionPagoPpd {
  origen: 'pago_ppd';
  id: string;
  uuid: string;
  cfdiUuid: string;
  fechaPago: string;
  emisorRfc: string;
  emisorNombre: string;
  emisorRegimen: string | null;
  receptorRfc: string;
  numeroParcialidad: number;
  incluido: boolean;
  motivoExclusion: string | null;
  impPagadoCentavos: number;
  baseServiciosCentavos: number;
  ivaServiciosCentavos: number;
  esperadoIsrCentavos: number;
  esperadoIvaCentavos: number;
  observadoIsrCentavos: number;
  observadoIvaCentavos: number;
  retIsrCentavos: number;
  retIvaCentavos: number;
  diferenciaIsrCentavos: number;
  diferenciaIvaCentavos: number;
  estadoIsr: EstadoConciliacionRetencion;
  estadoIva: EstadoConciliacionRetencion;
  estado: EstadoConciliacionRetencion;
  requiereRevisionIsr: boolean;
  requiereRevisionIva: boolean;
  reglas: string[];
  conceptos: DetalleConceptoRetencion[];
  advertencias: string[];
  origenRetencion: OrigenRetencionPpd;
}

export interface ResumenRetenciones {
  documentos: number;
  documentosIngresoVigente: number;
  documentosConServicios: number;
  documentosConRetencion: number;
  documentosConRetencionDiferida: number;
  pagosPpdAnalizados: number;
  pagosPpdConServicios: number;
  pagosPpdConRetencion: number;
  pagosPpdConsistentes: number;
  pagosPpdFaltantes: number;
  pagosPpdExcesos: number;
  pagosPpdIndeterminados: number;
  pagosPpdNoAplica: number;
  pagosPpdRequierenRevision: number;
  esperadoIsrCentavos: number;
  esperadoIvaCentavos: number;
  declaradoIsrCentavos: number;
  declaradoIvaCentavos: number;
  faltanteIsrCentavos: number;
  faltanteIvaCentavos: number;
  excesoIsrCentavos: number;
  excesoIvaCentavos: number;
  observadoIsrCentavos: number;
  observadoIvaCentavos: number;
  consistentes: number;
  faltantes: number;
  excesos: number;
  indeterminados: number;
  noAplica: number;
  requierenRevision: number;
  advertencias: string[];
}

export interface AnalisisRetenciones {
  documentos: ResultadoRetencionDocumento[];
  /** Pagos PPD del período: la retención se reconoce aquí, no en la factura. */
  pagosPpd: ResultadoRetencionPagoPpd[];
  resumen: ResumenRetenciones;
  /** Huella estable de las entradas/salidas para detectar cálculo viejo. */
  hash: string;
}

export interface AnalisisRetencionesPeriodo extends AnalisisRetenciones {
  periodo: string;
  rfc: string;
}

export type EstadoCheckDiot = 'ok' | 'info' | 'advertencia' | 'error';

export interface CheckConsistenciaDiot {
  codigo: string;
  titulo: string;
  estado: EstadoCheckDiot;
  detalle: string;
  diotCentavos?: number;
  declaradoCentavos?: number;
  esperadoCentavos?: number;
  diferenciaCentavos?: number;
}

export interface ConsistenciaDiot {
  estado: 'consistente' | 'advertencia' | 'error';
  checks: CheckConsistenciaDiot[];
}

export interface ObligacionRetencionResumen {
  key: string;
  status: string;
  calculatedAmountCentavos: number | null;
}

const TOLERANCIA_CENTAVOS = 1;

function aCentavos(valor: number | string | null | undefined): number {
  const numero = Number(valor ?? 0);
  if (!Number.isFinite(numero)) return 0;
  return Math.round(numero * 100);
}

function deCentavos(centavos: number): number {
  return Math.round(centavos) / 100;
}

function esVigente(estatus: string): boolean {
  return (estatus ?? '').trim().toLowerCase() === 'vigente';
}

function esPpd(metodoPago: string | null | undefined): boolean {
  return (metodoPago ?? '').trim().toUpperCase() === 'PPD';
}

function clasificacionDeConcepto(concepto: ConceptoRetencionPeriodo): ConceptoClasificado {
  return {
    clave: concepto.claveProdServ,
    descripcion_cfdi: concepto.descripcion,
    descripcion_catalogo: null,
    catalogo_version: null,
    estado:
      concepto.naturaleza === 'indeterminado'
        ? 'classification_pending'
        : 'classification_confirmed',
    naturaleza: concepto.naturaleza,
    origen_naturaleza: 'revision_documento',
    subtipo: concepto.subtipo ?? null,
    similitud: 0,
    nota: '',
  };
}

function peorEstado(a: EstadoConciliacionRetencion, b: EstadoConciliacionRetencion): EstadoConciliacionRetencion {
  const severidad: Record<EstadoConciliacionRetencion, number> = {
    no_aplica: 0,
    consistente: 1,
    indeterminado: 2,
    exceso: 3,
    faltante: 4,
  };
  return severidad[a] >= severidad[b] ? a : b;
}

function estadoPorImpuesto(
  esperadoCentavos: number,
  declaradoCentavos: number,
  requiereRevision: boolean,
  hayConceptos: boolean
): EstadoConciliacionRetencion {
  if (!hayConceptos) return 'indeterminado';
  if (esperadoCentavos === 0 && declaradoCentavos === 0) {
    return requiereRevision ? 'indeterminado' : 'no_aplica';
  }
  if (esperadoCentavos === 0 && declaradoCentavos > 0) return 'exceso';
  if (declaradoCentavos + TOLERANCIA_CENTAVOS < esperadoCentavos) return 'faltante';
  if (declaradoCentavos > esperadoCentavos + TOLERANCIA_CENTAVOS) return 'exceso';
  return 'consistente';
}

function hashTexto(texto: string): string {
  // FNV-1a 64 bits. No es criptográfico: sólo detecta cambios de entradas.
  let hash = 0xcbf29ce484222325n;
  const primo = 0x100000001b3n;
  const mascara = 0xffffffffffffffffn;
  for (let i = 0; i < texto.length; i++) {
    hash ^= BigInt(texto.charCodeAt(i));
    hash = (hash * primo) & mascara;
  }
  return hash.toString(16).padStart(16, '0');
}

function hashAnalisis(
  resultados: ResultadoRetencionDocumento[],
  pagosPpd: ResultadoRetencionPagoPpd[]
): string {
  return `ret-v2:${hashTexto(
    JSON.stringify({
      documentos: resultados.map((r) => ({
        uuid: r.uuid,
        tipo: r.tipo,
        estatus: r.estatusSat,
        fecha: r.fecha.slice(0, 10),
        emisor: r.emisorRfc,
        regimen: r.emisorRegimen,
        metodoPago: r.metodoPago,
        diferida: r.retencionDiferida,
        base: r.baseServiciosCentavos,
        iva: r.ivaServiciosCentavos,
        esperadoIsr: r.esperadoIsrCentavos,
        esperadoIva: r.esperadoIvaCentavos,
        declaradoIsr: r.retIsrCentavos,
        declaradoIva: r.retIvaCentavos,
        reglas: r.reglas,
      })),
      pagosPpd: pagosPpd.map((p) => ({
        uuid: p.uuid,
        cfdi: p.cfdiUuid,
        fecha: p.fechaPago.slice(0, 10),
        parcialidad: p.numeroParcialidad,
        emisor: p.emisorRfc,
        base: p.baseServiciosCentavos,
        iva: p.ivaServiciosCentavos,
        esperadoIsr: p.esperadoIsrCentavos,
        esperadoIva: p.esperadoIvaCentavos,
        declaradoIsr: p.retIsrCentavos,
        declaradoIva: p.retIvaCentavos,
        origen: p.origenRetencion,
        reglas: p.reglas,
      })),
    })
  )}`;
}

/**
 * Evalúa un CFDI contra las reglas aprobadas. Es una función pura: no lee ni
 * escribe base de datos. El cargador de período se encarga de resolver la
 * naturaleza de cada concepto.
 */
export function evaluarRetencionesDocumento(
  documento: CfdiRetencionPeriodo,
  reglas: ReglaRetencion[]
): ResultadoRetencionDocumento {
  const advertencias = new Set<string>();
  const reglasAplicadas = new Set<string>();
  let baseServiciosCentavos = 0;
  let ivaServiciosCentavos = 0;
  let esperadoIsrCentavos = 0;
  let esperadoIvaCentavos = 0;
  let observadoIsrCentavos = 0;
  let observadoIvaCentavos = 0;
  let requiereRevisionIsr = false;
  let requiereRevisionIva = false;
  const detalleConceptos: DetalleConceptoRetencion[] = [];

  const incluido = documento.tipo === 'I' && esVigente(documento.estatusSat);
  let motivoExclusion: string | null = null;
  if (!incluido) {
    motivoExclusion =
      documento.tipo !== 'I'
        ? documento.tipo === 'E' && documento.relacionados.length > 0
          ? 'Nota de crédito: no se calcula retención propia; se netea en la DIOT por su relación.'
          : 'Sólo se analizan CFDI de ingreso (tipo I). Las notas de crédito sin relación se excluyen.'
        : 'El CFDI no está vigente: no genera una retención exigible.';
  }

  const receptorEsMoral = tipoPersona(documento.receptorRfc) === 'moral';
  const emisorEsFisica = tipoPersona(documento.emisorRfc) === 'fisica';
  const aplicaRetencion = incluido && receptorEsMoral && emisorEsFisica;
  const metodoPago = documento.metodoPago ?? null;
  const retencionDiferida = aplicaRetencion && esPpd(metodoPago);

  if (retencionDiferida) {
    advertencias.add(
      'CFDI PPD: la retención no se exige sobre la factura. Se reconoce en cada pago ' +
        '(REP) y aquí sólo se usa la base de servicios para la DIOT.'
    );
    if (documento.retIsrCentavos > 0 || documento.retIvaCentavos > 0) {
      advertencias.add(
        'El CFDI PPD trae retención a nivel factura. No se suma en este análisis para no ' +
          'duplicarla con el REP: se concilia contra los pagos del período.'
      );
    }
  }

  if (incluido && !receptorEsMoral) {
    motivoExclusion = 'El receptor es persona física: no es retenedor de estos servicios.';
    advertencias.add('El receptor no es persona moral: no hay obligación de retener.');
  } else if (incluido && !emisorEsFisica) {
    motivoExclusion = 'El emisor es persona moral: no hay retención de ISR/IVA por servicios personales.';
  }

  const hayConceptos = documento.conceptos.length > 0;
  if (incluido && aplicaRetencion && !hayConceptos) {
    advertencias.add(
      'El CFDI no tiene conceptos persistidos: no se puede determinar la retención. ' +
        'Reimporta el XML o ejecuta la clasificación fiscal.'
    );
    requiereRevisionIsr = true;
    requiereRevisionIva = true;
  }

  if (aplicaRetencion) {
    for (const concepto of documento.conceptos) {
      const importe = deCentavos(concepto.importeCentavos);
      const iva = deCentavos(concepto.ivaCentavos);
      const clasificado = clasificacionDeConcepto(concepto);

      if (concepto.naturaleza === 'servicio') {
        baseServiciosCentavos += Math.max(0, concepto.importeCentavos);
        ivaServiciosCentavos += Math.max(0, concepto.ivaCentavos);
      }

      // Un bien NO acumula base de servicios (línea anterior), pero SÍ debe
      // evaluarse para ISR RESICO: la regla 626 tiene naturaleza `cualquiera`
      // porque el ISR de RESICO también aplica a actividad empresarial con
      // bienes. El IVA 2/3 no se dispara porque su regla exige `servicio`.
      // (Antes un `continue` aquí impedía toda retención de ISR sobre bienes.)

      // En PPD la retención se calcula en cada pago. El detalle de la factura
      // sólo documenta la base; no se exige ISR/IVA sobre el saldo insoluto.
      if (retencionDiferida) {
        detalleConceptos.push({
          numero: concepto.numero,
          claveProdServ: concepto.claveProdServ,
          descripcion: concepto.descripcion,
          naturaleza: concepto.naturaleza,
          importeCentavos: concepto.importeCentavos,
          ivaCentavos: concepto.ivaCentavos,
          esperadoIsrCentavos: 0,
          esperadoIvaCentavos: 0,
          observadoIsrCentavos: 0,
          observadoIvaCentavos: 0,
          reglas: [],
        });
        continue;
      }

      if (concepto.naturaleza === 'indeterminado') {
        requiereRevisionIsr = true;
        requiereRevisionIva = true;
        advertencias.add(
          `Concepto ${concepto.numero} (${concepto.claveProdServ}) sin naturaleza determinada: ` +
            'no se calcula retención hasta clasificarlo.'
        );
        detalleConceptos.push({
          numero: concepto.numero,
          claveProdServ: concepto.claveProdServ,
          descripcion: concepto.descripcion,
          naturaleza: concepto.naturaleza,
          importeCentavos: concepto.importeCentavos,
          ivaCentavos: concepto.ivaCentavos,
          esperadoIsrCentavos: 0,
          esperadoIvaCentavos: 0,
          observadoIsrCentavos: 0,
          observadoIvaCentavos: 0,
          reglas: [],
        });
        continue;
      }

      const resultados = evaluarRetencionesConcepto({
        concepto: clasificado,
        importe,
        ivaImporte: iva,
        emisorRfc: documento.emisorRfc,
        emisorRegimen: documento.emisorRegimen ?? undefined,
        receptorRfc: documento.receptorRfc,
        fecha: documento.fecha,
        reglas,
      });

      let conceptoIsr = 0;
      let conceptoIva = 0;
      let conceptoObsIsr = 0;
      let conceptoObsIva = 0;
      const reglasConcepto: string[] = [];

      for (const resultado of resultados) {
        reglasConcepto.push(resultado.regla);
        if (resultado.regla !== 'SIN-CLASIFICACION' && resultado.regla !== 'SIN-REGLA') {
          reglasAplicadas.add(resultado.regla);
        }

        if (resultado.estado === 'calculada' && resultado.importe_exigible !== null) {
          const exigible = aCentavos(resultado.importe_exigible);
          if (resultado.impuesto === 'ISR') {
            esperadoIsrCentavos += exigible;
            conceptoIsr += exigible;
          } else {
            esperadoIvaCentavos += exigible;
            conceptoIva += exigible;
          }
          continue;
        }

        if (resultado.regla === 'SIN-CLASIFICACION') {
          requiereRevisionIsr = true;
          requiereRevisionIva = true;
          advertencias.add(
            `Concepto ${concepto.numero}: la clasificación no permite calcular retención.`
          );
          continue;
        }

        if (resultado.regla === 'SIN-REGLA') {
          requiereRevisionIsr = true;
          requiereRevisionIva = true;
          advertencias.add(
            `Concepto ${concepto.numero}: no hay regla aprobada para servicios con emisor ` +
              `${tipoPersona(documento.emisorRfc)} (régimen ${documento.emisorRegimen ?? '?'}).`
          );
          continue;
        }

        // Regla en borrador o fuera de vigencia: se informa, no se exige.
        const observado = aCentavos(resultado.importe_observado);
        if (resultado.impuesto === 'ISR') {
          requiereRevisionIsr = true;
          observadoIsrCentavos += observado;
          conceptoObsIsr += observado;
        } else {
          requiereRevisionIva = true;
          observadoIvaCentavos += observado;
          conceptoObsIva += observado;
        }
        advertencias.add(
          `Concepto ${concepto.numero}: ${resultado.regla} está en «${resultado.estado}». ` +
            `Importe observado ${resultado.importe_observado.toFixed(2)}; no se exige hasta aprobar la regla.`
        );
      }

      detalleConceptos.push({
        numero: concepto.numero,
        claveProdServ: concepto.claveProdServ,
        descripcion: concepto.descripcion,
        naturaleza: concepto.naturaleza,
        importeCentavos: concepto.importeCentavos,
        ivaCentavos: concepto.ivaCentavos,
        esperadoIsrCentavos: conceptoIsr,
        esperadoIvaCentavos: conceptoIva,
        observadoIsrCentavos: conceptoObsIsr,
        observadoIvaCentavos: conceptoObsIva,
        reglas: [...new Set(reglasConcepto)],
      });
    }
  }

  // Si hay servicios pero ninguna regla de ISR produjo importe, no se afirma que
  // el ISR no aplique: el régimen puede faltar o no tener regla aprobada.
  if (
    aplicaRetencion &&
    !retencionDiferida &&
    baseServiciosCentavos > 0 &&
    esperadoIsrCentavos === 0 &&
    !requiereRevisionIsr
  ) {
    requiereRevisionIsr = true;
    advertencias.add(
      `No se identificó una regla de ISR aprobada para el régimen del emisor ` +
        `«${documento.emisorRegimen ?? 'sin régimen'}». El ISR queda por revisar.`
    );
  }

  const retIsrDeclarado = retencionDiferida ? 0 : documento.retIsrCentavos;
  const retIvaDeclarado = retencionDiferida ? 0 : documento.retIvaCentavos;
  const estadoDiferido: EstadoConciliacionRetencion = !hayConceptos
    ? 'indeterminado'
    : 'no_aplica';
  const estadoIsr = retencionDiferida
    ? estadoDiferido
    : incluido && aplicaRetencion
      ? estadoPorImpuesto(
          esperadoIsrCentavos,
          retIsrDeclarado,
          requiereRevisionIsr,
          hayConceptos
        )
      : 'no_aplica';
  const estadoIva = retencionDiferida
    ? estadoDiferido
    : incluido && aplicaRetencion
      ? estadoPorImpuesto(
          esperadoIvaCentavos,
          retIvaDeclarado,
          requiereRevisionIva,
          hayConceptos
        )
      : 'no_aplica';

  if (estadoIsr === 'faltante') {
    advertencias.add(
      `ISR retenido faltante: esperado ${deCentavos(esperadoIsrCentavos).toFixed(2)}, ` +
        `declarado ${deCentavos(retIsrDeclarado).toFixed(2)}.`
    );
  } else if (estadoIsr === 'exceso') {
    advertencias.add(
      `ISR retenido mayor al esperado: declarado ${deCentavos(retIsrDeclarado).toFixed(2)}, ` +
        `esperado ${deCentavos(esperadoIsrCentavos).toFixed(2)}. Revisa la base y la regla.`
    );
  }
  if (estadoIva === 'faltante') {
    advertencias.add(
      `IVA retenido faltante: esperado ${deCentavos(esperadoIvaCentavos).toFixed(2)}, ` +
        `declarado ${deCentavos(retIvaDeclarado).toFixed(2)}.`
    );
  } else if (estadoIva === 'exceso') {
    advertencias.add(
      `IVA retenido mayor al esperado: declarado ${deCentavos(retIvaDeclarado).toFixed(2)}, ` +
        `esperado ${deCentavos(esperadoIvaCentavos).toFixed(2)}.`
    );
  }

  return {
    id: documento.id,
    uuid: documento.uuid,
    tipo: documento.tipo,
    estatusSat: documento.estatusSat,
    fecha: documento.fecha,
    emisorRfc: documento.emisorRfc,
    emisorNombre: documento.emisorNombre,
    emisorRegimen: documento.emisorRegimen,
    receptorRfc: documento.receptorRfc,
    metodoPago,
    retencionDiferida,
    incluido,
    motivoExclusion,
    subtotalCentavos: documento.subtotalCentavos,
    ivaCentavos: documento.ivaCentavos,
    retIsrCentavos: retIsrDeclarado,
    retIvaCentavos: retIvaDeclarado,
    relacionados: documento.relacionados,
    baseServiciosCentavos,
    ivaServiciosCentavos,
    esperadoIsrCentavos,
    esperadoIvaCentavos,
    observadoIsrCentavos,
    observadoIvaCentavos,
    diferenciaIsrCentavos: esperadoIsrCentavos - retIsrDeclarado,
    diferenciaIvaCentavos: esperadoIvaCentavos - retIvaDeclarado,
    estadoIsr,
    estadoIva,
    estado: peorEstado(estadoIsr, estadoIva),
    requiereRevisionIsr,
    requiereRevisionIva,
    reglas: [...reglasAplicadas].sort(),
    conceptos: detalleConceptos,
    advertencias: [...advertencias],
  };
}

/**
 * Evalúa la retención de un pago PPD.
 *
 * La base se toma del importe bruto aplicado al documento
 * (`ImpSaldoAnt - ImpSaldoInsoluto`), no directamente de `ImpPagado`: así el
 * cálculo no se encoge cuando el REP reporta el pago neto de retenciones.
 * Los conceptos se prorratean por el importe aplicado. Es una función pura.
 */
export function evaluarRetencionesPagoPpd(
  pago: PagoPpdRetencionPeriodo,
  reglas: ReglaRetencion[]
): ResultadoRetencionPagoPpd {
  const advertencias = new Set<string>(pago.advertencias);
  const reglasAplicadas = new Set<string>();
  const detalleConceptos: DetalleConceptoRetencion[] = [];
  let baseServiciosCentavos = 0;
  let ivaServiciosCentavos = 0;
  let esperadoIsrCentavos = 0;
  let esperadoIvaCentavos = 0;
  let observadoIsrCentavos = 0;
  let observadoIvaCentavos = 0;
  let requiereRevisionIsr = false;
  let requiereRevisionIva = false;

  const incluido = Boolean(pago.cfdiUuid);
  const motivoExclusion = incluido ? null : 'El pago no tiene una factura relacionada identificada.';
  const monedaOk =
    String(pago.moneda ?? '').trim().toUpperCase() === 'MXN' &&
    String(pago.monedaPago ?? '').trim().toUpperCase() === 'MXN';
  const hayConceptos = pago.conceptos.length > 0;
  const brutoFacturaCentavos =
    Math.max(0, pago.subtotalFacturaCentavos) + Math.max(0, pago.ivaFacturaCentavos);
  const aplicadoCentavos = Math.max(
    0,
    pago.saldoAntCentavos - pago.saldoInsolutoCentavos
  ) || Math.max(0, pago.impPagadoCentavos);
  const fraccion =
    brutoFacturaCentavos > 0
      ? Math.min(1, aplicadoCentavos / brutoFacturaCentavos)
      : 0;

  if (!incluido) {
    requiereRevisionIsr = true;
    requiereRevisionIva = true;
    advertencias.add(motivoExclusion ?? 'Pago PPD sin factura relacionada.');
  }
  if (!monedaOk) {
    requiereRevisionIsr = true;
    requiereRevisionIva = true;
    advertencias.add(
      `Moneda de la factura ${pago.moneda || '?'} y del pago ${pago.monedaPago || '?'}: ` +
        'el motor sólo calcula retención PPD en MXN. Requiere revisión manual.'
    );
  }
  if (brutoFacturaCentavos <= 0) {
    requiereRevisionIsr = true;
    requiereRevisionIva = true;
    advertencias.add(
      'La factura no tiene subtotal/IVA utilizables: no se puede prorratear la base del pago.'
    );
  }
  if (!hayConceptos) {
    requiereRevisionIsr = true;
    requiereRevisionIva = true;
    advertencias.add(
      'El CFDI relacionado no tiene conceptos persistidos: no se puede determinar la retención ' +
        'del pago. Reimporta el XML o ejecuta la clasificación fiscal.'
    );
  }
  if (aplicadoCentavos <= 0) {
    advertencias.add('El pago no reduce el saldo del documento: no se calcula retención.');
  } else if (aplicadoCentavos > brutoFacturaCentavos && brutoFacturaCentavos > 0) {
    advertencias.add(
      `El importe aplicado (${deCentavos(aplicadoCentavos).toFixed(2)}) excede el bruto de la ` +
        `factura (${deCentavos(brutoFacturaCentavos).toFixed(2)}). Se acota al 100 % para retener.`
    );
  }

  if (incluido && monedaOk && hayConceptos && brutoFacturaCentavos > 0 && fraccion > 0) {
    for (const concepto of pago.conceptos) {
      const importePagoCentavos = Math.round(concepto.importeCentavos * fraccion);
      const ivaPagoCentavos = Math.round(concepto.ivaCentavos * fraccion);
      const importe = deCentavos(importePagoCentavos);
      const iva = deCentavos(ivaPagoCentavos);
      const clasificado = clasificacionDeConcepto(concepto);

      if (concepto.naturaleza === 'servicio') {
        baseServiciosCentavos += Math.max(0, importePagoCentavos);
        ivaServiciosCentavos += Math.max(0, ivaPagoCentavos);
      }

      if (concepto.naturaleza === 'bien') continue;

      if (concepto.naturaleza === 'indeterminado') {
        requiereRevisionIsr = true;
        requiereRevisionIva = true;
        advertencias.add(
          `Concepto ${concepto.numero} (${concepto.claveProdServ}) sin naturaleza determinada: ` +
            'no se calcula la retención del pago hasta clasificarlo.'
        );
        detalleConceptos.push({
          numero: concepto.numero,
          claveProdServ: concepto.claveProdServ,
          descripcion: concepto.descripcion,
          naturaleza: concepto.naturaleza,
          importeCentavos: importePagoCentavos,
          ivaCentavos: ivaPagoCentavos,
          esperadoIsrCentavos: 0,
          esperadoIvaCentavos: 0,
          observadoIsrCentavos: 0,
          observadoIvaCentavos: 0,
          reglas: [],
        });
        continue;
      }

      const resultados = evaluarRetencionesConcepto({
        concepto: clasificado,
        importe,
        ivaImporte: iva,
        emisorRfc: pago.emisorRfc,
        emisorRegimen: pago.emisorRegimen ?? undefined,
        receptorRfc: pago.receptorRfc,
        fecha: pago.fechaPago,
        reglas,
      });

      let conceptoIsr = 0;
      let conceptoIva = 0;
      let conceptoObsIsr = 0;
      let conceptoObsIva = 0;
      const reglasConcepto: string[] = [];

      for (const resultado of resultados) {
        reglasConcepto.push(resultado.regla);
        if (resultado.regla !== 'SIN-CLASIFICACION' && resultado.regla !== 'SIN-REGLA') {
          reglasAplicadas.add(resultado.regla);
        }

        if (resultado.estado === 'calculada' && resultado.importe_exigible !== null) {
          const exigible = aCentavos(resultado.importe_exigible);
          if (resultado.impuesto === 'ISR') {
            esperadoIsrCentavos += exigible;
            conceptoIsr += exigible;
          } else {
            esperadoIvaCentavos += exigible;
            conceptoIva += exigible;
          }
          continue;
        }

        if (resultado.regla === 'SIN-CLASIFICACION') {
          requiereRevisionIsr = true;
          requiereRevisionIva = true;
          advertencias.add(
            `Concepto ${concepto.numero}: la clasificación no permite calcular la retención del pago.`
          );
          continue;
        }

        if (resultado.regla === 'SIN-REGLA') {
          requiereRevisionIsr = true;
          requiereRevisionIva = true;
          advertencias.add(
            `Concepto ${concepto.numero}: no hay regla aprobada para servicios con emisor ` +
              `${tipoPersona(pago.emisorRfc)} (régimen ${pago.emisorRegimen ?? '?'}).`
          );
          continue;
        }

        const observado = aCentavos(resultado.importe_observado);
        if (resultado.impuesto === 'ISR') {
          requiereRevisionIsr = true;
          observadoIsrCentavos += observado;
          conceptoObsIsr += observado;
        } else {
          requiereRevisionIva = true;
          observadoIvaCentavos += observado;
          conceptoObsIva += observado;
        }
        advertencias.add(
          `Concepto ${concepto.numero}: ${resultado.regla} está en «${resultado.estado}». ` +
            `Importe observado ${resultado.importe_observado.toFixed(2)}; no se exige.`
        );
      }

      detalleConceptos.push({
        numero: concepto.numero,
        claveProdServ: concepto.claveProdServ,
        descripcion: concepto.descripcion,
        naturaleza: concepto.naturaleza,
        importeCentavos: importePagoCentavos,
        ivaCentavos: ivaPagoCentavos,
        esperadoIsrCentavos: conceptoIsr,
        esperadoIvaCentavos: conceptoIva,
        observadoIsrCentavos: conceptoObsIsr,
        observadoIvaCentavos: conceptoObsIva,
        reglas: [...new Set(reglasConcepto)],
      });
    }
  }

  if (
    incluido &&
    monedaOk &&
    hayConceptos &&
    baseServiciosCentavos > 0 &&
    esperadoIsrCentavos === 0 &&
    !requiereRevisionIsr
  ) {
    requiereRevisionIsr = true;
    advertencias.add(
      `No se identificó una regla de ISR aprobada para el régimen del emisor ` +
        `«${pago.emisorRegimen ?? 'sin régimen'}». El ISR del pago queda por revisar.`
    );
  }

  const declaradoConocido = pago.origenRetencion !== 'desconocido';
  const retIsrCentavos = declaradoConocido ? pago.retIsrCentavos : 0;
  const retIvaCentavos = declaradoConocido ? pago.retIvaCentavos : 0;

  if (!declaradoConocido) {
    if (esperadoIsrCentavos > 0 || esperadoIvaCentavos > 0 || !hayConceptos) {
      requiereRevisionIsr = true;
      requiereRevisionIva = true;
    }
    advertencias.add(
      'El REP no permite identificar la retención declarada. No se afirma faltante: ' +
        'reimporta el complemento con el desglose de impuestos o revisa el XML original.'
    );
  } else if (pago.origenRetencion === 'factura') {
    advertencias.add(
      'El REP no trae desglose de impuestos. Se usó la retención del CFDI como respaldo; ' +
        'reimporta el REP para conciliar la retención por pago.'
    );
  }

  const estadoIsr = declaradoConocido
    ? estadoPorImpuesto(
        esperadoIsrCentavos,
        retIsrCentavos,
        requiereRevisionIsr,
        hayConceptos
      )
    : esperadoIsrCentavos > 0 || !hayConceptos
      ? 'indeterminado'
      : 'no_aplica';
  const estadoIva = declaradoConocido
    ? estadoPorImpuesto(
        esperadoIvaCentavos,
        retIvaCentavos,
        requiereRevisionIva,
        hayConceptos
      )
    : esperadoIvaCentavos > 0 || !hayConceptos
      ? 'indeterminado'
      : 'no_aplica';

  if (estadoIsr === 'faltante') {
    advertencias.add(
      `ISR retenido faltante en el pago: esperado ${deCentavos(esperadoIsrCentavos).toFixed(2)}, ` +
        `declarado ${deCentavos(retIsrCentavos).toFixed(2)}.`
    );
  } else if (estadoIsr === 'exceso') {
    advertencias.add(
      `ISR retenido mayor al esperado en el pago: declarado ${deCentavos(retIsrCentavos).toFixed(2)}, ` +
        `esperado ${deCentavos(esperadoIsrCentavos).toFixed(2)}.`
    );
  }
  if (estadoIva === 'faltante') {
    advertencias.add(
      `IVA retenido faltante en el pago: esperado ${deCentavos(esperadoIvaCentavos).toFixed(2)}, ` +
        `declarado ${deCentavos(retIvaCentavos).toFixed(2)}.`
    );
  } else if (estadoIva === 'exceso') {
    advertencias.add(
      `IVA retenido mayor al esperado en el pago: declarado ${deCentavos(retIvaCentavos).toFixed(2)}, ` +
        `esperado ${deCentavos(esperadoIvaCentavos).toFixed(2)}.`
    );
  }

  return {
    origen: 'pago_ppd',
    id: pago.id,
    uuid: pago.uuid,
    cfdiUuid: pago.cfdiUuid,
    fechaPago: pago.fechaPago,
    emisorRfc: pago.emisorRfc,
    emisorNombre: pago.emisorNombre,
    emisorRegimen: pago.emisorRegimen,
    receptorRfc: pago.receptorRfc,
    numeroParcialidad: pago.numeroParcialidad,
    incluido,
    motivoExclusion,
    impPagadoCentavos: pago.impPagadoCentavos,
    baseServiciosCentavos,
    ivaServiciosCentavos,
    esperadoIsrCentavos,
    esperadoIvaCentavos,
    observadoIsrCentavos,
    observadoIvaCentavos,
    retIsrCentavos,
    retIvaCentavos,
    diferenciaIsrCentavos: esperadoIsrCentavos - retIsrCentavos,
    diferenciaIvaCentavos: esperadoIvaCentavos - retIvaCentavos,
    estadoIsr,
    estadoIva,
    estado: peorEstado(estadoIsr, estadoIva),
    requiereRevisionIsr,
    requiereRevisionIva,
    reglas: [...reglasAplicadas].sort(),
    conceptos: detalleConceptos,
    advertencias: [...advertencias],
    origenRetencion: pago.origenRetencion,
  };
}

/** Analiza una lista de CFDI con las reglas dadas. Función pura y determinista. */
export function analizarRetenciones(
  documentos: CfdiRetencionPeriodo[],
  reglas: ReglaRetencion[],
  pagosPpd: PagoPpdRetencionPeriodo[] = []
): AnalisisRetenciones {
  const resultados = [...documentos]
    .sort((a, b) => (a.fecha === b.fecha ? a.uuid.localeCompare(b.uuid) : a.fecha.localeCompare(b.fecha)))
    .map((documento) => evaluarRetencionesDocumento(documento, reglas));
  const pagos = [...pagosPpd]
    .sort((a, b) => {
      const fecha = a.fechaPago.localeCompare(b.fechaPago);
      if (fecha !== 0) return fecha;
      if (a.uuid !== b.uuid) return a.uuid.localeCompare(b.uuid);
      return a.numeroParcialidad - b.numeroParcialidad;
    })
    .map((pago) => evaluarRetencionesPagoPpd(pago, reglas));

  const suma = (
    campo: 'esperadoIsrCentavos' | 'esperadoIvaCentavos' | 'retIsrCentavos' | 'retIvaCentavos' | 'observadoIsrCentavos' | 'observadoIvaCentavos'
  ) =>
    resultados.reduce((n, r) => n + r[campo], 0) +
    pagos.reduce((n, r) => n + r[campo], 0);
  const faltante = (impuesto: ImpuestoRetencion) =>
    resultados.reduce((n, r) => {
      const estado = impuesto === 'IVA' ? r.estadoIva : r.estadoIsr;
      const esperado = impuesto === 'IVA' ? r.esperadoIvaCentavos : r.esperadoIsrCentavos;
      const declarado = impuesto === 'IVA' ? r.retIvaCentavos : r.retIsrCentavos;
      return n + (estado === 'faltante' ? Math.max(0, esperado - declarado) : 0);
    }, 0) +
    pagos.reduce((n, r) => {
      const estado = impuesto === 'IVA' ? r.estadoIva : r.estadoIsr;
      const esperado = impuesto === 'IVA' ? r.esperadoIvaCentavos : r.esperadoIsrCentavos;
      const declarado = impuesto === 'IVA' ? r.retIvaCentavos : r.retIsrCentavos;
      return n + (estado === 'faltante' ? Math.max(0, esperado - declarado) : 0);
    }, 0);
  const exceso = (impuesto: ImpuestoRetencion) =>
    resultados.reduce((n, r) => {
      const estado = impuesto === 'IVA' ? r.estadoIva : r.estadoIsr;
      const esperado = impuesto === 'IVA' ? r.esperadoIvaCentavos : r.esperadoIsrCentavos;
      const declarado = impuesto === 'IVA' ? r.retIvaCentavos : r.retIsrCentavos;
      return n + (estado === 'exceso' ? Math.max(0, declarado - esperado) : 0);
    }, 0) +
    pagos.reduce((n, r) => {
      const estado = impuesto === 'IVA' ? r.estadoIva : r.estadoIsr;
      const esperado = impuesto === 'IVA' ? r.esperadoIvaCentavos : r.esperadoIsrCentavos;
      const declarado = impuesto === 'IVA' ? r.retIvaCentavos : r.retIsrCentavos;
      return n + (estado === 'exceso' ? Math.max(0, declarado - esperado) : 0);
    }, 0);

  const resumen: ResumenRetenciones = {
    documentos: resultados.length,
    documentosIngresoVigente: resultados.filter((r) => r.incluido).length,
    documentosConServicios: resultados.filter((r) => r.baseServiciosCentavos > 0).length,
    documentosConRetencion: resultados.filter(
      (r) => r.esperadoIsrCentavos > 0 || r.esperadoIvaCentavos > 0 || r.retIsrCentavos > 0 || r.retIvaCentavos > 0
    ).length,
    documentosConRetencionDiferida: resultados.filter((r) => r.retencionDiferida).length,
    pagosPpdAnalizados: pagos.length,
    pagosPpdConServicios: pagos.filter((r) => r.baseServiciosCentavos > 0).length,
    pagosPpdConRetencion: pagos.filter(
      (r) => r.esperadoIsrCentavos > 0 || r.esperadoIvaCentavos > 0 || r.retIsrCentavos > 0 || r.retIvaCentavos > 0
    ).length,
    pagosPpdConsistentes: pagos.filter((r) => r.estado === 'consistente').length,
    pagosPpdFaltantes: pagos.filter((r) => r.estado === 'faltante').length,
    pagosPpdExcesos: pagos.filter((r) => r.estado === 'exceso').length,
    pagosPpdIndeterminados: pagos.filter((r) => r.estado === 'indeterminado').length,
    pagosPpdNoAplica: pagos.filter((r) => r.estado === 'no_aplica').length,
    pagosPpdRequierenRevision: pagos.filter((r) => r.requiereRevisionIsr || r.requiereRevisionIva).length,
    esperadoIsrCentavos: suma('esperadoIsrCentavos'),
    esperadoIvaCentavos: suma('esperadoIvaCentavos'),
    declaradoIsrCentavos: suma('retIsrCentavos'),
    declaradoIvaCentavos: suma('retIvaCentavos'),
    faltanteIsrCentavos: faltante('ISR'),
    faltanteIvaCentavos: faltante('IVA'),
    excesoIsrCentavos: exceso('ISR'),
    excesoIvaCentavos: exceso('IVA'),
    observadoIsrCentavos: suma('observadoIsrCentavos'),
    observadoIvaCentavos: suma('observadoIvaCentavos'),
    consistentes: resultados.filter((r) => r.estado === 'consistente').length,
    faltantes: resultados.filter((r) => r.estado === 'faltante').length,
    excesos: resultados.filter((r) => r.estado === 'exceso').length,
    indeterminados: resultados.filter((r) => r.estado === 'indeterminado').length,
    noAplica: resultados.filter((r) => r.estado === 'no_aplica').length,
    requierenRevision: resultados.filter((r) => r.requiereRevisionIsr || r.requiereRevisionIva).length,
    advertencias: [
      ...new Set([
        ...resultados.flatMap((r) => r.advertencias),
        ...pagos.flatMap((r) => r.advertencias),
      ]),
    ],
  };

  return {
    documentos: resultados,
    pagosPpd: pagos,
    resumen,
    hash: hashAnalisis(resultados, pagos),
  };
}

function normalizarMoneda(valor: unknown): string {
  return String(valor ?? 'MXN').trim().toUpperCase() || 'MXN';
}

function buscarPagoDocto(
  rawData: unknown,
  uuidFactura: string,
  parcialidad: number
): { pago: Record<string, any>; docto: Record<string, any> } | null {
  const raw = rawData as Record<string, any> | null;
  const pagos = Array.isArray(raw?.pagos) ? (raw.pagos as Array<Record<string, any>>) : [];
  const mismoUuid = (d: Record<string, any>) =>
    String(d?.id_documento ?? '').trim().toUpperCase() === uuidFactura;
  for (const pago of pagos) {
    const doctos = Array.isArray(pago?.doctos) ? (pago.doctos as Array<Record<string, any>>) : [];
    const exacto = doctos.find(
      (d) => mismoUuid(d) && Number(d?.num_parcialidad ?? 0) === parcialidad
    );
    if (exacto) return { pago, docto: exacto };
  }
  for (const pago of pagos) {
    const doctos = Array.isArray(pago?.doctos) ? (pago.doctos as Array<Record<string, any>>) : [];
    const porUuid = doctos.find((d) => mismoUuid(d));
    if (porUuid) return { pago, docto: porUuid };
  }
  return null;
}

function sumarRetencionRep(impuestos: unknown, codigo: string): number {
  const lista = Array.isArray(impuestos) ? impuestos : [];
  let total = 0;
  for (const item of lista as Array<Record<string, any>>) {
    const clave = String(item?.impuesto ?? '').trim().toUpperCase();
    const coincide =
      clave === codigo ||
      (codigo === '001' && clave === 'ISR') ||
      (codigo === '002' && clave === 'IVA');
    if (coincide) total += aCentavos(item?.importe);
  }
  return total;
}

/**
 * Resuelve la retención declarada de un pago PPD.
 *
 * El parser nuevo guarda el desglose por documento. Los REP importados antes
 * de esa versión no lo traen: en ese caso se usa la retención del CFDI sólo
 * cuando el pago es final y el importe cuadra; si no, queda «desconocida» y el
 * estado es indeterminado, nunca un faltante inventado.
 */
function resolverRetencionPpd(entrada: {
  pagoRaw: Record<string, any> | null;
  doctoRaw: Record<string, any> | null;
  factura: Record<string, any>;
  impPagadoCentavos: number;
  saldoInsolutoCentavos: number;
}): {
  origenRetencion: OrigenRetencionPpd;
  retIsrCentavos: number;
  retIvaCentavos: number;
  advertencias: string[];
} {
  const advertencias: string[] = [];
  const doctoRet = Array.isArray(entrada.doctoRaw?.retenciones)
    ? entrada.doctoRaw?.retenciones
    : null;
  if (doctoRet) {
    return {
      origenRetencion: 'rep',
      retIsrCentavos: sumarRetencionRep(doctoRet, '001'),
      retIvaCentavos: sumarRetencionRep(doctoRet, '002'),
      advertencias,
    };
  }

  const pagoRet = Array.isArray(entrada.pagoRaw?.retenciones)
    ? entrada.pagoRaw?.retenciones
    : null;
  const doctosDelPago = Array.isArray(entrada.pagoRaw?.doctos)
    ? entrada.pagoRaw?.doctos.length
    : 0;
  if (pagoRet && doctosDelPago <= 1) {
    return {
      origenRetencion: 'rep',
      retIsrCentavos: sumarRetencionRep(pagoRet, '001'),
      retIvaCentavos: sumarRetencionRep(pagoRet, '002'),
      advertencias,
    };
  }
  if (entrada.pagoRaw?.impuestos_capturados === true) {
    if (pagoRet && pagoRet.length > 0) {
      advertencias.push(
        'El REP trae impuestos del pago pero no el desglose por documento relacionado: ' +
          'no se puede asignar la retención a esta factura.'
      );
      return {
        origenRetencion: 'desconocido',
        retIsrCentavos: 0,
        retIvaCentavos: 0,
        advertencias,
      };
    }
    return {
      origenRetencion: 'rep',
      retIsrCentavos: 0,
      retIvaCentavos: 0,
      advertencias,
    };
  }

  // Compatibilidad con REP importados antes de capturar impuestos.
  const retFacturaIsr = aCentavos(entrada.factura.ret_isr);
  const retFacturaIva = aCentavos(entrada.factura.ret_iva);
  const brutoFactura =
    aCentavos(entrada.factura.subtotal_amount) + aCentavos(entrada.factura.iva_amount);
  const pagoFinal = entrada.saldoInsolutoCentavos <= 0.005;
  const cuadra =
    entrada.impPagadoCentavos + retFacturaIsr + retFacturaIva >= brutoFactura - 1;
  if (pagoFinal && (retFacturaIsr > 0 || retFacturaIva > 0) && cuadra) {
    advertencias.push(
      'El REP no trae desglose de impuestos. Se usó la retención del CFDI como respaldo ' +
        'porque el pago es final; reimporta el REP para conciliar por pago.'
    );
    return {
      origenRetencion: 'factura',
      retIsrCentavos: retFacturaIsr,
      retIvaCentavos: retFacturaIva,
      advertencias,
    };
  }

  advertencias.push(
    'El REP no trae desglose de impuestos y no se puede usar la retención del CFDI sin ' +
      'riesgo de duplicar parcialidades. Reimporta el complemento para conciliar la retención.'
  );
  return {
    origenRetencion: 'desconocido',
    retIsrCentavos: 0,
    retIvaCentavos: 0,
    advertencias,
  };
}

/**
 * Carga los CFDI recibidos del período, sus conceptos, los pagos PPD del
 * período y las reglas de retención. La naturaleza se resuelve con la misma
 * precedencia documentada del motor fiscal: revisión humana del documento →
 * clasificación persistida → catálogo/clasificación.
 */
export async function cargarAnalisisRetenciones(params: {
  organizationId: string;
  legalEntityId: string;
  anio: number;
  mes: number;
}): Promise<AnalisisRetencionesPeriodo> {
  if (params.mes < 1 || params.mes > 12) throw new Error(`Mes inválido: ${params.mes}.`);
  const sb = getSupabase();

  const { data: entidad, error: errEntidad } = await sb
    .from('legal_entities')
    .select('id, rfc')
    .eq('id', params.legalEntityId)
    .eq('organization_id', params.organizationId)
    .maybeSingle();
  if (errEntidad) throw new Error(`Leyendo la entidad: ${errEntidad.message}`);
  if (!entidad) throw new Error('La entidad no existe o no pertenece a la empresa activa.');

  const inicio = new Date(Date.UTC(params.anio, params.mes - 1, 1)).toISOString();
  const fin = new Date(Date.UTC(params.anio, params.mes, 1)).toISOString();

  const SELECT_DOC =
    'id, uuid, cfdi_type, sat_status, issue_date, issuer_rfc, issuer_name, issuer_tax_regime, ' +
    'receiver_rfc, subtotal_amount, iva_amount, ret_isr, ret_iva, payment_method, currency';

  const { data: docsRaw, error: errDocs } = await sb
    .from('cfdi_documents')
    .select(SELECT_DOC)
    .eq('organization_id', params.organizationId)
    .eq('legal_entity_id', params.legalEntityId)
    .eq('receiver_rfc', String(entidad.rfc))
    .gte('issue_date', inicio)
    .lt('issue_date', fin)
    .order('issue_date', { ascending: true });
  if (errDocs) throw new Error(`Leyendo CFDI recibidos: ${errDocs.message}`);
  const docs = (docsRaw ?? []) as Array<Record<string, any>>;

  // Relaciones de notas de crédito. Sin relación, la DIOT no las netea y el
  // análisis de retenciones tampoco debe suponer una.
  const relacionadosPorUuid = new Map<string, string[]>();
  const idsE = docs
    .filter((d) => String(d.cfdi_type) === 'E')
    .map((d) => String(d.id));
  if (idsE.length > 0) {
    const { data: relaciones, error: errRelaciones } = await sb
      .from('cfdi_relations')
      .select('source_cfdi_id, related_cfdi_uuid')
      .in('source_cfdi_id', idsE);
    if (errRelaciones) throw new Error(`Leyendo relaciones de CFDI: ${errRelaciones.message}`);
    const uuidPorId = new Map(docs.map((d) => [String(d.id), String(d.uuid).toUpperCase()]));
    for (const r of (relaciones ?? []) as Array<Record<string, any>>) {
      const uuid = uuidPorId.get(String(r.source_cfdi_id));
      if (!uuid) continue;
      const lista = relacionadosPorUuid.get(uuid) ?? [];
      lista.push(String(r.related_cfdi_uuid).toUpperCase());
      relacionadosPorUuid.set(uuid, lista);
    }
  }

  // Pagos PPD del período. La retención de una factura PPD no se causa al
  // emitirla sino al cobrarla: por eso se buscan por fecha de pago, aunque la
  // factura sea de un período anterior.
  const { data: compsRaw, error: errComps } = await sb
    .from('payment_complements')
    .select('id, uuid, payment_date, amount, currency, tipo_cambio, raw_data, status, is_current')
    .eq('organization_id', params.organizationId)
    .eq('legal_entity_id', params.legalEntityId)
    .eq('is_current', true)
    .gte('payment_date', inicio)
    .lt('payment_date', fin)
    .order('payment_date', { ascending: true });
  if (errComps) throw new Error(`Leyendo complementos de pago: ${errComps.message}`);
  const comps = ((compsRaw ?? []) as Array<Record<string, any>>).filter((c) => {
    const status = String(c.status ?? '').toLowerCase();
    return status !== 'rejected' && status !== 'superseded';
  });

  const compIds = comps.map((c) => String(c.id));
  let aplicacionesPpd: Array<Record<string, any>> = [];
  for (let i = 0; i < compIds.length; i += 150) {
    const lote = compIds.slice(i, i + 150);
    const { data, error } = await sb
      .from('payment_complement_documents')
      .select(
        'id, payment_complement_id, cfdi_document_id, related_cfdi_uuid, partiality_number, ' +
          'imp_saldo_ant, imp_pagado, imp_saldo_insoluto, moneda_dr, tipo_cambio_dr'
      )
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .in('payment_complement_id', lote);
    if (error) throw new Error(`Leyendo aplicaciones de pago PPD: ${error.message}`);
    aplicacionesPpd.push(...((data ?? []) as Array<Record<string, any>>));
  }

  const idsPeriodo = new Set(docs.map((d) => String(d.id)));
  const idsFacturaPpd = [
    ...new Set(
      aplicacionesPpd
        .map((a) => String(a.cfdi_document_id ?? ''))
        .filter((id) => id.length > 0)
    ),
  ];
  const idsFacturaExtra = idsFacturaPpd.filter((id) => !idsPeriodo.has(id));
  const docsPpd: Array<Record<string, any>> = [];
  for (let i = 0; i < idsFacturaExtra.length; i += 150) {
    const lote = idsFacturaExtra.slice(i, i + 150);
    const { data, error } = await sb
      .from('cfdi_documents')
      .select(SELECT_DOC)
      .eq('organization_id', params.organizationId)
      .eq('legal_entity_id', params.legalEntityId)
      .eq('receiver_rfc', String(entidad.rfc))
      .in('id', lote);
    if (error) throw new Error(`Leyendo facturas PPD pagadas: ${error.message}`);
    docsPpd.push(...((data ?? []) as Array<Record<string, any>>));
  }
  const docsPorId = new Map(
    [...docs, ...docsPpd].map((d) => [String(d.id), d] as const)
  );

  const idsConceptos = [
    ...new Set([...docs.map((d) => String(d.id)), ...docsPpd.map((d) => String(d.id))]),
  ];
  const conceptos: Array<Record<string, any>> = [];
  for (let i = 0; i < idsConceptos.length; i += 150) {
    const lote = idsConceptos.slice(i, i + 150);
    const { data, error } = await sb
      .from('cfdi_conceptos')
      .select(
        'cfdi_document_id, numero, clave_prodserv, descripcion_cfdi, importe, iva_importe, ' +
          'naturaleza_confirmada, clasificacion_naturaleza'
      )
      .in('cfdi_document_id', lote)
      .order('numero', { ascending: true });
    if (error) throw new Error(`Leyendo conceptos de los CFDI: ${error.message}`);
    conceptos.push(...((data ?? []) as Array<Record<string, any>>));
  }

  const claves = [...new Set(conceptos.map((c) => String(c.clave_prodserv ?? '')))].filter(Boolean);
  const [catalogo, clasificaciones] = claves.length > 0
    ? await Promise.all([consultarCatalogo(claves), consultarClasificaciones(claves)])
    : [new Map(), new Map()];

  const conceptosPorCfdi = new Map<string, ConceptoRetencionPeriodo[]>();
  for (const c of conceptos) {
    const clave = String(c.clave_prodserv ?? '');
    const descripcion = String(c.descripcion_cfdi ?? '');
    const clasificado = clasificarConcepto(
      { clave_prodserv: clave, descripcion },
      catalogo,
      clasificaciones,
      (c.naturaleza_confirmada as Naturaleza | null) ?? undefined
    );
    const naturaleza = (c.naturaleza_confirmada ??
      c.clasificacion_naturaleza ??
      clasificado.naturaleza) as Naturaleza;
    const cfdiId = String(c.cfdi_document_id);
    const lista = conceptosPorCfdi.get(cfdiId) ?? [];
    lista.push({
      numero: Number(c.numero ?? 0),
      claveProdServ: clave,
      descripcion,
      importeCentavos: aCentavos(c.importe as number | string | null),
      ivaCentavos: aCentavos(c.iva_importe as number | string | null),
      naturaleza,
    });
    conceptosPorCfdi.set(cfdiId, lista);
  }

  const { data: reglas, error: errReglas } = await sb.from('sat_reglas_retencion').select('*');
  if (errReglas) throw new Error(`Leyendo reglas de retención: ${errReglas.message}`);

  const documentos: CfdiRetencionPeriodo[] = (docs ?? []).map((d) => ({
    id: String(d.id),
    uuid: String(d.uuid),
    tipo: String(d.cfdi_type),
    estatusSat: String(d.sat_status),
    fecha: String(d.issue_date),
    emisorRfc: String(d.issuer_rfc),
    emisorNombre: String(d.issuer_name),
    emisorRegimen: d.issuer_tax_regime ? String(d.issuer_tax_regime) : null,
    receptorRfc: String(d.receiver_rfc),
    subtotalCentavos: aCentavos(d.subtotal_amount),
    ivaCentavos: aCentavos(d.iva_amount),
    retIsrCentavos: aCentavos(d.ret_isr),
    retIvaCentavos: aCentavos(d.ret_iva),
    metodoPago: d.payment_method ? String(d.payment_method).trim().toUpperCase() : null,
    relacionados: relacionadosPorUuid.get(String(d.uuid).toUpperCase()) ?? [],
    conceptos: conceptosPorCfdi.get(String(d.id)) ?? [],
  }));

  const complementosPorId = new Map(comps.map((c) => [String(c.id), c] as const));
  const pagosPpd: PagoPpdRetencionPeriodo[] = [];
  for (const aplicacion of aplicacionesPpd) {
    const complemento = complementosPorId.get(String(aplicacion.payment_complement_id));
    const factura = docsPorId.get(String(aplicacion.cfdi_document_id ?? ''));
    if (!complemento || !factura) continue;
    if (String(factura.cfdi_type) !== 'I' || !esVigente(String(factura.sat_status))) continue;
    if (
      String(factura.receiver_rfc ?? '').trim().toUpperCase() !==
      String(entidad.rfc ?? '').trim().toUpperCase()
    ) {
      continue;
    }
    const metodoFactura = String(factura.payment_method ?? '').trim().toUpperCase();
    if (metodoFactura && metodoFactura !== 'PPD') continue;

    const cfdiUuid = String(factura.uuid).toUpperCase();
    const parcialidad = Number(aplicacion.partiality_number ?? 0);
    const encontrado = buscarPagoDocto(complemento.raw_data, cfdiUuid, parcialidad);
    const pagoRaw = encontrado?.pago ?? null;
    const doctoRaw = encontrado?.docto ?? null;
    const fechaPagoRaw = pagoRaw?.fecha_pago ?? complemento.payment_date;
    const fechaPagoDate = new Date(String(fechaPagoRaw ?? ''));
    if (Number.isNaN(fechaPagoDate.getTime())) continue;
    const fechaPago = fechaPagoDate.toISOString();
    if (fechaPago < inicio || fechaPago >= fin) continue;

    const advertencias: string[] = [];
    if (!metodoFactura) {
      advertencias.push(
        'El CFDI no tiene método de pago capturado; se analiza como PPD porque tiene REP.'
      );
    }
    if (!encontrado) {
      advertencias.push(
        'No se encontró el DoctoRelacionado dentro del REP; se usan los saldos persistidos ' +
          'y la retención queda por verificar.'
      );
    }
    const impPagadoCentavos = aCentavos(
      doctoRaw?.imp_pagado ?? aplicacion.imp_pagado
    );
    const saldoAntCentavos = aCentavos(
      doctoRaw?.imp_saldo_ant ?? aplicacion.imp_saldo_ant
    );
    const saldoInsolutoCentavos = aCentavos(
      doctoRaw?.imp_saldo_insoluto ?? aplicacion.imp_saldo_insoluto
    );
    const ret = resolverRetencionPpd({
      pagoRaw,
      doctoRaw,
      factura,
      impPagadoCentavos,
      saldoInsolutoCentavos,
    });
    advertencias.push(...ret.advertencias);

    const moneda = normalizarMoneda(
      doctoRaw?.moneda_dr ?? aplicacion.moneda_dr ?? factura.currency
    );
    const monedaPago = normalizarMoneda(pagoRaw?.moneda ?? complemento.currency);
    if (moneda !== 'MXN' || monedaPago !== 'MXN') {
      advertencias.push(
        `Pago en ${monedaPago} / factura en ${moneda}: el cálculo de retención PPD sólo ` +
          'está soportado en MXN. Requiere revisión manual.'
      );
    }

    pagosPpd.push({
      id: String(aplicacion.id),
      uuid: String(complemento.uuid ?? ''),
      cfdiId: String(factura.id),
      cfdiUuid,
      fechaPago,
      emisorRfc: String(factura.issuer_rfc ?? ''),
      emisorNombre: String(factura.issuer_name ?? ''),
      emisorRegimen: factura.issuer_tax_regime
        ? String(factura.issuer_tax_regime)
        : null,
      receptorRfc: String(factura.receiver_rfc ?? ''),
      numeroParcialidad: parcialidad,
      impPagadoCentavos,
      saldoAntCentavos,
      saldoInsolutoCentavos,
      subtotalFacturaCentavos: aCentavos(factura.subtotal_amount),
      ivaFacturaCentavos: aCentavos(factura.iva_amount),
      moneda,
      monedaPago,
      origenRetencion: ret.origenRetencion,
      retIsrCentavos: ret.retIsrCentavos,
      retIvaCentavos: ret.retIvaCentavos,
      conceptos: conceptosPorCfdi.get(String(factura.id)) ?? [],
      advertencias: [...new Set(advertencias)],
    });
  }

  const analisis = analizarRetenciones(
    documentos,
    (reglas ?? []) as ReglaRetencion[],
    pagosPpd
  );
  return {
    ...analisis,
    periodo: `${params.anio}-${String(params.mes).padStart(2, '0')}`,
    rfc: String(entidad.rfc),
  };
}

function estadoGlobal(checks: CheckConsistenciaDiot[]): ConsistenciaDiot['estado'] {
  if (checks.some((c) => c.estado === 'error')) return 'error';
  if (checks.some((c) => c.estado === 'advertencia')) return 'advertencia';
  return 'consistente';
}

/**
 * Replica el neteo de la DIOT: ingreso suma, nota de crédito con relación resta;
 * el resultado se acota a cero por proveedor. No supone relaciones que no existen.
 */
function retencionNetaDiot(
  documentos: ResultadoRetencionDocumento[],
  impuesto: ImpuestoRetencion
): number {
  const porRfc = new Map<string, number>();
  for (const d of documentos) {
    if (!esVigente(d.estatusSat)) continue;
    let signo = 0;
    if (d.tipo === 'I') signo = 1;
    else if (d.tipo === 'E' && d.relacionados.length > 0) signo = -1;
    else continue;
    const monto = impuesto === 'IVA' ? d.retIvaCentavos : d.retIsrCentavos;
    const rfc = d.emisorRfc.trim().toUpperCase();
    porRfc.set(rfc, (porRfc.get(rfc) ?? 0) + signo * Math.max(0, monto));
  }
  return [...porRfc.values()].reduce((n, valor) => n + Math.max(0, valor), 0);
}

/** Retención declarada en pagos PPD: suma sin netear notas (el REP no las aporta). */
function retencionNetaPagosPpd(
  pagos: ResultadoRetencionPagoPpd[],
  impuesto: ImpuestoRetencion
): number {
  return pagos.reduce(
    (n, p) => n + Math.max(0, impuesto === 'IVA' ? p.retIvaCentavos : p.retIsrCentavos),
    0
  );
}

/**
 * Consistencia DIOT ↔ retenciones.
 *
 * Comprueba cuatro cosas que un contador revisa a mano:
 *  1. que el campo 48 de la DIOT coincida con el IVA retenido de los CFDI;
 *  2. que el ISR retenido esté fuera del layout y controlado en su obligación;
 *  3. que lo retenido en los CFDI coincida con lo que exigen las reglas;
 *  4. que las obligaciones de retenciones no estén en «no aplica» si hay retención.
 */
export function evaluarConsistenciaDiot(entrada: {
  documentos: ResultadoRetencionDocumento[];
  /** Pagos PPD del período: su retención también se declara en campo 48. */
  pagosPpd?: ResultadoRetencionPagoPpd[];
  resumen: ResumenRetenciones;
  filasDiot: FilaDiot[];
  resumenDiot: { proveedores: number; retIva: number; retIsr: number };
  obligaciones?: ObligacionRetencionResumen[];
  toleranciaCentavos?: number;
}): ConsistenciaDiot {
  const tolerancia = entrada.toleranciaCentavos ?? TOLERANCIA_CENTAVOS;
  const checks: CheckConsistenciaDiot[] = [];
  const declaradoIva =
    retencionNetaDiot(entrada.documentos, 'IVA') +
    retencionNetaPagosPpd(entrada.pagosPpd ?? [], 'IVA');
  const declaradoIsr =
    retencionNetaDiot(entrada.documentos, 'ISR') +
    retencionNetaPagosPpd(entrada.pagosPpd ?? [], 'ISR');
  const diotIva = aCentavos(entrada.resumenDiot.retIva);
  const diotIsr = aCentavos(entrada.resumenDiot.retIsr);
  const hayPpdIndeterminado = entrada.resumen.pagosPpdIndeterminados > 0;
  // El layout redondea por proveedor a pesos enteros: la suma puede diferir hasta
  // medio peso por fila. No se confunde ese redondeo con una retención faltante.
  const toleranciaRedondeo = Math.max(tolerancia, entrada.filasDiot.length * 50 + 1);

  if (entrada.filasDiot.length === 0) {
    checks.push({
      codigo: 'DIOT-CAMPO-48',
      titulo: 'Campo 48 de la DIOT',
      estado: 'advertencia',
      detalle:
        'No hay filas de DIOT en el período. No se puede comprobar el IVA retenido del campo 48.',
      diotCentavos: diotIva,
      declaradoCentavos: declaradoIva,
      diferenciaCentavos: diotIva - declaradoIva,
    });
  } else {
    const diferencia = diotIva - declaradoIva;
    checks.push({
      codigo: 'DIOT-CAMPO-48',
      titulo: 'Campo 48 de la DIOT',
      estado: Math.abs(diferencia) <= toleranciaRedondeo ? 'ok' : 'advertencia',
      detalle:
        Math.abs(diferencia) <= toleranciaRedondeo
          ? `El IVA retenido del campo 48 coincide con los CFDI y pagos PPD incluidos (${entrada.filasDiot.length} proveedor(es)).`
          : `El campo 48 difiere del IVA retenido en CFDI/REP por ${deCentavos(Math.abs(diferencia)).toFixed(2)}. ` +
            'Puede ser una nota de crédito sin relación o una exclusión del generador.',
      diotCentavos: diotIva,
      declaradoCentavos: declaradoIva,
      diferenciaCentavos: diferencia,
    });
  }

  const esperadoIva = entrada.resumen.esperadoIvaCentavos;
  const esperadoIsr = entrada.resumen.esperadoIsrCentavos;
  const diferenciaIva = esperadoIva - declaradoIva;
  const diferenciaIsr = esperadoIsr - declaradoIsr;

  checks.push({
    codigo: 'RET-IVA-DECLARADO',
    titulo: 'IVA retenido en CFDI y pagos PPD',
    estado:
      Math.abs(diferenciaIva) <= tolerancia
        ? 'ok'
        : diferenciaIva > 0 && !hayPpdIndeterminado
          ? 'error'
          : 'advertencia',
    detalle:
      Math.abs(diferenciaIva) <= tolerancia
        ? 'Lo retenido en CFDI y pagos PPD coincide con la regla de 2/3 de IVA.'
        : diferenciaIva > 0
          ? `Faltan ${deCentavos(diferenciaIva).toFixed(2)} de IVA retenido frente a la regla de 2/3. ` +
            (hayPpdIndeterminado
              ? `Hay ${entrada.resumen.pagosPpdIndeterminados} pago(s) PPD sin retención identificable: reimporta el REP antes de afirmar la omisión.`
              : 'La DIOT reflejará esa omisión en el campo 48.')
          : `Hay ${deCentavos(Math.abs(diferenciaIva)).toFixed(2)} de IVA retenido en exceso. Revisa la base o la tasa.`,
    esperadoCentavos: esperadoIva,
    declaradoCentavos: declaradoIva,
    diferenciaCentavos: diferenciaIva,
  });

  checks.push({
    codigo: 'RET-ISR-DECLARADO',
    titulo: 'ISR retenido en CFDI y pagos PPD',
    estado:
      Math.abs(diferenciaIsr) <= tolerancia
        ? 'ok'
        : diferenciaIsr > 0 && !hayPpdIndeterminado
          ? 'error'
          : 'advertencia',
    detalle:
      Math.abs(diferenciaIsr) <= tolerancia
        ? 'Lo retenido en CFDI y pagos PPD coincide con la regla de ISR aplicable.'
        : diferenciaIsr > 0
          ? `Faltan ${deCentavos(diferenciaIsr).toFixed(2)} de ISR retenido. No se compensa con la DIOT: ` +
            (hayPpdIndeterminado
              ? `hay ${entrada.resumen.pagosPpdIndeterminados} pago(s) PPD sin retención identificable; reimporta el REP antes de afirmar la omisión.`
              : 'debe corregirse en el CFDI o regularizarse en retenciones de ISR.')
          : `Hay ${deCentavos(Math.abs(diferenciaIsr)).toFixed(2)} de ISR retenido en exceso.`,
    esperadoCentavos: esperadoIsr,
    declaradoCentavos: declaradoIsr,
    diferenciaCentavos: diferenciaIsr,
  });

  const obligacionIva = entrada.obligaciones?.find((o) => o.key === 'retenciones_iva');
  const obligacionIsr = entrada.obligaciones?.find((o) => o.key === 'retenciones_isr');

  const checkObligacion = (
    codigo: string,
    titulo: string,
    obligacion: ObligacionRetencionResumen | undefined,
    esperado: number,
    declarado: number
  ): CheckConsistenciaDiot => {
    if (!obligacion) {
      return {
        codigo,
        titulo,
        estado: esperado > 0 || declarado > 0 ? 'advertencia' : 'ok',
        detalle:
          esperado > 0 || declarado > 0
            ? 'No existe la obligación de retenciones del período: no hay dónde controlar el importe.'
            : 'Sin retenciones detectadas: no hay importe que controlar en la obligación.',
        esperadoCentavos: esperado,
        declaradoCentavos: declarado,
      };
    }
    if (obligacion.status === 'no_aplica' && (esperado > 0 || declarado > 0)) {
      return {
        codigo,
        titulo,
        estado: hayPpdIndeterminado ? 'advertencia' : 'error',
        detalle:
          'La obligación está marcada «no aplica», pero el período sí tiene retenciones. ' +
          (hayPpdIndeterminado
            ? `Hay ${entrada.resumen.pagosPpdIndeterminados} pago(s) PPD sin retención identificable: reimporta el REP antes de reabrir o corregir.`
            : 'Reábrela o corrige la causa.'),
        esperadoCentavos: esperado,
        declaradoCentavos: declarado,
      };
    }
    if (obligacion.status === 'no_aplica') {
      return {
        codigo,
        titulo,
        estado: 'ok',
        detalle:
          'La obligación está en «no aplica» y el período no tiene retenciones detectadas. Coherente.',
        esperadoCentavos: esperado,
        declaradoCentavos: declarado,
      };
    }
    if (obligacion.calculatedAmountCentavos === null) {
      return {
        codigo,
        titulo,
        estado: esperado > 0 ? 'advertencia' : 'ok',
        detalle:
          esperado > 0
            ? 'La obligación no tiene importe calculado. Usa «Sugerir retenciones» en Obligaciones.'
            : 'La obligación no tiene importe calculado y no se detectaron retenciones.',
        esperadoCentavos: esperado,
        declaradoCentavos: declarado,
      };
    }
    const diferencia = obligacion.calculatedAmountCentavos - esperado;
    return {
      codigo,
      titulo,
      estado: Math.abs(diferencia) <= tolerancia ? 'ok' : 'advertencia',
      detalle:
        Math.abs(diferencia) <= tolerancia
          ? 'El importe registrado en la obligación coincide con el cálculo sugerido.'
          : `La obligación registra ${deCentavos(obligacion.calculatedAmountCentavos).toFixed(2)} y el motor ` +
            `sugiere ${deCentavos(esperado).toFixed(2)}. Recalcula o documenta el ajuste.`,
      esperadoCentavos: esperado,
      declaradoCentavos: obligacion.calculatedAmountCentavos,
      diferenciaCentavos: diferencia,
    };
  };

  checks.push(
    checkObligacion(
      'RET-IVA-OBLIGACION',
      'Obligación de retenciones de IVA',
      obligacionIva,
      esperadoIva,
      declaradoIva
    )
  );
  checks.push(
    checkObligacion(
      'RET-ISR-OBLIGACION',
      'Obligación de retenciones de ISR',
      obligacionIsr,
      esperadoIsr,
      declaradoIsr
    )
  );

  const estadoIsrFuera =
    Math.abs(diotIsr - declaradoIsr) <= toleranciaRedondeo ? 'ok' : 'advertencia';
  checks.push({
    codigo: 'DIOT-ISR-FUERA',
    titulo: 'ISR retenido fuera de la DIOT',
    estado: estadoIsrFuera,
    detalle:
      declaradoIsr > 0
        ? `Se detectaron ${deCentavos(declaradoIsr).toFixed(2)} de ISR retenido. No se escribe en el layout: ` +
          'se controla en la obligación de retenciones de ISR.'
        : 'No hay ISR retenido en el período.',
    diotCentavos: diotIsr,
    declaradoCentavos: declaradoIsr,
    diferenciaCentavos: diotIsr - declaradoIsr,
  });

  if (
    entrada.resumen.requierenRevision > 0 ||
    entrada.resumen.pagosPpdRequierenRevision > 0
  ) {
    checks.push({
      codigo: 'RET-CLASIFICACION',
      titulo: 'Conceptos por clasificar',
      estado: 'advertencia',
      detalle:
        `${entrada.resumen.requierenRevision} CFDI y ${entrada.resumen.pagosPpdRequierenRevision} pago(s) PPD ` +
        'tienen conceptos sin clasificación, reglas en borrador o retención no identificable. ' +
        'Esos importes se muestran como observados, no como obligación.',
    });
  }

  return { estado: estadoGlobal(checks), checks };
}

/**
 * Persiste el importe sugerido de retenciones en `tax_obligations` con evidencia
 * en la cadena de auditoría. Igual que en IVA/ISR, si la auditoría falla no se
 * actualiza la obligación.
 */
export async function persistirRetencionesSugeridas(entrada: {
  organizationId: string;
  legalEntityId: string;
  obligationId: string;
  actorId: string;
  impuesto: ImpuestoRetencion;
  analisis: AnalisisRetenciones;
  importeCentavos: number;
  ajustadoPorContador?: boolean;
}): Promise<{ ok: true; currentHash: string; importe: string }> {
  const sb = getSupabase();
  const { data: obligacion, error: errObligacion } = await sb
    .from('tax_obligations')
    .select('id, obligation_key, period_year, period_month, status, organization_id, legal_entity_id')
    .eq('id', entrada.obligationId)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .maybeSingle();
  if (errObligacion) throw new Error(`Leyendo la obligación: ${errObligacion.message}`);
  if (!obligacion) throw new Error('La obligación no existe o no pertenece a la empresa activa.');

  const status = String(obligacion.status);
  if (status !== 'pendiente' && status !== 'calculada') {
    throw new Error(
      `La obligación está en «${status}»: reábrela para recalcular con evidencia nueva.`
    );
  }

  const keyEsperada = entrada.impuesto === 'IVA' ? 'retenciones_iva' : 'retenciones_isr';
  if (String(obligacion.obligation_key) !== keyEsperada) {
    throw new Error(
      `La obligación no corresponde a ${keyEsperada}: se recibió ${String(obligacion.obligation_key)}.`
    );
  }

  const periodo = `${obligacion.period_year}-${String(obligacion.period_month).padStart(2, '0')}`;
  const esIva = entrada.impuesto === 'IVA';
  const esperado = esIva
    ? entrada.analisis.resumen.esperadoIvaCentavos
    : entrada.analisis.resumen.esperadoIsrCentavos;
  const declarado = esIva
    ? entrada.analisis.resumen.declaradoIvaCentavos
    : entrada.analisis.resumen.declaradoIsrCentavos;
  const faltante = esIva
    ? entrada.analisis.resumen.faltanteIvaCentavos
    : entrada.analisis.resumen.faltanteIsrCentavos;
  const exceso = esIva
    ? entrada.analisis.resumen.excesoIvaCentavos
    : entrada.analisis.resumen.excesoIsrCentavos;
  const observado = esIva
    ? entrada.analisis.resumen.observadoIvaCentavos
    : entrada.analisis.resumen.observadoIsrCentavos;

  const documentos = entrada.analisis.documentos
    .filter(
      (d) =>
        d.incluido &&
        (esIva
          ? d.baseServiciosCentavos > 0 || d.retIvaCentavos !== 0 || d.esperadoIvaCentavos !== 0
          : d.baseServiciosCentavos > 0 || d.retIsrCentavos !== 0 || d.esperadoIsrCentavos !== 0)
    )
    .map((d) => ({
      uuid: d.uuid,
      emisor_rfc: d.emisorRfc,
      emisor_nombre: d.emisorNombre,
      emisor_regimen: d.emisorRegimen,
      metodo_pago: d.metodoPago,
      retencion_diferida: d.retencionDiferida,
      base_servicios_centavos: d.baseServiciosCentavos,
      esperado_centavos: esIva ? d.esperadoIvaCentavos : d.esperadoIsrCentavos,
      declarado_centavos: esIva ? d.retIvaCentavos : d.retIsrCentavos,
      estado: esIva ? d.estadoIva : d.estadoIsr,
      reglas: d.reglas,
    }));

  const pagosPpd = entrada.analisis.pagosPpd
    .filter(
      (p) =>
        p.incluido &&
        (esIva
          ? p.baseServiciosCentavos > 0 || p.retIvaCentavos !== 0 || p.esperadoIvaCentavos !== 0
          : p.baseServiciosCentavos > 0 || p.retIsrCentavos !== 0 || p.esperadoIsrCentavos !== 0)
    )
    .map((p) => ({
      uuid: p.uuid,
      cfdi_uuid: p.cfdiUuid,
      fecha_pago: p.fechaPago,
      emisor_rfc: p.emisorRfc,
      emisor_nombre: p.emisorNombre,
      emisor_regimen: p.emisorRegimen,
      parcialidad: p.numeroParcialidad,
      importe_pagado_centavos: p.impPagadoCentavos,
      base_servicios_centavos: p.baseServiciosCentavos,
      esperado_centavos: esIva ? p.esperadoIvaCentavos : p.esperadoIsrCentavos,
      declarado_centavos: esIva ? p.retIvaCentavos : p.retIsrCentavos,
      estado: esIva ? p.estadoIva : p.estadoIsr,
      origen_retencion: p.origenRetencion,
      reglas: p.reglas,
    }));

  const payload = {
    tipo: 'retenciones',
    version: 'retenciones-v2',
    obligacion_id: entrada.obligationId,
    obligation_key: String(obligacion.obligation_key),
    periodo,
    impuesto: entrada.impuesto,
    importe_centavos: Math.round(entrada.importeCentavos),
    importe: centavosANumeric(entrada.importeCentavos),
    componentes: {
      esperado_centavos: esperado,
      declarado_centavos: declarado,
      diferencia_centavos: esperado - declarado,
      faltante_centavos: faltante,
      exceso_centavos: exceso,
      observado_centavos: observado,
      documentos,
      pagos_ppd: pagosPpd,
    },
    advertencias: entrada.analisis.resumen.advertencias,
    ajustado_por_contador: Boolean(entrada.ajustadoPorContador),
    hash_analisis: entrada.analisis.hash,
  };

  const { data: ultimo, error: errUltimo } = await sb
    .from('audit_events')
    .select('current_hash')
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1);
  if (errUltimo) throw new Error(`Leyendo la cadena de auditoría: ${errUltimo.message}`);
  const previousHash = String(ultimo?.[0]?.current_hash ?? GENESIS_HASH);

  const eventType =
    status === 'calculada' ? 'tax_calculation_recalculated' : 'tax_calculation_registered';
  const auditoria = await persistAuditEvent({
    organizationId: entrada.organizationId,
    legalEntityId: entrada.legalEntityId,
    eventType,
    actorId: entrada.actorId,
    previousHash,
    payload: payload as unknown as Record<string, unknown>,
    entityType: 'tax_obligation',
    entityId: entrada.obligationId,
  });
  if (!auditoria.ok) {
    throw new Error(
      `No se pudo registrar la evidencia del cálculo: ${auditoria.error ?? 'error desconocido'}`
    );
  }

  const importe = centavosANumeric(entrada.importeCentavos);
  const { error: errUpdate } = await sb
    .from('tax_obligations')
    .update({
      status: 'calculada',
      calculated_amount: importe,
      calculation_hash: entrada.analisis.hash,
      calculation_inputs: payload,
      calculated_at: new Date().toISOString(),
      calculation_stale: false,
    })
    .eq('id', entrada.obligationId)
    .eq('organization_id', entrada.organizationId)
    .eq('legal_entity_id', entrada.legalEntityId);
  if (errUpdate) throw new Error(`Actualizando la obligación: ${errUpdate.message}`);

  return { ok: true, currentHash: String(auditoria.currentHash ?? ''), importe };
}
