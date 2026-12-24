import { Link, Outlet, useNavigate } from 'react-router-dom';
import { Layers3, ShieldCheck, ShieldX } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { Button } from './ui/button';

/**
 * Shell del panel privado del administrador (CRM comercial).
 *
 * Vive fuera del WorkspaceShell: no muestra sidebar, organización ni módulos
 * de clientes. Sólo entra usuarios autenticados con claim `kontia_admin`; el
 * resto recibe la pantalla de acceso restringido.
 */
export function AdminShell() {
  const { isKontiaAdmin, signOut } = useAuth();
  const navigate = useNavigate();

  async function salir() {
    await signOut();
    navigate('/login', { replace: true });
  }

  if (!isKontiaAdmin) {
    return (
      <main className="admin-denied">
        <ShieldX size={36} />
        <span className="auth-private">Acceso restringido</span>
        <h1>Este panel es solo para el administrador.</h1>
        <p>Tu cuenta no tiene permisos para ver prospectos ni información comercial.</p>
        <Button onClick={() => void salir()}>Cambiar de cuenta</Button>
      </main>
    );
  }

  return (
    <div className="owner-admin">
      <header className="owner-admin-header">
        <Link to="/panel" className="owner-admin-brand">
          <Layers3 size={28} />
          <span>
            KONTIA<span className="owner-admin-brand-dot">.</span>
          </span>
        </Link>
        <span className="owner-console-label">CONSOLA COMERCIAL</span>
        <div className="owner-admin-session">
          <Link to="/panel/ventas" className="text-sm font-medium underline-offset-4 hover:underline">
            Ventas y cobranza
          </Link>
          <span>
            <ShieldCheck size={15} />Administrador
          </span>
          <Button variant="ghost" size="sm" onClick={() => void salir()}>
            Salir
          </Button>
        </div>
      </header>
      <main className="owner-admin-main">
        <Outlet />
      </main>
    </div>
  );
}
