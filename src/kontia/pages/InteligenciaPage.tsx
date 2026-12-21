// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Inteligencia de negocio (Fase 1: tablero ejecutivo)
 * ---------------------------------------------------------------------------
 * Pantalla del dueño/contador: responde «¿me va a alcanzar el dinero?», «¿cuánto gano?» y
 * «¿qué tan riesgosa es mi cartera?». Los datos vienen del pulso real (`dashboard_pulse`) y de
 * `cfdi_documents` + pagos vinculados; la lógica vive en `biEjecutivoService.ts`.
 *
 * Límites declarados: la proyección es una heurística con el tiempo de cobro histórico, no un
 * pronóstico; la antigüedad se mide desde la emisión (no hay fecha de vencimiento en el CFDI); y
 * el termómetro fiscal en tiempo real es Fase 3, no está en esta pantalla.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { cargarEntidadActiva } from '@/kontia/lib/activeEntity';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard, type TonoStats } from '@/kontia/components/ui/stats-card';
import { ClippedAreaChart } from '@/kontia/components/ui/advanced-stats-utils/charts';
import { cargarPulso, etiquetaPeriodo, type PulsoNegocio } from '@/kontia/services/dashboardPulseService';
import {
  antiguedadSaldos,
  cfdiDesdeFila,
  tiempoPago,
  type CfdiInforme,
  type PagoInforme,
} from '@/kontia/services/informesCfdiService';
import {
  margenReal,
  proyeccionFlujo,
  resumenIngresosGastos,
  riesgoCartera,
  type NivelBI,
  type NivelCartera,
} from '@/kontia/services/biEjecutivoService';
import { cargarRiesgo69B, estadoLista69B, type EstadoLista69B } from '@/kontia/services/sat69b';
import type { Resultado69B } from '@/kontia/shared69b/listas69b';
import { radar69B } from '@/kontia/services/radar69bService';
import { cargarProyeccionFiscal, type ProyeccionFiscalCargada } from '@/kontia/services/proyeccionFiscalService';
import {
  crearEnlacePortal,
  diasRestantes,
  revocarEnlacePortal,
} from '@/kontia/services/portalCompartido';
import { Button } from '@/kontia/components/ui/button';
import { Skeleton } from '@/kontia/components/ui/loading';
import { obtenerSaldoBancarioConciliadoAuto, type SaldoBancarioConciliado } from '@/kontia/services/contabilidad/saldoBancarioService';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 0 });

const TONO_NIVEL: Record<NivelBI, TonoStats> = {
  holgado: 'positive',
  ajustado: 'warning',
  riesgo: 'negative',
};
const TONO_CARTERA: Record<NivelCartera, TonoStats> = {
  bajo: 'positive',
  medio: 'warning',
  alto: 'negative',
};

