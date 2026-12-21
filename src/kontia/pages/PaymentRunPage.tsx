// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { generarArchivoBancario } from '../services/archivoBancarioService';
import { evaluarValidacionBancaria, compararClabeEsperada } from '../services/bankValidation';
import { listarCuentasProveedor, type CuentaProveedor } from '../services/providerBankAccountsService';
import { cargarActaConciliacionRun, generarTextoActa, generarCsvActa, type ActaConciliacionRun } from '../services/actaConciliacionRun';
import { generarPdfTexto } from '../services/pdfActa';
import {
  aplicarNotaCredito, aprobarPaymentRun, cancelarPaymentRun, crearPaymentRun, listarCreditosAplicados, listarDocumentosCredito, listarItemsPaymentRun, listarBancosPago, emparejarPagosBancos, ejecutarPaymentRun, listarConciliacionesRun, conciliarPaymentRun, desconciliarPaymentRun,
  listarPagosProgramados, listarPaymentRuns, type CreditoAplicado, type DocumentoElegible,
  type PagoProgramado, type PaymentRun, type ItemPaymentRun, type BancoPago, type ConciliacionRun, centavosDesdeTexto, totalPaymentRun,
} from '../services/paymentRunService';

type Entidad = { id: string; rfc: string; legal_name: string | null };
const INPUT = 'rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';
const money = (c: number) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(c / 100);

