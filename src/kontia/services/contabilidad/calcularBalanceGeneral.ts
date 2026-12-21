/**
 * KONTIA — Balance general
 * ---------------------------------------------------------------------------
 * Activo = Pasivo + Capital. A una fecha, con saldos **acumulados** (no del período).
 *
 * LA PIEZA QUE LO HACE CUADRAR: EL RESULTADO DEL EJERCICIO
 *
 * Si sólo se suman las cuentas de capital del catálogo, el balance no cuadra: el resultado
 * del período vive en cuentas de ingreso/gasto, no en capital. Por eso:
 *
 *   Capital total = saldo de cuentas de capital + (ingresos − costos − gastos)
 *
 * Cuando se hace el asiento de cierre (`sat_poliza_type = 'C'`), las cuentas de resultado
 * quedan en cero y el resultado aparece en capital; la fórmula sigue dando lo mismo sin
 * doble conteo.
 *
 * EL DESCUADRE SE REPORTA, NUNCA SE FUERZA
 *
 * Si activo ≠ pasivo + capital, se devuelve la diferencia con su signo. Forzarla a cero
 * escondería el error exactamente igual que el saldo en $0.00 que «cuadraba por vacío».
 */
import {
  naturalezaDe,
  polizasContabilizadas,
  redondear2,
  dentroDeRango,
  type DatosContables,
  type Naturaleza,
} from './tipos';

export interface GrupoBalance {
  clave: string;
  nombre: string;
  importe: number;
  cuentas: Array<{
    accountId: string;
    code: string;
    name: string;
    naturaleza: Naturaleza;
    saldo: number;
  }>;
}

export interface ResultadoBalanceGeneral {
  fecha: string | null;
  activo: number;
  pasivo: number;
  /** Saldo de las cuentas de capital del catálogo. */
  capitalContable: number;
  /** Ingresos − costos − gastos acumulados (cero si ya se hizo el asiento de cierre). */
  resultadoEjercicio: number;
  capitalTotal: number;
  /** activo − (pasivo + capitalTotal). Debe ser 0. */
  descuadre: number;
  cuadra: boolean;
  grupos: { activo: GrupoBalance[]; pasivo: GrupoBalance[]; capital: GrupoBalance[] };
  polizasIncluidas: number;
  advertencias: string[];
}

/**
 * Balance general a una fecha (acumulado: incluye todas las pólizas contabilizadas hasta
 * esa fecha).
 */
export function calcularBalanceGeneral(
  datos: DatosContables,
  opciones: { fecha?: string } = {}
): ResultadoBalanceGeneral {
  const fecha = opciones.fecha;
  const incluidas = polizasContabilizadas(datos.polizas).filter((p) =>
    dentroDeRango(p.date, undefined, fecha)
  );

  const saldo = new Map<string, { debit: number; credit: number }>();
  for (const p of incluidas) {
    for (const l of p.lines) {
      const k = String(l.accountId);
      const actual = saldo.get(k) ?? { debit: 0, credit: 0 };
      actual.debit += Number(l.debit ?? 0);
      actual.credit += Number(l.credit ?? 0);
      saldo.set(k, actual);
    }
  }

  const grupos: ResultadoBalanceGeneral['grupos'] = { activo: [], pasivo: [], capital: [] };
  const acumular = (
    clave: 'activo' | 'pasivo' | 'capital',
    tipo: string,
    nombre: string,
    filtro: (tipo: string) => boolean
  ) => {
    const cuentas: GrupoBalance['cuentas'] = [];
    for (const c of datos.cuentas) {
      const m = saldo.get(String(c.id));
      if (!m) continue;
      const t = String(c.accountType ?? '').toLowerCase();
      if (!filtro(t)) continue;
      const naturaleza = naturalezaDe(c.accountType);
      const s = redondear2(
        naturaleza === 'deudora' ? m.debit - m.credit : m.credit - m.debit
      );
      if (s === 0) continue;
      cuentas.push({
        accountId: String(c.id),
        code: String(c.code),
        name: String(c.name),
        naturaleza,
        saldo: s,
      });
    }
    cuentas.sort((a, b) => a.code.localeCompare(b.code));
    grupos[clave].push({
      clave: tipo,
      nombre,
      importe: redondear2(cuentas.reduce((a, c) => a + c.saldo, 0)),
      cuentas,
    });
  };

  acumular('activo', 'asset', 'Activo', (t) => t === 'asset');
  acumular('pasivo', 'liability', 'Pasivo', (t) => t === 'liability');
  acumular('capital', 'equity', 'Capital contable', (t) => t === 'equity');

  const activo = redondear2(grupos.activo.reduce((a, g) => a + g.importe, 0));
  const pasivo = redondear2(grupos.pasivo.reduce((a, g) => a + g.importe, 0));
  const capitalContable = redondear2(grupos.capital.reduce((a, g) => a + g.importe, 0));

  // Resultado del ejercicio: saldo natural de las cuentas de ingreso/gasto/costo.
  let resultado = 0;
  for (const c of datos.cuentas) {
    const m = saldo.get(String(c.id));
    if (!m) continue;
    const t = String(c.accountType ?? '').toLowerCase();
    const naturaleza = naturalezaDe(c.accountType);
    const s = naturaleza === 'deudora' ? m.debit - m.credit : m.credit - m.debit;
    if (t === 'revenue') resultado += s;
    else if (t === 'expense' || t === 'cost') resultado -= s;
  }
  const resultadoEjercicio = redondear2(resultado);
  const capitalTotal = redondear2(capitalContable + resultadoEjercicio);
  const descuadre = redondear2(activo - (pasivo + capitalTotal));

  const advertencias: string[] = [];
  const tipos = new Set(datos.cuentas.map((c) => String(c.accountType ?? '').toLowerCase()));
  if (!tipos.has('equity')) {
    advertencias.push(
      'No hay cuentas de CAPITAL en el catálogo: el balance no puede cuadrar por ' +
        'clasificación. La diferencia no se fuerza a cero, se muestra.'
    );
  }
  if (Math.abs(descuadre) > 0.01) {
    advertencias.push(
      `El balance no cuadra: activo ${activo.toFixed(2)} vs pasivo + capital ` +
        `${(pasivo + capitalTotal).toFixed(2)} (diferencia ${descuadre.toFixed(2)}).`
    );
  }
  if (incluidas.length === 0) {
    advertencias.push('Sin pólizas contabilizadas no hay balance general.');
  }

  return {
    fecha: fecha ?? null,
    activo,
    pasivo,
    capitalContable,
    resultadoEjercicio,
    capitalTotal,
    descuadre,
    cuadra: Math.abs(descuadre) <= 0.01,
    grupos,
    polizasIncluidas: incluidas.length,
    advertencias,
  };
}
