// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cierre mensual guiado
 * ---------------------------------------------------------------------------
 * Por empresa y período: muestra el estado de las 3 dimensiones (operativo, contable, fiscal)
 * derivado de EVIDENCIA y enlaza a la pantalla donde se resuelve cada pendiente.
 */
import { useEffect, useState } from 'react';
import { mesActual } from '@/kontia/lib/periodo';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard } from '@/kontia/components/ui/stats-card';
import { useActiveEntity } from '@/kontia/hooks/useActiveEntity';
import { cargarCierreMensual, type CierreMensual } from '@/kontia/services/contabilidad/cierreMensualService';
import { PreCierreMultiempresaPanel } from '@/kontia/components/cierre/PreCierreMultiempresaPanel';
import { EVENTO_CFDI_ACTUALIZADO } from '@/kontia/lib/invalidarCfdi';

const INPUT = 'rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm';

const ETIQUETA: Record<string, string> = {
  no_descargado: 'Sin descargar', descargado: 'Descargado', importado: 'Por clasificar', clasificado: 'Clasificado', conciliado: 'Conciliado',
  sin_poliza: 'Sin póliza', poliza_propuesta: 'Póliza propuesta', contabilizada: 'Contabilizada',
  pendiente_validacion: 'Pendiente', con_hallazgo: 'Con hallazgo', validado: 'Validado', determinado: 'Determinado',
};

