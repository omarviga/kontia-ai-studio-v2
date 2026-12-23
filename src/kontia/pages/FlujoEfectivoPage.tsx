// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Flujo de Efectivo V2
 * ---------------------------------------------------------------------------
 * Estado de flujo de efectivo desde CONTABILIDAD (pólizas), no desde el extracto.
 * Reutiliza el clasificador puro, el motor `calcularFlujoEfectivoV2`, la auditoría genérica
 * y la configuración del catálogo (`es_efectivo` + `actividad_flujo`).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { mesActual } from '@/kontia/lib/periodo';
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
import { cargarDatosContables } from '@/kontia/services/contabilidad/cargarDatosContables';
import { calcularBalanza } from '@/kontia/services/contabilidad/calcularBalanza';
import { calcularFlujoEfectivoV2 } from '@/kontia/services/contabilidad/calcularFlujoEfectivoV2';
import { construirConfigFlujo } from '@/kontia/services/contabilidad/clasificadorFlujoEfectivo';
import { construirAuditoriaFlujoEfectivo } from '@/kontia/services/contabilidad/auditoriaFlujoEfectivo';
import { obtenerEstadoPeriodo } from '@/kontia/services/contabilidad/estadoPeriodoService';
import { obtenerSaldoBancarioConciliado, type SaldoBancarioConciliado } from '@/kontia/services/contabilidad/saldoBancarioService';
import { dentroDeRango, redondear2, type CuentaContable, type PolizaContable } from '@/kontia/services/contabilidad/tipos';
import type { AuditoriaReporte } from '@/kontia/services/contabilidad/auditoriaReporte';
import { generarPdfReporteFinanciero } from '@/kontia/services/pdfActa';
import { ReporteExport } from '@/kontia/components/reportes/ReporteExport';
import { ProyeccionLiquidezPanel } from '@/kontia/components/contabilidad/ProyeccionLiquidezPanel';

const INPUT =
  'rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });

function primerDia(mes: string): string {
  return `${mes}-01`;
}
function finDeMes(mes: string): string {
  const [a, m] = mes.split('-').map(Number);
  return new Date(a, m, 0).toISOString().slice(0, 10);
}

const ACTIVIDADES = ['operacion', 'inversion', 'financiamiento'] as const;
const ETIQUETA_ACTIVIDAD: Record<string, string> = {
  operacion: 'Operación',
  inversion: 'Inversión',
  financiamiento: 'Financiamiento',
  transferencia_interna: 'Transferencia interna',
  requiere_clasificacion: 'Requiere clasificación',
};

