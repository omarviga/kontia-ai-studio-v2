import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Layers3, Lock, ShieldCheck } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';

/**
 * Auth privada del administrador KONTIA (CRM comercial).
 * ---------------------------------------------------------------------------
 * Página de acceso restringido al claim `kontia_admin`: mismo formulario de
 * email/contraseña y misma vía de Google que el login general, pero su destino
 * tras autenticarse es el panel privado (`/panel`). Los invitados del CRM (los
 * prospectos que se registran) nunca entran por aquí: el alta de prospectos se
 * hace desde el propio panel con la prueba de días.
 */
export function AuthPage() {
  const { signIn, signInWithGoogle, configError } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recuperacion, setRecuperacion] = useState<string | null>(null);
  const [enviandoRecuperacion, setEnviandoRecuperacion] = useState(false);

  async function enviarRecuperacion() {
    const address = email.trim();
    setError(null);
    setRecuperacion(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError('Escribe tu correo electrónico para recibir el enlace.');
      return;
    }
    setEnviandoRecuperacion(true);
    try {
      const { error: fallo } = await getSupabase().auth.resetPasswordForEmail(address, {
        redirectTo: new URL('/auth/callback?setup=1', window.location.origin).href,
      });
      if (fallo) throw fallo;
      setRecuperacion('Si existe una cuenta con ese correo, recibirás un enlace para configurar tu contraseña.');
    } catch {
      setError('No se pudo solicitar el enlace. Intenta de nuevo en unos minutos.');
    } finally {
      setEnviandoRecuperacion(false);
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setCargando(true);
    const { error: fallo } = await signIn(email.trim(), password);
    setCargando(false);
    if (fallo) {
      setError(
        fallo.message === 'Invalid login credentials'
          ? 'Credenciales incorrectas. Verifica tu email y contraseña.'
          : fallo.message === 'Email not confirmed'
            ? 'Tu correo aún no está confirmado. Revisa tu bandeja o confírmalo en Supabase.'
            : fallo.message
      );
      return;
    }
    // `destino` no puede calcularse en el render previo: en ese momento `user`
    // todavía es null y un admin terminaría en `/`. Se consulta el usuario ya
    // autenticado para resolver el rol con datos frescos.
    const { data } = await getSupabase().auth.getUser();
    const esAdmin = Boolean(
      (data.user?.app_metadata as { kontia_admin?: boolean } | undefined)?.kontia_admin
    );
    navigate(esAdmin ? '/panel' : '/', { replace: true });
  };

  const handleGoogle = async () => {
    setError(null);
    const { error: fallo } = await signInWithGoogle();
    if (fallo) setError(fallo.message);
  };

  const inputClass =
    'h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-md text-on-surface outline-none transition-all placeholder:text-on-surface-variant/60 focus:border-secondary focus:ring-[3px] focus:ring-secondary/15';

  return (
    <div className="min-h-screen bg-surface lg:grid lg:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)]">
      {/* Panel de marca */}
      <aside className="relative hidden overflow-hidden bg-primary px-12 py-12 text-white lg:flex lg:flex-col">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -left-24 top-1/3 size-[420px] rounded-full bg-secondary/25 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-20 -top-24 size-[360px] rounded-full bg-[#2b6478]/40 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.06]"
          style={{
            backgroundImage:
              'linear-gradient(to right, #fff 1px, transparent 1px), linear-gradient(to bottom, #fff 1px, transparent 1px)',
            backgroundSize: '48px 48px',
          }}
        />

        <div className="relative flex items-center gap-3">
          <span className="grid size-10 place-items-center rounded-xl bg-white/10 ring-1 ring-white/15">
            <Layers3 size={22} />
          </span>
          <div>
            <p className="text-[26px] font-bold leading-none tracking-[-0.04em]">
              kontia<span className="text-[#5fd0c2]">.</span>
            </p>
            <p className="mt-1.5 text-[9.5px] font-semibold uppercase tracking-[0.18em] text-white/55">
              Administración
            </p>
          </div>
        </div>

        <div className="relative my-auto max-w-[30rem] py-14">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#7fd7cb]">
            Panel privado
          </p>
          <h1 className="mt-4 text-[34px] font-bold leading-[1.15] tracking-[-0.03em]">
            Acceso restringido al CRM de clientes.
          </h1>
          <p className="mt-4 max-w-[28rem] text-[13.5px] leading-relaxed text-white/70">
            Sólo cuentas con el rol de administrador de KONTIA pueden gestionar prospectos,
            pruebas y conversiones. El resto de usuarios entra al workspace habitual.
          </p>

          <ul className="mt-9 space-y-4">
            {
              [
                {
                  icon: ShieldCheck,
                  title: 'Solo personal autorizado',
                  detail: 'El claim `kontia_admin` abre esta consola y ninguna otra.',
                },
                {
                  icon: Layers3,
                  title: 'Pruebas y conversiones',
                  detail: 'Alta de prospectos, días de prueba y seguimiento comercial.',
                },
              ].map(({ icon: Icon, title, detail }) => (
                <li key={title} className="flex items-start gap-3">
                  <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-white/10 text-[#7fd7cb] ring-1 ring-white/10">
                    <Icon size={15} />
                  </span>
                  <div>
                    <p className="text-[12.5px] font-semibold text-white">{title}</p>
                    <p className="mt-0.5 text-[11.5px] leading-relaxed text-white/55">{detail}</p>
                  </div>
                </li>
              ))
            }
          </ul>
        </div>

        <div className="relative flex items-center gap-2 text-[10.5px] text-white/40">
          <Lock size={12} />
          <span>Acceso por rol y organización</span>
        </div>
      </aside>

      {/* Formulario */}
      <main className="flex min-h-screen items-center justify-center px-5 py-10 sm:px-8">
        <div className="w-full max-w-[400px]">
          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <span className="grid size-10 place-items-center rounded-xl bg-primary text-white">
              <Layers3 size={21} />
            </span>
            <div>
              <p className="text-[24px] font-bold leading-none tracking-[-0.04em] text-primary">
                kontia<span className="text-secondary">.</span>
              </p>
              <p className="mt-1 text-[9.5px] font-semibold uppercase tracking-[0.18em] text-on-surface-variant">
                Administración
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-outline-variant bg-surface-container-lowest p-6 shadow-raised sm:p-7">
            <div>
              <h2 className="font-headline-md text-on-surface">Acceso privado</h2>
              <p className="mt-1 font-body-sm text-on-surface-variant">
                Ingresa con la cuenta de administrador de KONTIA.
              </p>
            </div>

            {configError && (
              <div className="mt-5 rounded-lg border border-error/25 bg-error-container px-3 py-2.5">
                <p className="font-body-sm text-on-error-container">{configError}</p>
              </div>
            )}

            {error && (
              <div className="mt-5 rounded-lg border border-error/25 bg-error-container px-3 py-2.5" role="alert">
                <p className="font-body-sm text-on-error-container">{error}</p>
              </div>
            )}

            <form onSubmit={(event) => void handleSubmit(event)} className="mt-6 space-y-4">
              <div>
                <label className="mb-1.5 block font-label-xs font-medium text-on-surface-variant" htmlFor="email">
                  Correo electrónico
                </label>
                <input
                  id="email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  autoComplete="email"
                  className={inputClass}
                  placeholder="admin@kontia.mx"
                />
              </div>

              <div>
                <label className="mb-1.5 block font-label-xs font-medium text-on-surface-variant" htmlFor="password">
                  Contraseña
                </label>
                <input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                  autoComplete="current-password"
                  className={inputClass}
                  placeholder="••••••••••••"
                />
              </div>

              <button
                type="submit"
                disabled={cargando || Boolean(configError)}
                className="group inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary font-label-md font-semibold text-white transition-colors hover:bg-[#123347] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-secondary/40 focus-visible:ring-offset-2 disabled:opacity-50"
              >
                {cargando ? 'Ingresando…' : 'Ingresar al panel'}
                {!cargando && <ArrowRight size={15} className="transition-transform group-hover:translate-x-0.5" aria-hidden="true" />}
              </button>

              <div className="relative my-6">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-outline-variant" />
                </div>
                <div className="relative flex justify-center">
                  <span className="bg-surface-container-lowest px-2.5 font-label-xs uppercase tracking-[0.08em] text-on-surface-variant">
                    O continúa con
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleGoogle()}
                disabled={Boolean(configError)}
                className="inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-lg border border-outline-variant bg-surface-container-lowest font-label-md font-semibold text-on-surface transition-colors hover:bg-surface-container-low disabled:opacity-50"
              >
                <svg className="size-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                </svg>
                Continuar con Google
              </button>

              <button
                type="button"
                onClick={() => void enviarRecuperacion()}
                disabled={enviandoRecuperacion || Boolean(configError)}
                className="text-sm font-semibold text-secondary hover:underline disabled:opacity-50"
              >
                {enviandoRecuperacion ? 'Solicitando enlace…' : 'Crear o restablecer mi contraseña'}
              </button>
              {recuperacion && <p role="status" className="text-sm text-on-surface-variant">{recuperacion}</p>}

              <p className="text-center font-body-sm text-on-surface-variant">
                ¿No tienes cuenta? Contacta a tu administrador.
              </p>
            </form>
          </div>

          <p className="mt-6 text-center font-body-sm text-on-surface-variant">
            <a href="/" className="font-semibold text-secondary hover:underline">Volver al inicio</a>
          </p>
        </div>
      </main>
    </div>
  );
}
