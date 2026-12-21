/**
 * KONTIA — Fusión de aplicaciones de pago de un REP
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * Un Complemento de Pago puede traer VARIOS nodos `Pago` que aplican a la
 * MISMA factura con la MISMA parcialidad: el emisor partió el pago en dos
 * exhibiciones sin incrementar `NumParcialidad` (caso real: REP 00AE1100 de
 * RADIOMOVIL DIPSA → Hielo Polar, factura FA 000000000650359128, $598.98:
 * dos `Pago`, parcialidad 1 en los dos, $0.08 el 2026-08-04 y $598.90 el
 * 2026-08-13; el SAT lo aceptó, así que KONTIA debe manejarlo).
 *
 * El upsert de `payment_complement_documents` tiene como llave de conflicto
 * (payment_complement_id, related_cfdi_uuid, partiality_number). Dos filas con
 * la misma llave en un solo statement hacen que Postgres rechace el guardado:
 * «ON CONFLICT DO UPDATE command cannot affect row a second time».
 *
 * LA FUSIÓN
 *
 * Antes del upsert, las filas con la misma llave se fusionan en UNA:
 *   imp_pagado         = suma (redondeada a centavos: es dinero MXN)
 *   imp_saldo_ant      = el de la primera fila (saldo antes del primer pago)
 *   imp_saldo_insoluto = el de la última fila (saldo después del último pago)
 *   moneda_dr, tipo_cambio_dr, equivalencia_dr = los de la última fila
 *     (estado más reciente)
 * El resto de los campos son iguales en las filas fusionadas.
 *
 * El caso normal (una fila por llave) no cambia: la fila sale tal cual, sin
 * aritmética. Este módulo no toca la base de datos ni importa nada de
 * Supabase: es una función pura, probada sin base en
 * `scripts/test-rep-aplicaciones-duplicadas.ts`.
 */
export interface FilaAplicacionPago {
  organization_id: string;
  legal_entity_id: string;
  payment_complement_id: string;
  cfdi_document_id: string;
  related_cfdi_uuid: string;
  partiality_number: number;
  imp_saldo_ant: number;
  imp_pagado: number;
  imp_saldo_insoluto: number;
  moneda_dr: string;
  tipo_cambio_dr: number;
  equivalencia_dr: number | null;
}

/** Redondea un importe MXN a centavos (2 decimales). */
export function redondearCentavos(valor: number): number {
  return Math.round(valor * 100) / 100;
}

/**
 * Fusiona las aplicaciones de pago por llave de conflicto
 * (payment_complement_id, related_cfdi_uuid, partiality_number).
 *
 * Sin duplicados devuelve las mismas filas (copias, en el mismo orden).
 * Con duplicados devuelve una fila por llave: pagado = suma, saldo anterior =
 * primero, saldo insoluto y resto = último.
 */
export function fusionarAplicacionesPago(
  filas: FilaAplicacionPago[]
): FilaAplicacionPago[] {
  const porLlave = new Map<string, FilaAplicacionPago>();
  for (const fila of filas) {
    const llave = [fila.payment_complement_id, fila.related_cfdi_uuid, fila.partiality_number].join(
      '|'
    );
    const existente = porLlave.get(llave);
    if (!existente) {
      porLlave.set(llave, { ...fila });
      continue;
    }
    // Misma (complemento, factura, parcialidad): el emisor partió el pago en
    // varios nodos Pago. Se fusiona en una sola fila para que el upsert no
    // intente actualizar la misma fila dos veces en un statement.
    existente.imp_pagado = redondearCentavos(
      Number(existente.imp_pagado) + Number(fila.imp_pagado)
    );
    existente.imp_saldo_insoluto = fila.imp_saldo_insoluto;
    existente.moneda_dr = fila.moneda_dr;
    existente.tipo_cambio_dr = fila.tipo_cambio_dr;
    existente.equivalencia_dr = fila.equivalencia_dr;
  }
  return [...porLlave.values()];
}