export default function FlujoEfectivoPage() {
  const { activeOrganization } = useAuth();
  const orgActiva = activeOrganization?.id ?? null;

  const [cuentas, setCuentas] = useState<CuentaContable[]>([]);
  const [polizas, setPolizas] = useState<PolizaContable[]>([]);
  const [saldoBancario, setSaldoBancario] = useState<SaldoBancarioConciliado | null>(null);
  const [identidad, setIdentidad] = useState<{ empresa: string; rfc: string } | null>(null);
  const [entityId, setEntityId] = useState<string | null>(null);
  const [auditoria, setAuditoria] = useState<AuditoriaReporte | null>(null);
  const [mes, setMes] = useState('');
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!orgActiva) return;
    setCargando(true);
    setError(null);
    try {
      const sb = getSupabase();
      const { entities, activa } = await cargarEmpresasYActiva(orgActiva);
      void sb;
      const entidad = entities.find((e) => e.id === activa) ?? null;
      setIdentidad(entidad ? { empresa: entidad.legal_name ?? '', rfc: entidad.rfc ?? '' } : null);
      const entidadId = activa;
      setEntityId(entidadId);
      if (!entidadId) {
        setCuentas([]);
        setPolizas([]);
        setSaldoBancario(null);
        return;
      }
      const datos = await cargarDatosContables(entidadId);
      const cfg = construirConfigFlujo(datos);
      const bancario = await obtenerSaldoBancarioConciliado(entidadId, cfg.efectivo).catch(() => null);
      setCuentas(datos.cuentas);
      setPolizas(datos.polizas);
      setSaldoBancario(bancario);
      const ultima = datos.polizas.map((p) => p.date.slice(0, 7)).sort().at(-1);
      setMes((prev) => prev || ultima || mesActual());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgActiva]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const config = useMemo(() => construirConfigFlujo({ cuentas, polizas }), [cuentas, polizas]);
  const desde = mes ? primerDia(mes) : '';
  const hasta = mes ? finDeMes(mes) : '';

  const resultado = useMemo(() => {
    const balanza = calcularBalanza({ cuentas, polizas }, { desde: desde || undefined, hasta: hasta || undefined });
    const filas = balanza.filas.filter((f) => config.efectivo.has(f.accountId));
    const inicial = redondear2(filas.reduce((a, f) => a + f.saldoInicial, 0));
    const final = redondear2(filas.reduce((a, f) => a + f.saldoFinal, 0));
    const polizasRango = polizas.filter((p) => dentroDeRango(p.date, desde || undefined, hasta || undefined));
    return calcularFlujoEfectivoV2({
      cuentas,
      polizas: polizasRango,
      config,
      efectivoInicial: inicial,
      efectivoFinal: final,
      saldoBancarioFinal: saldoBancario?.total ?? undefined,
    });
  }, [cuentas, polizas, config, desde, hasta, saldoBancario]);

  useEffect(() => {
    if (!entityId || !orgActiva || !identidad || !mes) {
      setAuditoria(null);
      return;
    }
    let vigente = true;
    const [anio, m] = mes.split('-').map(Number);
    void (async () => {
      try {
        const estadoPeriodo = await obtenerEstadoPeriodo({ organizationId: orgActiva, legalEntityId: entityId, anio, mes: m });
        const a = await construirAuditoriaFlujoEfectivo({
          datos: { cuentas, polizas },
          periodo: { desde: desde || undefined, hasta: hasta || undefined },
          config,
          resultado,
          identidad: { empresa: identidad.empresa, rfc: identidad.rfc, organizationId: orgActiva, legalEntityId: entityId },
          estadoPeriodo,
        });
        if (vigente) setAuditoria(a);
      } catch {
        if (vigente) setAuditoria(null);
      }
    })();
    return () => {
      vigente = false;
    };
  }, [entityId, orgActiva, identidad, mes, desde, hasta, cuentas, polizas, config, resultado]);

  const filas: Array<Array<string | number>> = [
    ['Flujo de efectivo', desde && hasta ? `${desde} a ${hasta}` : 'Sin período'],
    [],
    ['Concepto', 'Monto'],
    ['Efectivo inicial', resultado.efectivoInicial],
    ['Flujo de operación', resultado.actividades.operacion],
    ['Flujo de inversión', resultado.actividades.inversion],
    ['Flujo de financiamiento', resultado.actividades.financiamiento],
    ['Flujo neto', resultado.flujoNeto],
    ['Efectivo final', resultado.efectivoFinal],
  ];

  async function actualizarEfectivo(id: string, valor: boolean) {
    setGuardando(true);
    try {
      setCuentas((prev) => prev.map((c) => (c.id === id ? { ...c, esEfectivo: valor } : c)));
      const { error } = await getSupabase().from('chart_of_accounts').update({ es_efectivo: valor }).eq('id', id);
      if (error) throw error;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  async function actualizarActividad(id: string, valor: string) {
    setGuardando(true);
    try {
      setCuentas((prev) => prev.map((c) => (c.id === id ? { ...c, actividadFlujo: valor || null } : c)));
      const { error } = await getSupabase().from('chart_of_accounts').update({ actividad_flujo: valor || null }).eq('id', id);
      if (error) throw error;
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  if (cargando) return <p className="p-space-md font-body-sm">Cargando flujo de efectivo…</p>;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline-sm font-semibold">Flujo de efectivo</h1>
          <p className="font-body-sm text-on-surface-variant">
            Contabilidad (pólizas) · {config.efectivo.size} cuenta(s) de efectivo configurada(s) ·{' '}
            {resultado.pendientes.length} pendiente(s) de clasificación
            {saldoBancario && (saldoBancario.sinCorrespondencia > 0 || saldoBancario.monedaDistinta > 0 || saldoBancario.noEfectivo > 0) && (
              <> · bancos excluidos del contraste: {saldoBancario.sinCorrespondencia} sin correspondencia, {saldoBancario.monedaDistinta} moneda distinta, {saldoBancario.noEfectivo} no efectivo</>
            )}
          </p>
        </div>
        {resultado.validaciones.filter((v) => !v.consistente).length > 0 && (
          <Badge variant="warning" size="sm">
            {resultado.validaciones.filter((v) => !v.consistente).length} validación(es) con diferencia
          </Badge>
        )}
        <ReporteExport
          filas={filas}
          nombre={`flujo-efectivo-${mes || 'sin-periodo'}`}
          disabled={!!error || cargando}
          auditoria={auditoria ?? undefined}
          pdf={identidad ? () => generarPdfReporteFinanciero({
            ...identidad,
            titulo: 'Flujo de efectivo',
            periodo: desde && hasta ? `${desde} a ${hasta}` : '',
            anterior: '',
            detalle: desde && hasta ? `Del ${desde} al ${hasta}` : 'Sin período seleccionado',
            sinMovimientos: resultado.desglose.length === 0,
            trazabilidad: auditoria?.trazabilidad,
          }, filas) : undefined}
        />
      </header>

      {error && <p className="mt-3 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="font-label-xs text-on-surface-variant" htmlFor="mes">Período</label>
        <input id="mes" type="month" className={INPUT} value={mes} onChange={(e) => setMes(e.target.value)} />
        <button className="font-label-sm text-primary underline" onClick={() => void cargar()} disabled={cargando}>Recargar</button>
      </div>

      <section className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatsCard titulo="Efectivo inicial" valor={dinero(resultado.efectivoInicial)} detalle="Saldo contable al inicio" tono="neutral" icono="account_balance_wallet" />
        <StatsCard titulo="Flujo neto" valor={dinero(resultado.flujoNeto)} detalle="Operación + inversión + financiamiento" tono={resultado.flujoNeto >= 0 ? 'positive' : 'negative'} icono="waterfall_chart" />
        <StatsCard titulo="Efectivo final" valor={dinero(resultado.efectivoFinal)} detalle="Saldo contable al cierre" tono="neutral" icono="savings" />
        <StatsCard titulo="Transferencias internas" valor={String(resultado.transferencias.length)} detalle={`${resultado.transferencias.filter((t) => !t.completo).length} incompleta(s)`} tono="neutral" icono="swap_horiz" />
      </section>

      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-sm">Actividades</p>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          {ACTIVIDADES.map((a) => (
            <div key={a} className="rounded-lg border border-outline-variant p-3">
              <p className="font-label-xs text-on-surface-variant">{ETIQUETA_ACTIVIDAD[a]}</p>
              <p className={`mt-1 font-headline-sm font-semibold tabular-nums ${resultado.actividades[a] < 0 ? 'text-rose-800' : ''}`}>
                {dinero(resultado.actividades[a])}
              </p>
            </div>
          ))}
        </div>
      </section>

      <ProyeccionLiquidezPanel
        organizationId={orgActiva}
        legalEntityId={entityId}
        rfcPropio={identidad?.rfc ?? ''}
        saldoContable={resultado.efectivoFinal}
        saldoBancarioConciliado={saldoBancario?.total ?? null}
        corte={hasta || undefined}
      />

      <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <p className="font-label-sm">Validaciones de integridad</p>
        <ul className="mt-2 space-y-1">
          {resultado.validaciones.map((v) => (
            <li key={v.metodo} className="flex items-start gap-2 font-body-sm">
              <span className={v.consistente ? 'text-emerald-700' : 'text-rose-800'}>{v.consistente ? '✓' : '✗'}</span>
              <span className="text-on-surface">
                <strong className="font-label-xs">{v.metodo}</strong> · {v.detalle}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {resultado.desglose.length > 0 && (
        <section className="mt-4 rounded-xl border border-outline-variant p-space-md">
          <p className="font-label-sm">Desglose por póliza</p>
          <div className="mt-2 overflow-x-auto">
            <Table>
              <TableHeader><TableRow>
                <TableHead>Póliza</TableHead>
                <TableHead>Fecha</TableHead>
                <TableHead>Actividad</TableHead>
                <TableHead className="text-right">Monto neto</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {resultado.desglose.map((d) => (
                  <TableRow key={d.polizaId}>
                    <TableCell className="font-mono">{d.polizaId}</TableCell>
                    <TableCell className="font-mono">{d.fecha}</TableCell>
                    <TableCell>{ETIQUETA_ACTIVIDAD[d.clasificacion] ?? d.clasificacion}</TableCell>
                    <TableCell className={`text-right tabular-nums ${d.montoNeto < 0 ? 'text-rose-800' : ''}`}>{dinero(d.montoNeto)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}

      <details className="mt-4 rounded-xl border border-outline-variant p-space-md">
        <summary className="cursor-pointer font-label-sm">Configuración del catálogo (efectivo y clasificación)</summary>
        <p className="mt-2 font-label-xs text-on-surface-variant">
          Marca las cuentas de efectivo y equivalentes, y clasifica la actividad de cada cuenta como
          contrapartida. Sin clasificación, el motor usa reglas por tipo y marca «requiere clasificación».
        </p>
        <div className="mt-3 overflow-x-auto">
          <Table>
            <TableHeader><TableRow>
              <TableHead>Código</TableHead>
              <TableHead>Cuenta</TableHead>
              <TableHead>Tipo</TableHead>
              <TableHead>Efectivo</TableHead>
              <TableHead>Actividad</TableHead>
            </TableRow></TableHeader>
            <TableBody>
              {[...cuentas].sort((a, b) => a.code.localeCompare(b.code)).map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="font-mono">{c.code}</TableCell>
                  <TableCell>{c.name}</TableCell>
                  <TableCell className="font-label-xs text-on-surface-variant">{c.accountType}</TableCell>
                  <TableCell>
                    <input type="checkbox" checked={c.esEfectivo === true} disabled={guardando}
                      onChange={(e) => void actualizarEfectivo(c.id, e.target.checked)} />
                  </TableCell>
                  <TableCell>
                    <select className={INPUT} value={c.actividadFlujo ?? ''} disabled={guardando}
                      onChange={(e) => void actualizarActividad(c.id, e.target.value)}>
                      <option value="">—</option>
                      {ACTIVIDADES.map((a) => <option key={a} value={a}>{ETIQUETA_ACTIVIDAD[a]}</option>)}
                    </select>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </details>

      <p className="mt-4 font-label-xs text-on-surface-variant">
        El flujo se calcula desde pólizas; el extracto bancario sólo se usa como contraste en la
        validación «reconciliacion_bancaria». Las diferencias se reportan, nunca se fuerzan.
      </p>
    </div>
  );
}
