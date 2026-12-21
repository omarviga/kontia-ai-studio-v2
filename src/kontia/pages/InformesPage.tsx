// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
/**
 * KONTIA — Informes derivados de CFDI + acceso a actividad (ronda 24b)
 * ---------------------------------------------------------------------------
 * Cinco informes del mismo servicio puro `informesCfdiService`:
 *  detalle, retención, tiempo de pago, antigüedad CxC/CxP y ventas por cliente.
 * La actividad (auditoría) vive en /configuracion/auditoria.
 *
 * Límite: sólo lectura; no modifica CFDI ni contabilidad.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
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
  antiguedadSaldos,
  cfdiDesdeFila,
  comprasPorProveedor,
  detalleFacturas,
  facturasConRetencion,
  tiempoPago,
  ventasPorCliente,
  type CfdiInforme,
  type PagoInforme,
} from '@/kontia/services/informesCfdiService';
import { ReporteExport } from '@/kontia/components/reportes/ReporteExport';
import { usePaginacion, ControlesPaginacion } from '@/kontia/components/ui/paginacion';

const INPUT =
  'rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

type Vista = 'detalle' | 'retencion' | 'pago' | 'antiguedad' | 'ventas' | 'compras';

const ETIQUETA: Record<Vista, string> = {
  detalle: 'Detalle de factura',
  retencion: 'Con retención',
  pago: 'Tiempo de pago',
  antiguedad: 'Antigüedad CxC/CxP',
  ventas: 'Ventas por cliente',
  compras: 'Compras por proveedor',
};

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });

export default function InformesPage({ direccionForzada }: { direccionForzada?: 'emitido' | 'recibido' } = {}) {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entidadId, setEntidadId] = useState<string | null>(null);
  const [rfcPropio, setRfcPropio] = useState('');
  const [cfdis, setCfdis] = useState<CfdiInforme[]>([]);
  const [pagos, setPagos] = useState<PagoInforme[]>([]);
  const [vista, setVista] = useState<Vista>('detalle');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [rfcFiltro, setRfcFiltro] = useState('');
  const [incluirCancelados, setIncluirCancelados] = useState(true);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      const entidad = entities.find((e) => e.id === activa) ?? null;
      setEntidadId(entidad ? entidad.id : null);
      setRfcPropio(entidad ? entidad.rfc : '');
      if (!entidad) {
        setCfdis([]);
        setPagos([]);
        return;
      }

      const { data: filas, error: errCfdi } = await sb
        .from('cfdi_documents')
        .select(
          'id, uuid, cfdi_type, series, folio, issue_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, subtotal_amount, iva_amount, total_amount, ret_isr, ret_iva, payment_method, payment_form, sat_status, sello_sat_status, sello_sat_reason'
        )
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(entidad.id))
        .in('cfdi_type', ['I', 'E'])
        .order('issue_date', { ascending: false })
        .limit(2000);
      if (errCfdi) throw new Error(errCfdi.message);
      const lista = (filas ?? []).map((f) => cfdiDesdeFila(f as Record<string, unknown>));
      setCfdis(lista);

      // Pagos reales: match_cfdi_links → reconciliation_matches → bank_transactions.
      const { data: matches } = await sb
        .from('reconciliation_matches')
        .select('id, bank_transaction_id')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', String(entidad.id));
      const matchIds = (matches ?? []).map((m) => String(m.id));
      const txIds = (matches ?? []).map((m) => String(m.bank_transaction_id)).filter(Boolean);
      const pagosArmados: PagoInforme[] = [];
      if (matchIds.length && txIds.length) {
        const [{ data: links }, { data: tx }] = await Promise.all([
          sb.from('match_cfdi_links').select('match_id, cfdi_document_id').in('match_id', matchIds),
          sb.from('bank_transactions').select('id, transaction_date').in('id', txIds),
        ]);
        const fechaTx = new Map((tx ?? []).map((t) => [String(t.id), String(t.transaction_date)]));
        const cfdiPorId = new Map(lista.map((c) => [String(c.id ?? ''), c.uuid]));
        const matchTx = new Map((matches ?? []).map((m) => [String(m.id), String(m.bank_transaction_id)]));
        for (const link of links ?? []) {
          const uuid = cfdiPorId.get(String(link.cfdi_document_id));
          const fecha = fechaTx.get(matchTx.get(String(link.match_id)) ?? '');
          if (uuid && fecha) pagosArmados.push({ cfdiUuid: uuid, fechaPago: fecha, monto: 0 });
        }
      }
      setPagos(pagosArmados);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const filtro = useMemo(
    () => ({ desde: desde || undefined, hasta: hasta || undefined, rfc: rfcFiltro || undefined }),
    [desde, hasta, rfcFiltro]
  );
  const detalleBase = useMemo(() => detalleFacturas(cfdis, filtro), [cfdis, filtro]);
  const detalle = useMemo(
    () =>
      detalleBase
        .filter((c) => incluirCancelados || !String(c.estatusSat).toLowerCase().includes('cancelado'))
        .filter((c) => !direccionForzada || c.direccion === direccionForzada),
    [detalleBase, incluirCancelados, direccionForzada]
  );

  const pagInformes = usePaginacion(detalle, 50);
  const filasExportacion: Array<Array<string | number>> = [
    ['UUID', 'Fecha', 'Dirección', 'Emisor', 'Receptor', 'Subtotal', 'IVA', 'Ret. ISR', 'Ret. IVA', 'Total', 'Método', 'Estatus SAT', 'Sello SAT', 'Razón sello'],
    ...detalle.map((c) => [
      c.uuid, c.fecha, c.direccion, c.issuerRfc, c.receiverRfc,
      c.subtotal, c.iva, c.retIsr, c.retIva, c.total, c.metodoPago ?? '', c.estatusSat,
      c.selloSatStatus ?? 'no_revisado', c.selloSatReason ?? '',
    ]),
  ];
  const retencion = useMemo(
    () =>
      facturasConRetencion(cfdis, filtro).filter(
        (c) => !direccionForzada || c.direccion === direccionForzada
      ),
    [cfdis, filtro, direccionForzada]
  );
  const tiempo = useMemo(() => tiempoPago(cfdis, pagos), [cfdis, pagos]);
  const antiguedad = useMemo(
    () => antiguedadSaldos(cfdis, pagos, { corte: hasta || new Date().toISOString().slice(0, 10), rfcPropio }),
    [cfdis, pagos, hasta, rfcPropio]
  );
  const ventas = useMemo(
    () => ventasPorCliente(cfdis, { rfcPropio, desde: desde || undefined, hasta: hasta || undefined }),
    [cfdis, rfcPropio, desde, hasta]
  );
  const compras = useMemo(
    () => comprasPorProveedor(cfdis, { rfcPropio, desde: desde || undefined, hasta: hasta || undefined }),
    [cfdis, rfcPropio, desde, hasta]
  );
  const totalVentas = ventas.reduce((n, v) => n + v.total, 0);
  const totalCompras = compras.reduce((n, v) => n + v.total, 0);
  const retencionTotal = retencion.reduce((n, r) => n + r.retIsr + r.retIva, 0);
  const emitidos = detalle.filter((d) => d.direccion === 'emitido').length;
  const recibidos = detalle.length - emitidos;

  if (cargando) return <p className="p-space-md font-body-sm">Cargando informes…</p>;

  return (
<InvoiceSummaryScope entity={entidadId} ids={detalle.map(c=>c.id)}><div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline-sm font-semibold">{direccionForzada === 'emitido' ? 'CFDI emitidos' : direccionForzada === 'recibido' ? 'CFDI recibidos' : 'Informes CFDI'}</h1>
          <p className="font-body-sm text-on-surface-variant">
            Derivados de <code>cfdi_documents</code> · {cfdis.length} CFDI cargados · RFC {rfcPropio || '—'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ReporteExport filas={filasExportacion} nombre={`${direccionForzada ?? 'cfdi'}-${desde || 'inicio'}-${hasta || 'hoy'}`} />
          <a className="font-label-sm text-primary underline" href="/configuracion/auditoria">
            Ver registros de actividad →
          </a>
        </div>
      </header>

      {error && <p className="mt-3 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="font-label-xs text-on-surface-variant" htmlFor="desde">Desde</label>
        <input id="desde" type="date" className={INPUT} value={desde} onChange={(e) => setDesde(e.target.value)} />
        <label className="font-label-xs text-on-surface-variant" htmlFor="hasta">Hasta</label>
        <input id="hasta" type="date" className={INPUT} value={hasta} onChange={(e) => setHasta(e.target.value)} />
        <input
          className={INPUT}
          placeholder="RFC emisor/receptor (opcional)"
          value={rfcFiltro}
          onChange={(e) => setRfcFiltro(e.target.value.toUpperCase())}
        />
        <label className="flex items-center gap-1 font-label-xs text-on-surface-variant">
          <input type="checkbox" checked={incluirCancelados} onChange={(e) => setIncluirCancelados(e.target.checked)} />
          Incluir cancelados
        </label>
        <button className="font-label-sm text-primary underline" onClick={() => void cargar()}>
          Recargar
        </button>
      </div>

      <section className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard
          titulo="CFDI cargados"
          valor={String(detalle.length)}
          detalle={`${emitidos} emitidos · ${recibidos} recibidos`}
          tendencia={[emitidos, recibidos]}
          icono="receipt_long"
        />
        <StatsCard
          titulo="Ventas"
          valor={dinero(totalVentas)}
          detalle={`${ventas.length} cliente(s)`}
          tendencia={ventas.slice(0, 6).map((v) => v.total)}
          tono="positive"
          icono="trending_up"
        />
        <StatsCard
          titulo="Compras"
          valor={dinero(totalCompras)}
          detalle={`${compras.length} proveedor(es)`}
          tendencia={compras.slice(0, 6).map((v) => v.total)}
          tono="negative"
          icono="shopping_cart"
        />
        <StatsCard
          titulo="Retenciones"
          valor={dinero(retencionTotal)}
          detalle={`${retencion.length} CFDI con retención`}
          tendencia={retencion.slice(0, 6).map((r) => r.retIsr + r.retIva)}
          tono="warning"
          icono="content_cut"
        />
      </section>
      <div className="mt-4 flex flex-wrap gap-2">
        {(Object.keys(ETIQUETA) as Vista[]).map((v) => (
          <button
            key={v}
            onClick={() => setVista(v)}
            className={`rounded-full border px-3 py-1 font-label-sm ${
              vista === v
                ? 'border-primary bg-primary text-on-primary'
                : 'border-outline-variant text-on-surface-variant'
            }`}
          >
            {ETIQUETA[v]}
          </button>
        ))}
      </div>

      {vista === 'detalle' && (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm">Detalle de factura · {detalle.length} CFDI</p>
            <ControlesPaginacion pagina={pagInformes.pagina} totalPaginas={pagInformes.totalPaginas} total={detalle.length} onPagina={pagInformes.setPagina} />
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Concepto / factura</TableHead><TableHead>Emisión</TableHead><TableHead>Dirección</TableHead>
                  <TableHead>Emisor</TableHead><TableHead>Receptor</TableHead>
                  <TableHead className="text-right">Subtotal</TableHead>
                  <TableHead className="text-right">IVA</TableHead>
                  <TableHead className="text-right">Ret. ISR</TableHead>
                  <TableHead className="text-right">Ret. IVA</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Método</TableHead><TableHead>Estatus</TableHead><TableHead>Sello SAT</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagInformes.filasPagina.map((c) => (
                  <TableRow key={c.uuid}>
                    <TableCell><InvoiceIdentity id={c.id} uuid={c.uuid} date={c.fecha} showDate={false}/></TableCell>
                    <TableCell>{c.fecha}</TableCell>
                    <TableCell>{c.direccion === 'emitido' ? 'Emitido' : 'Recibido'}</TableCell>
                    <TableCell title={c.issuerNombre}>{c.issuerRfc}</TableCell>
                    <TableCell title={c.receiverNombre}>{c.receiverRfc}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(c.subtotal)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(c.iva)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(c.retIsr)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(c.retIva)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(c.total)}</TableCell>
                    <TableCell>{c.metodoPago || '—'}</TableCell>
                    <TableCell>{c.estatusSat}</TableCell>
                    <TableCell title={c.selloSatReason ?? 'Sin razón registrada'}>
                      <Badge variant={c.selloSatStatus === 'valido' ? 'success' : c.selloSatStatus === 'invalido' ? 'danger' : c.selloSatStatus === 'no_verificable' ? 'warning' : 'neutral'} size="sm">
                        {c.selloSatStatus ?? 'no_revisado'}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      {detalle.length === 0 && <p className="mt-2 font-body-sm text-on-surface-variant">Sin CFDI para el período seleccionado.</p>}

      {vista === 'retencion' && (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm">Facturas con retención · {retencion.length}</p>
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Concepto / factura</TableHead><TableHead>Emisión</TableHead><TableHead>Emisor</TableHead>
                <TableHead className="text-right">Total</TableHead>
                <TableHead className="text-right">Ret. ISR</TableHead>
                <TableHead className="text-right">Ret. IVA</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {retencion.map((c) => (
                  <TableRow key={c.uuid}>
                    <TableCell><InvoiceIdentity id={c.id} uuid={c.uuid} date={c.fecha} showDate={false}/></TableCell>
                    <TableCell>{c.fecha}</TableCell>
                    <TableCell>{c.issuerRfc}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(c.total)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(c.retIsr)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(c.retIva)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      {vista === 'pago' && (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm">
            Tiempo de pago · promedio {tiempo.promedioDias} días · {tiempo.pagados} pagados /{' '}
            {tiempo.pendientes} pendientes
          </p>
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Concepto / factura</TableHead><TableHead>Emisión</TableHead><TableHead>Pago</TableHead>
                <TableHead className="text-right">Días</TableHead><TableHead className="text-right">Monto</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {tiempo.renglones.slice(0, 500).map((r) => (
                  <TableRow key={r.uuid}>
                    <TableCell><InvoiceIdentity uuid={r.uuid} date={r.fechaEmision} showDate={false}/></TableCell>
                    <TableCell>{r.fechaEmision}</TableCell>
                    <TableCell>{r.fechaPago ?? 'Pendiente'}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.dias ?? '—'}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(r.monto)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      {vista === 'antiguedad' && (
        <section className="mt-4 grid gap-3 md:grid-cols-2">
          {(['cxc', 'cxp'] as const).map((tipo) => {
            const bloque = antiguedad[tipo];
            return (
              <div key={tipo} className="rounded-xl border border-outline-variant p-space-md">
                <p className="font-label-sm">
                  {tipo === 'cxc' ? 'Cuentas por cobrar' : 'Cuentas por pagar'} ·{' '}
                  {bloque.pendientes} CFDI · {dinero(bloque.total)}
                </p>
                <Table>
                  <TableHeader><TableRow>
                    <TableHead>Antigüedad</TableHead><TableHead className="text-right">Importe</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {(['0_30', '31_60', '61_90', '90_plus'] as const).map((b) => (
                      <TableRow key={b}>
                        <TableCell>{b === '90_plus' ? '90+' : b.replace('_', '–')} días</TableCell>
                        <TableCell className="text-right tabular-nums">{dinero(bloque.buckets[b])}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <p className="mt-2 font-label-xs text-on-surface-variant">Corte: {antiguedad.corte}</p>
              </div>
            );
          })}
        </section>
      )}

      {vista === 'ventas' && (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm">Ventas por cliente · {ventas.length} cliente(s)</p>
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Cliente</TableHead><TableHead>RFC</TableHead>
                <TableHead className="text-right">CFDI</TableHead>
                <TableHead className="text-right">Subtotal</TableHead>
                <TableHead className="text-right">IVA</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {ventas.map((v) => (
                  <TableRow key={v.rfc}>
                    <TableCell>{v.nombre}</TableCell>
                    <TableCell className="font-mono text-[11px]">{v.rfc}</TableCell>
                    <TableCell className="text-right tabular-nums">{v.cfdis}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(v.subtotal)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(v.iva)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(v.total)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      {vista === 'compras' && (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm">Compras por proveedor · {compras.length} proveedor(es)</p>
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Proveedor</TableHead><TableHead>RFC</TableHead>
                <TableHead className="text-right">CFDI</TableHead>
                <TableHead className="text-right">Subtotal</TableHead>
                <TableHead className="text-right">IVA</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {compras.map((v) => (
                  <TableRow key={v.rfc}>
                    <TableCell>{v.nombre}</TableCell>
                    <TableCell className="font-mono text-[11px]">{v.rfc}</TableCell>
                    <TableCell className="text-right tabular-nums">{v.cfdis}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(v.subtotal)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(v.iva)}</TableCell>
                    <TableCell className="text-right tabular-nums">{dinero(v.total)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      {entidadId === null && (
        <p className="mt-3 font-body-sm text-on-surface-variant">
          No hay entidad legal en esta organización.
        </p>
      )}
    </div></InvoiceSummaryScope>
  );
}
