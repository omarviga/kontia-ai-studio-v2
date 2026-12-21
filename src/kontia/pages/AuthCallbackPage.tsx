import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';

// Supabase can return to the configured site URL when a redirect isn't allowlisted.
// Read the flow before the auth client clears the fragment.
const entradaAuth = new URLSearchParams(window.location.hash.slice(1));
const tipoEntrada = entradaAuth.get('type');
let prepararContrasena = tipoEntrada === 'invite' || tipoEntrada === 'recovery';
const errorEntrada = entradaAuth.has('error_code') || entradaAuth.has('error');
const descripcionError =
  entradaAuth.get('error_description') ?? entradaAuth.get('error') ?? '';

export function PasswordLinkRedirect() {
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  useEffect(() => {
    if (!loading && prepararContrasena && session && !errorEntrada) {
      prepararContrasena = false;
      navigate('/auth/callback?setup=1', { replace: true });
    }
  }, [loading, navigate, session]);
  return null;
}

/**
 * Destino del redirectTo de OAuth (`/auth/callback`).
 * `detectSessionInUrl` del cliente Supabase procesa los tokens del hash de la URL;
 * aquí sólo esperamos a que el contexto resuelva la sesión y redirigimos.
 */
export function AuthCallbackPage() {
  const { session, loading, isKontiaAdmin, mfaRequired } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const setup = params.get('setup') === '1' || (prepararContrasena && !errorEntrada);
  const [password, setPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const destino = mfaRequired ? '/mfa' : isKontiaAdmin ? '/panel' : '/';

  useEffect(() => {
    if (loading) return;
    if (session) {
      if (!setup) navigate(destino, { replace: true });
    } else if (!setup) {
      navigate('/login', { replace: true });
    }
  }, [session, loading, navigate, setup, destino]);

  if (!loading && setup && (errorEntrada || !session)) {
    return (
      <main className="mx-auto max-w-md space-y-4 p-6">
        <h1 className="text-xl font-semibold">No se pudo abrir el enlace</h1>
        <p>Solicita un enlace nuevo desde el inicio de sesión.</p>
        <button className="font-semibold text-secondary underline" onClick={() => navigate('/login', { replace: true })}>
          Ir a iniciar sesión
        </button>
      </main>
    );
  }

  // El proveedor de OAuth puede regresar con `error`/`error_description`
  // (p. ej. access_denied). Antes se caía a /login sin explicar el motivo.
  if (!loading && errorEntrada && !setup) {
    return (
      <main className="mx-auto max-w-md space-y-4 p-6">
        <h1 className="font-headline-sm">No se pudo completar el inicio de sesión</h1>
        <p className="font-body-sm text-on-surface-variant">
          {descripcionError || 'El proveedor rechazó la autenticación o el enlace ya expiró.'}
        </p>
        <button
          className="font-semibold text-secondary underline"
          onClick={() => navigate('/login', { replace: true })}
        >
          Volver a iniciar sesión
        </button>
      </main>
    );
  }

  if (setup && session) {
    return (
      <main className="mx-auto max-w-md space-y-4 p-6">
        <h1 className="text-xl font-semibold">Configura tu contraseña</h1>
        <form className="space-y-4" onSubmit={async (event) => {
          event.preventDefault();
          if (saving) return;
          setSaving(true);
          setError('');
          try {
            const { error: failure } = await getSupabase().auth.updateUser({ password });
            if (failure) throw failure;
            navigate(destino, { replace: true });
          } catch (failure) {
            setError((failure as Error).message);
          } finally {
            setSaving(false);
          }
        }}>
          <label className="grid gap-2">Contraseña nueva
            <input className="rounded-lg border border-outline-variant p-2" type="password"
              autoComplete="new-password" required minLength={8} value={password}
              onChange={(event) => setPassword(event.target.value)} />
          </label>
          {error && <p role="alert">{error}</p>}
          <button className="rounded-lg bg-primary px-4 py-2 text-on-primary" disabled={saving}>
            {saving ? 'Guardando…' : 'Guardar contraseña'}
          </button>
        </form>
      </main>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-surface">
      <div className="flex flex-col items-center gap-space-sm">
        <div className="w-8 h-8 border-2 border-secondary border-t-transparent rounded-full animate-spin"></div>
        <span className="font-body-sm text-on-surface-variant">
          Completando inicio de sesión...
        </span>
      </div>
    </div>
  );
}
