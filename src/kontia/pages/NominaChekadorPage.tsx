import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { chekadorService } from '../services/chekadorService';
import { NominaTabs } from '../components/nomina/NominaTabs';

type Empresa = { id: string; rfc: string; nombre: string; catalogo_base: string };
type Trabajador = { id: string; nombre: string; rfc: string; activo: boolean };
type Salud = { ok: boolean; db: string; payroll?: string };

const card = 'rounded-xl border border-outline-variant bg-surface-container-lowest p-4';
const input = 'w-full rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';

export function NominaChekadorPage() {
  const { activeOrganization, activeLegalEntity, legalEntities } = useAuth();
  const org = activeOrganization?.id ?? '';
  const [empresas, setEmpresas] = useState<Empresa[]>([]);
  const [trabajadores, setTrabajadores] = useState<Trabajador[]>([]);
  const [salud, setSalud] = useState<Salud | null>(null);
  const [empresaId, setEmpresaId] = useState('');
  const [cargando, setCargando] = useState(true);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    if (!org) return;
    setCargando(true);
    setError(null);
    try {
      const [saludChekador, lista] = await Promise.all([
        chekadorService.health(org),
        chekadorService.listarEmpresas(org),
      ]);
      setSalud(saludChekador);
      setEmpresas(lista.items ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [org]);

  useEffect(() => { void cargar(); }, [cargar]);

  useEffect(() => {
    if (!empresaId || !org) { setTrabajadores([]); return; }
    let vivo = true;
    void chekadorService.listarTrabajadores(org, empresaId)
      .then((r) => { if (vivo) setTrabajadores(r.items ?? []); })
      .catch((e) => { if (vivo) setError((e as Error).message); });
    return () => { vivo = false; };
  }, [empresaId, org]);

  const vinculadas = useMemo(
    () => new Set(empresas.map((e) => e.rfc.toUpperCase())),
    [empresas]
  );
  const entidadSeleccionada = activeLegalEntity;

  const vincular = async () => {
    if (!org || !entidadSeleccionada?.rfc) return;
    setOcupado(true); setError(null); setAviso(null);
    try {
      const nueva = await chekadorService.crearEmpresa(org, {
        rfc: entidadSeleccionada.rfc,
        nombre: entidadSeleccionada.legal_name || entidadSeleccionada.rfc,
        catalogo_base: '510-001',
        kontia_entity_id: entidadSeleccionada.id,
      });
      setEmpresas((prev) => prev.some((e) => e.rfc === nueva.rfc) ? prev : [...prev, nueva as Empresa]);
      setAviso('Empresa vinculada con Chekador.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setOcupado(false);
    }
  };

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Nómina con Chekador</h1>
          <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
            Asistencia NFC y cálculo de nómina para los clientes del despacho. KONTIA conserva el
            expediente fiscal; Chekador calcula nómina y genera layouts. Chekador no timbra.
          </p>
        </div>
        <button type="button" className={input + ' w-auto'} onClick={() => void cargar()} disabled={cargando}>
          {cargando ? 'Actualizando…' : 'Actualizar'}
        </button>
      </div>
      <NominaTabs />

      {error && (
        <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {aviso && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-800">
          {aviso}
        </div>
      )}

      <section className="grid gap-3 md:grid-cols-3">
        <div className={card}>
          <p className="text-xs uppercase tracking-wide text-on-surface-variant">Conexión</p>
          <p className="mt-1 flex items-center gap-2 font-semibold">
            <span className={`inline-block h-2.5 w-2.5 rounded-full ${salud?.ok ? 'bg-emerald-500' : 'bg-red-500'}`} />
            {salud?.ok ? 'Chekador conectado' : 'Chekador no disponible'}
          </p>
          {salud?.db && <p className="mt-1 text-xs text-on-surface-variant">Base: {salud.db}</p>}
        </div>
        <div className={card}>
          <p className="text-xs uppercase tracking-wide text-on-surface-variant">Empresas vinculadas</p>
          <p className="mt-1 text-2xl font-bold">{empresas.length}</p>
          <p className="text-xs text-on-surface-variant">de {legalEntities.length} entidades legales</p>
        </div>
        <div className={card}>
          <p className="text-xs uppercase tracking-wide text-on-surface-variant">Nómina</p>
          <p className="mt-1 font-semibold">{salud?.payroll === 'not_configured' ? 'En preparación' : 'Disponible'}</p>
          <p className="mt-1 text-xs text-on-surface-variant">Cálculo fiscal en validación; no se marca como cumplimiento.</p>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <div className={card}>
          <h2 className="font-semibold">Vincular entidad legal con Chekador</h2>
          <p className="mt-1 text-xs text-on-surface-variant">
            Se envía el RFC y el nombre fiscal. Si el RFC ya existe, Chekador devuelve la misma empresa.
          </p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="flex-1 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 text-sm">
              {entidadSeleccionada ? (
                <>
                  {entidadSeleccionada.legal_name || entidadSeleccionada.rfc}
                  {entidadSeleccionada.rfc ? ` · ${entidadSeleccionada.rfc}` : ''}
                  {entidadSeleccionada.rfc && vinculadas.has(entidadSeleccionada.rfc.toUpperCase()) ? ' · vinculada' : ''}
                </>
              ) : (
                'Selecciona una empresa en la barra superior'
              )}
            </div>
            <button
              type="button"
              className="shrink-0 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary disabled:opacity-50"
              disabled={!entidadSeleccionada?.rfc || ocupado || vinculadas.has((entidadSeleccionada.rfc ?? '').toUpperCase())}
              onClick={() => void vincular()}
            >
              {ocupado ? 'Vinculando…' : 'Vincular'}
            </button>
          </div>
          {legalEntities.length === 0 && <p className="mt-3 text-sm text-on-surface-variant">No hay entidades legales en esta organización.</p>}
        </div>

        <div className={card}>
          <h2 className="font-semibold">Empresas en Chekador</h2>
          {empresas.length === 0 ? (
            <p className="mt-3 text-sm text-on-surface-variant">Aún no hay empresas vinculadas.</p>
          ) : (
            <ul className="mt-3 divide-y divide-outline-variant">
              {empresas.map((e) => (
                <li key={e.id}>
                  <button
                    type="button"
                    className={`flex w-full items-center justify-between gap-3 py-2 text-left text-sm hover:opacity-80 ${empresaId === e.id ? 'font-semibold' : ''}`}
                    onClick={() => setEmpresaId(e.id)}
                  >
                    <span>
                      <span className="block">{e.nombre}</span>
                      <span className="block font-mono text-xs text-on-surface-variant">{e.rfc}</span>
                    </span>
                    <span className="text-xs text-on-surface-variant">{empresaId === e.id ? 'Seleccionada' : 'Ver'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {empresaId && (
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Trabajadores</h2>
            <span className="text-xs text-on-surface-variant">Datos administrados en Chekador</span>
          </div>
          {trabajadores.length === 0 ? (
            <p className="mt-3 text-sm text-on-surface-variant">La empresa no tiene trabajadores registrados.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-outline-variant text-xs uppercase tracking-wide text-on-surface-variant">
                  <tr><th className="py-2">Nombre</th><th className="py-2">RFC</th><th className="py-2">Estado</th></tr>
                </thead>
                <tbody>
                  {trabajadores.map((t) => (
                    <tr key={t.id} className="border-b border-outline-variant/60">
                      <td className="py-2">{t.nombre}</td>
                      <td className="py-2 font-mono text-xs">{t.rfc}</td>
                      <td className="py-2">{t.activo ? 'Activo' : 'Inactivo'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <p className="text-xs text-on-surface-variant">
        La nómina de Chekador está en fase beta: el cálculo y los layouts existen, pero la validación
        fiscal contra SAT/IMSS y un sistema contable real sigue pendiente.
      </p>
    </main>
  );
}
