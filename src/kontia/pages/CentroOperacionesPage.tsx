/**
 * KONTIA — Centro de operaciones (multiempresa)
 * ---------------------------------------------------------------------------
 * El "volante": qué necesita atención por empresa, medido por evidencia real.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { mesActual } from '@/kontia/lib/periodo';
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

export default function CentroOperacionesPage() {
  const { activeOrganization } = useAuth();
  const navigate = useNavigate();
  const orgId = activeOrganization?.id ?? null;
  const [resumen, setResumen] = useState<ResumenCentro | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
    return [...resumen.empresas].sort((a, b) => peso[calcularPrioridad(a)] - peso[calcularPrioridad(b)]);
  }, [resumen]);

  return (
    <main className="portfolio-page space-y-5">
      <header className="portfolio-heading">
        <div>
          <p className="report-eyebrow">CENTRO DE OPERACIONES</p>
          <h1>Qué necesita atención</h1>
          <p className="font-body-sm text-on-surface-variant">Medido por evidencia real: CFDI, clasificación, pólizas y bancos.</p>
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

          <section className="rounded-xl border border-outline-variant p-space-md">
            <p className="font-label-sm">Prioridades de trabajo</p>
            <div className="mt-2 overflow-x-auto">
              <Table>
                <TableHeader><TableRow>
                  <TableHead>Empresa</TableHead><TableHead>RFC</TableHead>
                  <TableHead className="text-right">CFDI</TableHead>
                  <TableHead className="text-right">Sin clasificar</TableHead>
                  <TableHead className="text-right">Pólizas borrador</TableHead>
                  <TableHead className="text-right">Contabilizadas</TableHead>
                  <TableHead className="text-right">Banco pendiente</TableHead>
                  <TableHead className="text-right">Obligaciones pendientes</TableHead>
                  <TableHead>Prioridad</TableHead>
                  <TableHead>Cierre</TableHead>
                </TableRow></TableHeader>
                <TableBody>
                  {ordenadas.map((m) => {
                    const prioridad = calcularPrioridad(m);
                    return (
                      <TableRow key={m.entityId} className="cursor-pointer hover:bg-surface-container-low" onClick={() => navigate(rutaPorPrioridad(prioridad, m.entityId))} title="Abrir la pantalla del pendiente">
                        <TableCell>{m.nombre || '—'}</TableCell>
                        <TableCell className="font-mono text-xs">{m.rfc}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.cfdiTotal}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.cfdiSinClasificar}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.polizasBorrador}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.polizasContabilizadas}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.bancoPendiente}</TableCell>
                        <TableCell className="text-right tabular-nums">{m.obligacionesPendientes}</TableCell>
                        <TableCell><Badge variant={TONO[prioridad]} size="sm">{ETIQUETA_PRIORIDAD[prioridad]}</Badge></TableCell>
                        <TableCell>
                          <Link
                            to={`/contabilidad/cierre-mensual?entidad=${m.entityId}&mes=${mesActual()}`}
                            className="font-label-xs text-primary underline"
                            onClick={(e) => e.stopPropagation()}
                          >
                            Ver cierre →
                          </Link>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {ordenadas.length === 0 && (
                    <TableRow><TableCell colSpan={10} className="text-center text-on-surface-variant">Sin empresas registradas.</TableCell></TableRow>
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
