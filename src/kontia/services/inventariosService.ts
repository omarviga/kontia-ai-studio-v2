// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Inventarios
 * ---------------------------------------------------------------------------
 * MODELO
 *
 *   `inventory_products`  catálogo (SKU, costo promedio, precio, mínimo).
 *   `inventory_movements` entradas, salidas y ajustes. La existencia se DERIVA de los movimientos:
 *                         no existe un contador que pueda desincronizarse.
 *
 * COSTO PROMEDIO PONDERADO
 *
 *   Al registrar una entrada: costo = (existencia·costo_actual + cantidad·costo_unitario) /
 *   (existencia + cantidad). Las salidas NO cambian el costo promedio (consumen al promedio).
 *   `calcularCostoPromedio` es una función pura y probada en `test:inventarios-gastos`.
 */
import { getSupabase } from '@/kontia/lib/supabase';

export interface ProductoInventario {
  id: string;
  /** Método persistido por producto; promedio si la migración 0115 aún no está aplicada. */
  valuationMethod?: MetodoValuacion;
  sku: string;
  name: string;
  unit: string;
  cost: number;
  price: number;
  ivaRate: number;
  minStock: number;
  isActive: boolean;
}

export interface MovimientoInventario {
  id: string;
  productId: string;
  fecha: string;
  tipo: 'entrada' | 'salida' | 'ajuste';
  cantidad: number;
  costoUnitario: number;
  referencia: string | null;
  motivo: string | null;
}

export interface ExistenciaProducto extends ProductoInventario {
  entradas: number;
  salidas: number;
  ajustes: number;
  existencia: number;
  valor: number;
  bajoStock: boolean;
}

/** Redondeo monetario a 2 decimales sin arrastrar -0. */
function redondear(n: number, decimales = 2): number {
  const factor = 10 ** decimales;
  return Math.round((n + Number.EPSILON) * factor) / factor + 0;
}

/**
 * Costo promedio ponderado tras una entrada.
 *
 * @param existenciaActual unidades antes de la entrada (puede ser 0).
 * @param costoActual costo promedio vigente (ignorado si no hay existencia).
 * @param cantidadEntrada unidades que entran (> 0).
 * @param costoEntrada costo unitario de la entrada.
 */
export function calcularCostoPromedio(
  existenciaActual: number,
  costoActual: number,
  cantidadEntrada: number,
  costoEntrada: number
): number {
  if (cantidadEntrada <= 0) return costoActual;
  const existencia = Math.max(0, existenciaActual);
  const valorPrevio = existencia * Math.max(0, costoActual);
  const valorNuevo = valorPrevio + cantidadEntrada * Math.max(0, costoEntrada);
  return redondear(valorNuevo / (existencia + cantidadEntrada), 4);
}

/** Deriva existencias y valor por producto. Nunca consulta la base. */
export function calcularExistencias(
  productos: ProductoInventario[],
  movimientos: MovimientoInventario[]
): ExistenciaProducto[] {
  return productos.map((p) => {
    const propios = movimientos.filter((m) => m.productId === p.id);
    const entradas = propios
      .filter((m) => m.tipo === 'entrada')
      .reduce((acc, m) => acc + m.cantidad, 0);
    const salidas = propios
      .filter((m) => m.tipo === 'salida')
      .reduce((acc, m) => acc + m.cantidad, 0);
    const ajustes = propios
      .filter((m) => m.tipo === 'ajuste')
      .reduce((acc, m) => acc + m.cantidad, 0);
    const existencia = redondear(entradas + ajustes - salidas, 3);
    return {
      ...p,
      entradas: redondear(entradas, 3),
      salidas: redondear(salidas, 3),
      ajustes: redondear(ajustes, 3),
      existencia,
      valor: redondear(existencia * p.cost),
      bajoStock: existencia <= p.minStock,
    };
  });
}

/** Resumen para los indicadores de la pantalla. */
export function resumenInventario(existencias: ExistenciaProducto[]) {
  return {
    productos: existencias.length,
    valorTotal: redondear(existencias.reduce((acc, e) => acc + e.valor, 0)),
    bajoStock: existencias.filter((e) => e.bajoStock && e.existencia > 0).length,
    agotados: existencias.filter((e) => e.existencia <= 0).length,
  };
}

