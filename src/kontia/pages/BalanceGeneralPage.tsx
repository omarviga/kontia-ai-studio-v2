// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Balance general
 * ---------------------------------------------------------------------------
 * REGLAS (fijadas en test:contabilidad-calculo, sección 9)
 *
 *   activo    (asset)     → suma (saldo deudor)
 *   pasivo    (liability) → suma (saldo acreedor)
 *   capital   (equity)    → suma (saldo acreedor)
 *   apertura 'A'          → INCLUIR (posición inicial)
 *   cierre   'C'          → INCLUIR (transfiere el resultado a capital)
 *   revenue/cost/expense  → se muestran como «resultado del ejercicio», que tras el cierre
 *                           queda en cero y el importe vive en capital
 *
 * EL DESCUADRE SE MUESTRA, NUNCA SE FUERZA
 *
 * Si activo ≠ pasivo + capital, la pantalla lo dice con la diferencia exacta. Forzarla a cero
 * escondería el error igual que el saldo en $0.00 que «cuadraba por vacío».
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { mesActual } from '@/kontia/lib/periodo';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/kontia/components/ui/table';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { cargarDatosContables } from '@/kontia/services/contabilidad/cargarDatosContables';
import { calcularBalanceGeneral } from '@/kontia/services/contabilidad/calcularBalanceGeneral';
import { verificarEmisionBalance } from '@/kontia/services/contabilidad/emisionBalance';
import type { DatosContables } from '@/kontia/services/contabilidad/tipos';
import { generarPdfReporteFinanciero } from '@/kontia/services/pdfActa';
import { ReporteExport } from '@/kontia/components/reportes/ReporteExport';
import { calcularRazonesFinancieras } from '@/kontia/services/contabilidad/calcularRazonesFinancieras';
import { construirAuditoriaBalanceGeneral } from '@/kontia/services/contabilidad/auditoriaBalanceGeneral';
import { obtenerEstadoPeriodo } from '@/kontia/services/contabilidad/estadoPeriodoService';
import type { AuditoriaReporte } from '@/kontia/services/contabilidad/auditoriaReporte';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

function finDeMes(mes: string): string {
  const [anio, m] = mes.split('-').map(Number);
  return new Date(anio, m, 0).toISOString().slice(0, 10);
}

