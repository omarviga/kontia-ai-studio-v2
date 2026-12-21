// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { cargarDatosContables } from '../services/contabilidad/cargarDatosContables';
import { calcularRazonesFinancieras, type RazonFinanciera, type ResultadoRazonesFinancieras } from '../services/contabilidad/calcularRazonesFinancieras';
import type { DatosContables } from '../services/contabilidad/tipos';

type Entidad = { id: string; rfc: string; legal_name: string | null };
const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const primerDia = (mes: string) => mes + '-01';
const finDeMes = (mes: string) => { const [a, m] = mes.split('-').map(Number); return new Date(a, m, 0).toISOString().slice(0, 10); };
const grupos = ['Liquidez', 'Endeudamiento', 'Rentabilidad', 'Actividad'] as const;

function formato(r: RazonFinanciera): string {
  if (r.valor === null) return '—';
  if (r.unidad === '%') return r.valor.toFixed(1) + '%';
  if (r.unidad === 'veces') return r.valor.toFixed(2) + 'x';
  if (r.unidad === 'días') return Math.round(r.valor) + ' días';
  return dinero(r.valor);
}

function Tarjeta({ r }: { r: RazonFinanciera }) {
  return (
    <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
      <p className="text-xs uppercase tracking-wide text-on-surface-variant">{r.grupo}</p>
      <p className="mt-1 text-sm font-semibold">{r.nombre}</p>
      <p className={'mt-2 text-2xl font-bold ' + (r.disponible ? '' : 'text-on-surface-variant')}>{formato(r)}</p>
      <p className="mt-2 text-[11px] text-on-surface-variant">{r.formula}</p>
      <p className="mt-1 text-xs text-on-surface-variant">{r.interpretacion}</p>
      {r.advertencia && <p className="mt-2 rounded bg-amber-50 p-2 text-[11px] text-amber-900">{r.advertencia}</p>}
    </div>
  );
}

