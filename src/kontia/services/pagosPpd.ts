/**
 * KONTIA — Estado de pago de una factura PPD (parcialidades)
 * ---------------------------------------------------------------------------
 * QUÉ RESUELVE
 *
 * Una factura PPD se cobra en una o varias exhibiciones, cada una amparada por un
 * Complemento de Pago. Sin agregar esos complementos, el sistema no puede responder la
 * única pregunta que importa: **¿cuánto de esta factura sigue sin pagarse?**
 *
 * El saldo NO se calcula sumando: cada `DoctoRelacionado` ya trae el saldo insoluto
 * después del pago (`ImpSaldoInsoluto`). El vigente es el de la parcialidad MÁS ALTA.
 * Sumar `ImpPagado` da lo cobrado; tomar el último `ImpSaldoInsoluto` da lo que falta.
 * Mezclar ambas cosas produce saldos que no cuadran.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface EstadoPagoPpd {
  cfdi_document_id: string;
  /** UUID de la factura (el que referencian los complementos). */
  factura_uuid: string;
  /** Suma de las exhibiciones aplicadas. */
  pagado: number;
  /** Saldo insoluto según la parcialidad más alta. */
  saldo_insoluto: number;
  /** Número de exhibiciones registradas. */
  parcialidades: number;
  ultima_parcialidad: number | null;
  /** UUIDs de los complementos que aplican a esta factura. */
  complementos: string[];
  /** true si el saldo insoluto llegó a cero con la última parcialidad. */
  liquidada: boolean;
}

/**
 * Estado de pago para un conjunto de `cfdi_documents.id`.
 *
 * Devuelve sólo las facturas que tienen al menos un complemento: la ausencia de entrada
 * significa «sin pagos registrados», que es un dato, no un vacío.
 */
export async function estadoPagoPpd(cfdiIds: string[]): Promise<Map<string, EstadoPagoPpd>> {
  const mapa = new Map<string, EstadoPagoPpd>();
  const ids = [...new Set(cfdiIds.filter(Boolean))];
  if (ids.length === 0) return mapa;

  const sb = getSupabase();
  type Fila = {
    cfdi_document_id: string;
    related_cfdi_uuid: string;
    partiality_number: number;
    imp_pagado: number | string;
    imp_saldo_insoluto: number | string;
    payment_complement_id: string;
  };

  const filas: Fila[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const lote = ids.slice(i, i + 150);
    const { data, error } = await sb
      .from('payment_complement_documents')
      .select(
        'cfdi_document_id, related_cfdi_uuid, partiality_number, imp_pagado, imp_saldo_insoluto, payment_complement_id'
      )
      .in('cfdi_document_id', lote);
    if (error) throw new Error(`Leyendo las aplicaciones de pago: ${error.message}`);
    filas.push(...((data ?? []) as unknown as Fila[]));
  }

  const complementos = [...new Set(filas.map((f) => String(f.payment_complement_id)))];
  const uuidPorComplemento = new Map<string, string>();
  const complementosVigentes = new Set<string>();
  if (complementos.length > 0) {
    for (let i = 0; i < complementos.length; i += 150) {
      const lote = complementos.slice(i, i + 150);
      const { data, error } = await sb
        .from('payment_complements')
        .select('id, uuid, is_current, status')
        .in('id', lote);
      if (error) throw new Error(`Leyendo los complementos de pago: ${error.message}`);
      for (const c of data ?? []) {
        const id = String(c.id);
        const status = String(c.status ?? '').toLowerCase();
        const vigente = c.is_current !== false && status !== 'superseded' && status !== 'rejected';
        if (vigente) {
          complementosVigentes.add(id);
          uuidPorComplemento.set(id, String(c.uuid));
        }
      }
    }
  }

  const porCfdi = new Map<string, Fila[]>();
  for (const f of filas) {
    if (!complementosVigentes.has(String(f.payment_complement_id))) continue;
    const arr = porCfdi.get(String(f.cfdi_document_id)) ?? [];
    arr.push(f);
    porCfdi.set(String(f.cfdi_document_id), arr);
  }

  const r2 = (n: number) => Math.round(n * 100) / 100;
  for (const [cfdiId, aplicaciones] of porCfdi) {
    const pagado = r2(aplicaciones.reduce((a, f) => a + Number(f.imp_pagado ?? 0), 0));
    const ordenadas = [...aplicaciones].sort(
      (a, b) =>
        Number(a.partiality_number) - Number(b.partiality_number) ||
        String(a.payment_complement_id).localeCompare(String(b.payment_complement_id))
    );
    const ultima = ordenadas[ordenadas.length - 1];
    const saldo = r2(Math.max(0, Number(ultima?.imp_saldo_insoluto ?? 0)));
    mapa.set(cfdiId, {
      cfdi_document_id: cfdiId,
      factura_uuid: String(aplicaciones[0]?.related_cfdi_uuid ?? ''),
      pagado,
      saldo_insoluto: saldo,
      parcialidades: aplicaciones.length,
      ultima_parcialidad: ultima ? Number(ultima.partiality_number) : null,
      complementos: [
        ...new Set(
          aplicaciones
            .map((f) => uuidPorComplemento.get(String(f.payment_complement_id)))
            .filter((u): u is string => Boolean(u))
        ),
      ],
      liquidada: saldo <= 0.005,
    });
  }

  return mapa;
}

