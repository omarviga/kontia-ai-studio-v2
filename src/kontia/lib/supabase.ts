// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Cliente único de Supabase (navegador)
 * ---------------------------------------------------------------------------
 * Fuente canónica de verdad para el cliente Supabase del frontend.
 * Todas las importaciones del proyecto deben apuntar a este archivo:
 *
 *     import { supabase } from '@/kontia/lib/supabase';   // alias raíz  (@ -> ./)
 *     import { supabase } from '../lib/supabase';      // relativo desde src/*
 *
 * Nombres de variables de entorno aceptados (`.env.local`).
 * Vite sólo expone al navegador las variables con prefijo VITE_.
 *
 *  1. VITE_SUPABASE_URL                (obligatoria) URL del proyecto
 *  2. VITE_SUPABASE_PUBLISHABLE_KEY    (preferida)   formato sb_publishable_...
 *  3. VITE_SUPABASE_ANON_KEY           (compatibilidad) JWT anon legacy
 *
 * El nombre puede venir de cualquiera de las dos variantes de clave para que el
 * proyecto funcione tanto con llaves nuevas como con el JWT anon clásico.
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/** Lee una variable de entorno de Vite tolerando espacios y comillas accidentales. */
function readEnv(...candidates: Array<string | undefined>): string | undefined {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const value = candidate.trim().replace(/^["']|["']$/g, '');
    if (value.length > 0) return value;
  }
  return undefined;
}

/**
 * Variables de entorno, con acceso defensivo.
 *
 * Tensión que hay que resolver aquí:
 *
 *  - Vite sustituye **estáticamente** `import.meta.env.VITE_X` por el literal.
 *    Un acceso dinámico (`import.meta.env[nombre]`) impide esa sustitución y
 *    rompe el build.
 *  - Bajo `tsx`/Node `import.meta.env` **no existe**, así que un acceso estático
 *    `import.meta.env.VITE_X` lanza `TypeError: Cannot read properties of
 *    undefined`. Eso impedía ejercitar los servicios con pruebas de línea de
 *    comandos (por ejemplo el pipeline de CFDI).
 *
 * Solución: guardar `import.meta.env` en una variable —Vite la sustituye por el
 * objeto de entorno completo— y acceder a sus propiedades con guarda. En Node la
 * variable es `undefined`, la guarda la ignora y se cae a `process.env`.
 *
 * En el navegador el comportamiento es idéntico al de antes.
 */
const VITE_ENV: Record<string, string | undefined> | undefined = import.meta.env;

function envVar(estatico: string | undefined, nombre: string): string | undefined {
  if (typeof estatico === 'string' && estatico.length > 0) return estatico;
  return typeof process !== 'undefined' ? process.env[nombre] : undefined;
}

export const SUPABASE_URL = readEnv(
  envVar(VITE_ENV?.VITE_SUPABASE_URL, 'VITE_SUPABASE_URL'),
  envVar(VITE_ENV?.VITE_PUBLIC_SUPABASE_URL, 'VITE_PUBLIC_SUPABASE_URL')
);

/** Clave pública del cliente. Nunca debe ser la service_role (esa va sólo en backend). */
export const SUPABASE_PUBLISHABLE_KEY = readEnv(
  envVar(VITE_ENV?.VITE_SUPABASE_PUBLISHABLE_KEY, 'VITE_SUPABASE_PUBLISHABLE_KEY'),
  envVar(VITE_ENV?.VITE_SUPABASE_ANON_KEY, 'VITE_SUPABASE_ANON_KEY'),
  envVar(VITE_ENV?.VITE_SUPABASE_KEY, 'VITE_SUPABASE_KEY')
);

/** Variable que realmente aportó la clave; útil para diagnóstico en pantalla. */
export const SUPABASE_KEY_SOURCE: 'VITE_SUPABASE_PUBLISHABLE_KEY' | 'VITE_SUPABASE_ANON_KEY' | 'VITE_SUPABASE_KEY' | null =
  envVar(VITE_ENV?.VITE_SUPABASE_PUBLISHABLE_KEY, 'VITE_SUPABASE_PUBLISHABLE_KEY')
    ? 'VITE_SUPABASE_PUBLISHABLE_KEY'
    : envVar(VITE_ENV?.VITE_SUPABASE_ANON_KEY, 'VITE_SUPABASE_ANON_KEY')
      ? 'VITE_SUPABASE_ANON_KEY'
      : envVar(VITE_ENV?.VITE_SUPABASE_KEY, 'VITE_SUPABASE_KEY')
        ? 'VITE_SUPABASE_KEY'
        : null;

/**
 * Configuración de conexión resuelta. `isConfigured` permite que la UI muestre
 * un aviso claro en lugar de romper la aplicación completa al importar el módulo.
 */
export const supabaseConfig = {
  url: SUPABASE_URL,
  isConfigured: Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY),
  missing: [
    ...(SUPABASE_URL ? [] : ['VITE_SUPABASE_URL']),
    ...(SUPABASE_PUBLISHABLE_KEY ? [] : ['VITE_SUPABASE_PUBLISHABLE_KEY (o VITE_SUPABASE_ANON_KEY)']),
  ],
} as const;

/** Error de configuración con mensaje accionable en español. */
export class SupabaseConfigError extends Error {
  constructor(missing: string[]) {
    super(
      `Configuración de Supabase incompleta. Falta: ${missing.join(', ')}. ` +
        'Define estas variables en `.env.local` y reinicia el servidor de Vite.'
    );
    this.name = 'SupabaseConfigError';
  }
}

/**
 * Cliente Supabase perezoso (lazy). Si las variables no están definidas, la
 * aplicación sigue cargando y el error se produce sólo al intentar usar la BD.
 */
let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (client) return client;
  if (!supabaseConfig.isConfigured) {
    throw new SupabaseConfigError([...supabaseConfig.missing]);
  }
  client = createClient(SUPABASE_URL as string, SUPABASE_PUBLISHABLE_KEY as string, {
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
    },
  });
  return client;
}

/**
 * Cliente listo para usar. `supabase.auth` y `supabase.from(...)` están
 * disponibles; el error de configuración se evalúa en el primer acceso.
 */
export const supabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, property, receiver) {
    return Reflect.get(getSupabase(), property, receiver);
  },
  has(_target, property) {
    return property in getSupabase();
  },
});

/* ------------------------------------------------------------------ */
/* Helpers de sesión y multi-tenant                                    */
/* ------------------------------------------------------------------ */

/** Usuario autenticado actual, o `null` si no hay sesión válida. */
export async function getCurrentUser() {
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error) return null;
  return user;
}

/** Verifica que el usuario autenticado tenga membresía activa en la organización. */
export async function isMemberOf(organizationId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('memberships')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle();

  if (error) return false;
  return Boolean(data);
}

/** Organizaciones a las que pertenece el usuario autenticado. */
export async function getMyOrganizations() {
  const user = await getCurrentUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from('memberships')
    .select('id, organization_id, role, status, organizations(id, name, plan_tier)')
    .eq('user_id', user.id)
    .eq('status', 'active');

  if (error) return [];
  return data ?? [];
}

/** Cierra la sesión activa. */
export async function signOut() {
  return supabase.auth.signOut();
}