export async function listarInventario(
  organizationId: string,
  legalEntityId: string
): Promise<{ productos: ProductoInventario[]; movimientos: MovimientoInventario[]; valuationMethodsReady: boolean }> {
  const sb = getSupabase();
  const [{ data: prods, error: errP }, { data: movs, error: errM }] = await Promise.all([
    sb
      .from('inventory_products')
      .select('id, sku, name, unit, cost, price, iva_rate, min_stock, is_active, valuation_method')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .order('sku', { ascending: true }),
    sb
      .from('inventory_movements')
      .select('id, product_id, fecha, tipo, cantidad, costo_unitario, referencia, motivo')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .order('fecha', { ascending: true })
      .order('created_at', { ascending: true })
      .limit(2000),
  ]);
  let productosData = prods as Array<Record<string, unknown>> | null;
  let productosError = errP;
  let valuationMethodsReady = true;
  if (productosError && /valuation_method|42703|PGRST204/i.test(productosError.message)) {
    const retry = await sb
      .from('inventory_products')
      .select('id, sku, name, unit, cost, price, iva_rate, min_stock, is_active')
      .eq('organization_id', organizationId)
      .eq('legal_entity_id', legalEntityId)
      .order('sku', { ascending: true });
    productosData = (retry.data ?? []) as Array<Record<string, unknown>>;
    productosError = retry.error;
    valuationMethodsReady = false;
  }
  if (productosError) throw new Error(`Leyendo productos: ${productosError.message}`);
  if (errM) throw new Error(`Leyendo movimientos: ${errM.message}`);

  return {
    valuationMethodsReady,
    productos: (productosData ?? []).map((p) => ({
      id: String(p.id),
      sku: String(p.sku),
      name: String(p.name),
      unit: String(p.unit),
      cost: Number(p.cost),
      price: Number(p.price),
      ivaRate: Number(p.iva_rate),
      minStock: Number(p.min_stock),
      isActive: Boolean(p.is_active),
      valuationMethod: (String(p.valuation_method ?? 'promedio') as MetodoValuacion),
    })),
    movimientos: (movs ?? []).map((m) => ({
      id: String(m.id),
      productId: String(m.product_id),
      fecha: String(m.fecha),
      tipo: String(m.tipo) as MovimientoInventario['tipo'],
      cantidad: Number(m.cantidad),
      costoUnitario: Number(m.costo_unitario),
      referencia: (m.referencia as string | null) ?? null,
      motivo: (m.motivo as string | null) ?? null,
    })),
  };
}

export async function crearProducto(entrada: {
  organizationId: string;
  legalEntityId: string;
  sku: string;
  name: string;
  unit: string;
  costo: number;
  precio: number;
  ivaRate: number;
  minStock: number;
  valuationMethod?: MetodoValuacion;
}): Promise<string> {
  const sku = entrada.sku.trim().toUpperCase();
  if (!sku || !entrada.name.trim()) throw new Error('SKU y nombre son obligatorios.');
  const sb = getSupabase();
  const { data, error } = await sb
    .from('inventory_products')
    .insert({
      organization_id: entrada.organizationId,
      legal_entity_id: entrada.legalEntityId,
      sku,
      name: entrada.name.trim(),
      unit: entrada.unit.trim().toUpperCase() || 'PZA',
      cost: Math.max(0, entrada.costo),
      price: Math.max(0, entrada.precio),
      iva_rate: Math.min(1, Math.max(0, entrada.ivaRate)),
      min_stock: Math.max(0, entrada.minStock),
      valuation_method: entrada.valuationMethod ?? 'promedio',
    })
    .select('id')
    .single();
  if (error && /valuation_method|42703|PGRST204/i.test(error.message)) {
    const retry = await sb.from('inventory_products').insert({
      organization_id: entrada.organizationId, legal_entity_id: entrada.legalEntityId, sku, name: entrada.name.trim(),
      unit: entrada.unit.trim().toUpperCase() || 'PZA', cost: Math.max(0, entrada.costo), price: Math.max(0, entrada.precio),
      iva_rate: Math.min(1, Math.max(0, entrada.ivaRate)), min_stock: Math.max(0, entrada.minStock),
    }).select('id').single();
    if (retry.error) throw new Error(`Creando producto: ${retry.error.message}`);
    return String(retry.data.id);
  }
  if (error) throw new Error(`Creando producto: ${error.message}`);
  return String(data.id);
}

