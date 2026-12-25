// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Conexión con el SAT por RFC + contraseña (CIEC)
 * ---------------------------------------------------------------------------
 * Permite autenticarse contra el SAT **desde la interfaz**, sin terminal.
 *
 * El navegador llama a un API local (`/api/sat/ciec/*`) que monta el servidor de
 * desarrollo. Ese proxy es necesario porque el SAT:
 *   · no envía cabeceras CORS, así que `fetch` desde la página falla;
 *   · usa DH de 1024 bits y no publica certificados intermedios, así que el
 *     navegador ni siquiera completa el handshake TLS.
 *
 * El captcha se muestra como imagen y se resuelve escribiéndolo. Un solo captcha
 * por conexión: después la sesión se reutiliza.
 *
 * ALCANCE: el API sólo existe con `npm run dev`. Si se abre el build estático sin
 * el servidor de desarrollo, la página lo dice en lugar de fallar en silencio.
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/kontia/contexts/AuthContext';

interface EstadoCaptcha {
  sessionId: string;
  captcha: string;
}

interface Exploracion {
  portal: { url: string; titulo: string; autenticada: boolean; enlaces: unknown[]; formularios: unknown[] };
  relacionadas: Array<{ url: string; status: number; titulo: string }>;
  archivo: string;
}

type Fase = 'datos' | 'captcha' | 'listo';

