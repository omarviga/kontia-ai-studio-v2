import { useMemo, useState } from 'react';
import {
  tablaDepreciacion, valorFuturoAnualidad, valorFuturoUnico,
  valorPresenteAnualidad, valorPresenteUnico,
  type MetodoDepreciacion, type Periodicidad,
} from '../services/contabilidad/calculadoraFinanciera';

type Modo = 'vp' | 'vf' | 'dep';
type Tipo = 'unico' | 'anualidad';
const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });
const pct = (n: number) => (n * 100).toFixed(4) + '%';

export function CalculadoraFinancieraPage() {
  const [modo, setModo] = useState<Modo>('vp');
  const [tipo, setTipo] = useState<Tipo>('unico');
  const [monto, setMonto] = useState('100000');
  const [tasa, setTasa] = useState('10');
  const [anios, setAnios] = useState('5');
  const [periodicidad, setPeriodicidad] = useState<Periodicidad>('anual');
  const [costo, setCosto] = useState('100000');
  const [residual, setResidual] = useState('10000');
  const [vida, setVida] = useState('5');
  const [metodo, setMetodo] = useState<MetodoDepreciacion>('linea_recta');

  const resultado = useMemo(() => {
    try {
      if (modo === 'dep') {
        const d = tablaDepreciacion(Number(costo), Number(residual), Number(vida), metodo);
        return { tipo: 'dep' as const, d };
      }
      const v = tipo === 'unico'
        ? (modo === 'vp' ? valorPresenteUnico(Number(monto), Number(tasa), Number(anios), periodicidad) : valorFuturoUnico(Number(monto), Number(tasa), Number(anios), periodicidad))
        : (modo === 'vp' ? valorPresenteAnualidad(Number(monto), Number(tasa), Number(anios), periodicidad) : valorFuturoAnualidad(Number(monto), Number(tasa), Number(anios), periodicidad));
      return { tipo: 'flujo' as const, v };
    } catch (e) {
      return { tipo: 'error' as const, error: (e as Error).message };
    }
  }, [modo, tipo, monto, tasa, anios, periodicidad, costo, residual, vida, metodo]);

  const input = 'rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';
  return (
    <main className="mx-auto max-w-6xl space-y-5 p-6">
      <header>
        <h1 className="text-2xl font-bold">Calculadora financiera</h1>
        <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
          Valor presente, valor futuro y depreciación. Cálculos deterministas para apoyo en valuación,
          arrendamientos, provisiones y análisis de inversión. No sustituyen una opinión fiscal o de auditoría.
        </p>
      </header>

      <div className="flex flex-wrap gap-2">
        {([['vp', 'Valor presente'], ['vf', 'Valor futuro'], ['dep', 'Depreciación']] as const).map(([k, label]) => (
          <button key={k} type="button" onClick={() => setModo(k)} className={'rounded-full px-4 py-2 text-sm ' + (modo === k ? 'bg-primary text-on-primary' : 'border border-outline-variant')}>{label}</button>
        ))}
      </div>

      {modo !== 'dep' && (
        <section className="grid gap-4 rounded-xl border border-outline-variant bg-surface-container-lowest p-4 md:grid-cols-2">
          <label className="text-sm">Tipo
            <select className={input + ' mt-1 w-full'} value={tipo} onChange={(e) => setTipo(e.target.value as Tipo)}>
              <option value="unico">{modo === 'vp' ? 'Monto futuro único' : 'Monto presente único'}</option>
              <option value="anualidad">Anualidad ordinaria</option>
            </select>
          </label>
          <label className="text-sm">{tipo === 'unico' ? 'Monto' : 'Pago por período'}
            <input className={input + ' mt-1 w-full'} type="number" value={monto} onChange={(e) => setMonto(e.target.value)} />
          </label>
          <label className="text-sm">Tasa anual (%)
            <input className={input + ' mt-1 w-full'} type="number" step="0.0001" value={tasa} onChange={(e) => setTasa(e.target.value)} />
          </label>
          <label className="text-sm">Años
            <input className={input + ' mt-1 w-full'} type="number" step="0.01" value={anios} onChange={(e) => setAnios(e.target.value)} />
          </label>
          <label className="text-sm">Capitalización
            <select className={input + ' mt-1 w-full'} value={periodicidad} onChange={(e) => setPeriodicidad(e.target.value as Periodicidad)}>
              <option value="anual">Anual</option><option value="trimestral">Trimestral</option><option value="mensual">Mensual</option>
            </select>
          </label>
        </section>
      )}

      {modo === 'dep' && (
        <section className="grid gap-4 rounded-xl border border-outline-variant bg-surface-container-lowest p-4 md:grid-cols-2">
          <label className="text-sm">Costo del activo
            <input className={input + ' mt-1 w-full'} type="number" value={costo} onChange={(e) => setCosto(e.target.value)} />
          </label>
          <label className="text-sm">Valor residual
            <input className={input + ' mt-1 w-full'} type="number" value={residual} onChange={(e) => setResidual(e.target.value)} />
          </label>
          <label className="text-sm">Vida útil (años)
            <input className={input + ' mt-1 w-full'} type="number" value={vida} onChange={(e) => setVida(e.target.value)} />
          </label>
          <label className="text-sm">Método
            <select className={input + ' mt-1 w-full'} value={metodo} onChange={(e) => setMetodo(e.target.value as MetodoDepreciacion)}>
              <option value="linea_recta">Línea recta</option>
              <option value="suma_anios">Suma de años dígitos</option>
              <option value="saldo_decreciente">Saldo decreciente doble</option>
            </select>
          </label>
        </section>
      )}

      {resultado.tipo === 'error' && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{resultado.error}</p>}

      {resultado.tipo === 'flujo' && (
        <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-5">
          <p className="text-xs uppercase tracking-wide text-on-surface-variant">{modo === 'vp' ? 'Valor presente' : 'Valor futuro'}</p>
          <p className="mt-1 text-3xl font-bold">{dinero(resultado.v)}</p>
          <p className="mt-2 text-sm text-on-surface-variant">
            {tipo === 'unico'
              ? (modo === 'vp' ? 'VF / (1 + r)^n' : 'VP × (1 + r)^n')
              : (modo === 'vp' ? 'P × [1 − (1 + r)^−n] / r' : 'P × [(1 + r)^n − 1] / r')}
            {' · '}tasa por período: {pct(Number(tasa) / 100 / (periodicidad === 'mensual' ? 12 : periodicidad === 'trimestral' ? 4 : 1))}
          </p>
        </section>
      )}

      {resultado.tipo === 'dep' && (
        <>
          <section className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">Base depreciable</p><p className="mt-1 text-xl font-bold">{dinero(resultado.d.base)}</p></div>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">Total depreciado</p><p className="mt-1 text-xl font-bold">{dinero(resultado.d.totalDepreciado)}</p></div>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><p className="text-xs uppercase text-on-surface-variant">Valor residual</p><p className="mt-1 text-xl font-bold">{dinero(resultado.d.residual)}</p></div>
          </section>
          <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant">
                <tr><th className="py-2">Año</th><th className="py-2 text-right">Depreciación</th><th className="py-2 text-right">Acumulada</th><th className="py-2 text-right">Valor en libros</th></tr>
              </thead>
              <tbody>
                {resultado.d.tabla.map((x) => (
                  <tr key={x.anio} className="border-b border-outline-variant/60">
                    <td className="py-2">{x.anio}</td>
                    <td className="py-2 text-right font-mono">{dinero(x.depreciacion)}</td>
                    <td className="py-2 text-right font-mono">{dinero(x.acumulada)}</td>
                    <td className="py-2 text-right font-mono">{dinero(x.valorLibros)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </main>
  );
}