export function RazonesFinancierasPage() {
  const { activeOrganization } = useAuth();
  const org = activeOrganization?.id ?? '';
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState('');
  const [mes, setMes] = useState('');
  const [datos, setDatos] = useState<DatosContables | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!org) return;
    void cargarEmpresasYActiva(org).then(({ entities: lista, activa }) => {
      setEntidades(lista);
      setEntidad((prev) => prev || activa || lista[0]?.id || '');
    });
  }, [org]);

  useEffect(() => {
    if (!entidad) { setDatos(null); return; }
    let vivo = true;
    setCargando(true); setError(null);
    void cargarDatosContables(entidad).then((d) => {
      if (!vivo) return;
      setDatos(d);
      const meses = d.polizas.map((p) => String(p.date).slice(0, 7)).filter(Boolean).sort();
      setMes((prev) => prev || meses[meses.length - 1] || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7));
    }).catch((e) => { if (vivo) setError((e as Error).message); }).finally(() => { if (vivo) setCargando(false); });
    return () => { vivo = false; };
  }, [entidad]);

  const resultado: ResultadoRazonesFinancieras | null = useMemo(() => {
    if (!datos || !mes) return null;
    return calcularRazonesFinancieras(datos, { desde: primerDia(mes), hasta: finDeMes(mes) });
  }, [datos, mes]);

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Razones financieras</h1>
          <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
            Liquidez, endeudamiento, rentabilidad y actividad calculados con las pólizas contabilizadas.
            No se calculan sobre borradores.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-on-surface-variant">Entidad
            <select className="ml-2 rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm" value={entidad} onChange={(e) => setEntidad(e.target.value)}>
              {entidades.map((x) => <option key={x.id} value={x.id}>{x.legal_name || x.rfc} · {x.rfc}</option>)}
            </select>
          </label>
          <label className="text-xs text-on-surface-variant">Mes
            <input type="month" className="ml-2 rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm" value={mes} onChange={(e) => setMes(e.target.value)} />
          </label>
        </div>
      </header>

      <div className="flex flex-wrap gap-3 text-sm">
        <Link to="/contabilidad/balance-general" className="underline">Balance general</Link>
        <Link to="/contabilidad/estado-resultados" className="underline">Estado de resultados</Link>
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {cargando && <p className="text-sm text-on-surface-variant">Cargando pólizas…</p>}
      {!cargando && !entidades.length && <p className="text-sm text-on-surface-variant">No hay entidades legales en esta organización.</p>}
      {resultado && resultado.advertencias.length > 0 && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-semibold">Advertencias de cálculo</p>
          <ul className="mt-1 list-disc pl-5">
            {resultado.advertencias.map((a) => <li key={a}>{a}</li>)}
          </ul>
        </section>
      )}

      {resultado && (
        <>
          <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
              <p className="text-xs uppercase tracking-wide text-on-surface-variant">Activo total</p>
              <p className="mt-1 text-xl font-bold">{dinero(resultado.insumos.activoTotal)}</p>
            </div>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
              <p className="text-xs uppercase tracking-wide text-on-surface-variant">Pasivo total</p>
              <p className="mt-1 text-xl font-bold">{dinero(resultado.insumos.pasivoTotal)}</p>
            </div>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
              <p className="text-xs uppercase tracking-wide text-on-surface-variant">Capital total</p>
              <p className="mt-1 text-xl font-bold">{dinero(resultado.insumos.capitalTotal)}</p>
            </div>
            <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
              <p className="text-xs uppercase tracking-wide text-on-surface-variant">Pólizas contabilizadas</p>
              <p className="mt-1 text-xl font-bold">{resultado.polizasIncluidas}</p>
              <p className="text-xs text-on-surface-variant">{resultado.balance.cuadra ? 'Balance cuadrado' : 'Balance con descuadre'}</p>
            </div>
          </section>

          {grupos.map((grupo) => {
            const lista = resultado.razones.filter((r) => r.grupo === grupo);
            if (!lista.length) return null;
            return (
              <section key={grupo}>
                <h2 className="mb-3 text-lg font-semibold">{grupo}</h2>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{lista.map((r) => <Tarjeta key={r.clave} r={r} />)}</div>
              </section>
            );
          })}

          <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
            <h2 className="font-semibold">Insumos del cálculo</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <tbody>
                  {[
                    ['Activo corriente', resultado.insumos.activoCorriente],
                    ['Pasivo corriente', resultado.insumos.pasivoCorriente],
                    ['Inventario', resultado.insumos.inventario],
                    ['Efectivo', resultado.insumos.efectivo],
                    ['Cuentas por cobrar', resultado.insumos.cuentasPorCobrar],
                    ['Cuentas por pagar', resultado.insumos.cuentasPorPagar],
                    ['Ingresos del período', resultado.insumos.ingresos],
                    ['Costo de ventas', resultado.insumos.costos],
                    ['Gastos del período', resultado.insumos.gastos],
                    ['Utilidad bruta', resultado.insumos.utilidadBruta],
                    ['Utilidad operativa', resultado.insumos.utilidadOperativa],
                    ['Gastos financieros', resultado.insumos.gastosFinancieros],
                  ].map(([label, value]) => (
                    <tr key={String(label)} className="border-b border-outline-variant/60">
                      <th className="py-2 font-normal text-on-surface-variant">{label}</th>
                      <td className="py-2 text-right font-mono">{dinero(Number(value))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <p className="text-xs text-on-surface-variant">
            Metodología: activo/pasivo corriente se clasifica por código de cuenta y nombre; las cuentas no
            clasificables se advierten. ROA/ROE y márgenes usan utilidad operativa, antes de ISR/PTU. Las
            rotaciones usan promedios del período cuando hay saldo inicial. No sustituyen estados financieros auditados.
          </p>
        </>
      )}
    </main>
  );
}
