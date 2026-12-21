/**
 * KONTIA — Validación de Forma de Pago y Método de Pago
 * ---------------------------------------------------------------------------
 * POR QUÉ SE VALIDA
 *
 * `cfdi_documents.payment_form` y `payment_method` se guardaban como texto libre. El
 * importador copiaba lo que dijera el XML. Nada comprobaba que:
 *
 *   · «03» exista en el catálogo `c_FormaPago` del SAT,
 *   · un PUE traiga forma de pago (es obligatoria),
 *   · un PPD NO traiga forma de pago concreta (se define hasta que se paga),
 *   · el complemento de pago (REP) traiga una `FormaDePagoP` válida,
 *   · el saldo insoluto del REP cuadre con saldo anterior − pagado.
 *
 * Son datos que el SAT valida al recibir el CFDI, pero que un XML ya emitido puede
 * traer mal, y que al conciliar o deducir importan: un PPD con forma de pago es una
 * factura que declara algo que no puede saber todavía.
 *
 * REGLAS (Anexo 20 del CFDI 4.0)
 *
 *   MetodoPago   obligatorio en I y E; no aplica en P, N ni T.
 *   FormaPago    obligatoria cuando MetodoPago = PUE.
 *                No debe registrarse cuando MetodoPago = PPD (o ir «99 Por definir»).
 *   FormaDePagoP obligatoria en el REP; aplica al pago ya realizado.
 *
 * Las funciones son PURAS: reciben los catálogos ya cargados para poder probarlas sin
 * base de datos.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export type SeveridadPago = 'error' | 'advertencia';

export interface CatalogosPago {
  formas: Set<string>;
  metodos: Set<string>;
}

export interface HallazgoPago {
  regla: string;
  severidad: SeveridadPago;
  motivo: string;
  fundamento: string;
}

export const FUNDAMENTO_PAGO = {
  catalogo:
    'Art. 29-A del CFF — el comprobante debe consignar la forma y el método de pago ' +
    'conforme a los catálogos del Anexo 20 del CFDI 4.0 (`c_FormaPago`, `c_MetodoPago`).',
  consistencia:
    'Anexo 20 del CFDI 4.0 — la forma de pago es obligatoria cuando el método es PUE y ' +
    'no debe registrarse cuando el método es PPD (se conoce hasta la liquidación).',
  rep:
    'Anexo 20 del CFDI 4.0 (Complemento de Pago) — `FormaDePagoP` es obligatoria y debe ' +
    'corresponder al catálogo `c_FormaPago`; el saldo insoluto debe ser el saldo anterior ' +
    'menos el importe pagado.',
} as const;

/** Claves que en el CFDI nunca son una forma de pago concreta. */
const POR_DEFINIR = '99';

/** Carga los catálogos oficiales una vez por corrida. */
export async function cargarCatalogosPago(): Promise<CatalogosPago> {
  const sb = getSupabase();
  const [formas, metodos] = await Promise.all([
    sb.from('sat_forma_pago').select('clave'),
    sb.from('sat_metodo_pago').select('clave'),
  ]);
  const formasSet = new Set<string>();
  for (const f of formas.data ?? []) formasSet.add(String(f.clave).trim());
  const metodosSet = new Set<string>();
  for (const m of metodos.data ?? []) metodosSet.add(String(m.clave).trim().toUpperCase());

  // Si el catálogo no se pudo leer, se devuelven conjuntos vacíos y quien valide debe
  // tratarlo como «no hay catálogo» en lugar de marcar todo como inválido.
  return { formas: formasSet, metodos: metodosSet };
}

/**
 * Valida método y forma de pago de un CFDI.
 *
 * @param catalogos si vienen vacíos (catálogo no disponible), las comprobaciones de
 * existencia se omiten: no se puede afirmar que una clave es inválida sin el catálogo.
 * La consistencia PUE/PPD sí se valida siempre, porque no depende del catálogo.
 */
