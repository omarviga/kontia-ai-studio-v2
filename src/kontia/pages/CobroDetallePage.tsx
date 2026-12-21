// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
import {RepEvidenceHistory} from '../components/RepEvidenceHistory';
import {useQueryClient} from '@tanstack/react-query';
/**
 * KONTIA — Detalle del cobro y referencia provisional del complemento (Fase A).
 * Importación REP vía servidor: valida evidencia fiscal sin reaplicar saldos.
 */
import {resumenInternoRep} from '../services/repExportAdapters';
import {
  construirBorradorRep,
  nombreArchivoBorrador,
  serializarBorradorRep,
} from '../services/repDraftExport';
import { importarXmlRep, obtenerComplementoRep, type ComplementoRepValidado, type ImportacionRepResultado } from '../services/repImportService';
import { EstadoBadge, etiquetaEstado } from '../components/ui/estado-badge';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { useRepRealtimeSync } from '@/kontia/hooks/useRepRealtimeSync';
import {
  decimalDesdeCentavos,
  obtenerCobroDetalle,
  registrarReferenciaProvisional,
  type CobroDetalle,
  type ReferenciaComplemento,
} from '@/kontia/services/paymentCollectionsService';
import { Button } from '@/kontia/components/ui/button';
import { obtenerAnticipoDeCobro, type AnticipoCliente } from '@/kontia/services/customerAdvancesService';
import {
  aprobarPropuestaCobro,
  construirLineasPropuestaCobro,
  listarCuentasPoliza,
  obtenerPropuestaCobro,
  prepararPropuestaCobro,
  type CuentaPoliza,
  type PropuestaCobro,
} from '@/kontia/services/collectionAccountingService';
import { cancelarAnticipoConPoliza } from '@/kontia/services/advanceAccountingService';

const estatusFiscal = (r: ReferenciaComplemento | undefined) => {
  if (!r) return 'Sin asociar';
  if (r.status === 'provisional') return 'Referencia provisional · pendiente de XML';
  if (r.status === 'replaced') return 'Referencia sustituida';
  if (r.status === 'rejected') return 'Referencia rechazada';
  return r.status === 'validated' ? 'Validado con SelloSAT' : 'Estado fiscal pendiente de revisión';
};

