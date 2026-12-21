-- ============================================================================
-- KONTIA — Migración 0017: lectura de credenciales por función security definer
-- ----------------------------------------------------------------------------
-- Aplicar después de 0016. Idempotente.
--
-- QUÉ RESUELVE
--
-- El pendiente que quedó abierto en 0016: un owner/admin podía leer las 6
-- columnas cifradas (`ciec_encrypted`, `fiel_key_encrypted`, ...) con un `select`
-- directo sobre la tabla. El cifrado era la única barrera.
--
-- POR QUÉ LAS DOS VÍAS ANTERIORES NO SIRVEN (ambas medidas, no supuestas)
--
--   1. `revoke select (columnas seguras)` + vista `security_invoker`
--      -> PostgreSQL exige privilegio de TABLA para la vista base. La vista se
--         rompe (HTTP 403) y con ella el listado de la aplicación.
--   2. `revoke all` de tabla + vista
--      -> Igual: la vista necesita privilegio de tabla.
--
-- EL MECANISMO QUE SÍ FUNCIONA
--
-- Una función `security definer`:
--
--   · Se ejecuta con los privilegios del DUEÑO, así que puede leer la tabla
--     aunque `authenticated` no tenga `SELECT` sobre ella.
--   · Comprueba la membresía con `has_org_role(...)`, que es a su vez
--     `security definer` y por tanto captura el `auth.uid()` del LLAMANTE
--     correctamente (verificado: ambas funciones auxiliares lo son).
--   · Devuelve SOLO las columnas seguras. La lista de salida es explícita: no hay
--     forma de que una columna cifrada salga por aquí sin escribirla a mano.
--
-- Con esto se puede revocar `SELECT` de la tabla por completo, que es lo que las
-- vistas no permitían.
--
-- POR QUÉ SE ELIMINA LA VISTA `sat_credentials_safe`
--
-- Deja de ser útil: no puede funcionar sin privilegio de tabla, y con la función
-- el camino de lectura es el RPC. Mantener una vista rota es peor que no tenerla,
-- porque sugiere una ruta que ya no existe. Se documenta la sustitución.

-- ============================================================================
-- 1. La función de lectura
-- ============================================================================
-- `drop` explícito: `create or replace` NO puede cambiar el tipo de retorno
-- (`42P13: cannot change return type of existing function`). Como la primera
-- versión declaraba `fiel_expires_at` como `timestamptz` en lugar de `date`, hay
-- que eliminarla para corregirlo.
--
-- Es seguro: esta migración es la única que la define y la Edge Function la usa
-- sólo para leer. Se recrea inmediatamente abajo, en la misma transacción.
drop function if exists public.sat_credentials_list(uuid);

create or replace function public.sat_credentials_list(p_organization_id uuid)
returns table (
    id uuid,
    organization_id uuid,
    legal_entity_id uuid,
    rfc text,
    credential_type text,
    status text,
    -- `date`, NO `timestamptz`: se comprobó en information_schema. Declararlo mal
    -- produce `42804 Returned type date does not match expected type timestamp with
    -- time zone`. El error se detectó con la prueba, no al escribir la función.
    fiel_expires_at date,
    last_used_at timestamptz,
    last_validated_at timestamptz,
    consent_given_at timestamptz,
    consent_version text,
    created_by uuid,
    created_at timestamptz,
    updated_at timestamptz,
    has_ciec boolean,
    has_fiel_key boolean,
    has_fiel_password boolean
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
    -- Autorización: owner/admin de ESA organización. `has_org_role` es security
    -- definer, así que evalúa el auth.uid() del llamante, no el del dueño.
    if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
        -- Se devuelve vacío en lugar de lanzar excepción: no se filtra si la
        -- organización existe o no. La Edge Function comprueba la membresía antes
        -- y devuelve 403; aquí sólo se garantiza no devolver datos.
        return;
    end if;

    return query
    select
        c.id,
        c.organization_id,
        c.legal_entity_id,
        c.rfc,
        c.credential_type,
        c.status,
        c.fiel_expires_at,
        c.last_used_at,
        c.last_validated_at,
        c.consent_given_at,
        c.consent_version,
        c.created_by,
        c.created_at,
        c.updated_at,
        -- Los flags revelan EXISTENCIA, no contenido. Son lo que la UI muestra
        -- («¿tiene CIEC configurada?») sin exponer el ciphertext.
        (c.ciec_encrypted is not null) as has_ciec,
        (c.fiel_key_encrypted is not null) as has_fiel_key,
        (c.fiel_password_encrypted is not null) as has_fiel_password
    from public.sat_credentials c
    where c.organization_id = p_organization_id
    order by c.created_at desc;
end;
$$;

comment on function public.sat_credentials_list(uuid) is
    'Lista las credenciales SAT de una organización SIN las columnas cifradas. '
    'Sustituye a sat_credentials_safe: la vista no puede funcionar sin privilegio '
    'de tabla, y esta función permite revocarlo. Verificado en test:credentials-closure.';

-- Se revoca de PUBLIC y de anon ADEMÁS de authenticated.
--
-- PostgreSQL concede EXECUTE a PUBLIC por defecto en toda función nueva. Revocar
-- sólo de `authenticated` deja el RPC invocable por `anon` — se midió: respondía
-- HTTP 200 (con lista vacía, porque `has_org_role` falla sin sesión, pero la ruta
-- quedaba abierta y no debe estarlo).
revoke all on function public.sat_credentials_list(uuid) from public;
revoke all on function public.sat_credentials_list(uuid) from anon;
grant execute on function public.sat_credentials_list(uuid) to authenticated;


-- ============================================================================
-- 2. Retirar el acceso de lectura directo a la tabla
-- ============================================================================
-- Ahora SÍ es posible: la lectura pasa por la función, que no necesita este
-- privilegio. Es el cierre que las vistas impedían.
revoke select on public.sat_credentials from authenticated;
revoke insert, update, delete, truncate, references, trigger
    on public.sat_credentials from authenticated;

-- `anon` sigue sin nada.
revoke all on public.sat_credentials from anon;
revoke all on public.sat_credentials from public;

-- `service_role` conserva todo: la Edge Function escribe y borra con él.
grant all on public.sat_credentials to service_role;


-- ============================================================================
-- 3. Retirar la vista que queda sin uso
-- ============================================================================
-- No se puede eliminar sin más si algo la referencia; se elimina explícitamente
-- porque su ruta ya no es válida. Si en el futuro se quiere, se reconstruye sobre
-- la función.
drop view if exists public.sat_credentials_safe;


-- ============================================================================
-- Verificación (por test:credentials-closure, con ataque activo)
-- ============================================================================
-- 1. La tabla directa debe RECHAZAR toda lectura de authenticated:
--   GET /rest/v1/sat_credentials?select=id            -> 401/403
--   GET /rest/v1/sat_credentials?select=ciec_encrypted -> 401/403
--
-- 2. La función debe devolver datos SIN columnas cifradas:
--   POST /rest/v1/rpc/sat_credentials_list  {"p_organization_id": "<org>"}
--   -> 200 con 14 columnas + 3 flags; ninguna `*_encrypted` ni `*_iv`.
--
-- 3. La función NO debe devolver datos de otra organización:
--   (mismo RPC con el uuid de otra organización) -> 0 filas
--
-- 4. La Edge Function `list` debe seguir respondiendo 200.
--
-- 5. Privilegios de `authenticated` sobre la tabla: 0 (era SELECT).
--   select count(*) from information_schema.table_privileges
--    where table_schema='public' and table_name='sat_credentials'
--      and grantee='authenticated';
--   -- Esperado: 0