/**
 * ¿Hay traza de pago para esta factura?
 *
 * Une las DOS fuentes que el sistema maneja:
 *   · complemento de pago (REP) — reconocimiento fiscal de la exhibición
 *   · conciliación bancaria (`match_cfdi_links`) — el movimiento que la liquida
 *
 * Es lo que usa el motor para decidir MAT-03. Tener una sin la otra no es lo mismo:
 * un REP sin movimiento bancario identificado no prueba que el dinero haya entrado, y
 * un movimiento sin REP deja la factura fiscalmente pendiente.
 */
export interface TrazaPago {
  tiene_rep: boolean;
  tiene_movimiento_bancario: boolean;
  /** true si al menos una de las dos existe. */
  identificado: boolean;
  detalle: string;
}

export async function trazaPagoPorCfdi(cfdiIds: string[]): Promise<Map<string, TrazaPago>> {
  const mapa = new Map<string, TrazaPago>();
  const ids = [...new Set(cfdiIds.filter(Boolean))];
  if (ids.length === 0) return mapa;

  const conRep = await estadoPagoPpd(ids);
  const sb = getSupabase();

  // Movimiento bancario: sólo cuentan los matches NO rechazados. Un match rechazado se
  // desvinculó precisamente porque no identificaba el pago; contarlo como traza sería
  // afirmar lo contrario de lo que el usuario decidió.
  const conBanco = new Set<string>();
  const matchPorCfdi: Array<{ cfdi_document_id: string; match_id: string }> = [];
  for (let i = 0; i < ids.length; i += 150) {
    const lote = ids.slice(i, i + 150);
    const { data } = await sb
      .from('match_cfdi_links')
      .select('cfdi_document_id, match_id')
      .in('cfdi_document_id', lote);
    for (const l of data ?? []) {
      matchPorCfdi.push({
        cfdi_document_id: String(l.cfdi_document_id),
        match_id: String(l.match_id),
      });
    }
  }
  const idsMatch = [...new Set(matchPorCfdi.map((m) => m.match_id))];
  const vigentes = new Set<string>();
  for (let i = 0; i < idsMatch.length; i += 150) {
    const lote = idsMatch.slice(i, i + 150);
    const { data } = await sb.from('reconciliation_matches').select('id, status').in('id', lote);
    for (const m of data ?? []) if (String(m.status) !== 'rejected') vigentes.add(String(m.id));
  }
  for (const m of matchPorCfdi) if (vigentes.has(m.match_id)) conBanco.add(m.cfdi_document_id);

  for (const id of ids) {
    const rep = conRep.get(id);
    const banco = conBanco.has(id);
    mapa.set(id, {
      tiene_rep: Boolean(rep),
      tiene_movimiento_bancario: banco,
      identificado: Boolean(rep) || banco,
      detalle: [
        rep
          ? `REP: ${rep.parcialidades} parcialidad(es), pagado ${rep.pagado.toFixed(2)}, saldo ${rep.saldo_insoluto.toFixed(2)}`
          : 'sin REP',
        banco ? 'movimiento bancario conciliado' : 'sin movimiento bancario',
      ].join(' · '),
    });
  }
  return mapa;
}