export default function CierreMensualPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const { entities, entityId, setEntityId } = useActiveEntity(orgId);
  const [searchParams] = useSearchParams();
  const entidadParam = searchParams.get('entidad');
  const mesParam = searchParams.get('mes');
  const entidadCierre = entityId;

  useEffect(() => {
    if (entidadParam && entities.some((e) => e.id === entidadParam) && entidadParam !== entityId) {
      setEntityId(entidadParam);
    }
  }, [entidadParam, entities, entityId, setEntityId]);
  const [mes, setMes] = useState(mesParam && /^\d{4}-\d{2}$/.test(mesParam) ? mesParam : mesActual());
  const [cierre, setCierre] = useState<CierreMensual | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [recargaNonce, setRecargaNonce] = useState(0);

  useEffect(() => {
    const onCfdiUpdated = () => setRecargaNonce((n) => n + 1);
    window.addEventListener(EVENTO_CFDI_ACTUALIZADO, onCfdiUpdated);
    return () => window.removeEventListener(EVENTO_CFDI_ACTUALIZADO, onCfdiUpdated);
  }, []);

  useEffect(() => {
    if (!orgId || !entidadCierre) { setCierre(null); return; }
    const [y, m] = mes.split('-').map(Number);
    let vivo = true;
    setCargando(true);
    setError(null);
    void cargarCierreMensual({ organizationId: orgId, legalEntityId: entidadCierre, year: y, month: m })
      .then((c) => { if (vivo) setCierre(c); })
      .catch((e) => { if (vivo) setError((e as Error).message); })
      .finally(() => { if (vivo) setCargando(false); });
    return () => { vivo = false; };
  }, [orgId, entidadCierre, mes, recargaNonce]);

  const est = cierre?.estado;
  const met = cierre?.metricas;

  return (
    <main className="portfolio-page space-y-5">
      <header className="portfolio-heading">
        <div>
          <p className="report-eyebrow">CIERRE MENSUAL</p>
          <h1>Cierre del período</h1>
          <p className="font-body-sm text-on-surface-variant">Estado por evidencia: operativo, contable y fiscal.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {entities.length > 0 && (
            <label className="text-xs">Empresa
              <select className="ml-1 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5" value={entityId ?? ''} onChange={(e) => setEntityId(e.target.value)}>
                {entities.map((e) => <option key={e.id} value={e.id}>{e.legal_name || e.rfc}</option>)}
              </select>
            </label>
          )}
          <label className="text-xs">Período
            <input type="month" className={`${INPUT} ml-1`} value={mes} onChange={(e) => setMes(e.target.value)} />
          </label>
        </div>
      </header>

      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}
      {cargando && <p className="font-body-sm text-on-surface-variant">Calculando el cierre…</p>}

      {cierre && est && met && (
        <>
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
            <StatsCard titulo="Avance del cierre" valor={`${cierre.avance}%`} detalle="por evidencia" tono={cierre.avance >= 100 ? 'positive' : cierre.avance >= 50 ? 'warning' : 'negative'} icono="trending_up" />
            <StatsCard titulo="CFDI del período" valor={String(met.cfdiTotal)} detalle={`${met.cfdiSinClasificar} sin clasificar`} tono={met.cfdiSinClasificar > 0 ? 'warning' : 'neutral'} icono="receipt_long" />
            <StatsCard titulo="DFN pendientes" valor={String(met.dfnPendientes)} detalle="por confirmar o aprobar" tono={met.dfnPendientes > 0 ? 'warning' : 'positive'} icono="inbox" />
            <StatsCard titulo="PPD sin REP" valor={String(met.ppdSinRep)} detalle="complementos pendientes" tono={met.ppdSinRep > 0 ? 'warning' : 'positive'} icono="payments" />
            <StatsCard titulo="Pólizas contabilizadas" valor={String(met.polizasContabilizadas)} detalle={`${met.polizasBorrador} en borrador`} tono={met.polizasBorrador > 0 ? 'warning' : 'neutral'} icono="edit_note" />
            <StatsCard titulo="Obligaciones pendientes" valor={String(met.obligacionesPendientes)} detalle="del período" tono={met.obligacionesPendientes > 0 ? 'negative' : 'positive'} icono="fact_check" />
          </section>

          <div className="grid gap-4 md:grid-cols-3">
            <section className="portfolio-panel p-5 space-y-2">
              <h2 className="font-bold">1. Operación · comprobantes y banco</h2>
              <Badge variant={est.operativo === 'conciliado' ? 'success' : 'warning'} size="sm">{ETIQUETA[est.operativo] ?? est.operativo}</Badge>
              <p className="font-body-sm text-on-surface-variant">
                {met.cfdiSinClasificar > 0 ? `${met.cfdiSinClasificar} concepto(s) sin clasificar.` : 'CFDI clasificados.'}
                {met.dfnPendientes > 0 ? ` ${met.dfnPendientes} DFN pendiente(s) de confirmar o aprobar.` : ' DFN al corriente.'}
                {met.ppdSinRep > 0 ? ` ${met.ppdSinRep} factura(s) PPD sin REP completo.` : ' PPD/REP al corriente.'}
                {met.bancoPendiente > 0 ? ` ${met.bancoPendiente} movimiento(s) de banco pendientes de conciliar.` : ' Banco conciliado.'}
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
                <Link className="portfolio-link" to={`/contabilidad/bandeja-inteligente`}>Buzón DFN ({met.dfnPendientes}) →</Link>
                <Link className="portfolio-link" to={`/cobranza/ppd?tab=monitor`}>PPD / REP ({met.ppdSinRep}) →</Link>
                <Link className="portfolio-link" to={`/conciliacion`}>Conciliación ({met.bancoPendiente}) →</Link>
                <Link className="portfolio-link" to={`/facturas?entidad=${entityId ?? ''}`}>Facturas →</Link>
              </div>
            </section>

            <section className="portfolio-panel p-5 space-y-2">
              <h2 className="font-bold">2. Contabilidad · pólizas</h2>
              <Badge variant={est.contable === 'contabilizada' ? 'success' : 'warning'} size="sm">{ETIQUETA[est.contable] ?? est.contable}</Badge>
              <p className="font-body-sm text-on-surface-variant">
                {met.polizasBorrador > 0 ? `${met.polizasBorrador} póliza(s) en borrador por contabilizar.` : 'Sin pólizas en borrador.'}
              </p>
              <Link className="portfolio-link" to={`/contabilidad/electronica?entidad=${entityId ?? ''}`}>Ir a pólizas →</Link>
            </section>

            <section className="portfolio-panel p-5 space-y-2">
              <h2 className="font-bold">3. Cumplimiento fiscal</h2>
              <Badge variant={est.fiscal === 'validado' || est.fiscal === 'determinado' ? 'success' : 'warning'} size="sm">{ETIQUETA[est.fiscal] ?? est.fiscal}</Badge>
              <p className="font-body-sm text-on-surface-variant">
                {met.obligacionesPendientes > 0 ? `${met.obligacionesPendientes} obligación(es) pendientes.` : 'Obligaciones al corriente.'}
              </p>
              <Link className="portfolio-link" to={`/calculo-601?entidad=${entityId ?? ''}`}>Ir al cálculo 601 →</Link>
            </section>
          </div>

          <p className="font-label-xs text-on-surface-variant">
            El avance se calcula por evidencia real (CFDI clasificados, pólizas posteadas, banco conciliado, obligaciones presentadas), no por pantallas visitadas.
          </p>
        </>
      )}

      {orgId && (
        <PreCierreMultiempresaPanel
          organizationId={orgId}
          despachoNombre={activeOrganization?.name}
          periodoInicial={mes}
        />
      )}
    </main>
  );
}
