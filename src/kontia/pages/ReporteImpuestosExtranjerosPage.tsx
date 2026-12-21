import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { listarDocumentosExtranjeros, listarPagosExtranjeros, type DocumentoExtranjero, type PagoExtranjero } from '../services/documentosExtranjerosService';
import { resumenImpuestosExtranjeros, resumenIsrRetenido, resumenIvaAcreditable, resumenDiotExtranjera } from '../services/reporteImpuestosExtranjerosService';
import { etiquetaTratamiento } from '../services/fiscalExtranjeroService';

type Entidad = { id: string; rfc: string; legal_name: string | null };
const INPUT = 'rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';
const money = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

export function ReporteImpuestosExtranjerosPage() {
  const { activeOrganization } = useAuth();
  const org = activeOrganization?.id ?? '';
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState('');
  const [desde, setDesde] = useState(hoy + '-01');
  const [hasta, setHasta] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const [documentos, setDocumentos] = useState<DocumentoExtranjero[]>([]);
  const [pagos, setPagos] = useState<PagoExtranjero[]>([]);
  const [estadosIva, setEstadosIva] = useState<Record<string, string>>({});
  const [periodo, setPeriodo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  useEffect(() => {
    if (!org) return;
    void cargarEmpresasYActiva(org).then(({ entities: lista, activa }) => {
      setEntidades(lista); setEntidad((p) => p || activa || lista[0]?.id || '');
    });
  }, [org]);

  useEffect(() => {
    if (!org || !entidad) return;
    let vivo = true; setCargando(true); setError(null);
    void Promise.all([listarDocumentosExtranjeros(org, entidad), listarPagosExtranjeros(org, entidad)]).then(([d, pg]) => { if (vivo) { setDocumentos(d); setPagos(pg); } }).catch((e) => { if (vivo) setError((e as Error).message); }).finally(() => { if (vivo) setCargando(false); });
    return () => { vivo = false; };
  }, [org, entidad]);

  const filas = useMemo(() => documentos.filter((d) => d.taxTreatment !== 'none' && d.issueDate >= desde && d.issueDate <= hasta), [documentos, desde, hasta]);
  const resumen = useMemo(() => resumenImpuestosExtranjeros(documentos, desde, hasta), [documentos, desde, hasta]);
  const isr = useMemo(() => resumenIsrRetenido(documentos, pagos), [documentos, pagos]);
  const iva = useMemo(() => resumenIvaAcreditable(documentos.filter((d) => d.issueDate >= desde && d.issueDate <= hasta && (!periodo || d.issueDate.slice(0, 7) === periodo)), estadosIva), [documentos, estadosIva, desde, hasta, periodo]);
  const diot = useMemo(() => resumenDiotExtranjera(documentos, estadosIva, pagos, desde, hasta, periodo || undefined), [documentos, estadosIva, pagos, desde, hasta, periodo]);

  const descargar = () => {
    const lineas = ['Fecha,Contraparte,Moneda,Base MXN,IVA,ISR,Tratamiento', ...filas.map((d) => [d.issueDate, '"' + d.counterpartyName.replace(/"/g, '""') + '"', d.currency, d.taxBaseMxn, d.ivaAmountMxn, d.isrWithheldMxn, etiquetaTratamiento(d.taxTreatment)].join(','))];
    const url = URL.createObjectURL(new Blob([lineas.join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'impuestos-compras-extranjeras.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-2xl font-bold">Impuestos de compras extranjeras</h1><p className="mt-1 max-w-3xl text-sm text-on-surface-variant">IVA e ISR calculados por compra. Reporte informativo; revisa tratados y acreditamiento con tu asesor.</p></div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-on-surface-variant">Entidad<select className={INPUT + ' ml-2'} value={entidad} onChange={(e) => setEntidad(e.target.value)}>{entidades.map((x) => <option key={x.id} value={x.id}>{x.legal_name || x.rfc}</option>)}</select></label>
          <label className="text-xs">Periodo<input type="month" className={INPUT + ' ml-1'} value={periodo} onChange={(e) => setPeriodo(e.target.value)} /></label>
          <label className="text-xs">Desde<input type="date" className={INPUT + ' ml-1'} value={desde} onChange={(e) => setDesde(e.target.value)} /></label>
          <label className="text-xs">Hasta<input type="date" className={INPUT + ' ml-1'} value={hasta} onChange={(e) => setHasta(e.target.value)} /></label>
          <button type="button" className={INPUT} onClick={descargar}>CSV</button>
        </div>
      </header>
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {cargando && <p className="text-sm text-on-surface-variant">Cargando…</p>}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">Compras con impuestos</p><p className="mt-1 text-2xl font-bold">{resumen.documentos}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">Base MXN</p><p className="mt-1 text-2xl font-bold">{money(resumen.baseMxn)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">IVA</p><p className="mt-1 text-2xl font-bold">{money(resumen.ivaMxn)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">ISR retenido</p><p className="mt-1 text-2xl font-bold">{money(resumen.isrMxn)}</p></div>
      </section>
      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <h2 className="font-semibold">DIOT / Declaraciones 601 — compras extranjeras</h2>
        <p className="mt-1 text-sm text-amber-900">Vista informativa para revisión del despacho. No presenta DIOT ni declaraciones al SAT.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><p className="text-xs uppercase text-on-surface-variant">Base MXN</p><p className="text-xl font-bold">{money(diot.totales.baseMxn)}</p></div>
          <div><p className="text-xs uppercase text-on-surface-variant">IVA acreditable aprobado</p><p className="text-xl font-bold">{money(diot.totales.ivaAcreditable)}</p></div>
          <div><p className="text-xs uppercase text-on-surface-variant">IVA por pagar aprobado</p><p className="text-xl font-bold">{money(diot.totales.ivaPorPagar)}</p></div>
          <div><p className="text-xs uppercase text-on-surface-variant">ISR retenido aprobado</p><p className="text-xl font-bold">{money(diot.totales.isrRetenido)}</p></div>
        </div>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs"><thead className="border-b border-outline-variant uppercase tracking-wide text-on-surface-variant"><tr><th className="p-2">Fecha</th><th className="p-2">Contraparte</th><th className="p-2">Tax ID</th><th className="p-2">Moneda</th><th className="p-2">Tratamiento</th><th className="p-2 text-right">Base</th><th className="p-2 text-right">IVA acreditable</th><th className="p-2 text-right">IVA por pagar</th><th className="p-2 text-right">IVA reversado</th><th className="p-2 text-right">ISR retenido</th><th className="p-2">Estado</th></tr></thead>
            <tbody>{diot.filas.map((f) => <tr key={f.documentoId} className="border-b border-outline-variant/60"><td className="p-2">{f.fecha}</td><td className="p-2">{f.contraparte}</td><td className="p-2">{f.taxId || '—'}</td><td className="p-2">{f.moneda}</td><td className="p-2">{etiquetaTratamiento(f.tratamiento as any)}</td><td className="p-2 text-right font-mono">{f.baseMxn.toFixed(2)}</td><td className="p-2 text-right font-mono">{f.ivaAcreditable.toFixed(2)}</td><td className="p-2 text-right font-mono">{f.ivaPorPagar.toFixed(2)}</td><td className="p-2 text-right font-mono">{f.ivaReversado.toFixed(2)}</td><td className="p-2 text-right font-mono">{f.isrRetenido.toFixed(2)}</td><td className="p-2">{f.estado === 'aprobada' ? 'Aprobada' : f.estado === 'pendiente' ? 'Pendiente' : 'Reversada'}</td></tr>)}{diot.filas.length === 0 && <tr><td colSpan={11} className="p-2 text-on-surface-variant">Sin compras para DIOT en el rango.</td></tr>}</tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <h2 className="font-semibold">Declaraciones 601 — informativo por periodo</h2>
        <div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="border-b border-outline-variant uppercase tracking-wide text-on-surface-variant"><tr><th className="p-2">Periodo</th><th className="p-2 text-right">IVA acreditable</th><th className="p-2 text-right">IVA por pagar</th><th className="p-2 text-right">ISR retenido</th><th className="p-2 text-right">IVA neto</th></tr></thead>
          <tbody>{diot.porPeriodo.map((x) => <tr key={x.periodo} className="border-b border-outline-variant/60"><td className="p-2">{x.periodo}</td><td className="p-2 text-right font-mono">{x.ivaAcreditable.toFixed(2)}</td><td className="p-2 text-right font-mono">{x.ivaPorPagar.toFixed(2)}</td><td className="p-2 text-right font-mono">{x.isrRetenido.toFixed(2)}</td><td className="p-2 text-right font-mono">{x.ivaNeto.toFixed(2)}</td></tr>)}</tbody>
        </table></div>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">IVA calculado</p><p className="mt-1 text-2xl font-bold">{money(iva.calculado)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">IVA acreditable aprobado</p><p className="mt-1 text-2xl font-bold">{money(iva.acreditableAprobado)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">IVA por pagar aprobado</p><p className="mt-1 text-2xl font-bold">{money(iva.porPagarAprobado)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">IVA reversado aprobado</p><p className="mt-1 text-2xl font-bold">{money(iva.reversadoAprobado)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">IVA pendiente de aprobar</p><p className="mt-1 text-2xl font-bold">{money(iva.pendienteAprobar)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">IVA neto acreditable / por pagar</p><p className="mt-1 text-2xl font-bold">{money(iva.netoAcreditable)}</p><p className="text-xs text-on-surface-variant">Por pagar: {money(iva.netoPorPagar)}</p></div>
      </section>
      <p className="text-xs text-on-surface-variant">“Aprobado” significa propuesta de IVA posteada; todavía no es un pago en efectivo al SAT. Acreditable y por pagar son iguales por diseño, salvo reversos.</p>

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">ISR calculado</p><p className="mt-1 text-2xl font-bold">{money(isr.calculado)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">ISR retenido aprobado</p><p className="mt-1 text-2xl font-bold">{money(isr.retenido)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">ISR pendiente</p><p className="mt-1 text-2xl font-bold">{money(isr.pendiente)}</p></div>
      </section>

      <section className="grid gap-3 md:grid-cols-2">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="font-semibold">Por tratamiento</p><ul className="mt-2 space-y-1 text-sm">{resumen.porTratamiento.map((t) => <li key={t.tratamiento}>{etiquetaTratamiento(t.tratamiento)}: {t.documentos} · IVA {money(t.ivaMxn)} · ISR {money(t.isrMxn)}</li>)}</ul></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="font-semibold">Por moneda</p><ul className="mt-2 space-y-1 text-sm">{resumen.porMoneda.map((m) => <li key={m.moneda}>{m.moneda}: {m.documentos} · IVA {money(m.ivaMxn)} · ISR {money(m.isrMxn)}</li>)}</ul></div>
      </section>
      <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
        <p className="p-3 font-semibold">ISR por compra</p>
        <table className="w-full text-left text-sm"><thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant"><tr><th className="p-3">Contraparte</th><th className="p-3 text-right">Calculado</th><th className="p-3 text-right">Retenido</th><th className="p-3 text-right">Pendiente</th><th className="p-3 text-right">Pagos</th></tr></thead>
          <tbody>{isr.filas.map((f) => <tr key={f.documentoId} className="border-b border-outline-variant/60"><td className="p-3">{f.contraparte}</td><td className="p-3 text-right font-mono">{f.calculado.toFixed(2)}</td><td className="p-3 text-right font-mono">{f.retenido.toFixed(2)}</td><td className="p-3 text-right font-mono">{f.pendiente.toFixed(2)}</td><td className="p-3 text-right">{f.pagos}</td></tr>)}</tbody>
        </table>
      </section>

      <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
        <p className="p-3 font-semibold">IVA por compra</p>
        <table className="w-full text-left text-sm"><thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant"><tr><th className="p-3">Fecha</th><th className="p-3">Contraparte</th><th className="p-3">Moneda</th><th className="p-3 text-right">Base</th><th className="p-3 text-right">IVA calculado</th><th className="p-3 text-right">IVA acreditable</th><th className="p-3 text-right">IVA por pagar</th><th className="p-3 text-right">IVA reversado</th><th className="p-3">Estado</th></tr></thead>
          <tbody>{iva.filas.map((f) => <tr key={f.documentoId} className="border-b border-outline-variant/60"><td className="p-3 text-xs">{f.fecha}</td><td className="p-3">{f.contraparte}</td><td className="p-3">{f.moneda}</td><td className="p-3 text-right font-mono">{f.baseMxn.toFixed(2)}</td><td className="p-3 text-right font-mono">{f.calculado.toFixed(2)}</td><td className="p-3 text-right font-mono">{f.acreditable.toFixed(2)}</td><td className="p-3 text-right font-mono">{f.porPagar.toFixed(2)}</td><td className="p-3 text-right font-mono">{f.reversado.toFixed(2)}</td><td className="p-3 text-xs">{f.estado === 'aprobada' ? 'Aprobada' : f.estado === 'pendiente' ? 'Pendiente' : f.estado === 'reversada' ? 'Reversada' : 'Sin propuesta'}</td></tr>)}</tbody>
        </table>
      </section>

      <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
        <table className="w-full text-left text-sm"><thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant"><tr><th className="p-3">Fecha</th><th className="p-3">Contraparte</th><th className="p-3">Moneda</th><th className="p-3 text-right">Base</th><th className="p-3 text-right">IVA</th><th className="p-3 text-right">ISR</th><th className="p-3">Tratamiento</th></tr></thead>
          <tbody>{filas.map((d) => <tr key={d.id} className="border-b border-outline-variant/60"><td className="p-3 text-xs">{d.issueDate}</td><td className="p-3">{d.counterpartyName}</td><td className="p-3">{d.currency}</td><td className="p-3 text-right font-mono">{d.taxBaseMxn.toFixed(2)}</td><td className="p-3 text-right font-mono">{d.ivaAmountMxn.toFixed(2)}</td><td className="p-3 text-right font-mono">{d.isrWithheldMxn.toFixed(2)}</td><td className="p-3 text-xs">{etiquetaTratamiento(d.taxTreatment)}</td></tr>)}{filas.length === 0 && !cargando && <tr><td colSpan={7} className="p-4 text-sm text-on-surface-variant">Sin compras con impuestos en el rango.</td></tr>}</tbody>
        </table>
      </section>
    </main>
  );
}
