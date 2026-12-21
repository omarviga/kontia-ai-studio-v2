// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
import {Link} from 'react-router-dom';
/**
 * KONTIA — Monitoreo PPD / REP
 * Deriva el estado de cada CFDI PPD de complementos y pagos conciliados; NO de
 * `rep_status` del importador (que viene todo como not_applicable).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { useRepRealtimeSync } from '@/kontia/hooks/useRepRealtimeSync';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard } from '@/kontia/components/ui/stats-card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/kontia/components/ui/table';
import {
  monitorPpd,
  prioridadRep,
  type CfdiPpd,
  type ComplementoLink,
  type PagoLink,
} from '@/kontia/services/repMonitorService';
import { MonitorRepAutomaticoPanel } from '@/kontia/components/cobranza/MonitorRepAutomaticoPanel';

const INPUT =
  'rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';
const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });

const ESTADO_BADGE: Record<string, { texto: string; variant: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  con_rep: { texto: 'Con REP', variant: 'success' },
  pagado_sin_rep: { texto: 'Pagado sin REP', variant: 'danger' },
  sin_pago: { texto: 'Sin pago', variant: 'neutral' },
  pue_no_aplica: { texto: 'PUE', variant: 'neutral' },
};

export default function RepPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [rfcPropio, setRfcPropio] = useState('');const [empresaNombre, setEmpresaNombre] = useState('');const [entityId,setEntityId]=useState<string|null>(null);
  const [cfdis, setCfdis] = useState<CfdiPpd[]>([]);
  const [pagos, setPagos] = useState<PagoLink[]>([]);
  const [complementos, setComplementos] = useState<ComplementoLink[]>([]);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      const targetId =
        activeLegalEntityId && entities.some((e) => e.id === activeLegalEntityId)
          ? activeLegalEntityId
          : activa;
      const entidad = entities.find((e) => e.id === targetId) ?? null;
      if (!entidad) {
        setCfdis([]);
        setPagos([]);
        setComplementos([]);
        return;
      }
      setRfcPropio(entidad.rfc);setEmpresaNombre(entidad.legal_name ?? '');setEntityId(entidad.id);

      const { data: filas, error: errCfdi } = await sb
        .from('cfdi_documents')
        .select('id, uuid, issue_date, issuer_rfc, receiver_rfc, total_amount, payment_method, rep_status')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(entidad.id))
        .eq('cfdi_type', 'I')
        .order('issue_date', { ascending: false })
        .limit(3000);
      if (errCfdi) throw new Error(errCfdi.message);
      setCfdis(
        (filas ?? []).map((f) => ({
          uuid: String(f.uuid),
          fecha: String(f.issue_date ?? '').slice(0, 10),
          emisorRfc: String(f.issuer_rfc ?? ''),
          receptorRfc: String(f.receiver_rfc ?? ''),
          total: Number(f.total_amount ?? 0),
          metodoPago: String(f.payment_method ?? ''),
          repStatus: String(f.rep_status ?? ''),
        }))
      );

      // Pagos conciliados: match_cfdi_links → matches → bank_transactions.
      const { data: matches, error: errMatches } = await sb
        .from('reconciliation_matches')
        .select('id, bank_transaction_id, status')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(entidad.id));
      if (errMatches) throw new Error(errMatches.message);
      const matchesVigentes = (matches ?? []).filter((m) => String(m.status ?? '') !== 'rejected');
      const matchIds = matchesVigentes.map((m) => String(m.id));
      const txIds = matchesVigentes.map((m) => String(m.bank_transaction_id)).filter(Boolean);
      const uuidPorId = new Map((filas ?? []).map((f) => [String(f.id ?? ''), String(f.uuid)]));
      const pagosArmados: PagoLink[] = [];
      if (matchIds.length && txIds.length) {
        const [{ data: links, error: errLinks }, { data: tx, error: errTx }] = await Promise.all([
          sb.from('match_cfdi_links').select('match_id, cfdi_document_id').in('match_id', matchIds),
          sb.from('bank_transactions').select('id, transaction_date').in('id', txIds),
        ]);
        if (errLinks) throw new Error(errLinks.message);
        if (errTx) throw new Error(errTx.message);
        const fechaTx = new Map((tx ?? []).map((t) => [String(t.id), String(t.transaction_date)]));
        const matchTx = new Map(matchesVigentes.map((m) => [String(m.id), String(m.bank_transaction_id)]));
        for (const link of links ?? []) {
          const uuid = uuidPorId.get(String(link.cfdi_document_id));
          const fecha = fechaTx.get(matchTx.get(String(link.match_id)) ?? '');
          if (uuid && fecha) pagosArmados.push({ cfdiUuid: uuid, fechaPago: fecha });
        }
      }

      // Cobros PPD confirmados también cuentan como pago realizado hasta que se vincule el XML REP.
      const { data: appsConfirmadas, error: errAppsConf } = await sb
        .from('payment_applications')
        .select('cfdi_document_id, collection_id, payment_collections!inner(collection_date, application_status)')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(entidad.id))
        .eq('status', 'confirmed');
      if (!errAppsConf) {
        for (const app of appsConfirmadas ?? []) {
          const uuid = uuidPorId.get(String(app.cfdi_document_id));
          const col = app.payment_collections as { collection_date?: string; application_status?: string } | null;
          if (uuid && col?.application_status === 'confirmed' && col.collection_date) {
            pagosArmados.push({ cfdiUuid: uuid, fechaPago: String(col.collection_date) });
          }
        }
      }
      setPagos(pagosArmados);

      // Complementos de pago vigentes y propios de la empresa activa.
      const [{ data: docsRep, error: errDocsRep }, { data: compsRep, error: errCompsRep }] = await Promise.all([
        sb
          .from('payment_complement_documents')
          .select('related_cfdi_uuid, payment_complement_id, imp_pagado')
          .eq('organization_id', orgId)
          .eq('legal_entity_id', String(entidad.id)),
        sb
          .from('payment_complements')
          .select('id, payment_date, is_current, status')
          .eq('organization_id', orgId)
          .eq('legal_entity_id', String(entidad.id)),
      ]);
      if (errDocsRep) throw new Error(errDocsRep.message);
      if (errCompsRep) throw new Error(errCompsRep.message);
      const fechaPorCompVigente = new Map<string, string>();
      for (const comp of compsRep ?? []) {
        const st = String(comp.status ?? '').toLowerCase();
        if (comp.is_current !== false && st !== 'superseded' && st !== 'rejected') {
          fechaPorCompVigente.set(String(comp.id), String(comp.payment_date ?? '').slice(0, 10));
        }
      }
      const linksRep: ComplementoLink[] = [];
      for (const doc of docsRep ?? []) {
        const fechaPago = fechaPorCompVigente.get(String(doc.payment_complement_id));
        if (doc.related_cfdi_uuid && fechaPago !== undefined) {
          linksRep.push({
            relatedCfdiUuid: String(doc.related_cfdi_uuid),
            fechaPago,
            monto: Number(doc.imp_pagado ?? 0),
          });
        }
      }
      setComplementos(linksRep);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId, activeLegalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  useRepRealtimeSync({
    organizationId: orgId,
    legalEntityId: entityId,
    onUpdate: () => cargar(),
  });

  const resultado = useMemo(
    () =>
      monitorPpd(cfdis, pagos, complementos, {
        rfcPropio,
        desde: desde || undefined,
        hasta: hasta || undefined,
      }),
    [cfdis, pagos, complementos, rfcPropio, desde, hasta]
  );
  const prioridad = useMemo(() => prioridadRep(resultado, 10), [resultado]);

  if (cargando) return <p className="p-space-md font-body-sm">Cargando PPD/REP…</p>;

  return (
    <InvoiceSummaryScope entity={entityId} uuids={resultado.renglones.slice(0,500).map(r=>r.uuid)}><div className="space-y-5">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="font-body-sm text-on-surface-variant">
            {resultado.resumen.ppd} CFDI PPD · RFC {rfcPropio || '—'}
          </p>
          <Badge variant="warning" size="sm">
            Estado derivado de pagos y complementos
          </Badge>
        </div>
      ) : (
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-headline-sm font-semibold">Facturas sin REP</h1>
            <Link className="underline" to="/cobranza/ppd?tab=complementos">Abrir complementos REP 2.0</Link>
            <p className="font-body-sm text-on-surface-variant">
              Complementos de pago · {resultado.resumen.ppd} CFDI PPD · RFC {rfcPropio || '—'}
            </p>
          </div>
          <Badge variant="warning" size="sm">
            Estado derivado de pagos y complementos
          </Badge>
        </header>
      )}

      {error && <p className="mt-3 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="font-label-xs text-on-surface-variant" htmlFor="desde">Desde</label>
        <input id="desde" type="date" className={INPUT} value={desde} onChange={(e) => setDesde(e.target.value)} />
        <label className="font-label-xs text-on-surface-variant" htmlFor="hasta">Hasta</label>
        <input id="hasta" type="date" className={INPUT} value={hasta} onChange={(e) => setHasta(e.target.value)} />
        <button className="font-label-sm text-primary underline" onClick={() => void cargar()}>Recargar</button>
      </div>

      <section className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatsCard
            titulo="CFDI PPD"
            valor={String(resultado.resumen.ppd)}
            detalle={`${resultado.resumen.pue} PUE excluido(s)`}
            tendencia={[resultado.resumen.ppd, resultado.resumen.conRep, resultado.resumen.pagadoSinRep, resultado.resumen.sinPago]}
            etiquetaTendencia="Total · Con REP · sin REP · sin pago"
            icono="receipt_long"
          />
          <StatsCard
            titulo="Con REP"
            valor={String(resultado.resumen.conRep)}
            detalle="Complemento vinculado"
            tendencia={[resultado.resumen.conRep, resultado.resumen.ppd]}
            tono="positive"
            icono="task_alt"
          />
          <StatsCard
            titulo="Pagado sin REP"
            valor={String(resultado.resumen.pagadoSinRep)}
            detalle="Alerta de revisión"
            tendencia={[resultado.resumen.pagadoSinRep, resultado.resumen.ppd]}
            tono={resultado.resumen.pagadoSinRep > 0 ? 'negative' : 'positive'}
            icono="warning"
          />
          <StatsCard
            titulo="Monto alerta REP"
            valor={dinero(resultado.resumen.montoPendienteRep)}
            detalle={`${resultado.resumen.pagadoSinRep} CFDI por revisar`}
            tono={resultado.resumen.montoPendienteRep > 0 ? 'negative' : 'positive'}
            icono="payments"
          />
        </section>

      {resultado.resumen.pagadoSinRep > 0 && (
        <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-2 font-body-sm text-amber-900">
          Hay {resultado.resumen.pagadoSinRep} CFDI PPD pagados sin complemento vinculado en KONTIA.
          Es una alerta: el REP pudo emitirse fuera del sistema. Revisa los comprobantes antes de
          concluir que falta.
        </p>
      )}

      {orgId && entityId && (
        <MonitorRepAutomaticoPanel
          organizationId={orgId}
          legalEntityId={entityId}
          empresaNombre={empresaNombre || undefined}
          empresaRfc={rfcPropio || undefined}
          renglones={resultado.renglones}
        />
      )}

      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-sm">CFDI PPD · {resultado.renglones.length}</p>
        <div className="mt-2 overflow-x-auto">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Concepto / factura</TableHead><TableHead>Emisión</TableHead><TableHead>Dirección</TableHead>
              <TableHead>Emisor</TableHead><TableHead>Receptor</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead className="text-right">Días</TableHead>
              <TableHead>Pago</TableHead><TableHead>Estado</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {resultado.renglones.slice(0, 500).map((r) => (
                <TableRow key={r.uuid}>
                  <TableCell><InvoiceIdentity uuid={r.uuid} date={r.fecha} showDate={false}/></TableCell>
                  <TableCell>{r.fecha}</TableCell>
                  <TableCell>{r.direccion}</TableCell>
                  <TableCell>{r.emisorRfc}</TableCell>
                  <TableCell>{r.receptorRfc}</TableCell>
                  <TableCell className="text-right tabular-nums">{dinero(r.total)}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.dias}</TableCell>
                  <TableCell>{r.fechaPago ?? '—'}</TableCell>
                  <TableCell>
                    <Badge variant={ESTADO_BADGE[r.estado].variant} size="sm">
                      {ESTADO_BADGE[r.estado].texto}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
        {resultado.renglones.length === 0 && (
          <p className="mt-2 font-body-sm text-on-surface-variant">Sin CFDI PPD en el rango.</p>
        )}
      </section>

      {prioridad.length > 0 && (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm">Prioridad de revisión (pagados sin REP, más antiguos)</p>
          <ul className="mt-2 space-y-1">
            {prioridad.map((p) => (
              <li key={p.uuid} className="flex flex-wrap items-center gap-2 font-label-sm">
                <InvoiceIdentity uuid={p.uuid} date={p.fecha} showDate={false}/>
                <span className="text-on-surface-variant">{p.fecha}</span>
                <span>{p.dias} días</span>
                <span className="tabular-nums">{dinero(p.total)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Badge variant="success" size="sm">Sólo lectura</Badge>
        <Badge variant="neutral" size="sm">Complementos persistidos: {complementos.length}</Badge>
      </div>
    </div></InvoiceSummaryScope>
  );
}