export function PaymentRunPage() {
  const { activeOrganization, activeRole, canAccessEntity } = useAuth();
  const org = activeOrganization?.id ?? '';
  const puede = ['owner', 'admin', 'accountant', 'treasury'].includes(activeRole ?? '');
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState('');
  const [pagos, setPagos] = useState<PagoProgramado[]>([]);
  const [runs, setRuns] = useState<PaymentRun[]>([]);
  const [creditos, setCreditos] = useState<CreditoAplicado[]>([]);
  const [notas, setNotas] = useState<DocumentoElegible[]>([]);
  const [facturas, setFacturas] = useState<DocumentoElegible[]>([]);
  const [seleccion, setSeleccion] = useState<string[]>([]);
  const [fecha, setFecha] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const [nota, setNota] = useState('');
  const [factura, setFactura] = useState('');
  const [montoNota, setMontoNota] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [cuentas, setCuentas] = useState<Array<{ id: string; code: string; name: string; type: string }>>([]);
  const [runAprobar, setRunAprobar] = useState('');
  const [pasivo, setPasivo] = useState('');
  const [bancoContable, setBancoContable] = useState('');
  const [runEjecutar, setRunEjecutar] = useState('');
  const [itemsEjecucion, setItemsEjecucion] = useState<ItemPaymentRun[]>([]);
  const [bancosPago, setBancosPago] = useState<BancoPago[]>([]);
  const [matches, setMatches] = useState<Record<string, string>>({});
  const [faltantes, setFaltantes] = useState<ItemPaymentRun[]>([]);
  const [cuentasProveedor, setCuentasProveedor] = useState<CuentaProveedor[]>([]);
  const [conciliaciones, setConciliaciones] = useState<ConciliacionRun[]>([]);
  const [acta, setActa] = useState<ActaConciliacionRun | null>(null);

  useEffect(() => {
    if (!org) return;
    void cargarEmpresasYActiva(org).then(({ entities, activa }) => {
      const lista = entities.filter((e) => canAccessEntity(e.id));
      const preferida = lista.find((e) => e.id === activa)?.id ?? lista[0]?.id ?? '';
      setEntidades(lista); setEntidad((p) => lista.some((e) => e.id === p) ? p : preferida);
    });
  }, [org]);

  const cargar = async () => {
    if (!org || !entidad) return;
    setCargando(true); setError(null);
    try {
      const [p, r, c, n, f, cu, con] = await Promise.all([listarPagosProgramados(org, entidad), listarPaymentRuns(org, entidad), listarCreditosAplicados(org, entidad), listarDocumentosCredito(org, entidad, 'E'), listarDocumentosCredito(org, entidad, 'I'), getSupabase().from('chart_of_accounts').select('id,account_code,account_name,account_type').eq('organization_id', org).eq('legal_entity_id', entidad).eq('is_active', true).order('account_code'), listarConciliacionesRun(org, entidad)]);
      setPagos(p); setRuns(r); setCreditos(c); setNotas(n); setFacturas(f); setCuentas(((cu.data ?? []) as Array<Record<string, unknown>>).map((x) => ({ id: String(x.id), code: String(x.account_code), name: String(x.account_name), type: String(x.account_type) }))); setConciliaciones(con);
    } catch (e) { setError((e as Error).message); }
    finally { setCargando(false); }
  };
  useEffect(() => { void cargar(); }, [org, entidad]);

  const total = useMemo(() => totalPaymentRun(pagos, seleccion), [pagos, seleccion]);
  const crear = async () => {
    if (!org || !entidad) return;
    setError(null); setAviso(null);
    try { const id = await crearPaymentRun(org, entidad, seleccion, fecha); setAviso('Payment run creado: ' + id.slice(0, 8) + '…'); setSeleccion([]); await cargar(); }
    catch (e) { setError((e as Error).message); }
  };
  const aprobar = async () => {
    setError(null); setAviso(null);
    try { const id = await aprobarPaymentRun(runAprobar, pasivo, bancoContable); setAviso('Lote aprobado. Propuesta de póliza creada: ' + id + '. Revísala y apruébala en Contabilidad electrónica.'); setRunAprobar(''); await cargar(); }
    catch (e) { setError((e as Error).message); }
  };

  const prepararEjecucion = async (runId: string) => {
    setError(null); setAviso(null); setRunEjecutar(runId);
    try {
      const [items, bancos, cuentas] = await Promise.all([listarItemsPaymentRun(runId), listarBancosPago(org, entidad), listarCuentasProveedor(org, entidad)]);
      setCuentasProveedor(cuentas);
      const r = emparejarPagosBancos(items, bancos);
      setItemsEjecucion(items); setBancosPago(bancos); setMatches(r.matches); setFaltantes(r.faltantes);
    } catch (e) { setError((e as Error).message); }
  };
  const ejecutar = async () => {
    if (!runEjecutar) return;
    setError(null); setAviso(null);
    try { const n = await ejecutarPaymentRun(runEjecutar, matches); setAviso('Pagos ejecutados: ' + n + '. El lote quedó pagado.'); setRunEjecutar(''); setItemsEjecucion([]); await cargar(); }
    catch (e) { setError((e as Error).message); }
  };

  const verActa = async (runId: string) => {
    setError(null);
    try { setActa(await cargarActaConciliacionRun(org, runId)); }
    catch (e) { setError((e as Error).message); }
  };
  const descargarPdf = async () => {
    if (!acta) return;
    const blob = await generarPdfTexto('Acta de conciliación de pagos', generarTextoActa(acta).split('\n'));
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'acta-conciliacion-lote-' + acta.runNumber + '.pdf'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const descargarActa = (tipo: 'txt'|'csv') => {
    if (!acta) return;
    const texto = tipo === 'txt' ? generarTextoActa(acta) : generarCsvActa(acta);
    const url = URL.createObjectURL(new Blob([texto], { type: tipo === 'txt' ? 'text/plain;charset=utf-8' : 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = 'acta-conciliacion-lote-' + acta.runNumber + '.' + tipo; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const cancelar = async (id: string) => {
    setError(null); setAviso(null);
    try { await cancelarPaymentRun(org, id); setAviso('Payment run cancelado; los pagos quedan disponibles.'); await cargar(); }
    catch (e) { setError((e as Error).message); }
  };
  const exportar = async (r: PaymentRun) => {
    setError(null);
    try {
      const text = await generarArchivoBancario(org, r.id, 'ap');
      const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = 'payment-run-' + r.runNumber + '.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setError((e as Error).message); }
  };
  const aplicar = async () => {
    setError(null); setAviso(null);
    try {
      const cents = centavosDesdeTexto(montoNota);
      await aplicarNotaCredito(nota, factura, cents);
      setAviso('Nota de crédito aplicada al saldo operativo. Genera su propuesta contable por separado.');
      setMontoNota(''); setNota(''); setFactura(''); await cargar();
    } catch (e) { setError((e as Error).message); }
  };

  const validaciones = itemsEjecucion.map((i) => { const b = bancosPago.find((x) => x.id === matches[i.paymentId]); const cuenta = cuentasProveedor.find((c) => c.isActive && c.providerRfc.toUpperCase() === i.issuerRfc.toUpperCase()); const comparacion = b && cuenta ? compararClabeEsperada(b.description, cuenta.clabe) : null; return { item: i, banco: b, validacion: b ? evaluarValidacionBancaria(i.invoiceName, b.description) : null, cuenta, comparacion }; });
  const clabeInvalida = validaciones.some((v) => v.validacion?.clabeValida === false || (v.comparacion !== null && (!v.comparacion.coincide || v.comparacion.valida === false)));

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-bold">Payment run y notas de crédito</h1><p className="mt-1 max-w-3xl text-sm text-on-surface-variant">Agrupa pagos programados de CxP y aplica notas de crédito contra facturas. No postea contabilidad automáticamente.</p></div><label className="text-xs">Entidad<select className={INPUT + ' ml-2'} value={entidad} onChange={(e) => setEntidad(e.target.value)}>{entidades.map((x) => <option key={x.id} value={x.id}>{x.legal_name || x.rfc}</option>)}</select></label></header>
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <h2 className="font-semibold">Nuevo payment run</h2>
        <p className="text-xs text-on-surface-variant">Selecciona pagos programados o aprobados. El lote es de programación/exportación; no paga ni aprueba por sí solo.</p>
        <div className="mt-3 max-h-72 overflow-auto rounded border border-outline-variant">
          <table className="w-full text-left text-xs"><thead className="border-b border-outline-variant uppercase text-on-surface-variant"><tr><th className="p-2">Sel.</th><th className="p-2">Proveedor</th><th className="p-2">Factura</th><th className="p-2">Fecha prog.</th><th className="p-2 text-right">Importe</th><th className="p-2">Estado</th></tr></thead><tbody>{pagos.map((p) => <tr key={p.id} className="border-b border-outline-variant/60"><td className="p-2"><input type="checkbox" checked={seleccion.includes(p.id)} onChange={(e) => setSeleccion((s) => e.target.checked ? [...s, p.id] : s.filter((x) => x !== p.id))} /></td><td className="p-2">{p.invoiceName}</td><td className="p-2 font-mono text-[11px]">{p.invoiceUuid}</td><td className="p-2">{p.scheduledDate}</td><td className="p-2 text-right font-mono">{money(p.amountCents)}</td><td className="p-2">{p.status}</td></tr>)}{pagos.length === 0 && <tr><td colSpan={6} className="p-2 text-on-surface-variant">Sin pagos programados.</td></tr>}</tbody></table>
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-2"><label className="text-xs">Fecha del lote<input type="date" className={INPUT} value={fecha} onChange={(e) => setFecha(e.target.value)} /></label><p className="text-sm">Total: <strong>{money(total)}</strong></p><button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary" disabled={!puede || !seleccion.length || cargando} onClick={() => void crear()}>Crear payment run</button></div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <h2 className="font-semibold">Aprobar lote con propuesta de póliza</h2>
        <p className="text-xs text-on-surface-variant">Aprueba los pagos del lote y genera una propuesta contable pendiente. No se postea automáticamente.</p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className="text-xs">Lote en borrador<select className={INPUT} value={runAprobar} onChange={(e) => setRunAprobar(e.target.value)}><option value="">Selecciona</option>{runs.filter((r) => r.status === 'draft').map((r) => <option key={r.id} value={r.id}>#{r.runNumber} · {money(r.totalCents)}</option>)}</select></label>
          <label className="text-xs">Cuenta proveedores (pasivo)<select className={INPUT} value={pasivo} onChange={(e) => setPasivo(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'liability').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select></label>
          <label className="text-xs">Cuenta banco (activo)<select className={INPUT} value={bancoContable} onChange={(e) => setBancoContable(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'asset').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select></label>
          <div className="flex items-end"><button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary" disabled={!puede || !runAprobar || !pasivo || !bancoContable} onClick={() => void aprobar()}>Aprobar lote</button></div>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <h2 className="font-semibold">Ejecutar pagos del lote</h2>
        <p className="text-xs text-on-surface-variant">Empareja cada pago con un egreso bancario MXN por el importe exacto. La ejecución es atómica.</p>
        <div className="mt-3 flex flex-wrap items-end gap-2"><label className="text-xs">Lote aprobado<select className={INPUT} value={runEjecutar} onChange={(e) => { setRunEjecutar(e.target.value); setItemsEjecucion([]); setMatches({}); setFaltantes([]); }}><option value="">Selecciona</option>{runs.filter((r) => r.status === 'approved').map((r) => <option key={r.id} value={r.id}>#{r.runNumber} · {money(r.totalCents)}</option>)}</select></label><button type="button" className={INPUT} disabled={!runEjecutar} onClick={() => void prepararEjecucion(runEjecutar)}>Preparar</button>{itemsEjecucion.length > 0 && faltantes.length === 0 && !clabeInvalida && runs.find((r) => r.id === runEjecutar)?.proposalStatus === 'posted' && <button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary" onClick={() => void ejecutar()}>Ejecutar pagos</button>}</div>
        {itemsEjecucion.length > 0 && <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="border-b border-outline-variant uppercase text-on-surface-variant"><tr><th className="p-2">Proveedor</th><th className="p-2">Factura</th><th className="p-2 text-right">Pago</th><th className="p-2">Banco</th><th className="p-2">Validación</th></tr></thead><tbody>{validaciones.map(({ item: i, banco: b, validacion: v, comparacion: cmp }) => <tr key={i.paymentId} className="border-b border-outline-variant/60"><td className="p-2">{i.invoiceName}</td><td className="p-2 font-mono text-[11px]">{i.invoiceUuid}</td><td className="p-2 text-right font-mono">{money(i.amountCents)}</td><td className="p-2">{b ? b.transactionDate + ' · ' + b.description : <span className="text-red-700">Sin movimiento exacto</span>}</td><td className="p-2">{v ? (cmp ? (cmp.coincide ? <span className="text-emerald-800">CLABE registrada coincide</span> : <span className="text-red-700">CLABE no coincide</span>) : v.clabeValida === false ? <span className="text-red-700">CLABE inválida</span> : v.clabe ? <span className="text-emerald-800">CLABE válida · nombre {v.beneficiarioScore}%</span> : <span className="text-amber-800">Sin CLABE registrada · nombre {v.beneficiarioScore}%</span>) : '—'}</td></tr>)}</tbody></table></div>}
        {clabeInvalida && <p className="mt-2 text-xs text-red-700">Hay una CLABE con dígito verificador inválido; corrige el movimiento antes de ejecutar.</p>}
        {faltantes.length > 0 && <p className="mt-2 text-xs text-red-700">Faltan movimientos exactos para {faltantes.length} pago(s). No se ejecutará el lote.</p>}
        {itemsEjecucion.length > 0 && runs.find((r) => r.id === runEjecutar)?.proposalStatus !== 'posted' && <p className="mt-2 text-xs text-amber-800">La póliza del lote no está aprobada. Apruébala en Contabilidad electrónica antes de ejecutar pagos.</p>}
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <h2 className="font-semibold">Conciliación formal del lote</h2>
        <p className="text-xs text-on-surface-variant">Sólo lotes pagados. Marca sus movimientos bancarios como conciliados; permite desconciliar.</p>
        <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="border-b border-outline-variant uppercase text-on-surface-variant"><tr><th className="p-2">Lote</th><th className="p-2">Estado</th><th className="p-2">Conciliación</th><th className="p-2">Acción</th></tr></thead><tbody>{runs.filter((r) => r.status === 'paid').map((r) => { const c = conciliaciones.find((x) => x.runId === r.id && x.status === 'reconciled'); return <tr key={r.id} className="border-b border-outline-variant/60"><td className="p-2">#{r.runNumber} · {money(r.totalCents)}</td><td className="p-2">{r.status}</td><td className="p-2">{c ? 'Conciliado' : 'Sin conciliar'}</td><td className="p-2">{c ? <><button type="button" className="rounded border border-outline-variant px-2 py-1" onClick={() => void verActa(r.id)}>Acta</button><button type="button" className="ml-1 rounded border border-outline-variant px-2 py-1" onClick={() => void desconciliarPaymentRun(c.id).then(cargar)}>Desconciliar</button></> : <button type="button" className="rounded border border-outline-variant px-2 py-1" onClick={() => void conciliarPaymentRun(r.id).then(cargar)}>Conciliar</button>}</td></tr>; })}{!runs.some((r) => r.status === 'paid') && <tr><td colSpan={4} className="p-2 text-on-surface-variant">Sin lotes pagados.</td></tr>}</tbody></table></div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><h2 className="font-semibold">Payment runs</h2><div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="border-b border-outline-variant uppercase text-on-surface-variant"><tr><th className="p-2">#</th><th className="p-2">Fecha</th><th className="p-2">Pagos</th><th className="p-2 text-right">Total</th><th className="p-2">Estado</th><th className="p-2">Acciones</th></tr></thead><tbody>{runs.map((r) => <tr key={r.id} className="border-b border-outline-variant/60"><td className="p-2">{r.runNumber}</td><td className="p-2">{r.scheduledDate}</td><td className="p-2">{r.items}</td><td className="p-2 text-right font-mono">{money(r.totalCents)}</td><td className="p-2">{r.status}{r.proposalId && <span className="block font-mono text-[10px]">{r.proposalId.slice(0, 8)}…</span>}</td><td className="p-2"><button type="button" className="mr-1 rounded border border-outline-variant px-2 py-1" onClick={() => void exportar(r)}>CSV</button>{r.status === 'draft' && puede && <button type="button" className="rounded border border-outline-variant px-2 py-1" onClick={() => void cancelar(r.id)}>Cancelar</button>}</td></tr>)}{runs.length === 0 && <tr><td colSpan={6} className="p-2 text-on-surface-variant">Sin payment runs.</td></tr>}</tbody></table></div></section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><h2 className="font-semibold">Notas de crédito</h2><p className="text-xs text-on-surface-variant">Aplica una nota de crédito externa a una factura. El importe es en MXN.</p><div className="mt-3 grid gap-3 md:grid-cols-4"><label className="text-xs">Nota de crédito<select className={INPUT} value={nota} onChange={(e) => setNota(e.target.value)}><option value="">Selecciona</option>{notas.map((n) => <option key={n.id} value={n.id}>{n.uuid} · {n.nombre}</option>)}</select></label><label className="text-xs">Factura<select className={INPUT} value={factura} onChange={(e) => setFactura(e.target.value)}><option value="">Selecciona</option>{facturas.map((f) => <option key={f.id} value={f.id}>{f.uuid} · {f.nombre}</option>)}</select></label><label className="text-xs">Importe MXN<input className={INPUT} value={montoNota} onChange={(e) => setMontoNota(e.target.value)} placeholder="0.00" /></label><div className="flex items-end"><button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary" disabled={!puede || !nota || !factura || !montoNota} onClick={() => void aplicar()}>Aplicar nota</button></div></div><div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="border-b border-outline-variant uppercase text-on-surface-variant"><tr><th className="p-2">Fecha</th><th className="p-2">Nota</th><th className="p-2">Factura</th><th className="p-2 text-right">Importe</th></tr></thead><tbody>{creditos.map((c) => <tr key={c.id} className="border-b border-outline-variant/60"><td className="p-2">{new Date(c.createdAt).toLocaleDateString('es-MX')}</td><td className="p-2 font-mono">{c.creditCfdiId.slice(0, 8)}…</td><td className="p-2 font-mono">{c.invoiceCfdiId.slice(0, 8)}…</td><td className="p-2 text-right font-mono">{money(c.amountCents)}</td></tr>)}{creditos.length === 0 && <tr><td colSpan={4} className="p-2 text-on-surface-variant">Sin notas aplicadas.</td></tr>}</tbody></table></div></section>
    </main>
  );
}
