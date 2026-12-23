/**
 * KONTIA — Panel de Validación Automatizada de Retenciones de ISR frente al Anexo 8 de la RMF
 * -----------------------------------------------------------------------------------------
 */
import { Fragment, useState } from 'react';
import {
  calcularDesgloseIsrAnexo8,
  validarRetencionesIsrNomina,
  type ReciboParaValidacionIsr,
  type ReporteValidacionIsr,
} from '@/kontia/services/validadorIsrNomina';
import { PeriodicidadNomina } from '@/kontia/services/simuladorNomina';
import { DesgloseAuditoriaIsrCard } from './AuditoriaIsrPasoAPasoPanel';

const dinero = (n: number) =>
  n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });

const MUESTRA_INICIAL: ReciboParaValidacionIsr[] = [
  {
    id: 'REC-001',
    uuid: 'A5972074-370A-4501-846E-ODCCD6DCD5EA',
    numEmpleado: '101',
    nombre: 'JUAN PEREZ GOMEZ',
    rfc: 'PEGJ800101XYZ',
    baseGravada: 3500.00,
    periodicidad: 'semanal',
    isrDeclarado: 232.96, // Correcto según Anexo 8
  },
  {
    id: 'REC-002',
    uuid: '941D86EA-37E4-4FB6-8FE1-352E9C92B66E.xml',
    numEmpleado: '102',
    nombre: 'MARIA LOPEZ RUIZ',
    rfc: 'LORM850202ABC',
    baseGravada: 8500.00,
    periodicidad: 'quincenal',
    isrDeclarado: 850.00, // Con diferencia (faltante o exceso)
  },
  {
    id: 'REC-003',
    uuid: '361561E8-937A-480C-A30F-9400D8D90D9F.xml',
    numEmpleado: '103',
    nombre: 'CARLOS SANCHEZ MENDOZA',
    rfc: 'SAMC900303DEF',
    baseGravada: 18000.00,
    periodicidad: 'mensual',
    isrDeclarado: 2850.00, // Correcto aproximado
  },
];