export default function InteligenciaPage() {
  const { activeOrganization, activeRole } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const hoy = useMemo(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), []);
  const [pulso, setPulso] = useState<PulsoNegocio | null>(null);
  const [cfdis, setCfdis] = useState<CfdiInforme[]>([]);
  const [pagos, setPagos] = useState<PagoInforme[]>([]);
  const [rfcPropio, setRfcPropio] = useState('');
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [riesgos69b, setRiesgos69b] = useState<Map<string, Resultado69B>>(new Map());
  const [lista69b, setLista69b] = useState<EstadoLista69B | null>(null);
  const [proyeccionFiscal, setProyeccionFiscal] = useState<ProyeccionFiscalCargada | null>(null);
  const [errorProyeccion, setErrorProyeccion] = useState<string | null>(null);
  const [legalEntityId, setLegalEntityId] = useState<string | null>(null);
  const [saldoConciliado, setSaldoConciliado] = useState<SaldoBancarioConciliado | null>(null);
  const [enlacePortal, setEnlacePortal] = useState<{ id: string; url: string; expiresAt: string; dias: number } | null>(null);
  const [creandoEnlace, setCreandoEnlace] = useState(false);
  const [errorPortal, setErrorPortal] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  const [periodo, setPeriodo] = useState<string | null>(null);
  const [actualizandoPeriodo, setActualizandoPeriodo] = useState(false);
  const [completandoFondo, setCompletandoFondo] = useState(false);

  const cargar = useCallback(async (periodoSolicitado?: string | null, silencioso = false) => {
    if (!orgId) return;
    if (silencioso) setActualizandoPeriodo(true);
    else setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(orgId);
      void sb;
      const entidad = entities.find((e) => e.id === activa) ?? null;
      if (!entidad) {
        setPulso(null);
        setCfdis([]);
        setPagos([]);
        return;
      }
      setRfcPropio(String(entidad.rfc));
      setLegalEntityId(String(entidad.id));
      void obtenerSaldoBancarioConciliadoAuto(String(entidad.id)).then(setSaldoConciliado).catch(() => setSaldoConciliado(null));

      const [pulsoCargado, { data: filas, error: errCfdi }] = await Promise.all([
        cargarPulso(sb, orgId, String(entidad.id), periodoSolicitado ?? null),
        sb
          .from('cfdi_documents')
          .select(
            'id, uuid, cfdi_type, series, folio, issue_date, issuer_rfc, issuer_name, receiver_rfc, receiver_name, subtotal_amount, iva_amount, total_amount, ret_isr, ret_iva, payment_method, payment_form, sat_status, sello_sat_status, sello_sat_reason'
          )
          .eq('organization_id', orgId)
          .eq('legal_entity_id', String(entidad.id))
          .in('cfdi_type', ['I', 'E'])
          .order('issue_date', { ascending: false })
          .limit(2000),
      ]);
      if (errCfdi) throw new Error(errCfdi.message);
      const lista = (filas ?? []).map((f) => cfdiDesdeFila(f as Record<string, unknown>));
      setPulso(pulsoCargado);
      setPeriodo(pulsoCargado.resultado.periodo ?? null);
      setCfdis(lista);
      // El tablero ya puede pintarse con el pulso y los CFDI; lo pesado (69-B, proyección,
      // pagos) se completa en segundo plano para no dejar al usuario 40 s en "Cargando".
      setCargando(false);
      setCompletandoFondo(true);

      void (async () => {
      // Radar 69-B: riesgos vigentes de los emisores de las compras del conjunto.
      const propio = String(entidad.rfc).toUpperCase();
      const emisores = [
        ...new Set(
          lista
            .filter(
              (c) =>
                c.tipo === 'I' &&
                c.receiverRfc.toUpperCase() === propio &&
                !String(c.estatusSat).toLowerCase().includes('cancelado')
            )
            .map((c) => c.issuerRfc.toUpperCase())
        ),
      ];
      try {
        const [mapaRiesgos, estadoLista] = await Promise.all([
          cargarRiesgo69B(emisores),
          estadoLista69B(),
        ]);
        setRiesgos69b(mapaRiesgos);
        setLista69b(estadoLista);
      } catch {
        setRiesgos69b(new Map());
        setLista69b(null);
      }

      // Proyección fiscal: motor 601 con la balanza hasta el corte. Caché de 10 min en la sesión
      // para que abrir el BI dos veces en la demo no repita el cálculo pesado.
      try {
        const claveProy = `kontia:bi:proyeccion:${orgId}:${String(entidad.id)}:${hoy}`;
        let guardada: { data: ProyeccionFiscalCargada; ts: number } | null = null;
        try {
          const crudo = sessionStorage.getItem(claveProy);
          if (crudo) guardada = JSON.parse(crudo) as { data: ProyeccionFiscalCargada; ts: number };
        } catch { /* sessionStorage no disponible */ }
        if (guardada && Date.now() - guardada.ts < 10 * 60_000) {
          setProyeccionFiscal(guardada.data);
          setErrorProyeccion(null);
        } else {
          const [anioActual, mesActual] = hoy.split('-').map(Number);
          const proyeccion = await cargarProyeccionFiscal({
            organizationId: orgId,
            legalEntityId: String(entidad.id),
            anio: anioActual,
            mes: mesActual,
            corte: hoy,
          });
          setProyeccionFiscal(proyeccion);
          setErrorProyeccion(null);
          try {
            sessionStorage.setItem(claveProy, JSON.stringify({ data: proyeccion, ts: Date.now() }));
          } catch { /* sessionStorage no disponible */ }
        }
      } catch (e) {
        setProyeccionFiscal(null);
        setErrorProyeccion((e as Error).message);
      }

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
      setCompletandoFondo(false);
      })();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (silencioso) setActualizandoPeriodo(false);
      else setCargando(false);
    }
  }, [orgId, hoy]);

  useEffect(() => {
    const inicial = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('periodo') : null;
    void cargar(inicial);
  }, [cargar]);

  // Misma fuente de verdad que Inicio: la cartera es CxC PPD sin pago conciliado. Las facturas PUE
  // no vencen y no deben inflar el "99.5 %" de la tarjeta.
  const cfdisPPD = useMemo(
    () => cfdis.filter((c) => c.tipo === 'I' && c.metodoPago === 'PPD'),
    [cfdis]
  );
  const antiguedad = useMemo(
    () => antiguedadSaldos(cfdisPPD, pagos, { corte: hoy, rfcPropio }),
    [cfdisPPD, pagos, hoy, rfcPropio]
  );
  const tiempo = useMemo(() => tiempoPago(cfdisPPD, pagos), [cfdisPPD, pagos]);
  const proyeccion = useMemo(
    () =>
      proyeccionFlujo({
        saldoBancos: saldoConciliado?.total ?? 0,
        cxcTotal: pulso?.cxc.total ?? 0,
        cxpTotal: pulso?.cxp.total ?? 0,
        tiempoPagoDias: tiempo.pagados > 0 ? tiempo.promedioDias : null,
      }),
    [pulso, tiempo, saldoConciliado]
  );
  const margen = useMemo(
    () =>
      margenReal({
        ventas: pulso?.resultado.ventas ?? 0,
        compras: pulso?.resultado.compras ?? 0,
        resultado: pulso?.resultado.resultado ?? 0,
      }),
    [pulso]
  );
  const cartera = useMemo(
    () => riesgoCartera({ buckets: antiguedad.cxc.buckets, total: antiguedad.cxc.total }),
    [antiguedad]
  );
  const serie = useMemo(() => resumenIngresosGastos(pulso?.serie ?? []), [pulso]);
  const tendenciaSerie = serie.meses.slice(-6).map((m) => m.neto);
  const radar = useMemo(
    () => radar69B({ cfdis, riesgos: riesgos69b, rfcPropio }),
    [cfdis, riesgos69b, rfcPropio]
  );
  const periodos = useMemo(() => {
    if (!pulso) return [] as string[];
    const meses = new Set<string>();
    for (const punto of pulso.serie ?? []) meses.add(String(punto.mes));
    if (pulso.resultado.periodo) meses.add(pulso.resultado.periodo);
    if (pulso.resultado.anterior?.periodo) meses.add(pulso.resultado.anterior.periodo);
    return [...meses].sort().reverse();
  }, [pulso]);
  const puedeCompartir = ['owner', 'admin', 'accountant'].includes(activeRole ?? '');

  const compartirPortal = async () => {
    if (!orgId || !legalEntityId) return;
    setCreandoEnlace(true);
    setErrorPortal(null);
    try {
      const enlace = await crearEnlacePortal({
        organizationId: orgId,
        legalEntityId,
        dias: 7,
      });
      setEnlacePortal({ id: enlace.id, url: enlace.url, expiresAt: enlace.expiresAt, dias: enlace.dias });
    } catch (e) {
      setErrorPortal((e as Error).message);
    } finally {
      setCreandoEnlace(false);
    }
  };

  const copiarEnlace = async () => {
    if (!enlacePortal) return;
    try {
      await navigator.clipboard.writeText(enlacePortal.url);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2000);
    } catch {
      /* el usuario puede copiar del campo */
    }
  };

  const revocarEnlace = async () => {
    if (!enlacePortal) return;
    setErrorPortal(null);
    try {
      await revocarEnlacePortal(enlacePortal.id);
      setEnlacePortal(null);
    } catch (e) {
      setErrorPortal((e as Error).message);
    }
  };
  const TONO_RADAR: Record<'bajo' | 'medio' | 'alto', TonoStats> = {
    bajo: 'positive',
    medio: 'warning',
    alto: 'negative',
  };

  if (!orgId) {
    return (
      <div className="space-y-4">
        <h1 className="font-headline-sm font-semibold">Inteligencia de negocio</h1>
        <p className="font-body-sm text-on-surface-variant">Selecciona una empresa para ver su tablero.</p>
      </div>
    );
  }

  if (cargando) {
    return <p className="p-space-md font-body-sm">Cargando el tablero de negocio…</p>;
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline-sm font-semibold">Inteligencia de negocio</h1>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            Tablero del dueño: flujo, margen, cartera y tendencia con datos reales de{' '}
            {activeOrganization?.name ?? 'la empresa'}. El período cambia resultado y serie; cartera y proyección se calculan al corte de hoy.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 font-label-xs text-on-surface-variant">
            Período
            <select
              aria-label="Período del tablero"
              value={periodo ?? ''}
              disabled={actualizandoPeriodo}
              onChange={(e) => { const p = e.target.value; setPeriodo(p); void cargar(p, true); }}
              className="h-8 rounded-lg border border-outline-variant bg-surface-container-lowest px-2 font-label-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
            >
              {periodos.map((p) => <option key={p} value={p}>{etiquetaPeriodo(p)}</option>)}
            </select>
          </label>
          <Badge variant="info" size="sm">
            Fases 1 y 3
          </Badge>
          {puedeCompartir && (
            <Button size="sm" variant="outline" onClick={() => void compartirPortal()} disabled={creandoEnlace || !legalEntityId}>
              {creandoEnlace ? 'Generando…' : 'Compartir con el cliente'}
            </Button>
          )}
        </div>
      </header>

      {enlacePortal && (
        <section className="rounded-xl border border-primary/50 bg-surface-container-lowest p-space-md">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-label-sm font-semibold">Enlace para el dueño</p>
              <p className="font-body-sm text-on-surface-variant">
                Solo agregados: sin CFDI, pólizas ni configuración. Expira en{' '}
                {Math.max(0, diasRestantes(enlacePortal.expiresAt, new Date().toISOString()))} día(s) o al
                revocarlo.
              </p>
            </div>
            <Badge variant="success" size="sm">
              Activo
            </Badge>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              readOnly
              value={enlacePortal.url}
              aria-label="Enlace del portal del dueño"
              className="min-w-0 flex-1 rounded-lg border border-outline-variant bg-surface-container-low px-2 py-1.5 font-data-mono-sm text-on-surface"
            />
            <Button size="sm" onClick={() => void copiarEnlace()}>
              {copiado ? 'Copiado' : 'Copiar'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => void revocarEnlace()}>
              Revocar
            </Button>
          </div>
        </section>
      )}

      {errorPortal && (
        <p className="rounded-lg border border-rose-200 bg-rose-50 p-space-sm font-body-sm text-rose-800" role="alert">
          {errorPortal}
        </p>
      )}

      {error && (
        <p className="rounded-lg border border-rose-200 bg-rose-50 p-space-sm font-body-sm text-rose-800" role="alert">
          {error}
        </p>
      )}

      {completandoFondo && (
        <p role="status" className="font-label-xs text-on-surface-variant">
          Completando radar 69-B, proyección fiscal y pagos en segundo plano; las tarjetas vacías aún no son el resultado final.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard
          titulo="Flujo proyectado 30 días"
          valor={dinero(proyeccion.saldoProyectado)}
          detalle={`${proyeccion.mensaje} Recuperación estimada: ${Math.round(proyeccion.factorCobro * 100)} % de ${dinero(pulso?.cxc.total ?? 0)} de CxC.`}
          tendencia={[proyeccion.saldoInicial, proyeccion.entradasProyectadas, proyeccion.salidasProyectadas, proyeccion.saldoProyectado]}
          etiquetaTendencia="Saldo → cobro → pago → proyectado"
          tono={TONO_NIVEL[proyeccion.nivel]}
          icono="savings"
        />
        <StatsCard
          titulo="Margen del período"
          valor={margen.margenPct === null ? '—' : `${margen.margenPct} %`}
          detalle={margen.mensaje}
          tendencia={tendenciaSerie}
          etiquetaTendencia="Flujo neto de los últimos 6 meses"
          tono={TONO_NIVEL[margen.nivel]}
          icono="trending_up"
        />
        <StatsCard
          titulo="Cartera vencida"
          valor={`${cartera.pctVencido} %`}
          detalle={cartera.mensaje}
          tendencia={cartera.bandas.map((b) => b.monto)}
          etiquetaTendencia="0–30 · 31–60 · 61–90 · 90+"
          tono={TONO_CARTERA[cartera.nivel]}
          icono="hourglass_top"
        />
        <StatsCard
          titulo="Bancos conciliados (MXN)"
          valor={dinero(saldoConciliado?.total ?? 0)}
          detalle={`${saldoConciliado?.incluidas ?? 0} cuenta(s) vinculada(s) · ${saldoConciliado?.sinCorrespondencia ?? 0} sin correspondencia · ${saldoConciliado?.monedaDistinta ?? 0} otra moneda · ${saldoConciliado?.noEfectivo ?? 0} no efectivo`}
          tendencia={serie.meses.slice(-8).map((m) => m.neto)}
          etiquetaTendencia="Flujo neto mensual"
          tono="neutral"
          icono="account_balance"
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md lg:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-label-sm font-semibold">Ingresos vs. gastos</p>
              <p className="font-body-sm text-on-surface-variant">
                Movimientos bancarios por mes: entradas y salidas reales, no proyección.
              </p>
            </div>
            <p className="font-label-xs text-on-surface-variant">
              Ingresos {dinero(serie.ingresos)} · Gastos {dinero(serie.gastos)} · Neto{' '}
              <span className={serie.neto < 0 ? 'text-rose-800' : 'text-emerald-800'}>{dinero(serie.neto)}</span>
            </p>
          </div>
          <div className="mt-3">
            <ClippedAreaChart data={serie.meses.map((m) => ({ mes: m.mes, entradas: m.ingresos, salidas: m.gastos, neto: m.neto }))} />
          </div>
        </section>

        <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md">
          <p className="font-label-sm font-semibold">Antigüedad de cartera</p>
          <p className="mt-1 font-body-sm text-on-surface-variant">
            CxC PPD sin pago conciliado, medida desde la emisión del CFDI (no desde el vencimiento).
            Misma fuente que «Por cobrar» en Inicio.
          </p>
          <ul className="mt-3 space-y-2">
            {cartera.bandas.map((banda) => (
              <li key={banda.clave}>
                <div className="flex items-center justify-between font-label-xs text-on-surface-variant">
                  <span>{banda.etiqueta}</span>
                  <span className="tabular-nums">
                    {dinero(banda.monto)} · {banda.pct} %
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-container-high">
                  <div
                    className={`h-full ${banda.clave === '0_30' ? 'bg-emerald-500' : banda.clave === '31_60' ? 'bg-amber-500' : 'bg-rose-500'}`}
                    style={{ width: `${Math.min(100, banda.pct)}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-3 font-body-sm text-on-surface-variant">{cartera.mensaje}</p>
        </section>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-label-sm font-semibold">Radar 69-B · escudo fiscal</p>
              <p className="font-body-sm text-on-surface-variant">
                Compras del período cruzadas contra los listados vigentes del SAT.
              </p>
            </div>
            <Badge
              variant={radar.nivel === 'alto' ? 'danger' : radar.nivel === 'medio' ? 'warning' : 'success'}
              size="sm"
            >
              Riesgo {radar.nivel}
            </Badge>
          </div>
          <p className="mt-3 font-body-sm text-on-surface">{radar.mensaje}</p>
          {radar.proveedores.length > 0 && (
            <ul className="mt-3 space-y-2">
              {radar.proveedores.slice(0, 5).map((p) => (
                <li key={p.rfc} className="rounded-lg border border-outline-variant p-space-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-label-sm font-semibold">{p.nombre || p.rfc}</p>
                    <Badge variant={p.situacion === 'definitivo' ? 'danger' : 'warning'} size="sm">
                      {p.situacion}
                    </Badge>
                  </div>
                  <p className="mt-1 font-label-xs text-on-surface-variant">
                    {p.rfc} · {dinero(p.monto)} · {p.pctCompras} % de las compras
                    {p.fechaVigente ? ` · publicado ${p.fechaVigente}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {radar.historicos.length > 0 && (
            <p className="mt-3 font-label-xs text-on-surface-variant">
              Histórico sin riesgo vigente (desvirtuado o sentencia favorable):{' '}
              {radar.historicos.map((h) => h.rfc).join(', ')}.
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <a href="/proveedores" className="font-label-sm text-primary hover:underline">
              Ver proveedores afectados →
            </a>
            <p className="font-label-xs text-on-surface-variant">
              {lista69b
                ? lista69b.desactualizada
                  ? `Listado 69-B con ${lista69b.dias_desde_sync ?? '?'} día(s): conviene sincronizar.`
                  : `Listado 69-B sincronizado${lista69b.last_synced_at ? ` el ${lista69b.last_synced_at.slice(0, 10)}` : ''}.`
                : 'Listado 69-B sin sincronización registrada.'}
            </p>
          </div>
          {radar.advertencias.slice(0, 2).map((a, i) => (
            <p key={i} className="mt-1 font-label-xs text-on-surface-variant">
              {a}
            </p>
          ))}
        </section>

        <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-space-md">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-label-sm font-semibold">Proyección fiscal · CFO virtual</p>
              <p className="font-body-sm text-on-surface-variant">
                Motor 601 sobre la balanza al corte; no contabiliza ni presenta.
              </p>
            </div>
            <Badge variant="info" size="sm">
              Estimación
            </Badge>
          </div>
          {proyeccionFiscal ? (
            <>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">IVA al corte</p>
                  <p className="font-headline-sm tabular-nums">{dinero(proyeccionFiscal.iva.aCargoCentavos / 100)}</p>
                </div>
                <div>
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">ISR al corte</p>
                  <p className="font-headline-sm tabular-nums">{dinero(proyeccionFiscal.isr.isrCentavos / 100)}</p>
                </div>
                <div>
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">IVA al cierre (estimado)</p>
                  <p className="font-label-md font-semibold tabular-nums">{dinero(proyeccionFiscal.ivaProyectadoCentavos / 100)}</p>
                </div>
                <div>
                  <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">ISR al cierre (estimado)</p>
                  <p className="font-label-md font-semibold tabular-nums">{dinero(proyeccionFiscal.isrProyectadoCentavos / 100)}</p>
                </div>
              </div>
              <p className="mt-2 font-label-xs text-on-surface-variant">
                Corte {proyeccionFiscal.corte} · día {proyeccionFiscal.diasTranscurridos} de{' '}
                {proyeccionFiscal.diasMes} · factor {proyeccionFiscal.factor}.
              </p>
              {proyeccionFiscal.advertencias.slice(0, 3).map((a, i) => (
                <p key={i} className="mt-1 font-label-xs text-on-surface-variant">
                  {a}
                </p>
              ))}
            </>
          ) : completandoFondo ? (
            <div role="status" aria-label="Completando la proyección fiscal" className="mt-3 space-y-2">
              <Skeleton className="h-8 w-3/4" />
              <Skeleton className="h-8 w-1/2" />
              <p className="font-label-xs text-on-surface-variant">Completando el cálculo en segundo plano…</p>
            </div>
          ) : (
            <p className="mt-3 font-body-sm text-on-surface-variant">
              {errorProyeccion ?? 'Sin datos contables suficientes para proyectar este período.'}
            </p>
          )}
          <a href="/obligaciones" className="mt-3 inline-block font-label-sm text-primary hover:underline">
            Revisar obligaciones del período →
          </a>
        </section>
      </div>

      <section className="rounded-xl border border-outline-variant bg-surface-container-low p-space-md">
        <p className="font-label-sm font-semibold">Cómo se calcula</p>
        <ul className="mt-2 space-y-1 font-body-sm text-on-surface-variant">
          <li>
            Flujo proyectado: bancos + CxC × factor de cobro histórico (30 días entre el tiempo de
            cobro; 50 % si no hay historial) − CxP. Es una heurística, no un pronóstico.
          </li>
          <li>Margen: resultado del período del pulso (ventas − compras); no es utilidad contable auditada.</li>
          <li>Cartera: bandas de antigüedad desde la emisión; 31+ días se muestra como vencido.</li>
          <li>
            Radar 69-B: compras (CFDI tipo I recibidos, no cancelados) contra la situación vigente de
            los listados; desvirtuados y sentencias favorables no se marcan como riesgo.
          </li>
          <li>
            Proyección fiscal: motor 601 con la balanza hasta el corte, proyectada linealmente al
            cierre. NLP y portal del dueño son fases posteriores (`docs/INTELIGENCIA-NEGOCIO.md`).
          </li>
        </ul>
      </section>
    </div>
  );
}
