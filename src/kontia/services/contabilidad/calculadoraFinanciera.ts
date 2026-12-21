/**
 * KONTIA — Calculadora financiera
 * Funciones PURAS: no dependen de Supabase y se prueban con montos conocidos.
 *
 * Convención: la tasa se expresa en porcentaje anual y se convierte a tasa por período.
 * Los importes se devuelven sin redondear; la UI decide la presentación.
 */

export type Periodicidad = 'anual' | 'mensual' | 'trimestral';
export type MetodoDepreciacion = 'linea_recta' | 'suma_anios' | 'saldo_decreciente';

export function periodosPorAnio(p: Periodicidad): number {
  return p === 'mensual' ? 12 : p === 'trimestral' ? 4 : 1;
}

export function tasaPorPeriodo(tasaAnualPct: number, periodicidad: Periodicidad): number {
  return Number(tasaAnualPct) / 100 / periodosPorAnio(periodicidad);
}

function finito(valor: number, nombre: string): number {
  if (!Number.isFinite(valor)) throw new Error(nombre + ' debe ser un número finito.');
  return valor;
}

/** VP de un monto futuro único: VF / (1 + r)^n */
export function valorPresenteUnico(montoFuturo: number, tasaAnualPct: number, anios: number, periodicidad: Periodicidad = 'anual'): number {
  const vf = finito(montoFuturo, 'Monto futuro');
  const n = finito(anios, 'Años');
  if (n < 0) throw new Error('Los años no pueden ser negativos.');
  const r = tasaPorPeriodo(finito(tasaAnualPct, 'Tasa'), periodicidad);
  const periodos = n * periodosPorAnio(periodicidad);
  if (r === 0) return vf;
  return vf / Math.pow(1 + r, periodos);
}

/** VF de un monto presente único: VP * (1 + r)^n */
export function valorFuturoUnico(montoPresente: number, tasaAnualPct: number, anios: number, periodicidad: Periodicidad = 'anual'): number {
  const vp = finito(montoPresente, 'Monto presente');
  const n = finito(anios, 'Años');
  if (n < 0) throw new Error('Los años no pueden ser negativos.');
  const r = tasaPorPeriodo(finito(tasaAnualPct, 'Tasa'), periodicidad);
  const periodos = n * periodosPorAnio(periodicidad);
  if (r === 0) return vp;
  return vp * Math.pow(1 + r, periodos);
}

/** VP de una anualidad ordinaria: P * [1 - (1 + r)^-n] / r */
export function valorPresenteAnualidad(pago: number, tasaAnualPct: number, anios: number, periodicidad: Periodicidad = 'anual'): number {
  const p = finito(pago, 'Pago');
  const n = finito(anios, 'Años');
  if (n < 0) throw new Error('Los años no pueden ser negativos.');
  const r = tasaPorPeriodo(finito(tasaAnualPct, 'Tasa'), periodicidad);
  const periodos = n * periodosPorAnio(periodicidad);
  if (periodos === 0) return 0;
  if (r === 0) return p * periodos;
  return p * (1 - Math.pow(1 + r, -periodos)) / r;
}

/** VF de una anualidad ordinaria: P * [(1 + r)^n - 1] / r */
export function valorFuturoAnualidad(pago: number, tasaAnualPct: number, anios: number, periodicidad: Periodicidad = 'anual'): number {
  const p = finito(pago, 'Pago');
  const n = finito(anios, 'Años');
  if (n < 0) throw new Error('Los años no pueden ser negativos.');
  const r = tasaPorPeriodo(finito(tasaAnualPct, 'Tasa'), periodicidad);
  const periodos = n * periodosPorAnio(periodicidad);
  if (periodos === 0) return 0;
  if (r === 0) return p * periodos;
  return p * (Math.pow(1 + r, periodos) - 1) / r;
}

export interface RenglonDepreciacion {
  anio: number;
  depreciacion: number;
  acumulada: number;
  valorLibros: number;
}
export interface ResultadoDepreciacion {
  metodo: MetodoDepreciacion;
  costo: number;
  residual: number;
  vidaAnios: number;
  base: number;
  tabla: RenglonDepreciacion[];
  totalDepreciado: number;
}

/**
 * Tabla anual de depreciación.
 * - línea recta: base / vida.
 * - suma de años dígitos: base * (vida - año + 1) / suma(1..vida).
 * - saldo decreciente doble: valor en libros * (2 / vida), sin bajar del residual.
 * La última anualidad se ajusta para que el valor en libros termine exactamente en el residual.
 */
export function tablaDepreciacion(costo: number, residual: number, vidaAnios: number, metodo: MetodoDepreciacion = 'linea_recta'): ResultadoDepreciacion {
  const c = finito(costo, 'Costo');
  const r = finito(residual, 'Valor residual');
  const vida = Math.floor(finito(vidaAnios, 'Vida útil'));
  if (c < 0 || r < 0) throw new Error('Costo y residual no pueden ser negativos.');
  if (vida <= 0) throw new Error('La vida útil debe ser mayor a cero.');
  if (r > c) throw new Error('El valor residual no puede ser mayor al costo.');
  const base = c - r;
  const tabla: RenglonDepreciacion[] = [];
  let acumulada = 0;
  let valorLibros = c;

  if (metodo === 'linea_recta') {
    const anual = base / vida;
    for (let anio = 1; anio <= vida; anio++) {
      const depreciacion = anio === vida ? base - acumulada : anual;
      acumulada += depreciacion;
      valorLibros = c - acumulada;
      tabla.push({ anio, depreciacion, acumulada, valorLibros });
    }
  } else if (metodo === 'suma_anios') {
    const suma = (vida * (vida + 1)) / 2;
    for (let anio = 1; anio <= vida; anio++) {
      const factor = (vida - anio + 1) / suma;
      const depreciacion = anio === vida ? base - acumulada : base * factor;
      acumulada += depreciacion;
      valorLibros = c - acumulada;
      tabla.push({ anio, depreciacion, acumulada, valorLibros });
    }
  } else {
    const tasa = 2 / vida;
    for (let anio = 1; anio <= vida; anio++) {
      const candidata = valorLibros * tasa;
      const maxima = Math.max(0, valorLibros - r);
      const depreciacion = anio === vida ? maxima : Math.min(candidata, maxima);
      acumulada += depreciacion;
      valorLibros = c - acumulada;
      tabla.push({ anio, depreciacion, acumulada, valorLibros });
    }
  }

  const totalDepreciado = tabla.reduce((a, x) => a + x.depreciacion, 0);
  return { metodo, costo: c, residual: r, vidaAnios: vida, base, tabla, totalDepreciado };
}
