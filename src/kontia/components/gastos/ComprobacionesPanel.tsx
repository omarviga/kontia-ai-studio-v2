/**
 * KONTIA — Comprobaciones de gastos (panel de Gastos & Viáticos)
 * ---------------------------------------------------------------------------
 * Un REPORTE agrupa gastos, se envía a autorizar y, al aprobarse, se contabiliza y se
 * reembolsa. El saldo (comprobado − anticipo) se muestra siempre con su dirección en
 * palabras: nunca un signo sin explicación.
 *
 * La UI ofrece sólo las acciones válidas para el estado; el servicio vuelve a validar
 * la transición y el rol. Ocultar un botón no es una autorización.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Badge } from '@/kontia/components/ui/badge';
import { Button } from '@/kontia/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/kontia/components/ui/table';
import type { Gasto } from '@/kontia/services/gastosService';
import {
  ESTADOS_REPORTE,
  PROPOSITOS_REPORTE,
  aplicarDeducibilidadSugerida,
  aprobarReporte,
  asignarGastoAReporte,
  contabilizarReporte,
  crearReporte,
  describirSaldo,
  dinero,
  enviarReporte,
  estadoCuentaColaboradores,
  listarAnticipos,
  listarReportes,
  quitarGastoDeReporte,
  reabrirReporte,
  rechazarReporte,
  reembolsarReporte,
  type Anticipo,
  type EstadoCuentaColaborador,
  type PropositoReporte,
  type ReporteGasto,
} from '@/kontia/services/gastosGestion';

const INPUT =
  'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

const ETIQUETA_ESTADO: Record<string, string> = {
  borrador: 'Borrador',
  enviado: 'En revisión',
  aprobado: 'Aprobada',
  rechazado: 'Rechazada',
  contabilizado: 'Contabilizada',
  reembolsado: 'Reembolsada',
};

const ETIQUETA_PROPOSITO: Record<string, string> = {
  operativo: 'Operativo',
  viaje: 'Viaje',
  representacion: 'Representación',
  otros: 'Otros',
};

function variante(estado: string): 'warning' | 'info' | 'success' | 'neutral' | 'danger' {
  if (estado === 'borrador' || estado === 'enviado') return 'warning';
  if (estado === 'aprobado') return 'info';
  if (estado === 'contabilizado' || estado === 'reembolsado') return 'success';
  return 'danger';
}

interface Props {
  organizationId: string;
  legalEntityId: string;
  gastos: Gasto[];
  onChanged: () => void;
}

export function ComprobacionesPanel({ organizationId, legalEntityId, gastos, onChanged }: Props) {
  const [reportes, setReportes] = useState<ReporteGasto[]>([]);
  const [anticipos, setAnticipos] = useState<Anticipo[]>([]);
  const [estadoCuenta, setEstadoCuenta] = useState<EstadoCuentaColaborador[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [abierta, setAbierta] = useState<string | null>(null);
  const [gastoAgregar, setGastoAgregar] = useState<string>('');

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const [rep, ant, ec] = await Promise.all([
        listarReportes(organizationId, legalEntityId),
        listarAnticipos(organizationId, legalEntityId),
        estadoCuentaColaboradores(organizationId, legalEntityId),
      ]);
      setReportes(rep);
      setAnticipos(ant);
      setEstadoCuenta(ec);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [organizationId, legalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const anticiposDisponibles = useMemo(
    () =>
      anticipos.filter(
        (a) => a.estado === 'pagado' && !reportes.some((r) => r.anticipoId === a.id)
      ),
    [anticipos, reportes]
  );
  const gastosDisponibles = useMemo(
    () => gastos.filter((g) => g.estado === 'borrador' && !g.reportId),
    [gastos]
  );

  const ejecutar = async (accion: () => Promise<unknown>, mensaje: string) => {
    setError(null);
    setAviso(null);
    try {
      await accion();
      setAviso(mensaje);
      await cargar();
      onChanged();
    } catch (e) {
      const err = e as Error & { faltantes?: string[] };
      setError(
        err.faltantes?.length
          ? `Faltan cuentas contables: ${err.faltantes.join(' · ')}. Configúralas en el catálogo.`
          : err.message
      );
    }
  };

  const crear = async (form: FormData) => {
    setError(null);
    setAviso(null);
    try {
      const seleccion = form.getAll('gastos').map(String);
      const { folio } = await crearReporte({
        organizationId,
        legalEntityId,
        titulo: String(form.get('titulo') ?? ''),
        colaboradorNombre: String(form.get('colaborador') ?? ''),
        proposito: String(form.get('proposito') ?? 'operativo') as PropositoReporte,
        fechaInicio: String(form.get('fechaInicio') ?? ''),
        fechaFin: String(form.get('fechaFin') ?? ''),
        anticipoId: String(form.get('anticipo') ?? '') || null,
        gastoIds: seleccion,
      });
      setAviso(`Comprobación ${folio} creada en borrador.`);
      setMostrarForm(false);
      await cargar();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const abiertos = reportes.filter(
    (r) => r.estado === 'borrador' || r.estado === 'enviado' || r.estado === 'aprobado'
  );
  const comprobadoTotal = reportes
    .filter((r) => r.estado !== 'rechazado' && r.estado !== 'borrador')
    .reduce((a, r) => a + r.comprobadoMxn, 0);
  const saldoTotal = estadoCuenta.reduce((a, c) => a + c.saldo, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-label-sm font-semibold uppercase tracking-wider">
            Comprobaciones de gastos
          </p>
          <p className="font-label-xs text-on-surface-variant">
            Gastos agrupados · autorización · saldo contra anticipo · póliza contable.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => void cargar()}>
            Actualizar
          </Button>
          <Button size="sm" onClick={() => setMostrarForm((v) => !v)}>
            {mostrarForm ? 'Cerrar' : 'Nueva comprobación'}
          </Button>
        </div>
      </div>

      {error && (
        <p className="rounded-xl border border-error-container bg-error-container/40 p-space-sm font-body-sm text-on-error-container">
          {error}
        </p>
      )}
      {aviso && (
        <p className="rounded-xl border border-emerald-700 bg-emerald-500/10 p-space-sm font-body-sm">
          {aviso}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { etiqueta: 'Comprobaciones', valor: String(reportes.length) },
          { etiqueta: 'Abiertas', valor: String(abiertos.length) },
          { etiqueta: 'Comprobado (MXN)', valor: dinero(comprobadoTotal) },
          {
            etiqueta: 'Saldo colaboradores',
            valor: dinero(saldoTotal),
            detalle: saldoTotal > 0 ? 'a favor de colaboradores' : saldoTotal < 0 ? 'por devolver' : 'sin saldo',
          },
        ].map((c) => (
          <div key={c.etiqueta} className="rounded-xl border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              {c.etiqueta}
            </p>
            <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
            {c.detalle && (
              <p className="font-label-xs text-on-surface-variant mt-0.5">{c.detalle}</p>
            )}
          </div>
        ))}
      </div>

      {mostrarForm && (
        <form
          className="rounded-xl border border-outline-variant p-space-md"
          onSubmit={(e) => {
            e.preventDefault();
            void crear(new FormData(e.currentTarget));
          }}
        >
          <p className="font-label-md font-semibold">Nueva comprobación</p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <label className="font-label-xs md:col-span-2">
              Título
              <input name="titulo" required className={INPUT} placeholder="Comisión Monterrey marzo" />
            </label>
            <label className="font-label-xs">
              Colaborador
              <input name="colaborador" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Propósito
              <select name="proposito" className={INPUT} defaultValue="viaje">
                {PROPOSITOS_REPORTE.map((p) => (
                  <option key={p} value={p}>
                    {ETIQUETA_PROPOSITO[p]}
                  </option>
                ))}
              </select>
            </label>
            <label className="font-label-xs">
              Inicio
              <input name="fechaInicio" type="date" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Fin
              <input name="fechaFin" type="date" required className={INPUT} />
            </label>
            <label className="font-label-xs md:col-span-3">
              Anticipo aplicado (opcional)
              <select name="anticipo" className={INPUT} defaultValue="">
                <option value="">Sin anticipo</option>
                {anticiposDisponibles.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.folio} · {a.colaboradorNombre} · {dinero(a.montoMxn)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="mt-3">
            <p className="font-label-xs text-on-surface-variant">
              Gastos en borrador disponibles (selecciona los de esta comprobación)
            </p>
            <div className="mt-2 max-h-44 overflow-y-auto rounded-lg border border-outline-variant p-2 space-y-1">
              {gastosDisponibles.length === 0 ? (
                <p className="font-label-xs text-on-surface-variant">
                  No hay gastos en borrador sin comprobación.
                </p>
              ) : (
                gastosDisponibles.map((g) => (
                  <label key={g.id} className="flex items-center gap-2 font-label-xs">
                    <input type="checkbox" name="gastos" value={g.id} />
                    <span className="tabular-nums">{g.fecha}</span>
                    <span className="truncate">{g.descripcion}</span>
                    <span className="ml-auto tabular-nums">{dinero(g.totalMxn)}</span>
                  </label>
                ))
              )}
            </div>
          </div>

          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm">
              Crear comprobación
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setMostrarForm(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}

      <section className="rounded-xl border border-outline-variant overflow-hidden">
        <div className="flex items-center justify-between bg-surface-container-high px-3 py-2">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            {cargando ? 'Cargando…' : `${reportes.length} comprobación(es)`}
          </p>
          <p className="font-label-xs text-on-surface-variant">
            Estados: {ESTADOS_REPORTE.join(' · ')}
          </p>
        </div>
        {!cargando && reportes.length === 0 ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin comprobaciones. Crea una y agrégale los gastos del periodo.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[8%]">Folio</TableHead>
                <TableHead className="w-[20%]">Título / colaborador</TableHead>
                <TableHead className="w-[13%]">Fechas</TableHead>
                <TableHead className="w-[10%] text-right">Comprobado</TableHead>
                <TableHead className="w-[10%] text-right hidden md:table-cell">Anticipo</TableHead>
                <TableHead className="w-[12%] text-right">Saldo</TableHead>
                <TableHead className="w-[11%]">Estado</TableHead>
                <TableHead className="w-[16%] text-right">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {reportes.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="tabular-nums">{r.folio}</TableCell>
                  <TableCell className="truncate" title={r.titulo}>
                    <button
                      type="button"
                      className="text-left hover:underline"
                      onClick={() => setAbierta(abierta === r.id ? null : r.id)}
                    >
                      {r.titulo}
                    </button>
                    <span className="block font-label-xs text-on-surface-variant">
                      {r.colaboradorNombre}
                    </span>
                  </TableCell>
                  <TableCell className="tabular-nums font-label-xs">
                    {r.fechaInicio} → {r.fechaFin}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{dinero(r.comprobadoMxn)}</TableCell>
                  <TableCell className="text-right tabular-nums hidden md:table-cell">
                    {dinero(r.anticipoAplicadoMxn)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    <span
                      className={
                        r.saldoMxn > 0.01
                          ? 'text-amber-800'
                          : r.saldoMxn < -0.01
                            ? 'text-red-300'
                            : 'text-on-surface-variant'
                      }
                      title={describirSaldo(r.saldoMxn, r.colaboradorNombre)}
                    >
                      {dinero(r.saldoMxn)}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Badge variant={variante(r.estado)} size="sm">
                      {ETIQUETA_ESTADO[r.estado] ?? r.estado}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex flex-wrap justify-end gap-1">
                      {r.estado === 'borrador' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void ejecutar(async () => {
                              const res = await enviarReporte({ organizationId, reporteId: r.id });
                              return res;
                            }, `Comprobación ${r.folio} enviada a autorización.`)
                          }
                        >
                          Enviar
                        </Button>
                      )}
                      {r.estado === 'aprobado' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void ejecutar(
                              () => contabilizarReporte({ organizationId, reporteId: r.id }),
                              `Comprobación ${r.folio} contabilizada.`
                            )
                          }
                        >
                          Contabilizar
                        </Button>
                      )}
                      {r.estado === 'rechazado' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void ejecutar(
                              () => reabrirReporte({ organizationId, reporteId: r.id }),
                              `Comprobación ${r.folio} reabierta.`
                            )
                          }
                        >
                          Reabrir
                        </Button>
                      )}
                      {r.estado === 'contabilizado' && r.saldoMxn >= -0.01 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void ejecutar(
                              () => reembolsarReporte({ organizationId, reporteId: r.id }),
                              `Comprobación ${r.folio} reembolsada.`
                            )
                          }
                        >
                          Reembolsar
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      {abierta && (
        <section className="rounded-xl border border-outline-variant p-space-sm">
          {(() => {
            const r = reportes.find((x) => x.id === abierta);
            if (!r) return null;
            return (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-label-md font-semibold">
                    {r.folio} · {r.titulo}
                  </p>
                  <p className="font-label-xs text-on-surface-variant">
                    {describirSaldo(r.saldoMxn, r.colaboradorNombre)}
                  </p>
                </div>
                {r.motivoRechazo && (
                  <p className="font-label-xs text-red-300">Rechazo: {r.motivoRechazo}</p>
                )}
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-[9%]">Fecha</TableHead>
                      <TableHead className="w-[30%]">Gasto</TableHead>
                      <TableHead className="w-[10%] text-right">Total</TableHead>
                      <TableHead className="w-[12%] text-right">IVA acred.</TableHead>
                      <TableHead className="w-[12%]">Deducible</TableHead>
                      <TableHead className="w-[8%]"></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {r.gastos.map((g) => (
                      <TableRow key={g.id}>
                        <TableCell className="tabular-nums font-label-xs">{g.fecha}</TableCell>
                        <TableCell className="truncate" title={g.descripcion}>
                          {g.descripcion}
                          <span className="block font-label-xs text-on-surface-variant">
                            {g.categoria} · {g.comprobanteTipo}
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{dinero(g.totalMxn)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {dinero(g.ivaAcreditable)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={g.deducible ? 'success' : 'warning'} size="sm">
                            {g.deducible ? `Sí (${Math.round(g.isrDeduciblePct * 100)}% ISR)` : 'No'}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          {r.estado === 'borrador' && (
                            <button
                              type="button"
                              className="font-label-xs text-error/80 hover:text-error"
                              title="Quitar de la comprobación"
                              onClick={() =>
                                void ejecutar(
                                  () =>
                                    quitarGastoDeReporte({
                                      organizationId,
                                      reporteId: r.id,
                                      gastoId: g.id,
                                    }),
                                  'Gasto quitado de la comprobación.'
                                )
                              }
                            >
                              ×
                            </button>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {r.estado === 'borrador' && (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="font-label-xs flex-1 min-w-[220px]">
                      Agregar gasto en borrador
                      <select
                        className={INPUT}
                        value={gastoAgregar}
                        onChange={(e) => setGastoAgregar(e.target.value)}
                      >
                        <option value="">Selecciona un gasto…</option>
                        {gastosDisponibles.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.fecha} · {g.descripcion} · {dinero(g.totalMxn)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={!gastoAgregar}
                      onClick={() =>
                        void ejecutar(async () => {
                          await asignarGastoAReporte({
                            organizationId,
                            reporteId: r.id,
                            gastoId: gastoAgregar,
                          });
                          setGastoAgregar('');
                        }, 'Gasto agregado a la comprobación.')
                      }
                    >
                      Agregar
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void ejecutar(async () => {
                          await aplicarDeducibilidadSugerida(organizationId, r.id);
                        }, 'Deducibilidad sugerida aplicada a los gastos.')
                      }
                    >
                      Aplicar deducible sugerido
                    </Button>
                  </div>
                )}
              </div>
            );
          })()}
        </section>
      )}

      <section className="rounded-xl border border-outline-variant">
        <div className="flex items-center justify-between bg-surface-container-high px-3 py-2">
          <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
            Estado de cuenta por colaborador
          </p>
        </div>
        {estadoCuenta.length === 0 ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin anticipos pagados ni comprobaciones aprobadas: no hay saldo que mostrar.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[40%]">Colaborador</TableHead>
                <TableHead className="w-[20%] text-right">Anticipos</TableHead>
                <TableHead className="w-[20%] text-right">Comprobado</TableHead>
                <TableHead className="w-[20%] text-right">Saldo</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {estadoCuenta.map((c) => (
                <TableRow key={c.colaborador}>
                  <TableCell className="truncate">{c.colaborador}</TableCell>
                  <TableCell className="text-right tabular-nums">{dinero(c.anticipos)}</TableCell>
                  <TableCell className="text-right tabular-nums">{dinero(c.comprobado)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <span
                      className={
                        c.saldo > 0.01
                          ? 'text-amber-800'
                          : c.saldo < -0.01
                            ? 'text-red-300'
                            : 'text-on-surface-variant'
                      }
                    >
                      {dinero(c.saldo)}
                    </span>
                    <span className="block font-label-xs text-on-surface-variant">
                      {c.saldo > 0.01
                        ? 'la empresa le debe'
                        : c.saldo < -0.01
                          ? 'debe devolver'
                          : 'sin saldo'}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
