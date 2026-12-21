// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
/**
 * KONTIA — CFDI con retenciones (Hito 5)
 * Sólo CFDI con ret_isr o ret_iva > 0. Incluye sello SAT, estado de cancelación y exportación.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { cfdiDesdeFila, facturasConRetencion, type CfdiInforme } from '@/kontia/services/informesCfdiService';
import { ReporteExport } from '@/kontia/components/reportes/ReporteExport';
import { Badge } from '@/kontia/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/kontia/components/ui/table';
import { usePaginacion, ControlesPaginacion } from '@/kontia/components/ui/paginacion';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

export default function CfdiRetencionesPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [cfdis, setCfdis] = useState<CfdiInforme[]>([]);
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [incluirCancelados, setIncluirCancelados] = useState(true);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { activa: entidad } = await cargarEmpresasYActiva(orgId);
      if (!entidad) { setCfdis([]); return; }
      const { data, error: err } = await sb
        .from('cfdi_documents')
        .select('id, uuid, cfdi_type, issue_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, subtotal_amount, iva_amount, total_amount, ret_isr, ret_iva, payment_method, payment_form, sat_status, sello_sat_status, sello_sat_reason')
        .eq('organization_id', orgId)
        .eq('legal_entity_id', entidad)
        .in('cfdi_type', ['I', 'E'])
        .order('issue_date', { ascending: false })
        .limit(2000);
      if (err) throw new Error(err.message);
      setCfdis((data ?? []).map((f) => cfdiDesdeFila(f as Record<string, unknown>)));
    } catch (e) { setError((e as Error).message); } finally { setCargando(false); }
  }, [orgId]);

  useEffect(() => void cargar(), [cargar]);

  const filas = useMemo(() => {
    const base = facturasConRetencion(cfdis, { desde: desde || undefined, hasta: hasta || undefined });
    return incluirCancelados ? base : base.filter((c) => !String(c.estatusSat).toLowerCase().includes('cancelado'));
  }, [cfdis, desde, hasta, incluirCancelados]);

  const filasExportacion: Array<Array<string | number>> = [
    ['UUID', 'Fecha', 'Emisor', 'Receptor', 'Total', 'Ret. ISR', 'Ret. IVA', 'Estatus SAT', 'Sello SAT', 'Razón sello'],
    ...filas.map((c) => [c.uuid, c.fecha, c.issuerRfc, c.receiverRfc, c.total, c.retIsr, c.retIva, c.estatusSat, c.selloSatStatus ?? 'no_revisado', c.selloSatReason ?? '']),
  ];

  const pagRet = usePaginacion(filas, 50);
  if (cargando) return <p className="p-space-md font-body-sm">Cargando CFDI con retenciones…</p>;

  return (
    <InvoiceSummaryScope ids={filas.map(c=>c.id)}><div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline-sm font-semibold">CFDI con retenciones</h1>
          <p className="font-body-sm text-on-surface-variant">{filas.length} CFDI con ISR/IVA retenido</p>
        </div>
        <ReporteExport filas={filasExportacion} nombre="cfdi-retenciones" />
      </header>
      {error && <p className="mt-3 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="font-label-xs">Desde <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)} className="rounded-lg border border-outline-variant px-2 py-1.5" /></label>
        <label className="font-label-xs">Hasta <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)} className="rounded-lg border border-outline-variant px-2 py-1.5" /></label>
        <label className="flex items-center gap-1 font-label-xs"><input type="checkbox" checked={incluirCancelados} onChange={(e) => setIncluirCancelados(e.target.checked)} /> Incluir cancelados</label>
        <button className="font-label-sm text-primary underline" onClick={() => void cargar()}>Recargar</button>
        <ControlesPaginacion pagina={pagRet.pagina} totalPaginas={pagRet.totalPaginas} total={filas.length} onPagina={pagRet.setPagina} />
      </div>
      <section className="mt-4 overflow-x-auto rounded-xl border border-outline-variant p-space-md">
        <Table>
          <TableHeader><TableRow><TableHead>Concepto / factura</TableHead><TableHead>Emisión</TableHead><TableHead>Emisor</TableHead><TableHead>Receptor</TableHead><TableHead className="text-right">Total</TableHead><TableHead className="text-right">Ret. ISR</TableHead><TableHead className="text-right">Ret. IVA</TableHead><TableHead>Estatus SAT</TableHead><TableHead>Sello SAT</TableHead></TableRow></TableHeader>
          <TableBody>
            {pagRet.filasPagina.map((c) => (
              <TableRow key={c.uuid}>
                <TableCell><InvoiceIdentity id={c.id} uuid={c.uuid} date={c.fecha} showDate={false}/></TableCell>
                <TableCell>{c.fecha}</TableCell>
                <TableCell title={c.issuerNombre}>{c.issuerRfc}</TableCell>
                <TableCell title={c.receiverNombre}>{c.receiverRfc}</TableCell>
                <TableCell className="text-right">{dinero(c.total)}</TableCell>
                <TableCell className="text-right">{dinero(c.retIsr)}</TableCell>
                <TableCell className="text-right">{dinero(c.retIva)}</TableCell>
                <TableCell>{c.estatusSat}</TableCell>
                <TableCell title={c.selloSatReason ?? 'Sin razón registrada'}>
                  <Badge variant={c.selloSatStatus === 'valido' ? 'success' : c.selloSatStatus === 'invalido' ? 'danger' : c.selloSatStatus === 'no_verificable' ? 'warning' : 'neutral'} size="sm">{c.selloSatStatus ?? 'no_revisado'}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {filas.length === 0 && <p className="font-body-sm text-on-surface-variant">Sin CFDI con retenciones para el período.</p>}
      </section>
    </div></InvoiceSummaryScope>
  );
}