export function validarMetodoYForma(
  cfdi: {
    cfdi_type: string;
    payment_method?: string | null;
    payment_form?: string | null;
  },
  catalogos: CatalogosPago
): HallazgoPago[] {
  const hallazgos: HallazgoPago[] = [];
  const tipo = (cfdi.cfdi_type ?? '').trim().toUpperCase();
  const metodo = (cfdi.payment_method ?? '').trim().toUpperCase();
  const forma = (cfdi.payment_form ?? '').trim();

  const tieneCatalogoFormas = catalogos.formas.size > 0;
  const tieneCatalogoMetodos = catalogos.metodos.size > 0;

  // Tipo P/N/T: método y forma no aplican.
  if (tipo === 'P' || tipo === 'N' || tipo === 'T') {
    if (metodo || forma) {
      hallazgos.push({
        regla: 'PAGO-NO-APLICA',
        severidad: 'advertencia',
        motivo:
          `El CFDI tipo «${tipo}» no debe registrar método ni forma de pago, y trae ` +
          `método «${metodo || '(vacío)'}» y forma «${forma || '(vacía)'}».`,
        fundamento: FUNDAMENTO_PAGO.consistencia,
      });
    }
    return hallazgos;
  }

  // I y E: el método es obligatorio.
  if (!metodo) {
    hallazgos.push({
      regla: 'PAGO-METODO-FALTANTE',
      severidad: 'error',
      motivo:
        'El CFDI es de tipo ingreso/egreso y no declara `MetodoPago`. Sin él no se sabe ' +
        'si es PUE o PPD, y la conciliación no puede decidir si falta un complemento de pago.',
      fundamento: FUNDAMENTO_PAGO.catalogo,
    });
  } else if (tieneCatalogoMetodos && !catalogos.metodos.has(metodo)) {
    hallazgos.push({
      regla: 'PAGO-METODO-INVALIDO',
      severidad: 'error',
      motivo:
        `\`MetodoPago\` «${metodo}» no existe en el catálogo del SAT. Los válidos son ` +
        'PUE y PPD.',
      fundamento: FUNDAMENTO_PAGO.catalogo,
    });
  }

  // Existencia en el catálogo de formas (sólo si hay catálogo cargado).
  if (forma && tieneCatalogoFormas && !catalogos.formas.has(forma)) {
    hallazgos.push({
      regla: 'PAGO-FORMA-INVALIDA',
      severidad: 'error',
      motivo:
        `\`FormaPago\` «${forma}» no existe en el catálogo \`c_FormaPago\` del SAT.`,
      fundamento: FUNDAMENTO_PAGO.catalogo,
    });
  }

  // Consistencia con el método.
  if (metodo === 'PUE') {
    if (!forma) {
      hallazgos.push({
        regla: 'PAGO-FORMA-FALTANTE',
        severidad: 'error',
        motivo:
          'El CFDI es PUE (pago en una sola exhibición) y no declara `FormaPago`. ' +
          'En PUE la forma de pago es obligatoria: el pago ya ocurrió.',
        fundamento: FUNDAMENTO_PAGO.consistencia,
      });
    } else if (forma === POR_DEFINIR) {
      hallazgos.push({
        regla: 'PAGO-FORMA-POR-DEFINIR-EN-PUE',
        severidad: 'advertencia',
        motivo:
          'El CFDI es PUE y declara `FormaPago` «99 Por definir». En una sola exhibición ' +
          'la forma de pago ya se conoce y el SAT espera una clave concreta.',
        fundamento: FUNDAMENTO_PAGO.consistencia,
      });
    }
  }

  if (metodo === 'PPD' && forma && forma !== POR_DEFINIR) {
    hallazgos.push({
      regla: 'PAGO-FORMA-EN-PPD',
      severidad: 'advertencia',
      motivo:
        `El CFDI es PPD y declara \`FormaPago\` «${forma}». En PPD la forma de pago se ` +
        'conoce hasta la liquidación: el comprobante debe ir sin forma o con «99 Por definir».',
      fundamento: FUNDAMENTO_PAGO.consistencia,
    });
  }

  return hallazgos;
}