/**
 * Registra un movimiento y, si es entrada, actualiza el costo promedio del producto.
 * La existencia se lee de los movimientos actuales para calcular el nuevo promedio.
 */
export async function registrarMovimiento(entrada: {
  organizationId: string;
  legalEntityId: string;
  productId: string;
  fecha: string;
  tipo: MovimientoInventario['tipo'];
  cantidad: number;
  costoUnitario: number;
  referencia?: string;
  motivo?: string;
  userId?: string;
}): Promise<void> {
  if (!(entrada.cantidad > 0)) throw new Error('La cantidad debe ser mayor que cero.');
  const sb = getSupabase();

  const { data: producto, error: errP } = await sb
    .from('inventory_products')
    .select('id, cost')
    .eq('id', entrada.productId)
    .eq('organization_id', entrada.organizationId)
    .single();
  if (errP || !producto) throw new Error('El producto no existe en esta empresa.');

  const { data: movs, error: errM } = await sb
    .from('inventory_movements')
    .select('tipo, cantidad')
    .eq('product_id', entrada.productId);
  if (errM) throw new Error(`Leyendo movimientos: ${errM.message}`);
  const existencia = (movs ?? []).reduce((acc, m) => {
    const cantidad = Number(m.cantidad);
    if (m.tipo === 'salida') return acc - cantidad;
    return acc + cantidad; // entrada y ajuste suman
  }, 0);

  if (entrada.tipo === 'salida' && entrada.cantidad > existencia) {
    throw new Error(
      `No hay existencia suficiente: hay ${existencia} y se intentan sacar ${entrada.cantidad}.`
    );
  }

  const { error: errIns } = await sb.from('inventory_movements').insert({
    organization_id: entrada.organizationId,
    legal_entity_id: entrada.legalEntityId,
    product_id: entrada.productId,
    fecha: entrada.fecha,
    tipo: entrada.tipo,
    cantidad: entrada.cantidad,
    costo_unitario: Math.max(0, entrada.costoUnitario),
    referencia: entrada.referencia ?? null,
    motivo: entrada.motivo ?? null,
    created_by: entrada.userId ?? null,
  });
  if (errIns) throw new Error(`Registrando movimiento: ${errIns.message}`);

  if (entrada.tipo === 'entrada') {
    const nuevoCosto = calcularCostoPromedio(
      existencia,
      Number(producto.cost),
      entrada.cantidad,
      Math.max(0, entrada.costoUnitario)
    );
    const { error: errU } = await sb
      .from('inventory_products')
      .update({ cost: nuevoCosto })
      .eq('id', entrada.productId);
    if (errU) throw new Error(`Actualizando costo promedio: ${errU.message}`);
  }
}

/** Actualiza el método de valuación de un producto. */
export async function actualizarMetodoValuacion(entrada: {
  organizationId: string;
  productId: string;
  metodo: MetodoValuacion;
}): Promise<void> {
  const sb = getSupabase();
  const { error } = await sb
    .from('inventory_products')
    .update({ valuation_method: entrada.metodo })
    .eq('id', entrada.productId)
    .eq('organization_id', entrada.organizationId);
  if (error) {
    if (/valuation_method|42703|PGRST204/i.test(error.message)) {
      throw new Error('Falta aplicar la migración 0115 para guardar el método por producto.');
    }
    throw new Error('Actualizando método de valuación: ' + error.message);
  }
}

/** Calcula cada producto con SU método persistido (promedio si no tiene). */
export function calcularExistenciasPorProducto(
  productos: ProductoInventario[],
  movimientos: MovimientoInventario[]
): ValuacionProducto[] {
  return productos.map((p) => calcularValuacionProducto(p, movimientos, p.valuationMethod ?? 'promedio'));
}

