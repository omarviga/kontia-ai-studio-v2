// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import {
  abrirArchivoExtranjero, calcularPagoMxn, cambiarEstadoExtranjero, crearDocumentoExtranjero, generarPropuestaDocumentoExtranjero, generarPropuestaFiscalIva, reversarPropuestaFiscalIva, cancelarReversoIva, cancelarReversoPago, liquidarDocumentoExtranjero, listarBancosLiquidacion, listarCuentasExtranjeras, listarDocumentosExtranjeros, listarMovimientosBancarios, listarPagosExtranjeros, listarRevaluaciones, resumenExtranjero, revaluarDocumentoExtranjero, cancelarRevaluacionPendiente, reversarRevaluacionAprobada, reversarPagoAprobado, conciliarPagoExtranjero, desconciliarPagoExtranjero, listarConciliacionesPago, listarCancelacionesReversos,
  type BancoLiquidacion, type CuentaExtranjera, type DocumentoExtranjero, type MovimientoBancario, type PagoExtranjero, type RevaluacionExtranjera, type TipoDocumentoExtranjero, type ConciliacionPagoExtranjero, type CancelacionReversoExtranjero,
} from '../services/documentosExtranjerosService';
import { procesarFacturaExtranjera } from '../services/importer/facturaExtranjeraOcr';
import type { FacturaExtranjeraExtraida } from '../services/importer/ocrFacturaExtranjera';
import type { ProgresoOcr } from '../services/importer/ocr';
import { obtenerTipoCambio } from '../services/tiposCambioService';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const INPUT = 'w-full rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';