/** Una aplicación de pago dentro de un complemento. */
export interface DoctoPagoParaValidar {
  id_documento?: string;
  num_parcialidad: number;
  imp_saldo_ant: number;
  imp_pagado: number;
  imp_saldo_insoluto: number;
}

/**
 * Valida un Complemento de Pago (REP).
 *
 * @param complemento.payment_form `FormaDePagoP` del XML.
 */
export function validarComplementoPago(
  complemento: {
    payment_form: string;
    currency: string;
    tipo_cambio: number;
    doctos: DoctoPagoParaValidar[];
  },
  catalogos: CatalogosPago
): HallazgoPago[] {
  const hallazgos: HallazgoPago[] = [];
  const forma = (complemento.payment_form ?? '').trim();

  if (!forma) {
    hallazgos.push({
      regla: 'PAGO-REP-FORMA-FALTANTE',
      severidad: 'error',
      motivo: 'El complemento de pago no declara `FormaDePagoP`.',
      fundamento: FUNDAMENTO_PAGO.rep,
    });
  } else if (catalogos.formas.size > 0 && !catalogos.formas.has(forma)) {
    hallazgos.push({
      regla: 'PAGO-REP-FORMA-INVALIDA',
      severidad: 'error',
      motivo: `\`FormaDePagoP\` «${forma}» no existe en el catálogo \`c_FormaPago\`.`,
      fundamento: FUNDAMENTO_PAGO.rep,
    });
  } else if (forma === POR_DEFINIR) {
    hallazgos.push({
      regla: 'PAGO-REP-POR-DEFINIR',
      severidad: 'advertencia',
      motivo:
        'El complemento declara `FormaDePagoP` «99 Por definir», pero un complemento de ' +
        'pago documenta un pago ya realizado: se espera una forma concreta.',
      fundamento: FUNDAMENTO_PAGO.rep,
    });
  }

  const moneda = (complemento.currency ?? '').trim().toUpperCase();
  if (
    moneda &&
    moneda !== 'MXN' &&
    (!Number.isFinite(complemento.tipo_cambio) || complemento.tipo_cambio <= 0)
  ) {
    hallazgos.push({
      regla: 'PAGO-REP-TIPO-CAMBIO-FALTANTE',
      severidad: 'error',
      motivo:
        `El complemento está en ${moneda} y no declara un tipo de cambio válido ` +
        `(«${complemento.tipo_cambio}»). Sin él el importe en pesos no se puede determinar.`,
      fundamento: FUNDAMENTO_PAGO.rep,
    });
  } else if (
    moneda === 'MXN' &&
    Number.isFinite(complemento.tipo_cambio) &&
    complemento.tipo_cambio > 0 &&
    Math.abs(complemento.tipo_cambio - 1) > 0.0001
  ) {
    hallazgos.push({
      regla: 'PAGO-REP-TIPO-CAMBIO-MXN',
      severidad: 'advertencia',
      motivo:
        `El complemento está en MXN y declara tipo de cambio ${complemento.tipo_cambio}; ` +
        'para pesos mexicanos corresponde 1.',
      fundamento: FUNDAMENTO_PAGO.rep,
    });
  }

  const llavesVistas = new Set<string>();
  for (const docto of complemento.doctos) {
    if (docto.id_documento !== undefined) {
      const uuidDocto = docto.id_documento.trim().toUpperCase();
      if (!uuidDocto) {
        hallazgos.push({
          regla: 'PAGO-REP-DOCTO-SIN-UUID',
          severidad: 'error',
          motivo: 'Un documento relacionado del complemento no indica `IdDocumento`.',
          fundamento: FUNDAMENTO_PAGO.rep,
        });
      } else {
        const llave = `${uuidDocto}#${docto.num_parcialidad}`;
        if (llavesVistas.has(llave)) {
          hallazgos.push({
            regla: 'PAGO-REP-DOCTO-PARCIALIDAD-DUPLICADA',
            severidad: 'advertencia',
            motivo:
              `El documento ${uuidDocto} repite la parcialidad ${docto.num_parcialidad} ` +
              'dentro del complemento; verifica si el emisor partió el pago.',
            fundamento: FUNDAMENTO_PAGO.rep,
          });
        }
        llavesVistas.add(llave);
      }
    }

    if (
      !Number.isFinite(docto.num_parcialidad) ||
      !Number.isInteger(docto.num_parcialidad) ||
      docto.num_parcialidad < 1
    ) {
      hallazgos.push({
        regla: 'PAGO-REP-PARCIALIDAD-INVALIDA',
        severidad: 'error',
        motivo: `\`NumParcialidad\` debe ser un entero mayor o igual a 1 y llegó «${docto.num_parcialidad}».`,
        fundamento: FUNDAMENTO_PAGO.rep,
      });
    }

    const saldoAntValido = Number.isFinite(docto.imp_saldo_ant);
    const pagadoValido = Number.isFinite(docto.imp_pagado);
    const insolutoValido = Number.isFinite(docto.imp_saldo_insoluto);
    if (!saldoAntValido || !pagadoValido || !insolutoValido) {
      hallazgos.push({
        regla: 'PAGO-REP-MONTO-INVALIDO',
        severidad: 'error',
        motivo: 'Alguno de los importes del documento relacionado no es numérico válido.',
        fundamento: FUNDAMENTO_PAGO.rep,
      });
      continue;
    }

    if (docto.imp_saldo_ant < 0) {
      hallazgos.push({
        regla: 'PAGO-REP-SALDO-ANT-NEGATIVO',
        severidad: 'error',
        motivo: `\`ImpSaldoAnt\` no puede ser negativo (${docto.imp_saldo_ant.toFixed(2)}).`,
        fundamento: FUNDAMENTO_PAGO.rep,
      });
    }

    if (docto.imp_pagado <= 0) {
      hallazgos.push({
        regla: 'PAGO-REP-IMPORTE-INVALIDO',
        severidad: 'error',
        motivo: `\`ImpPagado\` debe ser mayor a cero (${docto.imp_pagado.toFixed(2)}).`,
        fundamento: FUNDAMENTO_PAGO.rep,
      });
    }

    if (docto.imp_saldo_insoluto < 0) {
      hallazgos.push({
        regla: 'PAGO-REP-SALDO-INSOLUTO-NEGATIVO',
        severidad: 'error',
        motivo: `\`ImpSaldoInsoluto\` no puede ser negativo (${docto.imp_saldo_insoluto.toFixed(2)}).`,
        fundamento: FUNDAMENTO_PAGO.rep,
      });
    }

    if (docto.imp_saldo_ant >= 0 && docto.imp_pagado > docto.imp_saldo_ant + 0.01) {
      hallazgos.push({
        regla: 'PAGO-REP-SOBREPAGO',
        severidad: 'error',
        motivo:
          `\`ImpPagado\` (${docto.imp_pagado.toFixed(2)}) excede el saldo anterior ` +
          `(${docto.imp_saldo_ant.toFixed(2)}).`,
        fundamento: FUNDAMENTO_PAGO.rep,
      });
    }

    const esperado = docto.imp_saldo_ant - docto.imp_pagado;
    if (Math.abs(esperado - docto.imp_saldo_insoluto) > 0.01) {
      hallazgos.push({
        regla: 'PAGO-REP-SALDO-INCONSISTENTE',
        severidad: 'error',
        motivo:
          `El saldo insoluto no cuadra: saldo anterior ${docto.imp_saldo_ant.toFixed(2)} − ` +
          `pagado ${docto.imp_pagado.toFixed(2)} = ${esperado.toFixed(2)}, pero el XML ` +
          `declara ${docto.imp_saldo_insoluto.toFixed(2)}.`,
        fundamento: FUNDAMENTO_PAGO.rep,
      });
    }
  }

  return hallazgos;
}

