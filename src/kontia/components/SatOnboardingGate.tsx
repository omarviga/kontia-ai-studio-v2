import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

export function SatOnboardingGate() {
  const { activeOrganization, isKontiaAdmin, signOut, membershipsError, loading } = useAuth();
  const org = activeOrganization?.id;

  // Mientras AuthContext resuelve sesión y membresías no se muestra el muro
  // de «sin organización»: aparecería un instante en cada carga (susto inicial).
  if (loading) return <p role="status" className="p-8">Cargando tu acceso…</p>;

  if (!org) {
    if (isKontiaAdmin) {
      return <Navigate to="/panel" replace />;
    }
    return (
      <div className="p-8">
        <h1>Tu acceso necesita una organización asignada</h1>
        <p>{membershipsError ?? 'Solicita al administrador que complete el alta de tu contrato.'}</p>
        <button onClick={() => void signOut()}>Cerrar sesión</button>
      </div>
    );
  }

  return <Outlet />;
}

