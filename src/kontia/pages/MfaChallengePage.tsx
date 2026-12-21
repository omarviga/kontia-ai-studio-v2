import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
export function MfaChallengePage() {
  const { session, refreshMfa, signOut } = useAuth();
  const navigate = useNavigate();
  const [factorId, setFactorId] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!session) { navigate('/login', { replace: true }); return; }
    let active = true;
    void getSupabase().auth.mfa.listFactors()
      .then(({ data, error: err }) => {
        if (!active) return;
        if (err) { setError('No se pudo verificar tu segundo factor. Intenta de nuevo.'); return; }
        const factor = data?.all?.find((f) => f.status === 'verified' && f.factor_type === 'totp');
        if (factor) setFactorId(factor.id); else navigate('/', { replace: true });
      })
      .catch(() => {
        if (active) setError('No se pudo verificar tu segundo factor. Intenta de nuevo.');
      });
    return () => { active = false; };
  }, [session, navigate]);
  const verificar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factorId) return;
    setError(null); setLoading(true);
    try {
      const { error: err } = await getSupabase().auth.mfa.challengeAndVerify({ factorId, code: code.trim() });
      if (err) throw err;
      await refreshMfa();
      navigate('/', { replace: true });
    } catch (err) { setError((err as Error).message); }
    finally { setLoading(false); }
  };
  const cerrarSesion = async () => {
    await signOut();
    navigate('/login', { replace: true });
  };
  return (<main className="mx-auto mt-20 max-w-md rounded-xl border border-outline-variant bg-surface-container-lowest p-6"><h1 className="text-xl font-semibold">Verificación en dos pasos</h1><p className="mt-2 text-sm text-on-surface-variant">Ingresa el código de tu aplicación autenticadora.</p><form className="mt-4 space-y-3" onSubmit={(e) => void verificar(e)}><input className="w-full rounded-lg border border-outline-variant p-3 text-center text-xl tracking-[0.4em]" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus /><button type="submit" className="w-full rounded-lg bg-primary p-2 text-on-primary disabled:opacity-50" disabled={loading || !factorId || code.length !== 6}>{loading ? 'Verificando…' : 'Verificar'}</button></form>{error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}<button type="button" className="mt-4 text-xs underline" onClick={() => void cerrarSesion()}>Cerrar sesión</button></main>);
}
