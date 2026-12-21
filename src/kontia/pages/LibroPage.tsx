// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import {InvoiceSummaryScope,InvoiceIdentity} from '../components/facturas/InvoiceIdentity';
import { mesActual } from '@/kontia/lib/periodo';
/**
 * KONTIA — Libro diario / mayor / detallado (Hito 5)
 * Datos de pólizas contabilizadas. Vista limitada a 10,000; export completo.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { cargarDatosContables } from '@/kontia/services/contabilidad/cargarDatosContables';
import { polizasContabilizadas, type DatosContables } from '@/kontia/services/contabilidad/tipos';
import { ReporteExport } from '@/kontia/components/reportes/ReporteExport';
import { Badge } from '@/kontia/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/kontia/components/ui/table';
import { usePaginacion, ControlesPaginacion } from '@/kontia/components/ui/paginacion';

const dinero = (n: number) => n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
const rangoMes = (mes: string) => {
  const [anio, m] = mes.split('-').map(Number);
  return {
    desde: `${anio}-${String(m).padStart(2, '0')}-01`,
    hasta: new Date(anio, m, 0).toISOString().slice(0, 10),
  };
};
type Vista = 'diario' | 'mayor' | 'detallado';

export default function LibroPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entityId,setEntityId]=useState<string|null>(null);
  const [datos, setDatos] = useState<DatosContables | null>(null);
  const [mes, setMes] = useState(mesActual());
  const [vista, setVista] = useState<Vista>('diario');
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!orgId) return;
    setCargando(true);
    setError(null);
    try {
      const { activa: entidad } = await cargarEmpresasYActiva(orgId);
      if (!entidad) {
        setDatos(null);
        return;
      }
      setEntityId(entidad);const d = await cargarDatosContables(entidad);
      setDatos(d);
      const primera = d.polizas.map((p) => p.date.slice(0, 7)).sort()[0];
      if (primera) setMes(primera);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [orgId]);

  useEffect(() => void cargar(), [cargar]);

  const rango = rangoMes(mes);
  const cuentas = useMemo(() => new Map((datos?.cuentas ?? []).map((c) => [c.id, c])), [datos]);
  const polizas = useMemo(
    () =>
      polizasContabilizadas(datos?.polizas ?? []).filter((p) => p.date.slice(0, 10) >= rango.desde && p.date.slice(0, 10) <= rango.hasta),
    [datos, rango.desde, rango.hasta]
  );

  const filas = useMemo(() => {
    if (vista === 'mayor') {
      const mapa = new Map<string, { code: string; name: string; inicial: number; cargos: number; abonos: number }>();
      for (const p of polizasContabilizadas(datos?.polizas ?? [])) {
        const fecha = p.date.slice(0, 10);
        for (const l of p.lines) {
          const cuenta = cuentas.get(l.accountId);
          if (!cuenta) continue;
          const fila = mapa.get(l.accountId) ?? { code: cuenta.code, name: cuenta.name, inicial: 0, cargos: 0, abonos: 0 };
          if (fecha < rango.desde) fila.inicial += l.debit - l.credit;
          else if (fecha <= rango.hasta) {
            fila.cargos += l.debit;
            fila.abonos += l.credit;
          }
          mapa.set(l.accountId, fila);
        }
      }
      return [...mapa.entries()]
        .map(([id, f]) => ({ id, ...f, final: f.inicial + f.cargos - f.abonos }))
        .sort((a, b) => a.code.localeCompare(b.code));
    }
    return polizas.flatMap((p) =>
      p.lines.map((l, i) => ({
        id: `${p.id}-${i}`,
        fecha: p.date.slice(0, 10),
        poliza: p.entryNumber ?? '',
        concepto: p.concept ?? '',
        cuenta: cuentas.get(l.accountId)?.code ?? l.accountId,
        nombre: cuentas.get(l.accountId)?.name ?? '',
        debe: l.debit,
        haber: l.credit,
        uuid: l.uuidCfdi ?? '',
      }))
    );
  }, [vista, datos, cuentas, polizas, rango.desde, rango.hasta]);

  const pagLibro = usePaginacion<(typeof filas)[number]>(filas as Array<(typeof filas)[number]>, 50);
  const filasVista = pagLibro.filasPagina;
  const filasExportacion: Array<Array<string | number>> =
    vista === 'mayor'
      ? [
          ['Código', 'Cuenta', 'Saldo inicial', 'Cargos', 'Abonos', 'Saldo final'],
          ...filas.map((f) => [String('code' in f ? f.code : ''), String('name' in f ? f.name : ''), 'inicial' in f ? f.inicial : 0, 'cargos' in f ? f.cargos : 0, 'abonos' in f ? f.abonos : 0, 'final' in f ? f.final : 0]),
        ]
      : [
          ['Fecha', 'Póliza', 'Concepto', 'Cuenta', 'Nombre', 'Debe', 'Haber', 'UUID'],
          ...filas.map((f) => [String('fecha' in f ? f.fecha : ''), String('poliza' in f ? f.poliza : ''), String('concepto' in f ? f.concepto : ''), String('cuenta' in f ? f.cuenta : ''), String('nombre' in f ? f.nombre : ''), 'debe' in f ? f.debe : 0, 'haber' in f ? f.haber : 0, String('uuid' in f ? f.uuid : '')]),
        ];

  if (cargando) return <p className="p-space-md font-body-sm">Cargando libro…</p>;

  return (
<InvoiceSummaryScope entity={entityId} uuids={filasVista.flatMap(f=>'uuid' in f?[f.uuid]:[])}><div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-headline-sm font-semibold">Libro diario / mayor / detallado</h1>
          <p className="font-body-sm text-on-surface-variant">Pólizas contabilizadas · {polizas.length} póliza(s) en {mes}</p>
        </div>
        <ReporteExport filas={filasExportacion} nombre={`libro-${vista}-${mes}`} />
      </header>
      {error && <p className="mt-3 rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input type="month" value={mes} onChange={(e) => setMes(e.target.value)} className="rounded-lg border border-outline-variant px-2 py-1.5 font-body-sm" />
        {(['diario', 'mayor', 'detallado'] as Vista[]).map((v) => (
          <button key={v} type="button" onClick={() => setVista(v)} className={`rounded-full border px-3 py-1 font-label-sm ${vista === v ? 'border-primary bg-primary text-on-primary' : 'border-outline-variant'}`}>{v}</button>
        ))}
        <ControlesPaginacion pagina={pagLibro.pagina} totalPaginas={pagLibro.totalPaginas} total={filas.length} onPagina={pagLibro.setPagina} />
      </div>
      <section className="mt-4 overflow-x-auto rounded-xl border border-outline-variant p-space-md">
        {vista === 'mayor' ? (
          <Table>
            <TableHeader><TableRow><TableHead>Código</TableHead><TableHead>Cuenta</TableHead><TableHead className="text-right">Inicial</TableHead><TableHead className="text-right">Cargos</TableHead><TableHead className="text-right">Abonos</TableHead><TableHead className="text-right">Final</TableHead></TableRow></TableHeader>
            <TableBody>
              {filasVista.map((f) => 'code' in f ? (
                <TableRow key={f.id}><TableCell className="font-mono">{f.code}</TableCell><TableCell>{f.name}</TableCell><TableCell className="text-right">{dinero(f.inicial)}</TableCell><TableCell className="text-right">{dinero(f.cargos)}</TableCell><TableCell className="text-right">{dinero(f.abonos)}</TableCell><TableCell className="text-right">{dinero(f.final)}</TableCell></TableRow>
              ) : null)}
            </TableBody>
          </Table>
        ) : (
          <Table>
            <TableHeader><TableRow><TableHead>Fecha</TableHead><TableHead>Póliza</TableHead><TableHead>Concepto</TableHead><TableHead>Cuenta</TableHead><TableHead className="text-right">Debe</TableHead><TableHead className="text-right">Haber</TableHead><TableHead>Factura / emisión</TableHead></TableRow></TableHeader>
            <TableBody>
              {filasVista.map((f) => 'fecha' in f ? (
                <TableRow key={f.id}><TableCell>{f.fecha}</TableCell><TableCell>{f.poliza}</TableCell><TableCell>{f.concepto}</TableCell><TableCell>{f.cuenta} {f.nombre}</TableCell><TableCell className="text-right">{dinero(f.debe)}</TableCell><TableCell className="text-right">{dinero(f.haber)}</TableCell><TableCell>{f.uuid?<InvoiceIdentity uuid={f.uuid}/>:'Sin CFDI vinculado'}</TableCell></TableRow>
              ) : null)}
            </TableBody>
          </Table>
        )}
        {filas.length === 0 && <p className="font-body-sm text-on-surface-variant">Sin datos para el período seleccionado.</p>}
      </section>
    </div></InvoiceSummaryScope>
  );
}
