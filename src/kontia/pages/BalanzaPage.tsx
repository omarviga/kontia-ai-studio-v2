// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Balanza de comprobación
 * ---------------------------------------------------------------------------
 * ORDEN DE LA PANTALLA (deliberado)
 *
 *   1. Verificación de capacidad contable.
 *   2. Si hay faltantes: diagnóstico accionable y NO se pintan números.
 *   3. Si está completo: filtros, tabla y cuadre.
 *
 * ¿Por qué? Un estado de resultados con el catálogo incompleto dice «utilidad = −gastos» y
 * se ve correcto. Es el patrón del bug de $293,000: un número que nadie firma pero que todos
 * creen. Antes de mostrar cifras, la pantalla dice si puede.
 */
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { PageHeader } from '@/kontia/components/ui/page';
import { mesActual } from '@/kontia/lib/periodo';
import { useMediaQuery } from '@/kontia/hooks/useMediaQuery';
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
import { calcularBalanza } from '@/kontia/services/contabilidad/calcularBalanza';
import { verificarContabilidad, type VerificacionCatalogo } from '@/kontia/services/contabilidadService';
import type { DatosContables } from '@/kontia/services/contabilidad/tipos';
import { ReporteExport } from '@/kontia/components/reportes/ReporteExport';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const GRUPOS: Array<{ tipo: string; titulo: string }> = [
  { tipo: 'asset', titulo: 'Activo' },
  { tipo: 'liability', titulo: 'Pasivo' },
  { tipo: 'equity', titulo: 'Capital' },
  { tipo: 'revenue', titulo: 'Ingresos' },
  { tipo: 'cost', titulo: 'Costos' },
  { tipo: 'expense', titulo: 'Gastos' },
];