export function CiecConnectionPage() {
  const { activeLegalEntity } = useAuth();
  const [rfc, setRfc] = useState(() => activeLegalEntity?.rfc ?? '');
  const [password, setPassword] = useState('');
  const [captchaTexto, setCaptchaTexto] = useState('');

  useEffect(() => {
    if (activeLegalEntity?.rfc) {
      setRfc((prev) => (prev.trim() ? prev : activeLegalEntity.rfc));
    }
  }, [activeLegalEntity?.rfc]);

  const [fase, setFase] = useState<Fase>('datos');
  const [estado, setEstado] = useState<EstadoCaptcha | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  // Sesión ya autenticada (sólo cookies en el servidor; aquí sólo el identificador).
  const [sesionAutenticada, setSesionAutenticada] = useState<string | null>(null);
  const [exploracion, setExploracion] = useState<Exploracion | null>(null);
  const [explorando, setExplorando] = useState(false);

  const rfcNormalizado = rfc.trim().toUpperCase();

  /** Llama al API local y traduce los errores a algo legible. */
  const llamar = useCallback(
    async (ruta: string, cuerpo: Record<string, unknown>) => {
      let respuesta: Response;
      try {
        respuesta = await fetch(`/api/sat/ciec/${ruta}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cuerpo),
        });
      } catch {
        throw new Error(
          'No se pudo contactar al servidor local. Esta función necesita `npm run dev` ' +
            'en ejecución: el proxy no existe en un build estático.'
        );
      }

      const datos = (await respuesta.json().catch(() => ({}))) as Record<string, unknown>;
      if (!respuesta.ok) {
        throw new Error(
          typeof datos.error === 'string'
            ? datos.error
            : `El servidor respondió ${respuesta.status}.`
        );
      }
      return datos;
    },
    []
  );

  const pedirCaptcha = async () => {
    setError(null);
    setAviso(null);
    if (!rfcNormalizado) {
      setError('Escribe el RFC.');
      return;
    }
    if (!password) {
      setError('Escribe la contraseña.');
      return;
    }
    setCargando(true);
    try {
      const datos = await llamar('iniciar', { rfc: rfcNormalizado, password });
      setEstado({
        sessionId: String(datos.sessionId),
        captcha: String(datos.captcha),
      });
      setCaptchaTexto('');
      setFase('captcha');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCargando(false);
    }
  };

  const conectar = async () => {
    if (!estado) return;
    setError(null);
    setAviso(null);
    if (!captchaTexto.trim()) {
      setError('Escribe el texto del captcha.');
      return;
    }
    setCargando(true);
    try {
      const datos = await llamar('verificar', {
        sessionId: estado.sessionId,
        captcha: captchaTexto.trim(),
      });

      if (datos.exito === true) {
        setFase('listo');
        setPassword('');
        setCaptchaTexto('');
        setEstado(null);
        // Las cookies se quedan en el servidor: aquí sólo se guarda el identificador.
        setSesionAutenticada(
          typeof datos.sesionAutenticada === 'string' ? datos.sesionAutenticada : null
        );
        setAviso(String(datos.mensaje ?? 'Sesión iniciada en el SAT.'));
        return;
      }

      const mensaje = String(datos.mensaje ?? 'El SAT rechazó el intento.');

      // Captcha rechazado: el servidor ya trae una imagen nueva, así que se puede
      // reintentar sin volver a teclear la contraseña.
      if (datos.captchaInvalido === true && typeof datos.captchaNuevo === 'string') {
        setEstado({ sessionId: estado.sessionId, captcha: datos.captchaNuevo });
        setCaptchaTexto('');
        setAviso(mensaje);
        return;
      }

      // Credenciales incorrectas: no se puede reintentar con los mismos datos.
      if (datos.credencialesInvalidas === true) {
        setFase('datos');
        setEstado(null);
        setPassword('');
        setError(mensaje);
        return;
      }

      setAviso(mensaje);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCargando(false);
    }
  };

  const reiniciar = async () => {
    if (sesionAutenticada) {
      void llamar('salir', { sesionAutenticada }).catch(() => {});
    }
    if (estado) {
      // Se descarta la sesión y la contraseña de la memoria del servidor.
      void llamar('cancelar', { sessionId: estado.sessionId }).catch(() => {});
    }
    setFase('datos');
    setEstado(null);
    setSesionAutenticada(null);
    setExploracion(null);
    setPassword('');
    setCaptchaTexto('');
    setError(null);
    setAviso(null);
  };

  /**
   * Navega el portal con la sesión ya autenticada y registra su estructura.
   *
   * Sirve para descubrir qué formularios y rutas ofrece el portal de CFDI sin
   * adivinar: el resultado queda en `docs/_portal-exploracion.json` para revisarlo.
   */
  const explorar = async () => {
    if (!sesionAutenticada) return;
    setError(null);
    setExplorando(true);
    try {
      const datos = await llamar('explorar', { sesionAutenticada });
      setExploracion(datos as unknown as Exploracion);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExplorando(false);
    }
  };

  if (!import.meta.env.DEV) {
    return (
      <section className="max-w-2xl space-y-4">
        <h1 className="font-headline-lg font-bold">Conexión SAT por contraseña</h1>
        <p>El captcha CIEC requiere el servidor local de desarrollo. Para solicitar la descarga de XML en esta aplicación, usa la e.firma del contribuyente.</p>
        <Link className="font-semibold text-secondary underline" to="/configuracion/conexiones">
          Configurar e.firma
        </Link>
      </section>
    );
  }

  return (
    <div className="max-w-2xl">
      <h1 className="font-headline-lg font-bold tracking-tight">Conexiones API</h1>
      <p className="font-body-sm text-on-surface-variant mt-1">
        Conecta con el SAT usando el RFC y la contraseña del contribuyente (antes
        CIEC). No hace falta e.firma.
      </p>

      {fase === 'listo' && (
        <div className="mt-6 p-space-md rounded-xl bg-emerald-950/40 border border-emerald-800">
          <p className="font-body-sm text-emerald-100">
            <strong className="font-semibold">Conectado.</strong> {aviso}
          </p>
          <p className="mt-1 font-label-xs text-emerald-200/80">
            La sesión está activa del lado del servidor. La contraseña ya se descartó:
            sólo quedan las cookies, que caducan solas.
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-space-sm">
            <button
              onClick={explorar}
              disabled={explorando}
              className="h-9 px-space-md rounded-lg bg-secondary text-on-secondary font-body-sm font-semibold disabled:opacity-50"
            >
              {explorando ? 'Explorando el portal…' : 'Explorar portal'}
            </button>
            <button
              onClick={reiniciar}
              className="h-9 px-space-md rounded-lg bg-surface-container-low border border-outline-variant font-body-sm"
            >
              Desconectar
            </button>
          </div>

          {exploracion && (
            <div className="mt-4 p-space-sm rounded-lg bg-slate-900/40 border border-emerald-900">
              <p className="font-body-sm text-emerald-100">
                Portal: <strong>{exploracion.portal.titulo || '(sin título)'}</strong>
                {exploracion.portal.autenticada ? ' · autenticado' : ' · NO autenticado'}
              </p>
              <p className="mt-1 font-label-xs text-emerald-200/80">
                {exploracion.portal.enlaces.length} enlace(s) y{' '}
                {exploracion.portal.formularios.length} formulario(s) en la portada ·{' '}
                {exploracion.relacionadas.length} página(s) relacionada(s)
              </p>
              <ul className="mt-2 space-y-1">
                {exploracion.relacionadas.map((p, i) => (
                  <li key={i} className="font-label-xs text-emerald-200/70 truncate">
                    [{p.status}] {p.titulo || p.url}
                  </li>
                ))}
              </ul>
              <p className="mt-2 font-label-xs text-emerald-200/60 break-all">
                Detalle guardado en: {exploracion.archivo}
              </p>
            </div>
          )}
        </div>
      )}

      {fase !== 'listo' && (
        <div className="mt-6 p-space-lg rounded-xl bg-surface-container-low border border-outline-variant">
          {/* Datos del contribuyente */}
          <div className="grid gap-space-md sm:grid-cols-2">
            <label className="block">
              <span className="font-label-xs text-on-surface-variant">RFC</span>
              <input
                value={rfc}
                onChange={(e) => setRfc(e.target.value.toUpperCase())}
                onBlur={() => setRfc((v) => v.trim().toUpperCase())}
                placeholder="AAA010101AAA"
                maxLength={13}
                autoComplete="off"
                disabled={fase === 'captcha' || cargando}
                className="mt-1 w-full h-9 px-space-sm rounded-lg bg-surface-container border border-outline-variant font-body-sm focus:outline-none focus:ring-1 focus:ring-secondary disabled:opacity-60"
              />
            </label>
            <label className="block">
              <span className="font-label-xs text-on-surface-variant">Contraseña (CIEC)</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                autoComplete="off"
                disabled={fase === 'captcha' || cargando}
                className="mt-1 w-full h-9 px-space-sm rounded-lg bg-surface-container border border-outline-variant font-body-sm focus:outline-none focus:ring-1 focus:ring-secondary disabled:opacity-60"
              />
            </label>
          </div>

          {fase === 'datos' && (
            <button
              onClick={pedirCaptcha}
              disabled={cargando || !rfcNormalizado || !password}
              className="mt-4 h-9 px-space-md rounded-lg bg-secondary text-on-secondary font-body-sm font-semibold disabled:opacity-50"
            >
              {cargando ? 'Conectando con el SAT…' : 'Obtener captcha'}
            </button>
          )}

          {/* Captcha */}
          {fase === 'captcha' && estado && (
            <div className="mt-5 pt-space-md border-t border-outline-variant">
              <p className="font-body-sm text-on-surface-variant">
                Escribe los caracteres de la imagen. Si no se lee, pide otra.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-space-md">
                <img
                  src={estado.captcha}
                  alt="Captcha del SAT"
                  width={160}
                  height={60}
                  className="rounded-lg border border-outline-variant bg-white p-1"
                  style={{ imageRendering: 'pixelated' }}
                />
                <input
                  value={captchaTexto}
                  onChange={(e) => setCaptchaTexto(e.target.value.toUpperCase())}
                  placeholder="Texto del captcha"
                  maxLength={16}
                  autoComplete="off"
                  autoFocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void conectar();
                  }}
                  className="h-9 px-space-sm w-48 rounded-lg bg-surface-container border border-outline-variant font-mono text-base tracking-widest focus:outline-none focus:ring-1 focus:ring-secondary"
                />
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-space-sm">
                <button
                  onClick={conectar}
                  disabled={cargando || !captchaTexto.trim()}
                  className="h-9 px-space-md rounded-lg bg-secondary text-on-secondary font-body-sm font-semibold disabled:opacity-50"
                >
                  {cargando ? 'Verificando…' : 'Conectar'}
                </button>
                <button
                  onClick={pedirCaptcha}
                  disabled={cargando}
                  className="h-9 px-space-md rounded-lg bg-surface-container border border-outline-variant font-body-sm disabled:opacity-50"
                >
                  Otra imagen
                </button>
                <button
                  onClick={reiniciar}
                  disabled={cargando}
                  className="h-9 px-space-md rounded-lg font-body-sm text-on-surface-variant underline"
                >
                  Cambiar datos
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="mt-4 p-space-sm rounded-lg bg-rose-950/40 border border-rose-800">
              <p className="font-body-sm text-rose-200">{error}</p>
            </div>
          )}
          {aviso && !error && (
            <div className="mt-4 p-space-sm rounded-lg bg-amber-950/30 border border-amber-800">
              <p className="font-body-sm text-amber-100">{aviso}</p>
            </div>
          )}

          <p className="mt-5 font-label-xs text-on-surface-variant">
            La contraseña se usa sólo en la memoria del servidor local y se descarta
            al terminar. No se guarda en disco ni se envía al navegador.
          </p>
        </div>
      )}
    </div>
  );
}
