// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Inventarios
 * ---------------------------------------------------------------------------
 * Tres vistas: existencias (kardex derivado), movimientos y alta de producto.
 * La existencia NO se edita: se registra un movimiento. Así el kardex siempre cuadra.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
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
  actualizarMetodoValuacion,
  calcularExistenciasPorProducto,
  crearProducto,
  dineroInventario,
  listarInventario,
  registrarMovimiento,
  resumenInventario,
  type MetodoValuacion,
  type MovimientoInventario,
  type ProductoInventario,
  type ValuacionProducto,
} from '@/kontia/services/inventariosService';
import {
  generarPropuestaCostoVentas,
  listarCuentasCostoVentas,
  type CuentaCostoVentas,
} from '@/kontia/services/inventariosCostoVentasService';

const INPUT =
  'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary';

export function InventariosPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entidadId, setEntidadId] = useState<string | null>(null);
  const [productos, setProductos] = useState<ProductoInventario[]>([]);
  const [movimientos, setMovimientos] = useState<MovimientoInventario[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [mostrarAlta, setMostrarAlta] = useState(false);
  const [mostrarMovimiento, setMostrarMovimiento] = useState(false);
  const [cuentasCosto, setCuentasCosto] = useState<CuentaCostoVentas[]>([]);
  const [cuentaInventario, setCuentaInventario] = useState('');
  const [cuentaCosto, setCuentaCosto] = useState('');
  const [fechaCosto, setFechaCosto] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const [propuestaCosto, setPropuestaCosto] = useState<string | null>(null);
  const [metodosListos, setMetodosListos] = useState(true);

  const cargar = useCallback(async () => {
    if (!orgId) {
      setProductos([]);
      setMovimientos([]);
      setCargando(false);
      return;
    }
    setCargando(true);
    setError(null);
    try {
      const { activa } = await cargarEmpresasYActiva(orgId);
      const ent = activa ?? '';
      setEntidadId(ent || null);
      if (!ent) {
        setProductos([]);
        setMovimientos([]);
        return;
      }
      const datos = await listarInventario(orgId, ent);
      setProductos(datos.productos);
      setMovimientos(datos.movimientos);
      setMetodosListos(datos.valuationMethodsReady);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => {
    if (!orgId || !entidadId) return;
    let vivo = true;
    void listarCuentasCostoVentas({ organizationId: orgId, legalEntityId: entidadId }).then((lista) => {
      if (!vivo) return;
      setCuentasCosto(lista);
      const inv = lista.find((c) => c.type === 'asset' && /inventario|almacen/i.test(c.name));
      const costo = lista.find((c) => c.type === 'expense' && /costo de ventas/i.test(c.name));
      setCuentaInventario((prev) => prev || inv?.id || '');
      setCuentaCosto((prev) => prev || costo?.id || '');
    }).catch((e) => { if (vivo) setError((e as Error).message); });
    return () => { vivo = false; };
  }, [orgId, entidadId]);

  useEffect(() => {
    void cargar();
  }, [cargar]);

  const existencias = useMemo(
    () => calcularExistenciasPorProducto(productos, movimientos),
    [productos, movimientos]
  );
  const resumen = useMemo(() => resumenInventario(existencias), [existencias]);
  const porId = useMemo(
    () => new Map(existencias.map((e) => [e.id, e])),
    [existencias]
  );

  const totalCostoVentas = useMemo(
    () => existencias.reduce((a, e) => a + Math.max(0, e.costoVentas), 0),
    [existencias]
  );

  const generarCostoVentas = async () => {
    if (!orgId || !entidadId) return;
    setError(null);
    try {
      const id = await generarPropuestaCostoVentas({
        organizationId: orgId,
        legalEntityId: entidadId,
        fecha: fechaCosto,
        costoVentas: totalCostoVentas,
        inventarioAccountId: cuentaInventario,
        costoAccountId: cuentaCosto,
      });
      setPropuestaCosto(id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const altaProducto = async (form: FormData) => {
    if (!orgId || !entidadId) return;
    try {
      setError(null);
      await crearProducto({
        organizationId: orgId,
        legalEntityId: entidadId,
        sku: String(form.get('sku') ?? ''),
        name: String(form.get('name') ?? ''),
        unit: String(form.get('unit') ?? 'PZA'),
        costo: Number(form.get('costo') ?? 0),
        precio: Number(form.get('precio') ?? 0),
        ivaRate: Number(form.get('iva') ?? 16) / 100,
        minStock: Number(form.get('minStock') ?? 0),
        valuationMethod: String(form.get('metodo') ?? 'promedio') as MetodoValuacion,
      });
      setAviso('Producto creado.');
      setMostrarAlta(false);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const nuevoMovimiento = async (form: FormData) => {
    if (!orgId || !entidadId) return;
    try {
      setError(null);
      await registrarMovimiento({
        organizationId: orgId,
        legalEntityId: entidadId,
        productId: String(form.get('producto') ?? ''),
        fecha: String(form.get('fecha') ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())),
        tipo: String(form.get('tipo') ?? 'entrada') as MovimientoInventario['tipo'],
        cantidad: Number(form.get('cantidad') ?? 0),
        costoUnitario: Number(form.get('costoUnitario') ?? 0),
        referencia: String(form.get('referencia') ?? '') || undefined,
        motivo: String(form.get('motivo') ?? '') || undefined,
      });
      setAviso('Movimiento registrado.');
      setMostrarMovimiento(false);
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-headline-md font-bold">Inventarios</h1>
          <p className="font-body-sm text-on-surface-variant mt-1">
            Existencias por kardex. Cada producto usa su método de valuación: promedio, PEPS o UEPS.
            La existencia se deriva de los movimientos: no hay un contador que se pueda desincronizar.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="secondary" size="sm" onClick={() => setMostrarAlta((v) => !v)}>
            Nuevo producto
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setMostrarMovimiento((v) => !v)}
            disabled={productos.length === 0}
          >
            Registrar movimiento
          </Button>
        </div>
      </header>

      {!metodosListos && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 p-3 font-body-sm text-amber-900">
          Falta aplicar la migración 0115: el método por producto no se guardará; la valuación usa promedio.
          La propuesta de costo de ventas sí está disponible.
        </p>
      )}

      {error && (
        <p className="mt-3 rounded-xl border border-error-container bg-error-container/40 p-space-sm font-body-sm text-on-error-container">
          {error}
        </p>
      )}
      {aviso && (
        <p className="mt-3 rounded-xl border border-emerald-700 bg-emerald-500/10 p-space-sm font-body-sm">
          {aviso}
        </p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { etiqueta: 'Productos', valor: String(resumen.productos) },
          { etiqueta: 'Valor del inventario', valor: dineroInventario(resumen.valorTotal) },
          { etiqueta: 'Bajo mínimo', valor: String(resumen.bajoStock) },
          { etiqueta: 'Agotados', valor: String(resumen.agotados) },
        ].map((c) => (
          <div key={c.etiqueta} className="rounded-xl border border-outline-variant p-space-sm">
            <p className="font-label-xs uppercase tracking-wider text-on-surface-variant">
              {c.etiqueta}
            </p>
            <p className="font-headline-lg font-bold tabular-nums mt-0.5">{c.valor}</p>
          </div>
        ))}
      </div>

      {mostrarAlta && (
        <form
          className="mt-4 rounded-xl border border-outline-variant p-space-md"
          onSubmit={(e) => {
            e.preventDefault();
            void altaProducto(new FormData(e.currentTarget));
          }}
        >
          <p className="font-label-md font-semibold">Nuevo producto</p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <label className="font-label-xs">
              SKU
              <input name="sku" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Nombre
              <input name="name" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Unidad
              <input name="unit" defaultValue="PZA" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Costo
              <input name="costo" type="number" step="0.01" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Precio
              <input name="precio" type="number" step="0.01" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              IVA (%)
              <input name="iva" type="number" step="0.01" min="0" max="100" defaultValue="16" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Mínimo
              <input name="minStock" type="number" step="0.001" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Valuación
              <select name="metodo" className={INPUT} defaultValue="promedio">
                <option value="promedio">Promedio ponderado</option>
                <option value="peps">PEPS (FIFO)</option>
                <option value="ueps">UEPS (LIFO)</option>
              </select>
            </label>
          </div>
          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm">
              Guardar producto
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setMostrarAlta(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}

      {mostrarMovimiento && (
        <form
          className="mt-4 rounded-xl border border-outline-variant p-space-md"
          onSubmit={(e) => {
            e.preventDefault();
            void nuevoMovimiento(new FormData(e.currentTarget));
          }}
        >
          <p className="font-label-md font-semibold">Registrar movimiento</p>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            <label className="font-label-xs">
              Producto
              <select name="producto" required className={INPUT}>
                {productos.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} · {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="font-label-xs">
              Tipo
              <select name="tipo" className={INPUT}>
                <option value="entrada">Entrada</option>
                <option value="salida">Salida</option>
                <option value="ajuste">Ajuste (conteo físico)</option>
              </select>
            </label>
            <label className="font-label-xs">
              Fecha
              <input
                name="fecha"
                type="date"
                defaultValue={new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())}
                className={INPUT}
              />
            </label>
            <label className="font-label-xs">
              Cantidad
              <input name="cantidad" type="number" step="0.001" min="0.001" required className={INPUT} />
            </label>
            <label className="font-label-xs">
              Costo unitario
              <input name="costoUnitario" type="number" step="0.0001" min="0" defaultValue="0" className={INPUT} />
            </label>
            <label className="font-label-xs">
              Referencia
              <input name="referencia" placeholder="Factura, remisión…" className={INPUT} />
            </label>
            <label className="font-label-xs md:col-span-2">
              Motivo
              <input name="motivo" placeholder="Compra, merma, conteo…" className={INPUT} />
            </label>
          </div>
          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm">
              Registrar
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setMostrarMovimiento(false)}>
              Cancelar
            </Button>
          </div>
        </form>
      )}

      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="flex items-center justify-between bg-surface-container-high px-3 py-2">
          <p className="font-label-sm font-semibold uppercase tracking-wider">Existencias</p>
          <p className="font-label-xs text-on-surface-variant">{existencias.length} producto(s)</p>
        </div>
        {cargando ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Cargando…</p>
        ) : existencias.length === 0 ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">
            Sin productos todavía. Crea el primero con «Nuevo producto» y registra su entrada inicial.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[12%]">SKU</TableHead>
                <TableHead className="w-[30%]">Producto</TableHead>
                <TableHead className="w-[8%] hidden sm:table-cell">Unidad</TableHead>
                <TableHead className="w-[10%]">Método</TableHead>
                <TableHead className="w-[14%] text-right">Costo unit.</TableHead>
                <TableHead className="w-[12%] text-right">Existencia</TableHead>
                <TableHead className="w-[12%] text-right hidden md:table-cell">Valor</TableHead>
                <TableHead className="w-[12%] text-right hidden lg:table-cell">Costo ventas</TableHead>
                <TableHead className="w-[14%]">Estado</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {existencias.map((e: ValuacionProducto) => (
                <TableRow key={e.id}>
                  <TableCell className="font-mono text-[11px]">{e.sku}</TableCell>
                  <TableCell className="truncate" title={e.name}>
                    {e.name}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell text-on-surface-variant">{e.unit}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <select className="rounded border border-outline-variant bg-surface-container-lowest p-1 text-xs" value={e.valuationMethod ?? 'promedio'} onChange={(ev) => { const m = ev.target.value as MetodoValuacion; void actualizarMetodoValuacion({ organizationId: orgId!, productId: e.id, metodo: m }).then(() => { setProductos((prev) => prev.map((x) => x.id === e.id ? { ...x, valuationMethod: m } : x)); setAviso('Método actualizado.'); }).catch((err) => setError((err as Error).message)); }}>
                      <option value="promedio">Promedio</option><option value="peps">PEPS</option><option value="ueps">UEPS</option>
                    </select>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {dineroInventario(e.costoValuacion)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{e.existencia}</TableCell>
                  <TableCell className="text-right tabular-nums hidden md:table-cell">
                    {dineroInventario(e.valor)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums hidden lg:table-cell">
                    {dineroInventario(e.costoVentas)}
                  </TableCell>
                  <TableCell>
                    {e.existencia <= 0 ? (
                      <Badge variant="danger" size="sm">
                        Agotado
                      </Badge>
                    ) : e.bajoStock ? (
                      <Badge variant="warning" size="sm">
                        Bajo mínimo
                      </Badge>
                    ) : (
                      <Badge variant="success" size="sm">
                        Disponible
                      </Badge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="mt-6 rounded-xl border border-outline-variant p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-label-sm font-semibold uppercase tracking-wider">Costo de ventas</p>
            <p className="mt-1 font-body-sm text-on-surface-variant">
              Propuesta de póliza con el costo de ventas calculado: Debe costo de ventas / Haber inventarios.
              El contador la aprueba; KONTIA no postea sola.
            </p>
          </div>
          <p className="font-headline-lg font-bold tabular-nums">{dineroInventario(totalCostoVentas)}</p>
        </div>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <label className="font-label-xs">Fecha
            <input type="date" className={INPUT} value={fechaCosto} onChange={(e) => setFechaCosto(e.target.value)} />
          </label>
          <label className="font-label-xs">Cuenta inventarios
            <select className={INPUT} value={cuentaInventario} onChange={(e) => setCuentaInventario(e.target.value)}>
              <option value="">Selecciona</option>
              {cuentasCosto.filter((c) => c.type === 'asset').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
            </select>
          </label>
          <label className="font-label-xs">Cuenta costo de ventas
            <select className={INPUT} value={cuentaCosto} onChange={(e) => setCuentaCosto(e.target.value)}>
              <option value="">Selecciona</option>
              {cuentasCosto.filter((c) => c.type === 'expense').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
            </select>
          </label>
          <div className="flex items-end">
            <Button size="sm" onClick={() => void generarCostoVentas()} disabled={totalCostoVentas <= 0 || !cuentaInventario || !cuentaCosto}>Generar propuesta</Button>
          </div>
        </div>
        {propuestaCosto && <p className="mt-2 rounded-lg bg-emerald-50 p-2 text-xs text-emerald-900">Propuesta creada: {propuestaCosto}. Apruébala en Contabilidad → Electrónica.</p>}
      </section>

      <section className="mt-6 rounded-xl border border-outline-variant overflow-hidden">
        <div className="bg-surface-container-high px-3 py-2">
          <p className="font-label-sm font-semibold uppercase tracking-wider">
            Últimos movimientos
          </p>
        </div>
        {movimientos.length === 0 ? (
          <p className="p-space-sm font-body-sm text-on-surface-variant">Sin movimientos.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[14%]">Fecha</TableHead>
                <TableHead className="w-[30%]">Producto</TableHead>
                <TableHead className="w-[12%]">Tipo</TableHead>
                <TableHead className="w-[12%] text-right">Cantidad</TableHead>
                <TableHead className="w-[14%] text-right hidden md:table-cell">Costo unit.</TableHead>
                <TableHead className="w-[18%] hidden lg:table-cell">Referencia</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {movimientos.slice(-25).reverse().map((m) => (
                <TableRow key={m.id}>
                  <TableCell className="tabular-nums">{m.fecha}</TableCell>
                  <TableCell className="truncate" title={porId.get(m.productId)?.name ?? ''}>
                    {porId.get(m.productId)?.sku ?? '—'} · {porId.get(m.productId)?.name ?? '—'}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={m.tipo === 'entrada' ? 'success' : m.tipo === 'salida' ? 'warning' : 'info'}
                      size="sm"
                    >
                      {m.tipo}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{m.cantidad}</TableCell>
                  <TableCell className="text-right tabular-nums hidden md:table-cell">
                    {dineroInventario(m.costoUnitario)}
                  </TableCell>
                  <TableCell className="hidden lg:table-cell text-on-surface-variant truncate">
                    {m.referencia ?? m.motivo ?? '—'}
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