export const dineroInventario = (n: number): string =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

/* ============================================================================
 * Valuación PEPS / UEPS
 * ----------------------------------------------------------------------------
 * El kardex no cambia: la existencia sigue derivándose de los movimientos. Lo que
 * cambia es cómo se valoran las salidas:
 *   PEPS (FIFO): consume primero las capas más antiguas.
 *   UEPS (LIFO): consume primero las capas más recientes.
 * La capa es {cantidad, costoUnitario}. Los ajustes positivos entran como capa;
 * si no traen costo, usan el costo promedio del producto.
 * ========================================================================== */

export type MetodoValuacion = 'promedio' | 'peps' | 'ueps';

export interface CapaInventario {
  cantidad: number;
  costoUnitario: number;
}

export interface ValuacionProducto extends ExistenciaProducto {
  metodo: MetodoValuacion;
  costoValuacion: number;
  costoVentas: number;
  capas: CapaInventario[];
}

function ordenarMovimientos(movs: MovimientoInventario[]): MovimientoInventario[] {
  return [...movs].sort((a, b) => {
    const f = a.fecha.localeCompare(b.fecha);
    return f !== 0 ? f : a.id.localeCompare(b.id);
  });
}

/** Valúa un producto y devuelve existencia, costo de ventas y capas restantes. */
export function calcularValuacionProducto(
  producto: ProductoInventario,
  movimientos: MovimientoInventario[],
  metodo: MetodoValuacion
): ValuacionProducto {
  const propios = ordenarMovimientos(movimientos.filter((m) => m.productId === producto.id));
  const entradas = redondear(propios.filter((m) => m.tipo === 'entrada').reduce((a, m) => a + m.cantidad, 0), 3);
  const salidas = redondear(propios.filter((m) => m.tipo === 'salida').reduce((a, m) => a + m.cantidad, 0), 3);
  const ajustes = redondear(propios.filter((m) => m.tipo === 'ajuste').reduce((a, m) => a + m.cantidad, 0), 3);
  const existencia = redondear(entradas + ajustes - salidas, 3);
  const capas: CapaInventario[] = [];
  let costoVentas = 0;

  if (metodo === 'promedio') {
    costoVentas = redondear(salidas * producto.cost, 2);
  } else {
    for (const m of propios) {
      if (m.tipo === 'entrada' || m.tipo === 'ajuste') {
        const costo = m.costoUnitario > 0 ? m.costoUnitario : producto.cost;
        capas.push({ cantidad: m.cantidad, costoUnitario: costo });
        continue;
      }
      let pendiente = m.cantidad;
      while (pendiente > 0 && capas.length > 0) {
        const i = metodo === 'peps' ? 0 : capas.length - 1;
        const capa = capas[i];
        const consumir = Math.min(capa.cantidad, pendiente);
        costoVentas = redondear(costoVentas + consumir * capa.costoUnitario, 2);
        capa.cantidad = redondear(capa.cantidad - consumir, 3);
        pendiente = redondear(pendiente - consumir, 3);
        if (capa.cantidad <= 0) capas.splice(i, 1);
      }
    }
  }

  const valor = metodo === 'promedio'
    ? redondear(Math.max(0, existencia) * producto.cost, 2)
    : redondear(capas.reduce((a, c) => a + c.cantidad * c.costoUnitario, 0), 2);
  const costoValuacion = existencia > 0 ? redondear(valor / existencia, 4) : 0;

  return {
    ...producto,
    entradas,
    salidas,
    ajustes,
    existencia,
    valor,
    bajoStock: existencia <= producto.minStock,
    metodo,
    costoValuacion,
    costoVentas,
    capas,
  };
}

/** Calcula todos los productos con el método indicado. */
export function calcularExistenciasPorMetodo(
  productos: ProductoInventario[],
  movimientos: MovimientoInventario[],
  metodo: MetodoValuacion
): ValuacionProducto[] {
  return productos.map((p) => calcularValuacionProducto(p, movimientos, metodo));
}
