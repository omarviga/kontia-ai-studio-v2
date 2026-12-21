import { useEffect, useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';

export function ProtectedRoute() {
  const { session, loading, mfaRequired } = useAuth();
  const [tardo, setTardo] = useState(false);

  useEffect(() => {
    if (!loading) { setTardo(false); return; }
    const t = setTimeout(() => setTardo(true), 15000);
    return () => clearTimeout(t);
  }, [loading]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-surface">
        <div className="flex flex-col items-center gap-space-sm" role="status" aria-live="polite">
          <div className="w-8 h-8 border-2 border-secondary border-t-transparent rounded-full animate-spin"></div>
          <span className="font-body-sm text-on-surface-variant">Cargando...</span>
          {tardo && (
            <>
              <p className="font-body-sm text-on-surface-variant">Esto está tardando más de lo normal. Revisa tu conexión.</p>
              <button type="button" className="rounded-lg border border-outline-variant px-3 py-1.5 font-label-sm font-semibold" onClick={() => window.location.reload()}>
                Reintentar
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  if (!session) return <Navigate to="/login" replace />;
  if (mfaRequired) return <Navigate to="/mfa" replace />;

  return <Outlet />;
}