export default function CobroDetallePage(){const {activeOrganization}=useAuth();const {collectionId}=useParams();if(!activeOrganization)return <p>Selecciona una organización.</p>;return <ScopedCobroDetallePage key={`${activeOrganization.id}:${collectionId}`}/>;}
function ScopedCobroDetallePage() {
  const { collectionId } = useParams();
  const { activeRole,activeOrganization } = useAuth();
  const queryClient=useQueryClient();
  const [detalle, setDetalle] = useState<CobroDetalle | null>(null);
  const [uuid, setUuid] = useState('');
  const [nota, setNota] = useState('');
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [importando, setImportando] = useState(false);
  const [resultadoRep, setResultadoRep] = useState<ImportacionRepResultado | null>(null);
  const [complementoRep, setComplementoRep] = useState<ComplementoRepValidado | null>(null);
  type TabDetalle = 'resumen' | 'rep' | 'poliza' | 'historial';
  const tabInicial = ((): TabDetalle => {
    if (typeof window === 'undefined') return 'resumen';
    const t = new URLSearchParams(window.location.search).get('tab');
    return t === 'rep' || t === 'poliza' || t === 'historial' ? t : 'resumen';
  })();
  const [tabDetalle, setTabDetalle] = useState<TabDetalle>(tabInicial);
  const [anticipo, setAnticipo] = useState<AnticipoCliente | null>(null);
  const [cuentasPoliza, setCuentasPoliza] = useState<CuentaPoliza[]>([]);
  const [bancoCuenta, setBancoCuenta] = useState('');
  const [clienteCuenta, setClienteCuenta] = useState('');
  const [anticipoCuenta, setAnticipoCuenta] = useState('');
  const [propuestaPoliza, setPropuestaPoliza] = useState<PropuestaCobro | null>(null);
  const [errorPoliza, setErrorPoliza] = useState<string | null>(null);
  const [ocupadoPoliza, setOcupadoPoliza] = useState(false);
  const [motivoCancelacion, setMotivoCancelacion] = useState('');
  const [cancelandoAnticipo, setCancelandoAnticipo] = useState(false);
  const [avisoCancelacion, setAvisoCancelacion] = useState<string | null>(null);
  const [errorCancelacion, setErrorCancelacion] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!collectionId) return;
    setCargando(true);
    setError(null);
    try {
      const cargado = await obtenerCobroDetalle(collectionId,activeOrganization?.id);
      setDetalle(cargado);
      if (activeOrganization?.id) {
        try { setAnticipo(await obtenerAnticipoDeCobro({ organizationId: activeOrganization.id, collectionId })); }
        catch { setAnticipo(null); }
        try { setComplementoRep(await obtenerComplementoRep(collectionId)); } catch { setComplementoRep(null); }
        try {
          const [cuentasCargadas, propuesta] = await Promise.all([
            listarCuentasPoliza({ organizationId: activeOrganization.id, legalEntityId: cargado.legalEntityId }),
            obtenerPropuestaCobro({ organizationId: activeOrganization.id, collectionId }),
          ]);
          setCuentasPoliza(cuentasCargadas);
          setPropuestaPoliza(propuesta);
          const activos = cuentasCargadas.filter((c) => c.type === 'asset');
          const pasivos = cuentasCargadas.filter((c) => c.type === 'liability');
          setBancoCuenta((prev) => prev || activos.find((c) => /banco/i.test(c.name))?.id || '');
          setClienteCuenta((prev) => prev || activos.find((c) => /cliente/i.test(c.name))?.id || '');
          setAnticipoCuenta((prev) => prev || pasivos.find((c) => /anticipo/i.test(c.name))?.id || '');
        } catch {
          setCuentasPoliza([]);
          setPropuestaPoliza(null);
        }
      }
    } catch (e) { setError((e as Error).message); }
    finally { setCargando(false); }
  }, [collectionId,activeOrganization?.id]);

  useEffect(() => void cargar(), [cargar]);

  useRepRealtimeSync({
    organizationId: activeOrganization?.id,
    collectionId,
    onUpdate: () => {
      void queryClient.invalidateQueries({ queryKey: ['rep-evidence-history', activeOrganization?.id, collectionId] });
      return cargar();
    },
  });

  const activa = detalle?.referencias.find((r) => r.status === 'provisional' || r.status === 'validated');
  const historial = detalle?.referencias.filter((r) => r.status !== 'provisional') ?? [];
  const puedeRegistrar =
    activeRole === 'owner' || activeRole === 'admin' || activeRole === 'accountant';

  const borrador = detalle ? construirBorradorRep(detalle) : null;
  const repValidado = detalle?.fiscalStatus === 'validated';
  const lineasPoliza = (() => {
    if (!detalle) return null;
    try {
      return construirLineasPropuestaCobro({
        importeAplicadoCents: detalle.amountCents,
        anticipoCents: anticipo?.amountCents ?? 0,
        bancoAccountId: bancoCuenta || 'cuenta-banco',
        clienteAccountId: clienteCuenta || 'cuenta-cliente',
        anticipoAccountId: anticipoCuenta || (anticipo ? 'cuenta-anticipo' : null),
        folio: detalle.collectionNumber,
      });
    } catch {
      return null;
    }
  })();

  const exportarBorrador = () => {
    if (!detalle || !borrador?.validacion.ok) return;
    const url = URL.createObjectURL(
      new Blob([serializarBorradorRep(borrador.borrador)], { type: 'application/json' })
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = nombreArchivoBorrador(detalle);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const exportarResumen = () => {
    if(!detalle)return;
    const file=resumenInternoRep.serialize(detalle);const url=URL.createObjectURL(new Blob([file.content],{type:file.mime}));const a=document.createElement('a');a.href=url;a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };

  const cancelarAnticipoDeCobro = async () => {
    if (!detalle || !activeOrganization?.id || !anticipo || cancelandoAnticipo) return;
    setCancelandoAnticipo(true);
    setErrorCancelacion(null);
    setAvisoCancelacion(null);
    try {
      const r = await cancelarAnticipoConPoliza({
        organizationId: activeOrganization.id,
        collectionId: detalle.id,
        advanceId: anticipo.id,
        motivo: motivoCancelacion,
      });
      setAvisoCancelacion(r.mensaje);
      setAnticipo(null);
      setMotivoCancelacion('');
      setPropuestaPoliza(await obtenerPropuestaCobro({
        organizationId: activeOrganization.id,
        collectionId: detalle.id,
      }));
    } catch (e) {
      setErrorCancelacion((e as Error).message);
    } finally {
      setCancelandoAnticipo(false);
    }
  };

  const prepararPoliza = async () => {
    if (!detalle || !activeOrganization?.id || ocupadoPoliza) return;
    setOcupadoPoliza(true);
    setErrorPoliza(null);
    try {
      await prepararPropuestaCobro({
        organizationId: activeOrganization.id,
        legalEntityId: detalle.legalEntityId,
        collectionId: detalle.id,
        collectionNumber: detalle.collectionNumber,
        collectionDate: detalle.collectionDate,
        importeAplicadoCents: detalle.amountCents,
        anticipoCents: anticipo?.amountCents ?? 0,
        bancoAccountId: bancoCuenta,
        clienteAccountId: clienteCuenta,
        anticipoAccountId: anticipoCuenta || null,
      });
      setPropuestaPoliza(await obtenerPropuestaCobro({ organizationId: activeOrganization.id, collectionId: detalle.id }));
    } catch (e) {
      setErrorPoliza((e as Error).message);
    } finally {
      setOcupadoPoliza(false);
    }
  };

  const aprobarPoliza = async () => {
    if (!detalle || !activeOrganization?.id || !propuestaPoliza || ocupadoPoliza) return;
    setOcupadoPoliza(true);
    setErrorPoliza(null);
    try {
      await aprobarPropuestaCobro(propuestaPoliza.id);
      setPropuestaPoliza(await obtenerPropuestaCobro({ organizationId: activeOrganization.id, collectionId: detalle.id }));
    } catch (e) {
      setErrorPoliza((e as Error).message);
    } finally {
      setOcupadoPoliza(false);
    }
  };

  const importar = async () => {
    if (!collectionId || !archivo || importando) return;
    setImportando(true); setError(null); setAviso(null); setResultadoRep(null);
    try {
      const resultado = await importarXmlRep(collectionId, archivo);
      setResultadoRep(resultado);
      if (resultado.ok) setAviso(resultado.status === 'idempotent' ? 'El XML ya estaba validado. No se duplicaron aplicaciones.' : 'XML validado con SelloSAT. Los saldos y la conciliación se conservan.');
      await queryClient.invalidateQueries({queryKey:['rep-evidence-history',activeOrganization?.id,collectionId]});
      await queryClient.invalidateQueries({queryKey:['rep-followup',activeOrganization?.id]});
      await cargar();
    } catch(e) { setError((e as Error).message); }
    finally { setImportando(false); }
  };

  const registrar = async () => {
    if (!collectionId) return;
    setError(null); setAviso(null);
    try {
      if (!uuid.trim()) throw new Error('Captura el UUID del complemento.');
      const r = await registrarReferenciaProvisional({
        collectionId,
        uuid,
        note: nota || undefined,
        replacementReason: activa && uuid.trim().toUpperCase() !== activa.uuid ? motivo : undefined,
      });
      setAviso(r.idempotent ? 'La referencia ya estaba registrada; no se duplicó.' : 'Referencia provisional registrada. Pendiente de XML.');
      setUuid(''); setNota(''); setMotivo('');
      await queryClient.invalidateQueries({queryKey:['rep-followup',activeOrganization?.id]});
      await cargar();
    } catch (e) { setError((e as Error).message); }
  };

  if (cargando) return <p className="p-space-md font-body-sm">Cargando detalle del pago…</p>;
  if (!detalle) return <p className="p-space-md font-body-sm text-rose-800">{error ?? 'Pago no encontrado.'}</p>;

  return (
    <InvoiceSummaryScope ids={detalle.aplicaciones.map(a=>a.cfdiDocumentId)}><div className="space-y-5">
      <Link to="/cobranza/ppd" className="font-label-sm text-primary underline">← Pagos PPD</Link>
      <header className="mt-2 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline-sm font-semibold">{detalle.collectionNumber}</h1>
          <p className="font-body-sm text-on-surface-variant">{detalle.customerRfc} · {detalle.customerName} · {detalle.collectionDate}</p>
        </div>
        <div className="text-right">
          <p className="font-headline-sm font-semibold">{decimalDesdeCentavos(detalle.amountCents)}</p>
          <details className="text-xs"><summary>Referencia interna del pago</summary><code>{detalle.id}</code></details>
        </div>
      </header>
      {anticipo && (
        <section className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-space-sm">
          <p className="font-label-sm font-semibold text-amber-900">Anticipo de cliente</p>
          <p className="font-body-sm text-amber-900">
            {decimalDesdeCentavos(anticipo.amountCents)} ·{' '}
            {anticipo.status === 'available'
              ? 'disponible para aplicar a futuras facturas'
              : anticipo.status === 'pending'
                ? 'pendiente de confirmar el pago'
                : anticipo.status}
          </p>
          <p className="font-label-xs text-amber-900">
            No es un CFDI ni forma parte del REP; es saldo a favor del cliente.
          </p>
          {(anticipo.status === 'pending' || anticipo.status === 'available') && puedeRegistrar && (
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <label className="flex min-w-[260px] flex-1 flex-col gap-1 font-label-xs text-amber-900">
                Motivo de cancelación (mín. 10 caracteres)
                <input
                  value={motivoCancelacion}
                  onChange={(e) => setMotivoCancelacion(e.target.value)}
                  className="rounded-lg border border-amber-300 bg-white px-2 py-1.5 font-body-sm text-on-surface"
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void cancelarAnticipoDeCobro()}
                disabled={cancelandoAnticipo || motivoCancelacion.trim().length < 10}
              >
                {cancelandoAnticipo ? 'Cancelando…' : 'Cancelar anticipo'}
              </Button>
            </div>
          )}
          {avisoCancelacion && (
            <p role="status" className="mt-2 rounded-lg bg-emerald-50 p-2 font-body-sm text-emerald-800">
              {avisoCancelacion}
            </p>
          )}
          {errorCancelacion && (
            <p role="alert" className="mt-2 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">
              {errorCancelacion}
            </p>
          )}
        </section>
      )}
      {error && <p className="mt-3 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}
      {aviso && <p className="mt-3 rounded-lg bg-emerald-50 p-2 font-body-sm text-emerald-800">{aviso}</p>}

      <section className="mt-4 grid gap-2 md:grid-cols-3">
        <div className="rounded-xl border border-outline-variant p-space-sm"><p className="font-label-xs text-on-surface-variant">Aplicación</p><div className="mt-1"><EstadoBadge estado={detalle.applicationStatus} /></div></div>
        <div className="rounded-xl border border-outline-variant p-space-sm"><p className="font-label-xs text-on-surface-variant">Fiscal</p><div className="mt-1"><EstadoBadge estado={detalle.fiscalStatus} /></div></div>
        <div className="rounded-xl border border-outline-variant p-space-sm"><p className="font-label-xs text-on-surface-variant">Conciliación</p><div className="mt-1"><EstadoBadge estado={detalle.conciliationStatus} /></div></div>
      </section>

<nav className="mt-4 flex flex-wrap gap-1 border-b border-outline-variant" role="tablist" aria-label="Secciones del pago">
  {[
    { id: 'resumen' as const, label: 'Resumen' },
    { id: 'rep' as const, label: repValidado ? 'REP · Validado' : 'REP' },
    { id: 'poliza' as const, label: 'Póliza' },
    { id: 'historial' as const, label: 'Historial' },
  ].map((t) => (
    <button
      key={t.id}
      type="button"
      role="tab"
      aria-selected={tabDetalle === t.id}
      onClick={() => setTabDetalle(t.id)}
      className={`-mb-px border-b-2 px-3 py-2 font-label-sm transition-colors ${tabDetalle === t.id ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}
    >
      {t.label}
    </button>
  ))}
</nav>

      {tabDetalle === 'resumen' && (
      <section className="mt-4 overflow-x-auto rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-sm">Facturas aplicadas</p>
        <table className="mt-2 w-full text-left font-body-sm">
          <thead><tr><th>Concepto / factura / emisión</th><th className="text-right">Aplicado</th><th className="text-right">Saldo restante</th><th>Estado</th></tr></thead>
          <tbody>
            {detalle.aplicaciones.map((a) => (
              <tr key={a.id} className="border-t border-outline-variant">
                <td><InvoiceIdentity id={a.cfdiDocumentId} uuid={a.cfdiUuid} party="receiver"/></td>
                <td className="text-right">{decimalDesdeCentavos(a.amountCents)}</td>
                <td className="text-right">{decimalDesdeCentavos(a.resultingBalanceCents)}</td>
                <td><EstadoBadge estado={a.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      )}

      {tabDetalle === 'rep' && (<>
      {repValidado && (
        <section className="mt-4 rounded-xl border border-emerald-300 bg-emerald-50 p-space-md">
          <div className="flex flex-wrap items-center gap-2">
            <EstadoBadge estado="validated" />
            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-1 font-label-xs font-semibold text-emerald-800">
              REP Validado · SelloSAT Válido
            </span>
          </div>
          <p className="mt-2 font-label-sm text-emerald-900">
            La evidencia fiscal del pago ya está verificada; no hace falta importar otro XML.
          </p>
          <p className="mt-1 font-body-sm text-emerald-900/80">
            UUID del complemento:{' '}
            <span className="font-data-mono-sm">{complementoRep?.uuid ?? 'consultando…'}</span>
            {complementoRep?.validated_at ? ` · validado el ${complementoRep.validated_at.slice(0, 10)}` : ''}
          </p>
        </section>
      )}

      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <h2 className="font-label-sm">{repValidado ? 'Evidencia REP del pago' : 'Importar XML REP 2.0'}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={exportarResumen}>Descargar resumen interno</Button>
          <Button size="sm" onClick={exportarBorrador} disabled={!borrador?.validacion.ok}>
            Descargar borrador REP (JSON)
          </Button>
        </div>
        <p className="text-xs">El resumen no es un CFDI ni un archivo compatible con un portal de timbrado.</p>
        {borrador && !borrador.validacion.ok && (
          <div role="alert" className="mt-2 rounded-lg border border-rose-200 bg-rose-50 p-2 font-body-sm text-rose-800">
            <p className="font-label-sm font-semibold">El borrador tiene {borrador.validacion.errores.length} error(es) y no se puede exportar:</p>
            <ul className="mt-1 list-disc pl-5">
              {borrador.validacion.errores.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          </div>
        )}
        {borrador?.validacion.ok && (
          <p className="mt-2 font-body-sm text-emerald-800">
            Borrador listo para subir al PAC. No es un CFDI ni está timbrado; KONTIA no declara compatibilidad con ningún PAC.
          </p>
        )}
        <p className="font-body-sm">XML timbrado externamente, máximo 5 MB. Alcance: un pago MXN por complemento. Validación de estructura, correspondencia y SelloSAT.</p>
        {repValidado ? <p className="mt-2 font-body-sm text-emerald-800">REP ya validado; la importación está cerrada para evitar duplicados.</p> : puedeRegistrar && detalle.applicationStatus === 'confirmed' ? <div className="mt-3 space-y-2">
          <label className="block">Archivo XML <input type="file" accept=".xml,application/xml,text/xml" disabled={importando} onChange={e => { setArchivo(e.target.files?.[0] ?? null); setResultadoRep(null); }} /></label>
          <Button disabled={!archivo || importando} onClick={() => void importar()}>{importando ? 'Validando y guardando…' : 'Importar y validar XML'}</Button>
        </div> : <p className="mt-2">La importación requiere un pago confirmado y rol owner, admin o accountant.</p>}
        {resultadoRep && <div role="status" className="mt-3 rounded-lg border p-3"><strong>{resultadoRep.status}</strong>
          {resultadoRep.exception_id && <p>Incidencia registrada: {resultadoRep.exception_id}. Requiere revisión autorizada.</p>}
          {resultadoRep.errors?.map((e,i) => <p key={i}>{e.code}: {e.message}</p>)}
          {resultadoRep.warnings?.map((w,i)=><p key={'warning'+i}>{w.code}: {w.message}</p>)}
          {resultadoRep.attempt_id&&<p>Intento registrado: {resultadoRep.attempt_id}</p>}
          {resultadoRep.sello_sat && (
            <p className={resultadoRep.sello_sat.estado === 'valido' ? 'text-emerald-800' : resultadoRep.sello_sat.estado === 'invalido' ? 'text-rose-800' : 'text-amber-800'}>
              SelloSAT: <strong>{resultadoRep.sello_sat.estado}</strong> · {resultadoRep.sello_sat.razon}
            </p>
          )}
          {resultadoRep.xml_hash && <p className="break-all text-xs">SHA-256: {resultadoRep.xml_hash}</p>}
        </div>}
      </section>
      </>)}

      {tabDetalle === 'poliza' && (
      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <h2 className="font-label-sm">Póliza del pago{anticipo ? ' y anticipo' : ''}</h2>
        <p className="mt-1 font-body-sm text-on-surface-variant">
          Debe Bancos por el depósito total; Haber Clientes por lo aplicado
          {anticipo ? '; Haber Anticipos de clientes por la diferencia' : ''}. Nace como propuesta y requiere
          tu aprobación para contabilizarse.
        </p>
        {propuestaPoliza ? (
          <div className="mt-3 space-y-2">
            <p className="font-label-sm">
              {propuestaPoliza.status === 'posted' ? 'Contabilizada' : 'Propuesta pendiente de aprobación'}
              {propuestaPoliza.journalEntryId ? ` · asiento ${propuestaPoliza.journalEntryId.slice(0, 8)}` : ''}
            </p>
            <table className="w-full text-left font-body-sm">
              <thead>
                <tr>
                  <th>Cuenta</th>
                  <th className="text-right">Debe</th>
                  <th className="text-right">Haber</th>
                </tr>
              </thead>
              <tbody>
                {propuestaPoliza.lines.map((l, i) => (
                  <tr key={i} className="border-t border-outline-variant">
                    <td>{cuentasPoliza.find((c) => c.id === l.account_id)?.name ?? l.concept}</td>
                    <td className="text-right tabular-nums">{Number(l.debit) > 0 ? l.debit : ''}</td>
                    <td className="text-right tabular-nums">{Number(l.credit) > 0 ? l.credit : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {propuestaPoliza.status === 'draft' && puedeRegistrar && (
              <Button size="sm" onClick={() => void aprobarPoliza()} disabled={ocupadoPoliza}>
                {ocupadoPoliza ? 'Contabilizando…' : 'Aprobar póliza y contabilizar'}
              </Button>
            )}
          </div>
        ) : (
          <div className="mt-3 space-y-2">
            <div className="grid gap-2 md:grid-cols-3">
              <label className="font-label-xs">
                Cuenta de bancos
                <select
                  value={bancoCuenta}
                  onChange={(e) => setBancoCuenta(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5"
                >
                  <option value="">Selecciona…</option>
                  {cuentasPoliza.filter((c) => c.type === 'asset').map((c) => (
                    <option key={c.id} value={c.id}>{c.code} · {c.name}</option>
                  ))}
                </select>
              </label>
              <label className="font-label-xs">
                Cuenta de clientes
                <select
                  value={clienteCuenta}
                  onChange={(e) => setClienteCuenta(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5"
                >
                  <option value="">Selecciona…</option>
                  {cuentasPoliza.filter((c) => c.type === 'asset').map((c) => (
                    <option key={c.id} value={c.id}>{c.code} · {c.name}</option>
                  ))}
                </select>
              </label>
              {anticipo && (
                <label className="font-label-xs">
                  Cuenta de anticipos de clientes
                  <select
                    value={anticipoCuenta}
                    onChange={(e) => setAnticipoCuenta(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5"
                  >
                    <option value="">Selecciona una cuenta de pasivo…</option>
                    {cuentasPoliza.filter((c) => c.type === 'liability').map((c) => (
                      <option key={c.id} value={c.id}>{c.code} · {c.name}</option>
                    ))}
                  </select>
                  {cuentasPoliza.filter((c) => c.type === 'liability').length === 0 && (
                    <span className="mt-1 block text-rose-800">
                      Crea una cuenta de Anticipos de clientes (pasivo) en el catálogo contable.
                    </span>
                  )}
                </label>
              )}
            </div>
            {lineasPoliza && (
              <table className="w-full text-left font-body-sm">
                <thead>
                  <tr>
                    <th>Cuenta</th>
                    <th className="text-right">Debe</th>
                    <th className="text-right">Haber</th>
                  </tr>
                </thead>
                <tbody>
                  {lineasPoliza.map((l, i) => (
                    <tr key={i} className="border-t border-outline-variant">
                      <td>{cuentasPoliza.find((c) => c.id === l.account_id)?.name ?? l.concept}</td>
                      <td className="text-right tabular-nums">{Number(l.debit) > 0 ? l.debit : ''}</td>
                      <td className="text-right tabular-nums">{Number(l.credit) > 0 ? l.credit : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {detalle.applicationStatus !== 'confirmed' ? (
              <p className="font-label-xs text-on-surface-variant">Confirma el pago antes de preparar la póliza.</p>
            ) : puedeRegistrar ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void prepararPoliza()}
                disabled={
                  ocupadoPoliza ||
                  !bancoCuenta ||
                  !clienteCuenta ||
                  (Boolean(anticipo) && !anticipoCuenta)
                }
              >
                {ocupadoPoliza ? 'Preparando…' : 'Preparar propuesta de póliza'}
              </Button>
            ) : (
              <p className="font-label-xs text-on-surface-variant">Tu rol puede consultar la póliza, no prepararla.</p>
            )}
          </div>
        )}
        {errorPoliza && (
          <p role="alert" className="mt-2 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{errorPoliza}</p>
        )}
      </section>
      )}

      {tabDetalle === 'historial' && (<>
      {activeOrganization&&collectionId&&<RepEvidenceHistory organization={activeOrganization.id} collection={collectionId}/>}
      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-sm">Complemento de pago (REP 2.0)</p>
        <p className="mt-1 font-body-sm"><strong>{estatusFiscal(activa)}</strong></p>
        {activa && <p className="mt-1 font-mono text-[11px]">{activa.uuid}</p>}
        <p className="mt-2 font-label-xs text-on-surface-variant">
          Registrar un UUID no crea un CFDI, no modifica saldos y no marca el complemento como validado.
        </p>
        {puedeRegistrar ? (
          <>
            <div className="mt-3 grid gap-2 md:grid-cols-2">
              <label className="font-label-xs">UUID del complemento
                <input value={uuid} onChange={(e) => setUuid(e.target.value)} placeholder="XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX" className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5 font-mono text-[12px]" />
              </label>
              <label className="font-label-xs">Nota de seguimiento
                <input value={nota} onChange={(e) => setNota(e.target.value)} className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5" />
              </label>
              {activa && uuid.trim().toUpperCase() !== activa.uuid && (
                <label className="font-label-xs md:col-span-2">Motivo de sustitución
                  <input value={motivo} onChange={(e) => setMotivo(e.target.value)} className="mt-1 w-full rounded-lg border border-outline-variant px-2 py-1.5" />
                </label>
              )}
            </div>
            <div className="mt-3">
              <Button size="sm" onClick={() => void registrar()}>{activa && uuid.trim().toUpperCase() !== activa.uuid ? 'Sustituir referencia' : 'Registrar referencia provisional'}</Button>
            </div>
          </>
        ) : (
          <p role="status" className="mt-3 rounded-lg border border-outline-variant bg-surface-container-low px-2 py-1.5 font-body-sm text-on-surface-variant">
            Tu rol puede consultar este pago y su historial, pero no registrar ni sustituir referencias de complemento.
          </p>
        )}
      </section>

      {historial.length > 0 && (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm">Historial de referencias</p>
          <ul className="mt-2 space-y-1 font-body-sm">
            {historial.map((r) => (
              <li key={r.id}>{etiquetaEstado(r.status)} · {r.uuid} · {r.replacedAt ?? r.createdAt}{r.replacementReason ? ` · ${r.replacementReason}` : ''}</li>
            ))}
          </ul>
        </section>
      )}
      </>)}
      <Link className="underline block mt-4" to="/cobranza/ppd?tab=complementos">Volver a Pagos PPD y REP (Complementos)</Link>
    </div></InvoiceSummaryScope>
  );
}