export function BalanzaPage() {
  const { activeOrganization, activeLegalEntityId } = useAuth();
  const [legalEntityId, setLegalEntityId] = useState<string | null>(null);
  const [datos, setDatos] = useState<DatosContables | null>(null);
  const [verificacion, setVerificacion] = useState<VerificacionCatalogo | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mes, setMes] = useState(mesActual());
  const [incluirBorradores, setIncluirBorradores] = useState(false);

  const orgActiva = activeOrganization?.id ?? null;
  // Columnas visibles por breakpoint: xl muestra código y movimientos; debajo, sólo cuenta y saldo.
  const esLaptop = useMediaQuery('(min-width: 1024px)');
  const anchoCompleto = useMediaQuery('(min-width: 1280px)');
  const columnasVisibles = anchoCompleto ? 6 : esLaptop ? 5 : 3;

  const cargar = useCallback(async () => {
    if (!orgActiva) return;
    setCargando(true);
    setError(null);
    try {
      const { entities, activa } = await cargarEmpresasYActiva(orgActiva);
      const entidad =
        (activeLegalEntityId && entities.some((e) => e.id === activeLegalEntityId)
          ? activeLegalEntityId
          : null) ?? activa;
      setLegalEntityId(entidad);
      if (!entidad) {
        setDatos(null);
        setVerificacion(null);
        return;
      }
      const [d, v] = await Promise.all([
        cargarDatosContables(entidad),
        verificarContabilidad(entidad),
      ]);
      setDatos(d);
      setVerificacion(v);
      // Si la entidad tiene pólizas, se posiciona el filtro en el primer mes con actividad.
      const primera = d.polizas.map((p) => p.date.slice(0, 7)).sort()[0];
      if (primera) setMes(primera);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgActiva, activeLegalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const resultado = useMemo(() => {
    if (!datos) return null;
    const [anio, mesNum] = mes.split('-').map(Number);
    const desde = `${anio}-${String(mesNum).padStart(2, '0')}-01`;
    const hasta = new Date(anio, mesNum, 0).toISOString().slice(0, 10);
    // El cálculo sólo incluye `posted`; el toggle de borradores se refleja aquí.
    const polizas = incluirBorradores
      ? datos.polizas.map((p) => (p.status === 'draft' ? { ...p, status: 'posted' } : p))
      : datos.polizas;
    return calcularBalanza(
      { cuentas: datos.cuentas, polizas },
      { desde, hasta }
    );
  }, [datos, mes, incluirBorradores]);

  const filasExportacion: Array<Array<string | number>> = resultado
    ? [
        ['Código', 'Cuenta', 'Tipo', 'Saldo inicial', 'Cargos', 'Abonos', 'Saldo final'],
        ...resultado.filas.map((f) => [
          f.code,
          f.name,
          f.accountType,
          f.saldoInicial.toFixed(2),
          f.cargos.toFixed(2),
          f.abonos.toFixed(2),
          f.saldoFinal.toFixed(2),
        ]),
        ['', 'TOTALES', '', '', resultado.totalCargos.toFixed(2), resultado.totalAbonos.toFixed(2), ''],
      ]
    : [];

  const bloqueado = verificacion !== null && !(verificacion.completoContable??verificacion.completo);

  return (
    <div className="max-w-6xl">
      <PageHeader
        eyebrow="Contabilizar"
        title="Balanza de comprobación"
        description="Saldo inicial, cargos, abonos y saldo final por cuenta. Sólo pólizas contabilizadas."
      />

      {error && (
        <div className="mt-4 p-space-sm rounded-lg bg-error-container/40 border-l-2 border-error">
          <p className="font-label-xs text-on-error-container">{error}</p>
        </div>
      )}

      {cargando && (
        <p className="mt-4 font-body-sm text-on-surface-variant">Cargando contabilidad…</p>
      )}

      {/* DIAGNÓSTICO ANTES DE LOS NÚMEROS */}
      {!cargando && verificacion && bloqueado && (
        <section className="mt-4 rounded-xl border border-error bg-error-container/25 p-space-md">
          <p className="font-label-md font-semibold text-on-error-container">
            No se puede emitir la balanza todavía
          </p>
          <p className="mt-1 font-label-xs text-on-error-container">
            Estado actual: <strong className="tabular-nums">{verificacion.cuentas}</strong>{' '}
            {verificacion.cuentas === 1 ? 'cuenta' : 'cuentas'} en catálogo ·{' '}
            <strong className="tabular-nums">{verificacion.polizas.posted}</strong> pólizas
            contabilizadas ({verificacion.polizas.draft} borrador(es)).
          </p>
          <ul className="mt-2 space-y-1">
            {verificacion.advertencias.map((a) => (
              <li key={a} className="font-label-xs text-on-error-container flex gap-2">
                <span>•</span>
                <span>{a}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setError(
                  'Sembrar el catálogo se hace por CLI para que quede auditado: ' +
                    'npm run catalogo:seed -- --confirmar'
                );
              }}
              className="font-label-xs px-3 py-1.5 rounded-lg bg-primary text-on-primary font-semibold"
            >
              Cómo sembrar el catálogo SAT
            </button>
            <span className="font-label-xs text-on-surface-variant self-center">
              o importa el catálogo del cliente desde CONTPAQi
            </span>
          </div>
          <p className="mt-3 font-label-xs text-on-surface-variant">
            {verificacion.polizas.posted} póliza(s) contabilizada(s) ·{' '}
            {verificacion.polizas.draft} en borrador (no se incluyen)
          </p>
        </section>
      )}

      {!cargando&&verificacion&&!bloqueado&&(verificacion.sinCodigoAgrupador>0||verificacion.codigosAgrupadoresInvalidos>0)&&<aside role="status" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900"><strong>Balanza interna disponible · mapeo SAT pendiente</strong><p>{verificacion.sinCodigoAgrupador} cuenta(s) sin agrupador y {verificacion.codigosAgrupadoresInvalidos} con código no reconocido por el catálogo SAT local. La tabla usa el tipo de cuenta contable. Esta consulta y sus CSV/XLSX no son archivos Anexo 24; revisa el catálogo antes de generar el paquete fiscal.</p></aside>}

      {/* FILTROS */}
      {!cargando && !bloqueado && (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-label-xs text-on-surface-variant">Período</span>
            <input
              type="month"
              value={mes}
              onChange={(e) => setMes(e.target.value)}
              className="font-label-xs px-2 py-1.5 rounded-lg bg-surface-container-lowest border border-outline-variant"
            />
          </label>
          <label className="flex items-center gap-2 font-label-xs">
            <input
              type="checkbox"
              checked={incluirBorradores}
              onChange={(e) => setIncluirBorradores(e.target.checked)}
            />
            incluir borradores (no es un estado financiero)
          </label>
          <div className="ml-auto">
            <ReporteExport filas={filasExportacion} nombre={`balanza-${mes}`} disabled={!resultado} />
          </div>
        </div>
      )}

      {/* TABLA */}
      {!cargando && !bloqueado && resultado && (
        <>
          <div
            className={`mt-4 rounded-xl border p-space-sm ${
              resultado.cuadra
                ? 'border-emerald-700 bg-emerald-500/5'
                : 'border-rose-800 bg-rose-950/30'
            }`}
          >
            <p className="font-label-xs">
              Cargos <strong>{dinero(resultado.totalCargos)}</strong> · Abonos{' '}
              <strong>{dinero(resultado.totalAbonos)}</strong> ·{' '}
              {resultado.cuadra ? (
                <span className="text-emerald-800 font-semibold">cuadra</span>
              ) : (
                <span className="text-rose-800">
                  ✗ descuadre de {dinero(resultado.descuadre)}
                </span>
              )}
            </p>
            <p className="font-label-xs text-on-surface-variant mt-1">
              {resultado.polizasIncluidas} póliza(s) incluidas ·{' '}
              {resultado.polizasIgnoradas} ignoradas por no estar contabilizadas
            </p>
          </div>

          <div className="mt-4 rounded-xl border border-outline-variant overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[30%] lg:w-[15%] xl:w-[12%]">Código</TableHead>
                  <TableHead className="w-[50%] lg:w-[40%] xl:w-[32%]">Cuenta</TableHead>
                  <TableHead className="hidden xl:table-cell xl:w-[14%] text-right">
                    Saldo inicial
                  </TableHead>
                  <TableHead className="hidden lg:table-cell lg:w-[15%] xl:w-[14%] text-right">
                    Cargos
                  </TableHead>
                  <TableHead className="hidden lg:table-cell lg:w-[15%] xl:w-[14%] text-right">
                    Abonos
                  </TableHead>
                  <TableHead className="w-[20%] lg:w-[15%] xl:w-[14%] text-right">
                    Saldo final
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {GRUPOS.map((g) => {
                  const filas = resultado.filas.filter(
                    (f) => String(f.accountType).toLowerCase() === g.tipo
                  );
                  if (filas.length === 0) return null;
                  return (
                    <Fragment key={`g-${g.tipo}`}>
                      <TableRow className="bg-surface-container-low hover:bg-surface-container-low">
                        <TableCell
                          colSpan={columnasVisibles}
                          className="font-semibold text-on-surface-variant py-1"
                        >
                          {g.titulo}
                        </TableCell>
                      </TableRow>
                      {filas.map((f) => (
                        <TableRow key={f.accountId}>
                          <TableCell className="font-mono text-on-surface-variant">
                            {f.code}
                          </TableCell>
                          <TableCell className="truncate text-on-surface" title={f.name}>
                            {f.name}
                          </TableCell>
                          <TableCell className="hidden xl:table-cell text-right tabular-nums text-on-surface-variant">
                            {dinero(f.saldoInicial)}
                          </TableCell>
                          <TableCell className="hidden lg:table-cell text-right tabular-nums">
                            {dinero(f.cargos)}
                          </TableCell>
                          <TableCell className="hidden lg:table-cell text-right tabular-nums">
                            {dinero(f.abonos)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums font-semibold text-on-surface">
                            {dinero(f.saldoFinal)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </Fragment>
                  );
                })}
              </TableBody>
              {esLaptop && (
                <tfoot className="bg-surface-container-high">
                  <TableRow className="hover:bg-surface-container-high">
                    <TableCell colSpan={anchoCompleto ? 3 : 2} className="font-semibold">
                      TOTALES
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-semibold">
                      {dinero(resultado.totalCargos)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-semibold">
                      {dinero(resultado.totalAbonos)}
                    </TableCell>
                    <TableCell />
                  </TableRow>
                </tfoot>
              )}
            </Table>
          </div>

          {resultado.advertencias.length > 0 && (
            <ul className="mt-3 space-y-1">
              {resultado.advertencias.map((a) => (
                <li key={a} className="font-label-xs text-amber-800">
                  {a}
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {!cargando && !bloqueado && !resultado && !legalEntityId && (
        <p className="mt-4 font-body-sm text-on-surface-variant">
          La organización no tiene entidad legal todavía.
        </p>
      )}

      <p className="mt-4 font-label-xs text-on-surface-variant">
        La balanza usa sólo pólizas contabilizadas. El saldo inicial se calcula sumando el
        histórico anterior al período. Los cierres guardan saldos materializados, pero la
        consulta todavía los calcula en vivo: mismo resultado, más lento a gran volumen.
      </p>
    </div>
  );
}
