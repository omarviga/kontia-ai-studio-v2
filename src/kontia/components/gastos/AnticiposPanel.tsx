/**
 * KONTIA — Anticipos a colaboradores (panel de Gastos & Viáticos)
 * ---------------------------------------------------------------------------
 * Ciclo de la referencia (Focaltec): se SOLICITA, un autorizador lo AUTORIZA y
 * tesorería lo PAGA. Sólo un anticipo pagado se puede asociar a una comprobación.
 * La UI no inventa transiciones: el servicio las valida y aquí sólo se ofrecen las
 * acciones posibles para el estado actual.
 */
import { useCallback, useEffect, useState } from 'react';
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
import {
  autorizarAnticipo,
  cancelarAnticipo,
  dinero,
  listarAnticipos,
  pagarAnticipo,
  solicitarAnticipo,
  type Anticipo,
} from '@/kontia/services/gastosGestion';

const INPUT =
  'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

interface Props {
  organizationId: string;
  legalEntityId: string;
  onChanged: () => void;
}

const ETIQUETA_ESTADO: Record<string, string> = {
  solicitado: 'Solicitado',
  autorizado: 'Autorizado',
  pagado: 'Pagado',
  aplicado: 'Aplicado',
  cancelado: 'Cancelado',
};

function variante(estado: string): 'warning' | 'info' | 'success' | 'neutral' | 'danger' {
  if (estado === 'solicitado') return 'warning';
  if (estado === 'autorizado') return 'info';
  if (estado === 'pagado') return 'success';
  if (estado === 'aplicado') return 'neutral';
  return 'danger';
}

export function AnticiposPanel({ organizationId, legalEntityId, onChanged }: Props) {
  const [anticipos, setAnticipos] = useState<Anticipo[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [mostrarForm, setMostrarForm] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      setAnticipos(await listarAnticipos(organizationId, legalEntityId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [organizationId, legalEntityId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const ejecutar = async (accion: () => Promise<void>, mensaje: string) => {
    setError(null);
    setAviso(null);
    try {
      await accion();
      setAviso(mensaje);
      await cargar();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const crear = async (form: FormData) => {
    setError(null);
    setAviso(null);
    try {
      const { folio } = await solicitarAnticipo({
        organizationId,
        legalEntityId,
        colaboradorNombre: String(form.get('colaborador') ?? ''),
        motivo: String(form.get('motivo') ?? ''),
        monto: Number(form.get('monto') ?? 0),
        moneda: String(form.get('moneda') ?? 'MXN'),
        tipoCambio: Number(form.get('tipoCambio') ?? 1) || 1,
      });
      setAviso(`Anticipo ${folio} solicitado.`);
      setMostrarForm(false);
      await cargar();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const pendientes = anticipos.filter(
    (a) => a.estado === 'solicitado' || a.estado === 'autorizado'
  );
  const pagados = anticipos.filter((a) => a.estado === 'pagado');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-label-sm font-semibold uppercase tracking-wider">
            Anticipos a colaboradores
          </p>
          <p className="font-label-xs text-on-surface-variant">
            Solicitado → autorizado → pagado. Sólo un anticipo pagado se asocia a una
            comprobación.
          </p>
        </div>
        <Button size="sm" onClick={() => setMostrarForm((v) => !v)}>
          {mostrarForm ? 'Cerrar' : 'Solicitar anticipo'}
        </Button>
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
          { etiqueta: 'Anticipos', valor: String(anticipos.length) },
          { etiqueta: 'Por autorizar', valor: String(pendientes.filter((a) => a.estado === 'solicitado').length) },
          { etiqueta: 'Pagados', valor: String(pagados.length) },
          {
            etiqueta: 'Entregado (MXN)',
            valor: dinero(pagados.reduce((a, x) => a + x.montoMxn, 0)),
          },
        ].map((c) => (
          <div key={c.etiqueta} className="rounded-xl border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              {c.etiqueta}
            </p>
            <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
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
          <p className="font-label-md font-semibold">Solicitud de anticipo</p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <label className="font-label-xs">
              Colaborador
              <input name="colaborador" required className={INPUT} />
            </label>
            <label className="font-label-xs md:col-span-2">
              Motivo
              <input name="motivo" required className={INPUT} placeholder="Viaje a Monterrey, compra de insumos…" />
            </label>
            <label className="font-label-xs">
              Monto
              <input name="monto" type="number" step="0.01" min="0.01" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Moneda
              <select name="moneda" className={INPUT} defaultValue="MXN">
                <option>MXN</option>
                <option>USD</option>
                <option>EUR</option>
              </select>
            </label>
            <label className="font-label-xs">
              Tipo de cambio
              <input name="tipoCambio" type="number" step="0.0001" min="0.0001" defaultValue="1" className={INPUT} />
            </label>
          </div>
          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm">
              Solicitar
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
            {cargando ? 'Cargando…' : `${anticipos.length} anticipo(s)`}
          </p>
        </div>
        {!cargando && anticipos.length === 0 ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin anticipos. Solicita uno para que el colaborador pueda gastar antes de comprobar.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[10%]">Folio</TableHead>
                <TableHead className="w-[18%]">Colaborador</TableHead>
                <TableHead className="w-[24%]">Motivo</TableHead>
                <TableHead className="w-[10%] text-right">Monto</TableHead>
                <TableHead className="w-[10%] text-right hidden md:table-cell">MXN</TableHead>
                <TableHead className="w-[12%]">Estado</TableHead>
                <TableHead className="w-[16%] text-right">Acciones</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {anticipos.map((a) => (
                <TableRow key={a.id}>
                  <TableCell className="tabular-nums">{a.folio}</TableCell>
                  <TableCell className="truncate" title={a.colaboradorNombre}>
                    {a.colaboradorNombre}
                  </TableCell>
                  <TableCell className="truncate" title={a.motivo}>
                    {a.motivo}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {a.moneda === 'MXN' ? dinero(a.monto) : `${a.moneda} ${a.monto.toFixed(2)}`}
                  </TableCell>
                  <TableCell className="text-right tabular-nums hidden md:table-cell">
                    {dinero(a.montoMxn)}
                  </TableCell>
                  <TableCell>
                    <Badge variant={variante(a.estado)} size="sm">
                      {ETIQUETA_ESTADO[a.estado] ?? a.estado}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-1">
                      {a.estado === 'solicitado' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void ejecutar(
                              () => autorizarAnticipo({ organizationId, anticipoId: a.id }),
                              `Anticipo ${a.folio} autorizado.`
                            )
                          }
                        >
                          Autorizar
                        </Button>
                      )}
                      {a.estado === 'autorizado' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            void ejecutar(
                              () => pagarAnticipo({ organizationId, anticipoId: a.id }),
                              `Anticipo ${a.folio} pagado.`
                            )
                          }
                        >
                          Pagar
                        </Button>
                      )}
                      {(a.estado === 'solicitado' || a.estado === 'autorizado') && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            const motivo = window.prompt('Motivo de la cancelación:');
                            if (!motivo) return;
                            void ejecutar(
                              () => cancelarAnticipo({ organizationId, anticipoId: a.id, motivo }),
                              `Anticipo ${a.folio} cancelado.`
                            );
                          }}
                        >
                          Cancelar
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
    </div>
  );
}