export function ValidacionIsrNominaPanel() {
  const [recibos, setRecibos] = useState<ReciboParaValidacionIsr[]>(MUESTRA_INICIAL);
  const [reporte, setReporte] = useState<ReporteValidacionIsr>(() => validarRetencionesIsrNomina(MUESTRA_INICIAL));
  const [filtroEstado, setFiltroEstado] = useState<'todos' | 'correcto' | 'diferencia'>('todos');
  const [nuevoNombre, setNuevoNombre] = useState('');
  const [nuevaBase, setNuevaBase] = useState('5000');
  const [nuevaPeriodicidad, setNuevaPeriodicidad] = useState<PeriodicidadNomina>('quincenal');
  const [nuevoIsr, setNuevoIsr] = useState('450');
  const [auditandoId, setAuditandoId] = useState<string | null>(null);

  const ejecutarValidacion = (lista: ReciboParaValidacionIsr[]) => {
    const rep = validarRetencionesIsrNomina(lista);
    setReporte(rep);
  };

  const agregarRecibo = (e: React.FormEvent) => {
    e.preventDefault();
    if (!nuevoNombre.trim()) return;
    const base = Number.parseFloat(nuevaBase) || 0;
    const isr = Number.parseFloat(nuevoIsr) || 0;
    const item: ReciboParaValidacionIsr = {
      id: `REC-${Date.now().toString().slice(-4)}`,
      nombre: nuevoNombre.trim().toUpperCase(),
      baseGravada: base,
      periodicidad: nuevaPeriodicidad,
      isrDeclarado: isr,
    };
    const actualizados = [...recibos, item];
    setRecibos(actualizados);
    ejecutarValidacion(actualizados);
    setNuevoNombre('');
  };

  const eliminar = (id: string) => {
    const actualizados = recibos.filter((r) => r.id !== id);
    setRecibos(actualizados);
    ejecutarValidacion(actualizados);
    setAuditandoId((prev) => (prev === id ? null : prev));
  };

  const detallesFiltrados = reporte.detalles.filter((d) => {
    if (filtroEstado === 'correcto') return d.estado === 'correcto';
    if (filtroEstado === 'diferencia') return d.estado !== 'correcto';
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="bg-surface-container-low p-6 rounded-2xl border border-outline-variant/60 shadow-sm">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
          <div>
            <h2 className="text-xl font-semibold text-on-surface">
              Validación de Retenciones de ISR frente al Anexo 8 de la RMF
            </h2>
            <p className="text-sm text-on-surface-variant mt-1">
              Verifica automáticamente que el ISR retenido en los recibos de nómina coincida con las tarifas oficiales vigentes para pagos semanales, quincenales y mensuales.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => {
                setRecibos(MUESTRA_INICIAL);
                ejecutarValidacion(MUESTRA_INICIAL);
              }}
              className="px-4 py-2 text-sm bg-surface-container-high hover:bg-surface-container-highest text-on-surface font-medium rounded-xl transition-colors"
            >
              Cargar Muestra RMF
            </button>
          </div>
        </div>

        {/* Tarjetas de Resumen */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-6">
          <div className="bg-surface p-4 rounded-xl border border-outline-variant/50">
            <p className="text-xs text-on-surface-variant font-medium uppercase tracking-wider">Recibos Evaluados</p>
            <p className="text-2xl font-bold text-on-surface mt-1">{reporte.totalEvaluados}</p>
          </div>
          <div className="bg-emerald-500/10 p-4 rounded-xl border border-emerald-500/20">
            <p className="text-xs text-emerald-800 font-medium uppercase tracking-wider">Correctos (Tarifa RMF)</p>
            <p className="text-2xl font-bold text-emerald-900 mt-1">{reporte.totalCorrectos}</p>
          </div>
          <div className="bg-amber-500/10 p-4 rounded-xl border border-amber-500/20">
            <p className="text-xs text-amber-800 font-medium uppercase tracking-wider">Con Diferencia</p>
            <p className="text-2xl font-bold text-amber-900 mt-1">{reporte.totalConDiferencia}</p>
          </div>
          <div className="bg-primary/10 p-4 rounded-xl border border-primary/20">
            <p className="text-xs text-primary font-medium uppercase tracking-wider">Diferencia Neta ISR</p>
            <p className={`text-2xl font-bold mt-1 ${reporte.diferenciaNeta === 0 ? 'text-emerald-700' : 'text-primary'}`}>
              {dinero(reporte.diferenciaNeta)}
            </p>
          </div>
        </div>
      </div>

      {/* Formulario rápido para añadir recibo a validar */}
      <div className="bg-surface-container-low p-5 rounded-2xl border border-outline-variant/60">
        <h3 className="text-sm font-semibold text-on-surface mb-3">Añadir recibo para validación de ISR</h3>
        <form onSubmit={agregarRecibo} className="grid grid-cols-1 md:grid-cols-5 gap-3">
          <input
            type="text"
            placeholder="Nombre del trabajador"
            value={nuevoNombre}
            onChange={(e) => setNuevoNombre(e.target.value)}
            className="px-3 py-2 text-sm bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
            required
          />
          <input
            type="number"
            step="0.01"
            placeholder="Base Gravada ($)"
            value={nuevaBase}
            onChange={(e) => setNuevaBase(e.target.value)}
            className="px-3 py-2 text-sm bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
            required
          />
          <select
            value={nuevaPeriodicidad}
            onChange={(e) => setNuevaPeriodicidad(e.target.value as PeriodicidadNomina)}
            className="px-3 py-2 text-sm bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="semanal">Semanal</option>
            <option value="quincenal">Quincenal</option>
            <option value="mensual">Mensual</option>
          </select>
          <input
            type="number"
            step="0.01"
            placeholder="ISR Declarado ($)"
            value={nuevoIsr}
            onChange={(e) => setNuevoIsr(e.target.value)}
            className="px-3 py-2 text-sm bg-surface rounded-xl border border-outline-variant focus:outline-none focus:ring-2 focus:ring-primary"
            required
          />
          <button
            type="submit"
            className="px-4 py-2 bg-primary text-on-primary text-sm font-medium rounded-xl hover:opacity-90 transition-opacity"
          >
            Validar Recibo
          </button>
        </form>
      </div>

      {/* Filtros y Tabla de Resultados */}
      <div className="bg-surface-container-low p-6 rounded-2xl border border-outline-variant/60">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 mb-4">
          <h3 className="text-base font-semibold text-on-surface">Detalle de Auditoría de ISR Anexo 8</h3>
          <div className="flex gap-2 bg-surface p-1 rounded-xl border border-outline-variant">
            <button
              onClick={() => setFiltroEstado('todos')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'todos' ? 'bg-primary text-on-primary' : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Todos ({reporte.totalEvaluados})
            </button>
            <button
              onClick={() => setFiltroEstado('correcto')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'correcto' ? 'bg-emerald-600 text-white' : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Correctos ({reporte.totalCorrectos})
            </button>
            <button
              onClick={() => setFiltroEstado('diferencia')}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                filtroEstado === 'diferencia' ? 'bg-amber-600 text-white' : 'text-on-surface-variant hover:bg-surface-container'
              }`}
            >
              Con Diferencias ({reporte.totalConDiferencia})
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-outline-variant text-xs font-semibold text-on-surface-variant uppercase tracking-wider">
                <th className="py-3 px-4">Trabajador</th>
                <th className="py-3 px-4">Periodicidad</th>
                <th className="py-3 px-4 text-right">Base Gravada</th>
                <th className="py-3 px-4 text-right">ISR Declarado</th>
                <th className="py-3 px-4 text-right">ISR Esperado (RMF)</th>
                <th className="py-3 px-4 text-right">Diferencia</th>
                <th className="py-3 px-4 text-center">Estado RMF</th>
                <th className="py-3 px-4 text-center">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/40 text-sm">
              {detallesFiltrados.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-on-surface-variant">
                    No hay recibos que coincidan con el filtro seleccionado.
                  </td>
                </tr>
              ) : (
                detallesFiltrados.map((item) => {
                  const abierto = auditandoId === item.id;
                  return (
                    <Fragment key={item.id}>
                      <tr className="hover:bg-surface-container/50 transition-colors">
                        <td className="py-3 px-4">
                          <p className="font-medium text-on-surface">{item.nombre}</p>
                          <p className="text-xs text-on-surface-variant">
                            {item.uuid
                              ? `UUID: ${item.uuid.slice(0, 18)}...`
                              : item.numEmpleado
                                ? `Empleado #${item.numEmpleado}`
                                : item.id}
                          </p>
                        </td>
                        <td className="py-3 px-4 capitalize text-on-surface-variant">
                          {item.periodicidad}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-on-surface">
                          {dinero(item.baseGravada)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-on-surface">
                          {dinero(item.isrDeclarado)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-semibold text-on-surface">
                          {dinero(item.isrEsperado)}
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono font-medium ${item.diferencia === 0 ? 'text-emerald-700' : 'text-amber-800'}`}
                        >
                          {item.diferencia > 0
                            ? `+${dinero(item.diferencia)}`
                            : dinero(item.diferencia)}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`inline-flex px-2.5 py-1 text-xs font-semibold rounded-full ${
                              item.estado === 'correcto'
                                ? 'bg-emerald-500/15 text-emerald-800'
                                : item.estado === 'faltante'
                                  ? 'bg-amber-500/15 text-amber-800'
                                  : 'bg-rose-500/15 text-rose-800'
                            }`}
                          >
                            {item.estado === 'correcto'
                              ? 'Correcto'
                              : item.estado === 'faltante'
                                ? 'ISR Faltante'
                                : 'ISR Exceso'}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          <button
                            type="button"
                            aria-expanded={abierto}
                            onClick={() => setAuditandoId(abierto ? null : item.id)}
                            className="text-xs text-primary hover:opacity-80 font-medium px-2 py-1 rounded hover:bg-primary/10 transition-colors mr-1"
                          >
                            {abierto ? 'Ocultar' : 'Auditar'}
                          </button>
                          <button
                            type="button"
                            onClick={() => eliminar(item.id)}
                            className="text-xs text-rose-600 hover:text-rose-800 font-medium px-2 py-1 rounded hover:bg-rose-500/10 transition-colors"
                          >
                            Quitar
                          </button>
                        </td>
                      </tr>
                      {abierto && (
                        <tr className="bg-surface-container/30">
                          <td colSpan={8} className="p-4">
                            <DesgloseAuditoriaIsrCard
                              desglose={calcularDesgloseIsrAnexo8(
                                item.baseGravada,
                                item.periodicidad,
                                item.isrDeclarado,
                              )}
                              titulo={`Auditoría paso a paso · ${item.nombre}`}
                              subtitulo={`${item.uuid ? `UUID: ${item.uuid}` : item.id} · Periodicidad ${item.periodicidad}`}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-on-surface-variant mt-4">
          * Nota: Cálculo basado en las tarifas del Anexo 8 de la RMF vigentes para el ejercicio 2026 (límites inferiores, cuotas fijas y porcentajes sobre el excedente).
        </p>
      </div>
    </div>
  );
}
