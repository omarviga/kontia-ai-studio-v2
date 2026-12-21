/**
 * KONTIA — Lectura y validación del entorno (fail-closed)
 * ---------------------------------------------------------------------------
 * Fuente única de verdad para leer las variables de entorno del servidor.
 *
 * Regla de oro de producción: si falta una variable de AUTENTICACIÓN, el
 * endpoint afectado NO se sirve (503). Nunca se degrada a "funcionar sin
 * autenticar": los handlers legacy hacían exactamente eso cuando faltaba la
 * configuración de Supabase y quedaban expuestos.
 *
 * Los módulos nuevos del servidor DEBEN leer su entorno desde aquí en lugar
 * de duplicar `leerSupabaseEnv()` (hoy hay 7 copias dispersas).
 */

export interface EntornoSupabase {
  url: string;
  publishableKey: string;
  serviceRoleKey: string;
}

type Env = Record<string, string | undefined>;

/** Lee la primera variable no vacía, tolerando comillas accidentales. */
function leer(env: Env, ...nombres: string[]): string {
  for (const nombre of nombres) {
    const valor = String(env[nombre] ?? "")
      .trim()
      .replace(/^["']|["']$/g, "");
    if (valor.length > 0) return valor;
  }
  return "";
}

export function leerEntornoSupabase(env: Env = process.env): EntornoSupabase {
  return {
    url: leer(env, "SUPABASE_URL", "VITE_SUPABASE_URL"),
    publishableKey: leer(
      env,
      "SUPABASE_PUBLISHABLE_KEY",
      "VITE_SUPABASE_PUBLISHABLE_KEY",
      "VITE_SUPABASE_ANON_KEY",
    ),
    serviceRoleKey: leer(env, "SUPABASE_SERVICE_ROLE_KEY"),
  };
}

/**
 * `true` sólo cuando el servidor PUEDE verificar sesiones de usuario.
 * Sin URL o sin clave pública no hay forma de autenticar a nadie: el caller
 * debe rechazar la petición (fail-closed), no continuar.
 */
export function entornoSupabaseConfigurado(env: Env = process.env): boolean {
  const { url, publishableKey } = leerEntornoSupabase(env);
  return Boolean(url && publishableKey);
}

export interface AuditoriaEntorno {
  ok: boolean;
  errores: string[];
  advertencias: string[];
}

/**
 * Verifica el entorno de producción SIN exponer valores de secretos.
 * Útil como paso de despliegue (falla el pipeline si hay errores) y como
 * diagnóstico del endpoint de salud. Los mensajes nombran sólo la variable,
 * nunca su contenido.
 */
export function auditarEntornoProduccion(env: Env = process.env): AuditoriaEntorno {
  const errores: string[] = [];
  const advertencias: string[] = [];

  const { url, publishableKey, serviceRoleKey } = leerEntornoSupabase(env);

  if (!url) errores.push("Falta SUPABASE_URL (o VITE_SUPABASE_URL).");
  if (!publishableKey) {
    errores.push("Falta SUPABASE_PUBLISHABLE_KEY (o VITE_SUPABASE_ANON_KEY).");
  }
  if (!serviceRoleKey) {
    errores.push("Falta SUPABASE_SERVICE_ROLE_KEY (backend de evidencia y monitores SAT).");
  } else if (publishableKey && serviceRoleKey === publishableKey) {
    errores.push("SUPABASE_SERVICE_ROLE_KEY es igual a la clave pública: configuración inválida.");
  }

  const masterKey = String(env["KONTIA_MASTER_KEY"] ?? "").trim();
  if (!masterKey) {
    advertencias.push(
      "KONTIA_MASTER_KEY no definida: el cifrado de credenciales SAT queda deshabilitado.",
    );
  } else if (!/^[0-9a-f]{64}$/i.test(masterKey)) {
    errores.push("KONTIA_MASTER_KEY debe tener 64 caracteres hexadecimales (32 bytes).");
  }

  if (!String(env["LOVABLE_CRON_SECRET"] ?? "").trim()) {
    advertencias.push(
      "LOVABLE_CRON_SECRET no definida: los endpoints /cron responderán 500 (fail-closed).",
    );
  }

  return { ok: errores.length === 0, errores, advertencias };
}
