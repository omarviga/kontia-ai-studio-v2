import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, Outlet } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { loadSatSetup } from '../services/satOnboarding';

export function SatOnboardingGate() {
  const { activeOrganization, signOut, membershipsError, loading } = useAuth();
  const org = activeOrganization?.id;
  const [omitir, setOmitir] = useState(false);
  const status = useQuery({
    queryKey: ['sat-onboarding', org],
    enabled: !!org,
    queryFn: ({ signal }) => loadSatSetup(org!, signal),
    retry: false,
    staleTime: 0,
  });

  // Mientras AuthContext resuelve sesión y membresías no se muestra el muro
  // de «sin organización»: aparecería un instante en cada carga (susto inicial).
  if (loading) return <p role="status" className="p-8">Cargando tu acceso…</p>;


  if (!org) {
    return (
      <div className="p-8">
        <h1>Tu acceso necesita una organización asignada</h1>
        <p>{membershipsError ?? 'Solicita al administrador que complete el alta de tu contrato.'}</p>
        <button onClick={() => void signOut()}>Cerrar sesión</button>
      </div>
    );
  }

  if (status.isLoading) return <p role="status" className="p-8">Revisando configuración inicial…</p>;

  if (status.error) {
    const missing = /sat_onboarding_status|schema cache|PGRST202/i.test(status.error.message);
    return (
      <main className="mx-auto mt-12 max-w-2xl space-y-5 rounded-xl border border-outline-variant bg-white p-8">
        <h1 className="text-xl font-semibold">{missing ? 'Terminando de preparar tu cuenta' : 'No se pudo revisar la configuración SAT'}</h1>
        <p role="alert" className="text-sm text-on-surface-variant">
          {missing
            ? 'Estamos terminando de inicializar los servicios de tu cuenta. Esto puede tardar unos momentos.'
            : 'No se pudo verificar el estado de tu organización. Reintenta la consulta.'}
        </p>
        {missing && (
          <p className="text-xs text-on-surface-variant">
            Si el problema persiste, contacta a soporte con el código <strong>K-0097</strong>.
          </p>
        )}
        <details>
          <summary className="cursor-pointer text-sm">Detalle técnico</summary>
          <p className="mt-2 break-words text-xs">{status.error.message}</p>
        </details>
        <div className="flex flex-wrap gap-3">
          <button className="portfolio-primary" disabled={status.isFetching} onClick={() => void status.refetch()}>
            {status.isFetching ? 'Comprobando…' : 'Volver a comprobar'}
          </button>
          <button className="recon-secondary" onClick={() => void signOut()}>Cerrar sesión</button>
        </div>
      </main>
    );
  }

  // A.1: ya no es un muro. Si falta la configuración SAT, el usuario elige
  // entre conectarse o explorar sin sincronizar (modo de prueba).
  if (status.data?.needs_setup && !omitir) {
    return (
      <main className="mx-auto mt-12 max-w-2xl space-y-5 rounded-xl border border-outline-variant bg-white p-8">
        <h1 className="text-xl font-semibold">Conecta el SAT o explora con datos de prueba</h1>
        <p className="text-sm text-on-surface-variant">
          Para ver tus comprobantes reales, conecta las credenciales del SAT. También puedes entrar y explorar sin sincronizar.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link to="/inicio/configuracion-sat" className="portfolio-primary">Conectar SAT</Link>
          <Link to="/facturas?importar=1" className="recon-secondary" onClick={() => setOmitir(true)}>Subir XML / ZIP manual</Link>
          <button className="recon-secondary" onClick={() => setOmitir(true)}>Explorar sin conectar</button>
        </div>
      </main>
    );
  }

  return <Outlet />;
}