export interface FacturaParaAsignacionPpd {
  id: string;
  uuid: string;
  clienteRfc: string;
  saldoCents: number;
  siguienteParcialidad?: number;
}

export interface ResultadoValidacionAsignacionPpd {
  ok: boolean;
  errores: string[];
  erroresPorFactura: Record<string, string>;
  totalCents: number;
  clienteRfc: string | null;
  clientesMezclados: boolean;
}

/**
 * Validación pura en tiempo real para la asignación de facturas en cobros PPD.
 * Verifica cliente único, duplicados, parcialidad válida, importes positivos y no exceder saldo.
 */
export function validarAsignacionFacturasPpd(
  facturasSeleccionadas: FacturaParaAsignacionPpd[],
  seleccion: Record<string, number>
): ResultadoValidacionAsignacionPpd {
  const errores: string[] = [];
  const erroresPorFactura: Record<string, string> = {};

  if (facturasSeleccionadas.length === 0) {
    return {
      ok: false,
      errores: ['Selecciona al menos una factura PPD con saldo.'],
      erroresPorFactura,
      totalCents: 0,
      clienteRfc: null,
      clientesMezclados: false,
    };
  }

  const rfcs = new Set(
    facturasSeleccionadas
      .map((f) => f.clienteRfc.trim().toUpperCase())
      .filter(Boolean)
  );
  const clientesMezclados = rfcs.size > 1;
  const clienteRfc = rfcs.values().next().value ?? null;
  if (clientesMezclados) {
    errores.push('Todas las facturas deben pertenecer al mismo cliente (mismo RFC).');
  }

  const idsVistos = new Set<string>();
  let totalCents = 0;

  for (const factura of facturasSeleccionadas) {
    if (idsVistos.has(factura.id)) {
      const msg = 'La factura está duplicada en la selección.';
      erroresPorFactura[factura.id] = msg;
      errores.push(msg);
      continue;
    }
    idsVistos.add(factura.id);

    const parcialidad = factura.siguienteParcialidad ?? 1;
    if (!Number.isInteger(parcialidad) || parcialidad < 1) {
      const msg = `Parcialidad inválida (${parcialidad}).`;
      erroresPorFactura[factura.id] = msg;
      errores.push(`Factura ${factura.uuid.slice(0, 8)}: ${msg}`);
    }

    const monto = seleccion[factura.id] ?? 0;
    if (!Number.isSafeInteger(monto) || monto <= 0) {
      const msg = 'Captura un importe mayor a $0.00.';
      erroresPorFactura[factura.id] = msg;
      errores.push(`Factura ${factura.uuid.slice(0, 8)}: ${msg}`);
      continue;
    }
    if (!Number.isSafeInteger(factura.saldoCents) || factura.saldoCents <= 0) {
      const msg = 'La factura ya no tiene saldo disponible.';
      erroresPorFactura[factura.id] = msg;
      errores.push(`Factura ${factura.uuid.slice(0, 8)}: ${msg}`);
      continue;
    }
    if (monto > factura.saldoCents) {
      const exceso = ((monto - factura.saldoCents) / 100).toFixed(2);
      const msg = `Excede el saldo disponible por $${exceso}.`;
      erroresPorFactura[factura.id] = msg;
      errores.push(`Factura ${factura.uuid.slice(0, 8)}: ${msg}`);
      continue;
    }
    totalCents += monto;
  }

  if (totalCents <= 0 && errores.length === 0) {
    errores.push('El total aplicado debe ser mayor a cero.');
  }

  return {
    ok: errores.length === 0,
    errores,
    erroresPorFactura,
    totalCents,
    clienteRfc,
    clientesMezclados,
  };
}
