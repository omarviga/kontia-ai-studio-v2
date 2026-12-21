import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
import { agruparAntiguedad, type FacturaAntiguedad } from '../services/antiguedadService';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';

type Entidad = { id: string; rfc: string; legal_name: string | null };
type Direccion = 'issued' | 'received';
const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const INPUT = 'rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';

export function AntiguedadPage() {
  const { activeOrganization } = useAuth();
  const org = activeOrganization?.id ?? '';
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState('');
  const [direccion, setDireccion] = useState<Direccion>('issued');
  const [corte, setCorte] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()));
  const [facturas, setFacturas] = useState<FacturaAntiguedad[]>([]);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!org) return;
    void cargarEmpresasYActiva(org).then(({ entities: lista, activa }) => {
      setEntidades(lista); setEntidad((prev) => prev || activa || lista[0]?.id || '');
    });
  }, [org]);

  useEffect(() => {
    if (!org || !entidad) return;
    let vivo = true;
    setCargando(true); setError(null);
    void (async () => {
      try {
        const { data, error: e } = await getSupabase().rpc('portfolio_invoices', { p_entity: entidad, p_direction: direccion });
        if (e) throw new Error(e.message);
        if (vivo) setFacturas((data ?? []) as FacturaAntiguedad[]);
      } catch (e) {
        if (vivo) setError((e as Error).message);
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => { vivo = false; };
  }, [org, entidad, direccion]);

  const resultado = useMemo(() => agruparAntiguedad(facturas, { corte }), [facturas, corte]);

  const descargar = () => {
    const filas = [
      ['RFC', 'Nombre', 'Total', 'Facturas', '0-30', '31-60', '61-90', '90+'],
      ...resultado.filas.map((f) => [f.rfc, f.nombre, f.total, f.pendientes, f.buckets['0_30'], f.buckets['31_60'], f.buckets['61_90'], f.buckets['90_plus']]),
    ];
    const csv = filas.map((f) => f.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = 'antiguedad-' + direccion + '-' + corte + '.csv'; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Antigüedad CxC / CxP</h1>
          <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
            Saldos pendientes por cliente o proveedor, agrupados por vencimiento. Usa la fecha de vencimiento
            del expediente; si no existe, la emisión del CFDI.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-on-surface-variant">Entidad
            <select className={INPUT + ' ml-2'} value={entidad} onChange={(e) => setEntidad(e.target.value)}>
              {entidades.map((x) => <option key={x.id} value={x.id}>{x.legal_name || x.rfc} · {x.rfc}</option>)}
            </select>
          </label>
          <label className="text-xs text-on-surface-variant">Corte
            <input type="date" className={INPUT + ' ml-2'} value={corte} onChange={(e) => setCorte(e.target.value)} />
          </label>
          <button type="button" className={INPUT} onClick={descargar}>Descargar CSV</button>
        </div>
      </header>

      <div className="flex gap-2">
        {(['issued', 'received'] as const).map((d) => (
          <button key={d} type="button" onClick={() => setDireccion(d)} className={'rounded-full px-4 py-2 text-sm ' + (direccion === d ? 'bg-primary text-on-primary' : 'border border-outline-variant')}>
            {d === 'issued' ? 'Cuentas por cobrar' : 'Cuentas por pagar'}
          </button>
        ))}
        <Link to={direccion === 'issued' ? '/ventas/clientes' : '/compras/pagos'} className="self-center text-sm underline">
          Ir a cartera
        </Link>
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {cargando && <p className="text-sm text-on-surface-variant">Cargando facturas…</p>}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {[
          ['Total pendiente', resultado.total],
          ['0-30 días', resultado.buckets['0_30']],
          ['31-60 días', resultado.buckets['31_60']],
          ['61-90 días', resultado.buckets['61_90']],
          ['90+ días', resultado.buckets['90_plus']],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
            <p className="text-xs uppercase tracking-wide text-on-surface-variant">{label}</p>
            <p className="mt-1 text-xl font-bold">{dinero(Number(value))}</p>
          </div>
        ))}
      </section>

      <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant">
            <tr>
              <th className="p-3">RFC</th><th className="p-3">Cliente / proveedor</th><th className="p-3 text-right">Total</th><th className="p-3 text-right">Facturas</th>
              <th className="p-3 text-right">0-30</th><th className="p-3 text-right">31-60</th><th className="p-3 text-right">61-90</th><th className="p-3 text-right">90+</th>
            </tr>
          </thead>
          <tbody>
            {resultado.filas.map((f) => (
              <tr key={f.rfc} className="border-b border-outline-variant/60">
                <td className="p-3 font-mono text-xs">{f.rfc}</td>
                <td className="p-3">{f.nombre}</td>
                <td className="p-3 text-right font-mono">{dinero(f.total)}</td>
                <td className="p-3 text-right">{f.pendientes}</td>
                <td className="p-3 text-right font-mono">{dinero(f.buckets['0_30'])}</td>
                <td className="p-3 text-right font-mono">{dinero(f.buckets['31_60'])}</td>
                <td className="p-3 text-right font-mono">{dinero(f.buckets['61_90'])}</td>
                <td className="p-3 text-right font-mono">{dinero(f.buckets['90_plus'])}</td>
              </tr>
            ))}
            {resultado.filas.length === 0 && !cargando && <tr><td colSpan={8} className="p-4 text-sm text-on-surface-variant">Sin saldos pendientes al corte.</td></tr>}
          </tbody>
        </table>
      </section>

      {resultado.excluidas > 0 && <p className="text-xs text-amber-900">Se excluyeron {resultado.excluidas} factura(s) por moneda distinta a MXN o precisión no soportada.</p>}
      <p className="text-xs text-on-surface-variant">
        Saldo = total del CFDI − aplicaciones confirmadas de cobro/pago. La antigüedad se mide desde el vencimiento; no sustituye la conciliación bancaria ni la confirmación de pago.
      </p>
    </main>
  );
}