function mesAnterior(mes: string): string {
  const [anio, m] = mes.split('-').map(Number);
  const d = new Date(anio, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function BalanceGeneralPage() {
  const { activeOrganization } = useAuth();
  const [datos, setDatos] = useState<DatosContables | null>(null);
  const [identidad, setIdentidad] = useState<{ empresa: string; rfc: string } | null>(null);
  const [entityId, setEntityId] = useState<string | null>(null);
  const [auditoria, setAuditoria] = useState<AuditoriaReporte | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mes, setMes] = useState(mesActual());

  const orgActiva = activeOrganization?.id ?? null;

  useEffect(() => {
    if (!orgActiva) return;
    let vigente = true;
    void (async () => {
      setCargando(true);
      setError(null);
      try {
        const sb = getSupabase();
        const { entities, activa } = await cargarEmpresasYActiva(orgActiva);
        const ent = entities.find((e) => e.id === activa);
        void sb;
        const entidad = activa;
        if (!vigente) return;
        setIdentidad(ent ? { empresa: ent.legal_name ?? '', rfc: ent.rfc ?? '' } : null);
        setEntityId(entidad);
        if (!entidad) {
          setDatos(null);
          return;
        }
        const d = await cargarDatosContables(entidad);
        if (!vigente) return;
        setDatos(d);
        const primera = d.polizas.map((p) => p.date.slice(0, 7)).sort()[0];
        if (primera) setMes(primera);
      } catch (e) {
        if (vigente) setError((e as Error).message);
      } finally {
        if (vigente) setCargando(false);
      }
    })();
    return () => {
      vigente = false;
    };
  }, [orgActiva]);

  // La emisión la decide la regla, no la pantalla: sin apertura no se pinta el balance.
  const emision = useMemo(
    () => (datos ? verificarEmisionBalance(datos, { fecha: finDeMes(mes) }) : null),
    [datos, mes]
  );
  const actual = emision?.balance ?? null;
  const anterior = useMemo(
    () => (datos ? calcularBalanceGeneral(datos, { fecha: finDeMes(mesAnterior(mes)) }) : null),
    [datos, mes]
  );

  const filasExportacion: Array<Array<string | number>> = actual
    ? [
        ['Balance general', `al ${finDeMes(mes)}`],
        [],
        ['Concepto', finDeMes(mes), finDeMes(mesAnterior(mes))],
        ['Activo', actual.activo.toFixed(2), String(anterior?.activo ?? 0)],
        ['Pasivo', actual.pasivo.toFixed(2), String(anterior?.pasivo ?? 0)],
        ['Capital contable', actual.capitalContable.toFixed(2), String(anterior?.capitalContable ?? 0)],
        ['Resultado del ejercicio', actual.resultadoEjercicio.toFixed(2), String(anterior?.resultadoEjercicio ?? 0)],
        ['Total capital', actual.capitalTotal.toFixed(2), String(anterior?.capitalTotal ?? 0)],
        ['Descuadre', actual.descuadre.toFixed(2), String(anterior?.descuadre ?? 0)],
      ]
    : [];

  const razones = useMemo(
    () => (datos ? calcularRazonesFinancieras(datos, { desde: `${mes}-01`, hasta: finDeMes(mes) }).razones : []),
    [datos, mes]
  );

  useEffect(() => {
    if (!datos || !actual || !entityId || !orgActiva || !identidad) {
      setAuditoria(null);
      return;
    }
    let vigente = true;
    const [anio, m] = mes.split('-').map(Number);
    void (async () => {
      try {
        const estadoPeriodo = await obtenerEstadoPeriodo({ organizationId: orgActiva, legalEntityId: entityId, anio, mes: m });
        const a = await construirAuditoriaBalanceGeneral({
          datos,
          balance: actual,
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
  }, [datos, actual, mes, identidad, entityId, orgActiva]);

  return (
    <div className="max-w-5xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-headline-lg font-bold tracking-tight">Balance general</h1>
          <p className="font-body-sm text-on-surface-variant mt-1">
            Activo = Pasivo + Capital a una fecha. Incluye apertura y cierre: es la posición, no
            el flujo del período.
          </p>
        </div>
        <ReporteExport
          filas={filasExportacion}
          nombre={`balance-general-${mes}`}
          disabled={!actual || !emision?.puedeEmitir || cargando || !!error || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)}
          razones={razones.length > 0 ? razones : undefined}
          auditoria={auditoria ?? undefined}
          pdf={identidad ? () => generarPdfReporteFinanciero({
            ...identidad, titulo: 'Balance general', detalle: `Corte al ${finDeMes(mes)}`,
            periodo: finDeMes(mes), anterior: finDeMes(mesAnterior(mes)), sinMovimientos: false,
            resaltar: (concepto) => concepto === 'Total capital' || concepto === 'Descuadre',
            razones: razones.length > 0 ? razones : undefined,
            trazabilidad: auditoria?.trazabilidad,
          }, filasExportacion) : undefined}
        />
      </div>

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/25 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}

      <label className="mt-4 inline-flex flex-col gap-1">
        <span className="font-label-xs text-on-surface-variant">Al cierre de</span>
        <input
          type="month"
          value={mes}
          onChange={(e) => setMes(e.target.value)}
          className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
        />
      </label>

      {cargando && <p className="mt-4 font-body-sm text-on-surface-variant">Cargando…</p>}

      {/* BLOQUEO: sin apertura no se emite el balance */}
      {!cargando && emision && !emision.puedeEmitir && (
        <section className="mt-4 rounded-xl border border-error bg-error-container/25 p-space-md">
          <p className="font-label-md font-semibold text-on-error-container">
            No se puede emitir el balance general
          </p>
          <ul className="mt-2 space-y-1">
            {emision.bloqueos.map((b) => (
              <li key={b} className="font-label-xs text-on-error-container flex gap-2">
                <span>•</span>
                <span>{b}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2 items-center">
            <a
              href="/contabilidad/apertura"
              className="font-label-xs px-3 py-1.5 rounded-lg bg-primary text-on-primary font-semibold"
            >
              Registrar saldos iniciales
            </a>
            <span className="font-label-xs text-on-surface-variant">
              {emision.polizasContabilizadas} póliza(s) contabilizada(s)· sin apertura el balance
              sería un listado de movimientos, no una posición.
            </span>
          </div>
        </section>
      )}

      {!cargando && actual && emision?.puedeEmitir && (
        <>
          {/* ADVERTENCIAS: reales, con importe, sin ocultar los números */}
          {emision.advertencias.length > 0 && (
            <section className="mt-4 rounded-xl border border-amber-700 bg-amber-500/10 p-space-sm">
              <p className="font-label-xs font-semibold text-amber-800">
                Revisa antes de presentar el balance
              </p>
              <ul className="mt-1 space-y-1">
                {emision.advertencias.map((a) => (
                  <li key={a} className="font-label-xs text-amber-800 flex gap-2">
                    <span>•</span>
                    <span>{a}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div
            className={`mt-4 rounded-xl border p-space-sm ${
              actual.cuadra ? 'border-emerald-700 bg-emerald-500/5' : 'border-rose-800 bg-rose-950/30'
            }`}
          >
            <p className="font-label-xs font-semibold">
              {actual.cuadra ? 'cuadra' : 'no cuadra'} · Activo {dinero(actual.activo)} vs Pasivo +
              Capital {dinero(actual.pasivo + actual.capitalTotal)}
              {!actual.cuadra && ` · descuadre ${dinero(actual.descuadre)}`}
            </p>
            <p className="font-label-xs text-on-surface-variant mt-1">
              {actual.polizasIncluidas} póliza(s) contabilizadas hasta {finDeMes(mes)}
            </p>
          </div>

          <div className="mt-4 grid md:grid-cols-2 gap-space-sm">
            <section className="rounded-xl border border-outline-variant overflow-hidden">
              <p className="px-space-sm py-2 bg-surface-container-high font-label-xs uppercase tracking-wider text-on-surface-variant">
                Activo
              </p>
              <Table>
                <TableBody>
                  {actual.grupos.activo.flatMap((g) =>
                    g.cuentas.map((c) => (
                      <TableRow key={c.accountId}>
                        <TableCell className="w-[24%] hidden md:table-cell font-mono text-on-surface-variant">
                          {c.code}
                        </TableCell>
                        <TableCell className="truncate text-on-surface" title={c.name}>
                          {c.name}
                        </TableCell>
                        <TableCell className="w-[34%] text-right tabular-nums text-on-surface">
                          {dinero(c.saldo)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
              <p className="px-space-sm py-2 bg-surface-container-high font-label-xs font-semibold flex justify-between">
                <span>Total activo</span>
                <span className="tabular-nums">{dinero(actual.activo)}</span>
              </p>
            </section>

            <section className="rounded-xl border border-outline-variant overflow-hidden">
              <p className="px-space-sm py-2 bg-surface-container-high font-label-xs uppercase tracking-wider text-on-surface-variant">
                Pasivo y capital
              </p>
              <Table>
                <TableBody>
                  {actual.grupos.pasivo.flatMap((g) =>
                    g.cuentas.map((c) => (
                      <TableRow key={c.accountId}>
                        <TableCell className="w-[24%] hidden md:table-cell font-mono text-on-surface-variant">
                          {c.code}
                        </TableCell>
                        <TableCell className="truncate text-on-surface" title={c.name}>
                          {c.name}
                        </TableCell>
                        <TableCell className="w-[34%] text-right tabular-nums text-on-surface">
                          {dinero(c.saldo)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                  {actual.grupos.capital.flatMap((g) =>
                    g.cuentas.map((c) => (
                      <TableRow key={c.accountId}>
                        <TableCell className="w-[24%] hidden md:table-cell font-mono text-on-surface-variant">
                          {c.code}
                        </TableCell>
                        <TableCell className="truncate text-on-surface" title={c.name}>
                          {c.name}
                        </TableCell>
                        <TableCell className="w-[34%] text-right tabular-nums text-on-surface">
                          {dinero(c.saldo)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                  {actual.resultadoEjercicio !== 0 && (
                    <TableRow>
                      <TableCell className="w-[24%] hidden md:table-cell font-mono text-on-surface-variant">
                        —
                      </TableCell>
                      <TableCell className="text-on-surface">Resultado del ejercicio</TableCell>
                      <TableCell className="w-[34%] text-right tabular-nums text-on-surface">
                        {dinero(actual.resultadoEjercicio)}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
              <p className="px-space-sm py-2 bg-surface-container-high font-label-xs font-semibold flex justify-between">
                <span>Total pasivo + capital</span>
                <span className="tabular-nums">
                  {dinero(actual.pasivo + actual.capitalTotal)}
                </span>
              </p>
            </section>
          </div>

          <div className="mt-4 rounded-xl border border-outline-variant overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[60%] xl:w-[40%]">Resumen</TableHead>
                  <TableHead className="w-[40%] xl:w-[30%] text-right">{mes}</TableHead>
                  <TableHead className="hidden xl:table-cell xl:w-[30%] text-right">
                    {mesAnterior(mes)}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {[
                  ['Total activo', actual.activo, anterior?.activo ?? 0],
                  ['Total pasivo', actual.pasivo, anterior?.pasivo ?? 0],
                  ['Capital contable', actual.capitalContable, anterior?.capitalContable ?? 0],
                  ['Resultado del ejercicio', actual.resultadoEjercicio, anterior?.resultadoEjercicio ?? 0],
                  ['Total capital', actual.capitalTotal, anterior?.capitalTotal ?? 0],
                ].map(([titulo, valor, previo]) => (
                  <TableRow key={String(titulo)}>
                    <TableCell className="text-on-surface">{String(titulo)}</TableCell>
                    <TableCell className="text-right tabular-nums font-semibold text-on-surface">
                      {dinero(Number(valor))}
                    </TableCell>
                    <TableCell className="hidden xl:table-cell text-right tabular-nums text-on-surface-variant">
                      {dinero(Number(previo))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          {/* Sin duplicar avisos: la regla de emisión ya los cubre (un cálculo, una fuente). */}
        </>
      )}

      <p className="mt-4 font-label-xs text-on-surface-variant">
        El balance incluye la apertura y el cierre: es la posición, no el flujo del período. Si
        falta la apertura, la pantalla lo bloquea en lugar de mostrar una posición falsa.
      </p>
    </div>
  );
}