export function DocumentosExtranjerosPage() {
  const { activeOrganization, activeLegalEntity, activeLegalEntityId } = useAuth();
  const org = activeOrganization?.id ?? '';
  const entidad = activeLegalEntityId ?? '';
  const [documentos, setDocumentos] = useState<DocumentoExtranjero[]>([]);
  const [tipo, setTipo] = useState<TipoDocumentoExtranjero>('payable');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<FacturaExtranjeraExtraida | null>(null);
  const [ocrCargando, setOcrCargando] = useState(false);
  const [ocrProgreso, setOcrProgreso] = useState<ProgresoOcr | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [cuentas, setCuentas] = useState<CuentaExtranjera[]>([]);
  const [docPropuesta, setDocPropuesta] = useState('');
  const [cuentaDebe, setCuentaDebe] = useState('');
  const [cuentaHaber, setCuentaHaber] = useState('');
  const [bancos, setBancos] = useState<BancoLiquidacion[]>([]);
  const [docLiquidar, setDocLiquidar] = useState('');
  const [fechaPago, setFechaPago] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const [tcPago, setTcPago] = useState('');
  const [montoPago, setMontoPago] = useState('');
  const [isrPagar, setIsrPagar] = useState('');
  const [movimientos, setMovimientos] = useState<MovimientoBancario[]>([]);
  const [movimientoPago, setMovimientoPago] = useState('');
  const [pagos, setPagos] = useState<PagoExtranjero[]>([]);
  const [revaluaciones, setRevaluaciones] = useState<RevaluacionExtranjera[]>([]);
  const [conciliaciones, setConciliaciones] = useState<ConciliacionPagoExtranjero[]>([]);
  const [docIva, setDocIva] = useState('');
  const [ivaCredito, setIvaCredito] = useState('');
  const [ivaPagar, setIvaPagar] = useState('');
  const [docIvaReverso, setDocIvaReverso] = useState('');
  const [docIvaReversoCancelar, setDocIvaReversoCancelar] = useState('');
  const [cancelaciones, setCancelaciones] = useState<CancelacionReversoExtranjero[]>([]);
  const [bancoPago, setBancoPago] = useState('');
  const [fxGanancia, setFxGanancia] = useState('');
  const [fxPerdida, setFxPerdida] = useState('');
  const [fechaCierre, setFechaCierre] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const [fxRevalGanancia, setFxRevalGanancia] = useState('');
  const [fxRevalPerdida, setFxRevalPerdida] = useState('');
  const [revaluando, setRevaluando] = useState(false);

  const cargar = async () => {
    if (!org || !entidad) return;
    setCargando(true); setError(null);
    try {
      const [docs, c, b, pag, rev, con, canc] = await Promise.all([listarDocumentosExtranjeros(org, entidad), listarCuentasExtranjeras(org, entidad), listarBancosLiquidacion(org, entidad), listarPagosExtranjeros(org, entidad), listarRevaluaciones(org, entidad), listarConciliacionesPago(org, entidad), listarCancelacionesReversos(org, entidad)]);
      setDocumentos(docs); setCuentas(c); setBancos(b); setPagos(pag); setRevaluaciones(rev); setConciliaciones(con); setCancelaciones(canc);
    }
    catch (e) { setError((e as Error).message); }
    finally { setCargando(false); }
  };
  useEffect(() => { void cargar(); }, [org, entidad]);

  const lista = useMemo(() => documentos.filter((d) => d.kind === tipo), [documentos, tipo]);
  const resumen = useMemo(() => resumenExtranjero(lista), [lista]);

  const escanear = async (file?: File) => {
    if (!file) return;
    setArchivo(file);
    setOcrCargando(true); setOcrError(null); setOcrProgreso(null); setError(null);
    try {
      const r = await procesarFacturaExtranjera(file, (progreso) => setOcrProgreso(progreso));
      let extraida = r.extraida;
      let mensajeDof = '';
      if (extraida.moneda && extraida.fecha) {
        const fx = await obtenerTipoCambio(extraida.moneda, extraida.fecha);
        if (fx) {
          extraida = { ...extraida, tipoCambioSugerido: fx.rateDof };
          mensajeDof = ' Tipo de cambio DOF ' + fx.rateDof + ' del ' + fx.rateDate + '.';
        } else {
          mensajeDof = ' No hay tipo de cambio cargado para esa fecha/moneda; captúralo manualmente.';
        }
      }
      setPrefill(extraida);
      setFormKey((k) => k + 1);
      setAviso('OCR completado con ' + extraida.confianza + '% de confianza. Revisa los campos antes de guardar.' + mensajeDof);
    } catch (e) {
      setOcrError((e as Error).message);
    } finally {
      setOcrCargando(false);
    }
  };

  const propuesta = async () => {
    if (!org || !docPropuesta) return;
    setError(null); setAviso(null);
    try {
      const doc = documentos.find((d) => d.id === docPropuesta);
      if (!doc) throw new Error('Documento no encontrado.');
      const debe = cuentas.find((c) => c.id === cuentaDebe);
      const haber = cuentas.find((c) => c.id === cuentaHaber);
      if (!debe || !haber) throw new Error('Selecciona las cuentas de debe y haber.');
      const id = await generarPropuestaDocumentoExtranjero({
        organizationId: org, documentId: doc.id, debitAccountId: debe.id, creditAccountId: haber.id,
        debitType: debe.type, creditType: haber.type,
      });
      setAviso('Propuesta contable creada: ' + id + '. Apruébala en Contabilidad electrónica.');
      setDocPropuesta(''); setCuentaDebe(''); setCuentaHaber('');
      await cargar();
    } catch (e) { setError((e as Error).message); }
  };

  const usarTipoDof = async () => {
    if (!formRef.current) return;
    setError(null); setAviso(null);
    try {
      const fd = new FormData(formRef.current);
      const currency = String(fd.get('currency') ?? '');
      const fecha = String(fd.get('issueDate') ?? '');
      const fx = await obtenerTipoCambio(currency, fecha);
      if (!fx) throw new Error('No hay tipo de cambio cargado para ' + currency + ' en ' + fecha + '. Cárgalo en Configuración → Tipos de cambio.');
      const input = formRef.current.elements.namedItem('rate') as HTMLInputElement | null;
      if (input) input.value = String(fx.rateDof);
      setAviso('Tipo de cambio DOF ' + fx.rateDof + ' del ' + fx.rateDate + ' aplicado.');
    } catch (e) { setError((e as Error).message); }
  };

  const revaluar = async () => {
    if (!org) return;
    setRevaluando(true); setError(null); setAviso(null);
    const abiertos = lista.filter((d) => d.status === 'open' && d.proposalId);
    let propuestas = 0; const problemas: string[] = [];
    try {
      for (const d of abiertos) {
        try {
          const r = await revaluarDocumentoExtranjero({ organizationId: org, documentId: d.id, cutoffDate: fechaCierre, fxGainAccountId: fxRevalGanancia, fxLossAccountId: fxRevalPerdida });
          if (r.proposalId) propuestas++;
        } catch (e) { problemas.push(d.counterpartyName + ': ' + (e as Error).message); }
      }
      setAviso('Revaluación al ' + fechaCierre + ': ' + propuestas + ' propuesta(s) pendientes de aprobación de ' + abiertos.length + ' compra(s) abierta(s).' + (problemas.length ? ' Sin procesar: ' + problemas.length : ''));
      if (problemas.length) setError(problemas.join(' · '));
      await cargar();
    } finally { setRevaluando(false); }
  };

  const cargarMovimientos = async (bankId: string) => {
    setMovimientoPago('');
    if (!bankId) { setMovimientos([]); return; }
    try { setMovimientos(await listarMovimientosBancarios(org, entidad, bankId)); }
    catch (e) { setError((e as Error).message); setMovimientos([]); }
  };

  const propuestaIva = async () => {
    if (!org || !docIva) return;
    setError(null); setAviso(null);
    try {
      const id = await generarPropuestaFiscalIva({ organizationId: org, documentId: docIva, creditAccountId: ivaCredito, payableAccountId: ivaPagar });
      setAviso('Propuesta de IVA creada: ' + id + '. Apruébala en Contabilidad electrónica.');
      setDocIva(''); setIvaCredito(''); setIvaPagar('');
      await cargar();
    } catch (e) { setError((e as Error).message); }
  };

  const reversarIva = async () => {
    if (!org || !docIvaReverso) return;
    setError(null); setAviso(null);
    try {
      const id = await reversarPropuestaFiscalIva(org, docIvaReverso);
      setAviso('Reverso de IVA pendiente de aprobación: ' + id);
      setDocIvaReverso('');
      await cargar();
    } catch (e) { setError((e as Error).message); }
  };

  const liquidar = async () => {
    if (!org || !docLiquidar) return;
    setError(null); setAviso(null);
    try {
      const r = await liquidarDocumentoExtranjero({
        organizationId: org, documentId: docLiquidar, paymentDate: fechaPago, paymentRate: Number(tcPago), amountForeign: Number(montoPago),
        bankAccountId: bancoPago, fxGainAccountId: fxGanancia, fxLossAccountId: fxPerdida, bankTransactionId: movimientoPago || null, isrAccountId: isrPagar || null,
      });
      setAviso('Liquidación pendiente de aprobación: ' + r.proposalId + ' · pagado MXN ' + r.paidMxn + ' · diferencia ' + r.difference + ' · saldo ' + r.remainingForeign);
      setDocLiquidar(''); setTcPago(''); setMontoPago(''); setIsrPagar(''); setBancoPago(''); setMovimientoPago(''); setMovimientos([]); setFxGanancia(''); setFxPerdida('');
      await cargar();
    } catch (e) { setError((e as Error).message); }
  };

  const alta = async (form: FormData) => {
    if (!org || !entidad) return;
    setError(null); setAviso(null);
    try {
      await crearDocumentoExtranjero({
        organizationId: org, legalEntityId: entidad, kind: tipo,
        counterpartyName: String(form.get('name') ?? ''), country: String(form.get('country') ?? '') || undefined,
        taxId: String(form.get('taxId') ?? '') || undefined, documentNumber: String(form.get('number') ?? '') || undefined,
        issueDate: String(form.get('issueDate') ?? ''), dueDate: String(form.get('dueDate') ?? '') || null,
        currency: String(form.get('currency') ?? 'USD'), amountForeign: Number(form.get('amount') ?? 0),
        exchangeRate: Number(form.get('rate') ?? 0), notes: String(form.get('notes') ?? '') || undefined,
        taxTreatment: String(form.get('taxTreatment') ?? 'none') as 'none' | 'iva_servicios' | 'iva_isr_servicios' | 'iva_bienes',
        ivaRate: Number(form.get('ivaRate') ?? 0), isrRate: Number(form.get('isrRate') ?? 0), taxNotes: String(form.get('taxNotes') ?? '') || undefined,
        file: archivo ?? undefined,
      });
      setAviso('Compra en el extranjero registrada.');
      setArchivo(null); setPrefill(null); setFormKey((k) => k + 1);
      await cargar();
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Compras en el extranjero</h1>
          <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
            Proveedores y clientes del extranjero no emiten CFDI. Captura la factura/PDF, su moneda y tipo de cambio;
            KONTIA guarda el equivalente MXN para control y exposición.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {activeLegalEntity && (
            <span className="rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 text-xs text-on-surface-variant">
              {activeLegalEntity.legal_name || activeLegalEntity.rfc}{activeLegalEntity.rfc ? ` · ${activeLegalEntity.rfc}` : ''}
            </span>
          )}
          <button type="button" className={INPUT + ' w-auto'} onClick={() => void cargar()}>Actualizar</button>
        </div>
      </header>

      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}

      <div className="flex gap-2">
        {(['payable', 'receivable'] as const).map((k) => (
          <button key={k} type="button" onClick={() => setTipo(k)} className={'rounded-full px-4 py-2 text-sm ' + (tipo === k ? 'bg-primary text-on-primary' : 'border border-outline-variant')}>
            {k === 'payable' ? 'Por pagar' : 'Por cobrar'}
          </button>
        ))}
      </div>

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">Documentos abiertos</p><p className="mt-1 text-2xl font-bold">{resumen.abiertos}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">Equivalente MXN abierto</p><p className="mt-1 text-2xl font-bold">{dinero(resumen.mxn)}</p></div>
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">Monedas</p><p className="mt-1 text-sm">{resumen.porMoneda.map((m) => m.moneda + ': ' + dinero(m.mxn)).join(' · ') || '—'}</p></div>
      </section>

      <details className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4" open>
        <summary className="cursor-pointer font-semibold">Registrar compra</summary>
        <div className="mb-4 rounded-xl border border-outline-variant bg-surface-container-high p-3">
          <p className="font-semibold">Escanear factura extranjera (OCR)</p>
          <p className="mt-1 text-xs text-on-surface-variant">PDF o imagen. El OCR corre en tu navegador; el archivo no se sube a un servidor.</p>
          <input type="file" accept=".pdf,image/png,image/jpeg,image/webp" className="mt-2 block w-full text-xs" disabled={ocrCargando} onChange={(e) => void escanear(e.target.files?.[0])} />
          {ocrCargando && <p className="mt-2 text-xs text-on-surface-variant">{ocrProgreso?.mensaje ?? 'Procesando…'} {ocrProgreso ? '(' + ocrProgreso.porcentaje + '%)' : ''}</p>}
          {ocrError && <p role="alert" className="mt-2 text-xs text-red-700">{ocrError}</p>}
          {archivo && <p className="mt-2 text-xs text-on-surface-variant">Adjunto: {archivo.name} ({(archivo.size / 1024).toFixed(0)} KB)</p>}
          {prefill && !ocrCargando && (
            <div className="mt-2 text-xs text-on-surface-variant">
              <p>Confianza: {prefill.confianza}% · campos detectados: {prefill.camposDetectados}/6</p>
              <p>Proveedor: {prefill.proveedor ?? '—'} · Factura: {prefill.numeroFactura ?? '—'} · Moneda: {prefill.moneda ?? '—'} · Total: {prefill.importe ?? '—'}</p>
              {prefill.advertencias.length > 0 && <ul className="mt-1 list-disc pl-4 text-amber-800">{prefill.advertencias.map((a) => <li key={a}>{a}</li>)}</ul>}
            </div>
          )}
        </div>
        <form ref={formRef} key={formKey} className="mt-3 grid gap-3 md:grid-cols-4" onSubmit={(e) => { e.preventDefault(); void alta(new FormData(e.currentTarget)); }}>
          <label className="text-xs">Contraparte<input name="name" required defaultValue={prefill?.proveedor ?? ''} className={INPUT} /></label>
          <label className="text-xs">País<input name="country" defaultValue={prefill?.pais ?? ''} className={INPUT} placeholder="US" /></label>
          <label className="text-xs">Tax ID / VAT<input name="taxId" defaultValue={prefill?.taxId ?? ''} className={INPUT} /></label>
          <label className="text-xs">Número de factura<input name="number" defaultValue={prefill?.numeroFactura ?? ''} className={INPUT} /></label>
          <label className="text-xs">Fecha<input name="issueDate" type="date" required defaultValue={prefill?.fecha ?? ''} className={INPUT} /></label>
          <label className="text-xs">Vencimiento<input name="dueDate" type="date" defaultValue={prefill?.vencimiento ?? ''} className={INPUT} /></label>
          <label className="text-xs">Moneda<input name="currency" defaultValue={prefill?.moneda ?? "USD"} maxLength={3} required className={INPUT} /></label>
          <label className="text-xs">Importe extranjero<input name="amount" type="number" min="0.01" step="0.01" required defaultValue={prefill?.importe ?? ''} className={INPUT} /></label>
          <label className="text-xs">Tipo de cambio<input name="rate" type="number" min="0.000001" step="0.000001" required defaultValue={prefill?.tipoCambioSugerido ?? ''} className={INPUT} /></label>
          <div className="flex items-end"><button type="button" className={INPUT} onClick={() => void usarTipoDof()}>Usar DOF</button></div>
          <label className="text-xs">Tratamiento fiscal
            <select name="taxTreatment" defaultValue="none" className={INPUT}><option value="none">Sin impuestos</option><option value="iva_servicios">IVA servicios (16%)</option><option value="iva_isr_servicios">IVA + ISR servicios</option><option value="iva_bienes">IVA importación de bienes</option></select>
          </label>
          <label className="text-xs">IVA %<input name="ivaRate" type="number" min="0" max="100" step="0.01" defaultValue="16" className={INPUT} /></label>
          <label className="text-xs">ISR retención %<input name="isrRate" type="number" min="0" max="100" step="0.01" defaultValue="25" className={INPUT} /></label>
          <label className="text-xs md:col-span-2">Notas fiscales<input name="taxNotes" className={INPUT} placeholder="Tratado, retención, pedimento…" /></label>
          <label className="text-xs md:col-span-2">Notas<input name="notes" className={INPUT} /></label>
          <div className="flex items-end"><button type="submit" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary">Guardar</button></div>
        </form>
      </details>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <p className="font-semibold">Generar propuesta contable</p>
        <p className="mt-1 text-xs text-on-surface-variant">
          Elige el documento y las cuentas. La propuesta queda en borrador; no se postea automáticamente.
        </p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className="text-xs">Compra
            <select className={INPUT} value={docPropuesta} onChange={(e) => { setDocPropuesta(e.target.value); setCuentaDebe(''); setCuentaHaber(''); }}>
              <option value="">Selecciona</option>
              {lista.filter((d) => d.status === 'open' && !d.proposalId).map((d) => <option key={d.id} value={d.id}>{d.counterpartyName} · {d.currency} {d.amountForeign} · {d.documentNumber || 's/n'}</option>)}
            </select>
          </label>
          <label className="text-xs">Cuenta debe
            <select className={INPUT} value={cuentaDebe} onChange={(e) => setCuentaDebe(e.target.value)}>
              <option value="">Selecciona</option>
              {cuentas.filter((c) => tipo === 'payable' ? ['asset', 'expense', 'cost'].includes(c.type) : c.type === 'asset').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
            </select>
          </label>
          <label className="text-xs">Cuenta haber
            <select className={INPUT} value={cuentaHaber} onChange={(e) => setCuentaHaber(e.target.value)}>
              <option value="">Selecciona</option>
              {cuentas.filter((c) => tipo === 'payable' ? c.type === 'liability' : c.type === 'revenue').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
            </select>
          </label>
          <div className="flex items-end"><button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary" disabled={!docPropuesta || !cuentaDebe || !cuentaHaber} onClick={() => void propuesta()}>Generar propuesta</button></div>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <p className="font-semibold">Propuesta fiscal de IVA</p>
        <p className="mt-1 text-xs text-on-surface-variant">
          Genera el asiento de IVA acreditable contra IVA por pagar. Es una propuesta separada y requiere aprobación.
        </p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className="text-xs">Compra con IVA
            <select className={INPUT} value={docIva} onChange={(e) => setDocIva(e.target.value)}>
              <option value="">Selecciona</option>
              {lista.filter((d) => d.taxTreatment !== 'none' && d.ivaAmountMxn > 0 && !d.taxProposalId).map((d) => <option key={d.id} value={d.id}>{d.counterpartyName} · IVA {d.ivaAmountMxn.toFixed(2)}</option>)}
            </select>
          </label>
          <label className="text-xs">IVA acreditable (activo)
            <select className={INPUT} value={ivaCredito} onChange={(e) => setIvaCredito(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'asset').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <label className="text-xs">IVA por pagar (pasivo)
            <select className={INPUT} value={ivaPagar} onChange={(e) => setIvaPagar(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'liability').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <div className="flex items-end"><button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary" disabled={!docIva || !ivaCredito || !ivaPagar} onClick={() => void propuestaIva()}>Generar IVA</button></div>
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-outline-variant pt-3">
          <label className="text-xs">Reversar IVA de compra
            <select className={INPUT} value={docIvaReverso} onChange={(e) => setDocIvaReverso(e.target.value)}><option value="">Selecciona</option>{lista.filter((d) => d.taxProposalId && !d.taxReversalProposalId && !d.taxReversedAt).map((d) => <option key={d.id} value={d.id}>{d.counterpartyName} · IVA {d.ivaAmountMxn.toFixed(2)}</option>)}</select>
          </label>
          <button type="button" className="rounded-lg border border-outline-variant px-4 py-2 text-sm" disabled={!docIvaReverso} onClick={() => void reversarIva()}>Reversar IVA</button>
        </div>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="text-xs">Cancelar reverso de IVA pendiente
            <select className={INPUT} value={docIvaReversoCancelar} onChange={(e) => setDocIvaReversoCancelar(e.target.value)}><option value="">Selecciona</option>{lista.filter((d) => d.taxReversalProposalId).map((d) => <option key={d.id} value={d.id}>{d.counterpartyName}</option>)}</select>
          </label>
          <button type="button" className="rounded-lg border border-outline-variant px-4 py-2 text-sm" disabled={!docIvaReversoCancelar} onClick={() => void cancelarReversoIva(org, docIvaReversoCancelar).then(() => { setDocIvaReversoCancelar(''); return cargar(); })}>Cancelar reverso IVA</button>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <p className="font-semibold">Liquidar compra y diferencia cambiaria</p>
        <p className="mt-1 text-xs text-on-surface-variant">
          Pago/cobro parcial o total. Requiere la propuesta original ya generada. La diferencia se registra como ganancia o pérdida cambiaria.
        </p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className="text-xs">Documento
            <select className={INPUT} value={docLiquidar} onChange={(e) => { setDocLiquidar(e.target.value); const d = lista.find((x) => x.id === e.target.value); setMontoPago(d ? String(Math.round((d.amountForeign - d.settledForeign) * 100) / 100) : ''); }}>
              <option value="">Selecciona</option>
              {lista.filter((d) => d.status === 'open' && d.proposalId).map((d) => <option key={d.id} value={d.id}>{d.counterpartyName} · saldo {d.currency} {(d.amountForeign - d.settledForeign).toFixed(2)}</option>)}
            </select>
          </label>
          <label className="text-xs">Monto extranjero<input type="number" min="0.01" step="0.01" className={INPUT} value={montoPago} onChange={(e) => setMontoPago(e.target.value)} placeholder="Parcial o total" /></label>
          <label className="text-xs">Fecha pago/cobro<input type="date" className={INPUT} value={fechaPago} onChange={(e) => setFechaPago(e.target.value)} /></label>
          <label className="text-xs">Tipo de cambio de pago<input type="number" min="0.000001" step="0.000001" className={INPUT} value={tcPago} onChange={(e) => setTcPago(e.target.value)} /></label>
          <label className="text-xs">Banco MXN
            <select className={INPUT} value={bancoPago} onChange={(e) => { setBancoPago(e.target.value); void cargarMovimientos(e.target.value); }}><option value="">Selecciona</option>{bancos.map((b) => <option key={b.id} value={b.id}>{b.bankName} · {b.accountNumber}</option>)}</select>
          </label>
          <label className="text-xs">ISR retenido por pagar (pasivo)
            <select className={INPUT} value={isrPagar} onChange={(e) => setIsrPagar(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'liability').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <label className="text-xs">Movimiento bancario (opcional)
            <select className={INPUT} value={movimientoPago} onChange={(e) => setMovimientoPago(e.target.value)}><option value="">Sin vincular</option>{movimientos.map((m) => <option key={m.id} value={m.id}>{m.transactionDate} · {m.description.slice(0, 40)} · {m.amount.toFixed(2)}</option>)}</select>
          </label>
          <label className="text-xs">Cuenta ganancia cambiaria
            <select className={INPUT} value={fxGanancia} onChange={(e) => setFxGanancia(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'revenue').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <label className="text-xs">Cuenta pérdida cambiaria
            <select className={INPUT} value={fxPerdida} onChange={(e) => setFxPerdida(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'expense').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <div className="flex items-end"><button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary" disabled={!docLiquidar || !montoPago || !tcPago || !bancoPago || !fxGanancia || !fxPerdida} onClick={() => void liquidar()}>Liquidar</button></div>
        </div>
        {docLiquidar && tcPago && (() => {
          const d = lista.find((x) => x.id === docLiquidar);
          if (!d) return null;
          try {
            const paid = calcularPagoMxn(Number(montoPago), Number(tcPago));
            const rem = d.amountForeign - d.settledForeign;
            const book = Number(montoPago) >= rem - 0.005 ? d.carryingMxn : d.carryingMxn * Number(montoPago) / rem;
            const isr = Number(montoPago) >= rem - 0.005 ? d.isrWithheldMxn : d.isrWithheldMxn * Number(montoPago) / d.amountForeign;
            return <p className="mt-2 text-xs text-on-surface-variant">Bruto MXN: {paid.toFixed(2)} · ISR: {isr.toFixed(2)} · Neto banco: {(paid - isr).toFixed(2)} · Valor libros: {book.toFixed(2)} · Diferencia: {(paid - book).toFixed(2)} · Saldo: {(rem - Number(montoPago)).toFixed(2)}</p>;
          } catch { return null; }
        })()}
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <p className="font-semibold">Revaluación de saldos al cierre</p>
        <p className="mt-1 text-xs text-on-surface-variant">
          Reexpresa las compras abiertas al tipo de cambio de cierre. Genera una propuesta por compra; no se postea automáticamente.
        </p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className="text-xs">Fecha de cierre<input type="date" className={INPUT} value={fechaCierre} onChange={(e) => setFechaCierre(e.target.value)} /></label>
          <label className="text-xs">Cuenta ganancia cambiaria
            <select className={INPUT} value={fxRevalGanancia} onChange={(e) => setFxRevalGanancia(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'revenue').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <label className="text-xs">Cuenta pérdida cambiaria
            <select className={INPUT} value={fxRevalPerdida} onChange={(e) => setFxRevalPerdida(e.target.value)}><option value="">Selecciona</option>{cuentas.filter((c) => c.type === 'expense').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</select>
          </label>
          <div className="flex items-end"><button type="button" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary" disabled={revaluando || !fxRevalGanancia || !fxRevalPerdida} onClick={() => void revaluar()}>{revaluando ? 'Revaluando…' : 'Revaluar abiertas'}</button></div>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <p className="font-semibold">Revaluaciones</p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-outline-variant uppercase tracking-wide text-on-surface-variant"><tr><th className="p-2">Cierre</th><th className="p-2">Compra</th><th className="p-2 text-right">Diferencia</th><th className="p-2">Estado</th><th className="p-2">Acciones</th></tr></thead>
            <tbody>
              {revaluaciones.filter((r) => { const d = documentos.find((q) => q.id === r.foreignDocumentId); return d && d.kind === tipo; }).map((r) => {
                const d = documentos.find((q) => q.id === r.foreignDocumentId)!;
                return <tr key={r.id} className="border-b border-outline-variant/60"><td className="p-2">{r.cutoffDate}</td><td className="p-2">{d.counterpartyName}</td><td className="p-2 text-right font-mono">{r.differenceMxn.toFixed(2)}</td><td className="p-2">{r.status === 'pending' ? 'Pendiente' : r.status === 'applied' ? 'Aplicada' : r.status === 'reversal_pending' ? 'Reverso pendiente' : r.status === 'reversed' ? 'Reversada' : 'Cancelada'}</td><td className="p-2">{r.status === 'pending' && <button type="button" className="rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void cancelarRevaluacionPendiente(org, r.id).then(cargar)}>Cancelar</button>}{r.status === 'applied' && d.lastRevaluationDate === r.cutoffDate && <button type="button" className="rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void reversarRevaluacionAprobada(org, r.id).then(cargar)}>Reversar</button>}</td></tr>;
              })}
              {revaluaciones.filter((r) => { const d = documentos.find((q) => q.id === r.foreignDocumentId); return d && d.kind === tipo; }).length === 0 && <tr><td colSpan={5} className="p-2 text-on-surface-variant">Sin revaluaciones.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <p className="font-semibold">Pagos registrados</p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-outline-variant uppercase tracking-wide text-on-surface-variant"><tr><th className="p-2">Fecha</th><th className="p-2">Compra</th><th className="p-2 text-right">Extranjero</th><th className="p-2 text-right">MXN</th><th className="p-2 text-right">Diferencia</th><th className="p-2">Propuesta</th><th className="p-2">Aprobado</th><th className="p-2">Acciones</th></tr></thead>
            <tbody>
              {pagos.filter((x) => { const d = documentos.find((q) => q.id === x.foreignDocumentId); return d && d.kind === tipo; }).map((x) => {
                const d = documentos.find((q) => q.id === x.foreignDocumentId)!;
                return <tr key={x.id} className="border-b border-outline-variant/60"><td className="p-2">{x.paymentDate}</td><td className="p-2">{d.counterpartyName}</td><td className="p-2 text-right font-mono">{d.currency} {x.amountForeign.toFixed(2)}</td><td className="p-2 text-right font-mono">{x.paidMxn.toFixed(2)}<span className="block text-on-surface-variant">Neto {x.cashMxn.toFixed(2)}</span></td><td className="p-2 text-right font-mono">{x.differenceMxn.toFixed(2)}</td><td className="p-2 font-mono">{x.proposalId ? x.proposalId.slice(0, 8) + '…' : '—'}</td><td className="p-2">{conciliaciones.some((c) => c.paymentId === x.id && c.status === 'reconciled') ? 'Conciliado' : x.reversedAt ? 'Reversado' : x.reversalProposalId ? 'Reverso pendiente' : x.approvedAt ? 'Aprobado' : 'Pendiente'}</td><td className="p-2"><div className="flex flex-wrap gap-1">{x.reversalProposalId && !x.reversedAt && <button type="button" className="rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void cancelarReversoPago(org, x.id).then(cargar)}>Cancelar reverso</button>}{x.approvedAt && !x.reversedAt && !x.reversalProposalId && <button type="button" className="rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void reversarPagoAprobado(org, x.id).then(cargar)}>Reversar</button>}{x.approvedAt && !x.reversedAt && x.bankTransactionId && (() => { const rec = conciliaciones.find((c) => c.paymentId === x.id && c.status === 'reconciled'); return rec ? <button type="button" className="rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void desconciliarPagoExtranjero(org, rec.id).then(cargar)}>Desconciliar</button> : <button type="button" className="rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void conciliarPagoExtranjero(org, x.id).then(cargar)}>Conciliar</button>; })()}</div></td></tr>;
              })}
              {pagos.filter((x) => { const d = documentos.find((q) => q.id === x.foreignDocumentId); return d && d.kind === tipo; }).length === 0 && <tr><td colSpan={9} className="p-2 text-on-surface-variant">Sin pagos.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        <p className="font-semibold">Auditoría de cancelaciones de reversos</p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-xs"><thead className="border-b border-outline-variant uppercase tracking-wide text-on-surface-variant"><tr><th className="p-2">Fecha</th><th className="p-2">Tipo</th><th className="p-2">Compra</th><th className="p-2">Propuesta cancelada</th></tr></thead>
            <tbody>{cancelaciones.map((c) => { const d = documentos.find((q) => q.id === c.foreignDocumentId); return <tr key={c.id} className="border-b border-outline-variant/60"><td className="p-2">{new Date(c.cancelledAt).toLocaleString('es-MX')}</td><td className="p-2">{c.kind === 'iva' ? 'IVA' : c.kind === 'payment' ? 'Pago' : 'Revaluación'}</td><td className="p-2">{d?.counterpartyName ?? '—'}</td><td className="p-2 font-mono">{c.proposalId ? c.proposalId.slice(0, 8) + '…' : '—'}</td></tr>; })}{cancelaciones.length === 0 && <tr><td colSpan={4} className="p-2 text-on-surface-variant">Sin cancelaciones registradas.</td></tr>}</tbody>
          </table>
        </div>
      </section>

      <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant">
            <tr><th className="p-3">Fecha</th><th className="p-3">Contraparte</th><th className="p-3">Documento</th><th className="p-3 text-right">Moneda</th><th className="p-3 text-right">Importe</th><th className="p-3 text-right">Tipo cambio</th><th className="p-3 text-right">MXN</th><th className="p-3">Estado</th><th className="p-3">Acciones</th></tr>
          </thead>
          <tbody>
            {lista.map((d) => (
              <tr key={d.id} className="border-b border-outline-variant/60">
                <td className="p-3 text-xs">{d.issueDate}<span className="block text-on-surface-variant">Libros: {d.carryingMxn.toFixed(2)} · Saldo: {(d.amountForeign - d.settledForeign).toFixed(2)}</span>{d.taxTreatment !== 'none' && <span className="block text-on-surface-variant">IVA {d.ivaAmountMxn.toFixed(2)} · ISR {d.isrWithheldMxn.toFixed(2)}{d.taxReversedAt ? ' · IVA reversado' : d.taxReversalProposalId ? ' · reverso IVA pendiente' : d.taxProposalId ? ' · IVA propuesto' : ''}</span>}</td>
                <td className="p-3"><span className="block">{d.counterpartyName}</span><span className="text-xs text-on-surface-variant">{d.country || ''} {d.taxId || ''}</span></td>
                <td className="p-3 text-xs">{d.documentNumber || '—'}</td>
                <td className="p-3 text-right">{d.currency}</td>
                <td className="p-3 text-right font-mono">{d.amountForeign.toFixed(2)}</td>
                <td className="p-3 text-right font-mono">{d.exchangeRate}</td>
                <td className="p-3 text-right font-mono">{dinero(d.amountMxn)}</td>
                <td className="p-3 text-xs">{d.status === 'open' ? 'Abierto' : d.status === 'paid' ? 'Pagado/Cobrado' : 'Cancelado'}{d.proposalId && <span className="block text-emerald-800">Propuesta {d.proposalId.slice(0, 8)}…</span>}</td>
                <td className="p-3">
                  {d.storagePath && <button type="button" className="mr-1 rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void abrirArchivoExtranjero(d.storagePath!).then((url) => window.open(url, '_blank', 'noopener'))}>Ver original</button>}
                  {d.status === 'open' && <button type="button" className="rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void cambiarEstadoExtranjero(org, d.id, 'paid').then(cargar)}>{tipo === 'payable' ? 'Marcar pagado' : 'Marcar cobrado'}</button>}
                  {d.status === 'open' && <button type="button" className="ml-1 rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void cambiarEstadoExtranjero(org, d.id, 'cancelled').then(cargar)}>Cancelar</button>}
                </td>
              </tr>
            ))}
            {lista.length === 0 && !cargando && <tr><td colSpan={9} className="p-4 text-sm text-on-surface-variant">Sin compras en el extranjero.</td></tr>}
          </tbody>
        </table>
      </section>

      <p className="text-xs text-on-surface-variant">
        No se reciben XML de proveedores extranjeros. El documento original (PDF/factura) queda fuera de este registro por ahora.
        El equivalente MXN es informativo; la revaluación y diferencias cambiarias quedan pendientes.
      </p>
    </main>
  );
}
