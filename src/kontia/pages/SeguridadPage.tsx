import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
type Factor = { id: string; friendly_name?: string; factor_type: string; status: string };
export function SeguridadPage() {
  const { user } = useAuth();
  const [factors, setFactors] = useState<Factor[]>([]);
  const [enroll, setEnroll] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const cargar = async () => { const { data, error: e } = await getSupabase().auth.mfa.listFactors(); if (e) { setError(e.message); return; } setFactors((data?.all ?? []) as Factor[]); };
  useEffect(() => { void cargar(); }, []);
  const iniciar = async () => {
    setError(null); setAviso(null);
    const { data, error: e } = await getSupabase().auth.mfa.enroll({ factorType: 'totp', friendlyName: 'KONTIA ' + new Date().toISOString().slice(0, 10) });
    if (e) { setError(e.message); return; }
    setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  };
  const verificar = async (ev: React.FormEvent) => {
    ev.preventDefault(); if (!enroll) return; setError(null);
    const { error: e } = await getSupabase().auth.mfa.challengeAndVerify({ factorId: enroll.id, code: code.trim() });
    if (e) { setError(e.message); return; }
    setAviso('MFA activado correctamente.'); setEnroll(null); setCode(''); await cargar();
  };
  const eliminar = async (id: string) => { setError(null); const { error: e } = await getSupabase().auth.mfa.unenroll({ factorId: id }); if (e) { setError(e.message); return; } setAviso('Factor eliminado.'); await cargar(); };
  return (<main className="mx-auto max-w-3xl space-y-5 p-6"><header><h1 className="text-2xl font-bold">Seguridad</h1><p className="mt-1 text-sm text-on-surface-variant">Autenticación en dos pasos (TOTP). Al activarla, las próximas sesiones pedirán el código.</p></header>{error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}{aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}<section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><h2 className="font-semibold">Factores</h2><ul className="mt-2 space-y-2 text-sm">{factors.map((f) => <li key={f.id} className="flex items-center justify-between gap-2 rounded border border-outline-variant p-2"><span>{f.friendly_name || f.id} · {f.status}</span>{f.status === 'verified' && <button type="button" className="rounded border border-outline-variant px-3 py-1 text-xs" onClick={() => void eliminar(f.id)}>Eliminar</button>}</li>)}{factors.length === 0 && <li className="text-on-surface-variant">Sin factores MFA.</li>}</ul>{!enroll && <button type="button" className="mt-3 rounded-lg bg-primary px-4 py-2 text-sm text-on-primary" disabled={!user} onClick={() => void iniciar()}>Activar TOTP</button>}</section>{enroll && <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><h2 className="font-semibold">Escanea el código</h2><div className="mt-3 size-48 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: enroll.qr }} /><p className="mt-2 break-all font-mono text-xs">{enroll.secret}</p><form className="mt-3 flex gap-2" onSubmit={(e) => void verificar(e)}><input className="rounded-lg border border-outline-variant p-2 text-center tracking-widest" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="000000" /><button type="submit" className="rounded-lg bg-primary px-4 py-2 text-sm text-on-primary" disabled={code.length !== 6}>Confirmar</button></form></section>}</main>);
}
