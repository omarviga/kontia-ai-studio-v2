import { useState } from 'react';
import { salariosMinimos2026 } from '../data/salariosMinimos2026';
import {
  esEjercicioSoportado,
  extraerEjercicioDeFecha,
  obtenerParametrosEjercicio,
} from '../data/parametrosFiscales';
import { simularNomina, type PeriodicidadNomina } from '../services/simuladorNomina';
import { Page, PageHeader } from '../components/ui/page';
import { NominaTabs } from '../components/nomina/NominaTabs';
import { Panel, PanelBody, PanelHeader } from '../components/ui/panel';

const moneda = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' });
const campo = 'w-full rounded-lg border border-outline-variant bg-surface px-3 py-2';
const ocupaciones = ['Zona del Salario Mínimo General', 'Zona Libre de la Frontera Norte'];

export function CalculadoraNominaPage() {
  const [zona, setZona] = useState<2 | 3>(2);
  const [oficio, setOficio] = useState(0);
  const [busqueda, setBusqueda] = useState('');
  const [resultado, setResultado] = useState<ReturnType<typeof simularNomina>>();
  const [error, setError] = useState('');
  const [salario, setSalario] = useState('');
  const [fechaPago, setFechaPago] = useState('2026-01-01');
  const [fechaIngreso, setFechaIngreso] = useState('');
  const ejercicioActivo = (() => {
    const anio = extraerEjercicioDeFecha(fechaPago);
    return anio !== null && esEjercicioSoportado(anio) ? anio : 2026;
  })();
  const minimo = ejercicioActivo === 2026
    ? (salariosMinimos2026.find(([id]) => id === oficio) ?? salariosMinimos2026[0])[zona]
    : zona === 3
      ? obtenerParametrosEjercicio(2027).salariosMinimos.zlfn
      : obtenerParametrosEjercicio(2027).salariosMinimos.general;
  const normalizar = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const filas = salariosMinimos2026.filter(([, nombre]) => normalizar(nombre).includes(normalizar(busqueda.trim())));

  return (
    <Page>
      <PageHeader title="Calculadora de nómina" description="Simulación de sueldo fijo de bruto a neto con parámetros por ejercicio (2026–2027)." />
      <NominaTabs />
      <div className="grid gap-5 xl:grid-cols-2">
        <Panel>
          <PanelHeader title="Datos de la simulación" />
          <PanelBody>
            <form className="grid gap-4 sm:grid-cols-2" onChange={() => { setResultado(undefined); setError(''); }}
              onSubmit={(event) => {
                event.preventDefault();
                const datos = new FormData(event.currentTarget);
                try {
                  setResultado(simularNomina({
                    salario: Number(salario), fecha: String(datos.get('fecha')), ingreso: String(datos.get('ingreso')),
                    periodicidad: datos.get('periodicidad') as PeriodicidadNomina, zona, oficio,
                    aguinaldo: Number(datos.get('aguinaldo')), primaVacacional: Number(datos.get('prima')),
                    riesgo: Number(datos.get('riesgo')),
                  }));
                  setError('');
                } catch (failure) {
                  setResultado(undefined);
                  setError((failure as Error).message);
                }
              }}>
              <label>Salario diario bruto<input className={campo} type="number" min="0.01" step="0.01" required value={salario} onChange={(e) => setSalario(e.target.value)} /></label>
              <label>Periodicidad<select className={campo} name="periodicidad" defaultValue="quincenal">
                <option value="semanal">Semanal</option><option value="quincenal">Quincenal</option><option value="mensual">Mensual</option>
              </select></label>
              <label>Fecha de pago<input className={campo} name="fecha" type="date" min="2026-01-01" max="2027-12-31" required value={fechaPago} onChange={(e) => setFechaPago(e.target.value)} /></label>
              <label>Fecha de ingreso<input className={campo} name="ingreso" type="date" required value={fechaIngreso} onChange={(e) => setFechaIngreso(e.target.value)} /></label>
              <label className="sm:col-span-2">Zona geográfica<select className={campo} value={zona} onChange={(e) => setZona(Number(e.target.value) === 3 ? 3 : 2)}>
                {ocupaciones.map((nombre, index) => <option key={nombre} value={index + 2}>{nombre}</option>)}
              </select></label>
              <label className="sm:col-span-2">Profesión u oficio<select className={campo} value={oficio} onChange={(e) => setOficio(Number(e.target.value))}>
                {salariosMinimos2026.map(([id, nombre]) => <option key={id} value={id}>{nombre}</option>)}
              </select></label>
              <div className="space-y-2 sm:col-span-2">
                <p>Mínimo diario aplicable ({ejercicioActivo}) <strong>{moneda.format(minimo)}</strong></p>
                <button type="button" className="font-semibold text-secondary underline" onClick={() => {
                  setSalario(String(minimo)); setResultado(undefined); setError('');
                }}>Usar salario mínimo</button>
                {salario && Number(salario) < minimo && <p role="status" className="text-error">El salario diario está por debajo del mínimo seleccionado.</p>}
              </div>
              <label>Días de aguinaldo<input className={campo} name="aguinaldo" type="number" min="15" defaultValue="15" required /></label>
              <label>Prima vacacional (%)<input className={campo} name="prima" type="number" min="25" step="0.01" defaultValue="25" required /></label>
              <label>Prima de riesgo (%)<input className={campo} name="riesgo" type="number" min="0.5" max="15" step="0.0001" defaultValue="0.5" required /></label>
              <button className="self-end rounded-lg bg-primary px-4 py-2 font-semibold text-on-primary">Calcular nómina</button>
              {error && <p className="sm:col-span-2 text-error" role="alert">{error}</p>}
            </form>
          </PanelBody>
        </Panel>
        <Panel>
          <PanelHeader title="Resultado estimado" />
          <PanelBody>
            {resultado ? (
              <div aria-live="polite" className="space-y-4">
                <dl className="grid grid-cols-2 gap-3">
                  <div className="rounded-lg bg-surface-container-low p-3"><dt>Sueldo neto</dt><dd className="text-xl font-bold">{moneda.format(resultado.neto)}</dd></div>
                  <div className="rounded-lg bg-surface-container-low p-3"><dt>Costo patronal estimado</dt><dd className="text-xl font-bold">{moneda.format(resultado.costo)}</dd></div>
                </dl>
                <dl className="divide-y divide-outline-variant">
                  {([
                    ['Bruto del periodo', moneda.format(resultado.bruto)],
                    ['Vacaciones por antigüedad', String(resultado.vacaciones) + ' días'],
                    ['Factor de integración', resultado.factor.toFixed(4)],
                    ['Salario diario integrado', moneda.format(resultado.integrado)],
                    ['Salario base de cotización', moneda.format(resultado.sbc)],
                    ['Límite inferior de ISR', moneda.format(resultado.limite)],
                    ['Cuota fija de ISR', moneda.format(resultado.fija)],
                    ['Tasa marginal', String(resultado.tasa) + '%'],
                    ['ISR marginal', moneda.format(resultado.marginal)],
                    ['Subsidio aplicado', moneda.format(resultado.subsidioAplicado)],
                    ['ISR retenido', moneda.format(resultado.isr)],
                    ['Cuotas del trabajador', moneda.format(resultado.obrero)],
                    ['IMSS patronal', moneda.format(resultado.cuotas.totalPatron)],
                    ['UMA diaria aplicada', moneda.format(resultado.uma)],
                    ['Tasa CEAV patronal', resultado.tasaCeavPatronal.toFixed(3) + '%'],
                    ['Retiro y cesantía patronal', moneda.format(resultado.retiro + resultado.cesantiaPatronal)],
                    ['Aportación patronal INFONAVIT', moneda.format(resultado.infonavit)],
                  ]).map(([nombre, importe]) => <div className="flex justify-between gap-4 py-2" key={nombre}><dt>{nombre}</dt><dd className="text-right font-medium tabular-nums">{importe}</dd></div>)}
                </dl>
                {resultado.advertencias.length > 0 && (
                  <div role="note" className="space-y-1 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                    {resultado.advertencias.map((nota) => (
                      <p key={nota}>{nota}</p>
                    ))}
                  </div>
                )}
              </div>
            ) : <p>Completa los datos y pulsa Calcular nómina.</p>}
            <p className="mt-4 text-sm text-on-surface-variant">Supone un periodo completo de 7, 15 o 30 días, con sueldo fijo. El subsidio usa el ingreso mensual estimado. El costo incluye sueldo y cuotas estimadas.</p>
          </PanelBody>
        </Panel>
      </div>
      <Panel>
        <PanelHeader title="Salarios mínimos generales y profesionales" description="Importes diarios vigentes desde el 1 de enero de 2026." />
        <PanelBody className="space-y-3">
          <label className="block max-w-md">Buscar profesión u oficio<input className={campo} type="search" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} /></label>
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-surface-container-low"><tr><th scope="col" className="p-2">Profesión u oficio</th><th scope="col" className="p-2 text-right">Zona general</th><th scope="col" className="p-2 text-right">Frontera norte</th></tr></thead>
              <tbody>{filas.map(([id, nombre, general, frontera]) => (
                <tr key={id} className="border-b border-outline-variant"><th scope="row" className="p-2 font-normal">{nombre}</th>
                  <td className="p-2 text-right tabular-nums">{moneda.format(general)}</td><td className="p-2 text-right tabular-nums">{moneda.format(frontera)}</td></tr>
              ))}</tbody>
            </table>
            {!filas.length && <p className="p-3">No se encontraron ocupaciones.</p>}
          </div>
          <div className="flex flex-wrap gap-4 text-sm text-secondary">
            <a className="underline" href="https://diariooficial.segob.gob.mx/abrirPDF.php?anio=2025&archivo=09122025-MAT.pdf&repo=">Salarios mínimos · DOF</a>
            <a className="underline" href="https://www.sat.gob.mx/minisitio/NormatividadRMFyRGCE/documentos2026/rmf/anexos/Anexo-8-RMF-2026_DOF-28122025.pdf">Tarifas ISR · SAT</a>
            <a className="underline" href="https://sidof.segob.gob.mx/notas/docFuente/5777649">Subsidio al empleo · DOF</a>
          </div>
        </PanelBody>
      </Panel>
    </Page>
  );
}
