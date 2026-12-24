/**
 * KONTIA — Centro de operaciones (multiempresa)
 * ---------------------------------------------------------------------------
 * El "volante": qué necesita atención por empresa, medido por evidencia real.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { escribirEmpresaActiva } from '@/kontia/hooks/useActiveEntity';
import { mesActual } from '@/kontia/lib/periodo';
import { normalizarTextoBusqueda } from '@/kontia/lib/navegacionOperativa';
import { Badge } from '@/kontia/components/ui/badge';
import { StatsCard } from '@/kontia/components/ui/stats-card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/kontia/components/ui/table';
import {
  cargarCentroOperaciones,
  calcularPrioridad,
  ETIQUETA_PRIORIDAD,
  type ResumenCentro,
  type PrioridadEmpresa,
} from '@/kontia/services/contabilidad/centroOperacionesService';

const TONO: Record<PrioridadEmpresa, 'success' | 'warning' | 'danger' | 'neutral'> = {
  al_corriente: 'success',
  por_clasificar: 'warning',
  por_contabilizar: 'warning',
  por_conciliar: 'danger',
  por_declarar: 'warning',
  sin_datos: 'neutral',
};

type FiltroEstado = 'todas' | 'pendientes' | 'por_conciliar' | 'por_clasificar' | 'al_corriente';

const FILTROS: Array<{ id: FiltroEstado; etiqueta: string }> = [
  { id: 'todas', etiqueta: 'Todas' },
  { id: 'pendientes', etiqueta: 'Con pendientes' },
  { id: 'por_conciliar', etiqueta: 'Banco pendiente' },
  { id: 'por_clasificar', etiqueta: 'Sin clasificar' },
  { id: 'al_corriente', etiqueta: 'Al corriente' },
];

export default function CentroOperacionesPage() {
  const { activeOrganization, setActiveLegalEntity } = useAuth();
  const navigate = useNavigate();
  const orgId = activeOrganization?.id ?? null;
  const [resumen, setResumen] = useState<ResumenCentro | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [filtro, setFiltro] = useState<FiltroEstado>('todas');

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      setResumen(await cargarCentroOperaciones(orgId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => { void cargar(); }, [cargar]);

  const activarEmpresaYNavegar = useCallback(
    (entityId: string, ruta: string) => {
      if (orgId) escribirEmpresaActiva(orgId, entityId);
      setActiveLegalEntity(entityId);
      navigate(ruta);
    },
    [orgId, setActiveLegalEntity, navigate],
  );

  const rutaPorPrioridad = (prioridad: PrioridadEmpresa, entityId: string): string => {
    const q = `?entidad=${entityId}`;
    if (prioridad === 'por_conciliar') return `/conciliacion${q}`;
    if (prioridad === 'por_contabilizar') return `/contabilidad/electronica${q}`;
    if (prioridad === 'por_declarar') return `/calculo-601${q}`;
    return `/facturas${q}`;
  };

  const ordenadas = useMemo(() => {
    if (!resumen) return [];
    const peso: Record<PrioridadEmpresa, number> = { por_conciliar: 0, por_clasificar: 1, por_contabilizar: 2, por_declarar: 3, sin_datos: 4, al_corriente: 5 };
    const q = normalizarTextoBusqueda(busqueda);
    return [...resumen.empresas]
      .filter((m) => {
        if (q) {
          const coincide =
            normalizarTextoBusqueda(m.nombre).includes(q) ||
            normalizarTextoBusqueda(m.rfc).includes(q);
          if (!coincide) return false;
        }
        const prio = calcularPrioridad(m);
        if (filtro === 'pendientes') return prio !== 'al_corriente' && prio !== 'sin_datos';
        if (filtro === 'por_conciliar') return prio === 'por_conciliar' || m.bancoPendiente > 0;
        if (filtro === 'por_clasificar') return prio === 'por_clasificar' || m.cfdiSinClasificar > 0;
        if (filtro === 'al_corriente') return prio === 'al_corriente';
        return true;
      })
      .sort((a, b) => peso[calcularPrioridad(a)] - peso[calcularPrioridad(b)]);
  }, [resumen, busqueda, filtro]);

  return (
    <main className="portfolio-page space-y-5">
      <header className="portfolio-heading">
        <div>
          <p className="report-eyebrow">CENTRO DE OPERACIONES DEL DESPACHO</p>
          <h1>Qué necesita atención por cliente</h1>
          <p className="font-body-sm text-on-surface-variant">
            Haz clic en cualquier acceso para cambiar automáticamente al RFC seleccionado y abrir la tarea.
          </p>
        </div>
        <button className="recon-secondary" disabled={cargando} onClick={() => void cargar()}>{cargando ? 'Actualizando…' : 'Actualizar'}</button>
      </header>

      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}
      {cargando && <p className="font-body-sm text-on-surface-variant">Cargando empresas…</p>}

      {resumen && (
        <>
          <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatsCard titulo="Empresas" valor={String(resumen.total)} detalle="en la organización" tono="neutral" icono="business" />
            <StatsCard titulo="Al corriente" valor={String(resumen.alCorriente)} detalle="sin pendientes" tono="positive" icono="check_circle" />
            <StatsCard titulo="Con pendientes" valor={String(resumen.conPendientes)} detalle="requieren acción" tono="warning" icono="priority_high" />
            <StatsCard titulo="Avance del cierre" valor={`${resumen.avance}%`} detalle="por empresa al corriente" tono="neutral" icono="trending_up" />
          </section>

          <section className="rounded-xl border border-outline-variant p-space-md space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant" aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Filtrar empresas por nombre o RFC"
                  placeholder="Buscar cliente o RFC…"
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  className="w-full rounded-lg border border-outline-variant bg-surface py-1.5 pl-9 pr-3 text-xs"
                />
              </div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filtrar clientes por estado">
                {FILTROS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={filtro === f.id}
                    onClick={() => setFiltro(f.id)}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                      filtro === f.id
                        ? 'bg-secondary-container text-primary font-semibold'
                        : 'border border-outline-variant text-on-surface-variant hover:bg-surface-container-low'
                    }`}
                  >
                    {f.etiqueta}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Empresa</TableHead><TableHead>RFC</TableHead>
                  <TableHead className="text-right">CFDI</TableHead>
                  <TableHead className="text-right">Sin clasificar</TableHead>
                  <TableHead className="text-right">Pólizas borrador</TableHead>
                  <TableHead className="text-right">Contabilizadas</TableHead>
                  <TableHead className="text-right">Banco pendiente</TableHead>
                  <TableHead className="text-right">Obligaciones</TableHead>
                  <TableHead>Prioridad</TableHead>
                  <TableHead>Accesos directos</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {ordenadas.map((m) => {
                    const prioridad = calcularPrioridad(m);
                    return (
                      <TableRow
                        key={m.entityId}
                        className="cursor-pointer hover:bg-surface-container-low"
                        onClick={() => activarEmpresaYNavegar(m.entityId, rutaPorPrioridad(prioridad, m.entityId))}
                        title="Cambiar a esta empresa y abrir su pendiente principal"
                      >
                        <TableCell className="font-medium">{m.nombre || '—'}</TableCell>
                        <TableCell className="font-mono text-xs">{m.rfc}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.cfdiTotal}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.cfdiSinClasificar}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.polizasBorrador}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.polizasContabilizadas}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.bancoPendiente}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.obligacionesPendientes}</TableCell>
                        <TableCell><Badge variant={TONO[prioridad]} size="sm">{ETIQUETA_PRIORIDAD[prioridad]}</Badge></TableCell>
                        <TableCell onClick={(e) => e.stopPropagation()}>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              onClick={() => activarEmpresaYNavegar(m.entityId, `/facturas?entidad=${m.entityId}`)}
                              className="rounded border border-outline-variant px-2 py-0.5 text-[11px] font-medium text-on-surface hover:bg-surface-container-low"
                            >
                              CFDI
                            </button>
                            <button
                              type="button"
                              onClick={() => activarEmpresaYNavegar(m.entityId, `/conciliacion?entidad=${m.entityId}`)}
                              className="rounded border border-outline-variant px-2 py-0.5 text-[11px] font-medium text-on-surface hover:bg-surface-container-low"
                            >
                              Conciliar
                            </button>
                            <button
                              type="button"
                              onClick={() => activarEmpresaYNavegar(m.entityId, `/calculo-601?entidad=${m.entityId}`)}
                              className="rounded border border-outline-variant px-2 py-0.5 text-[11px] font-medium text-on-surface hover:bg-surface-container-low"
                            >
                              Impuestos
                            </button>
                            <button
                              type="button"
                              onClick={() => activarEmpresaYNavegar(m.entityId, `/contabilidad/cierre?tab=paquete&entidad=${m.entityId}&mes=${mesActual()}`)}
                              className="rounded border border-primary/30 bg-secondary-container/40 px-2 py-0.5 text-[11px] font-semibold text-primary hover:bg-secondary-container/70"
                            >
                              Paquete SAT
                            </button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {ordenadas.length === 0 && (
                    <TableRow><TableCell colSpan={10} className="text-center text-on-surface-variant">Sin empresas que coincidan con el filtro.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
