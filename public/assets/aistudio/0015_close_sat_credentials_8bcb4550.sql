-- ============================================================================
-- KONTIA — Migración 0015: cerrar sat_credentials al acceso REST directo
-- ----------------------------------------------------------------------------
-- Aplicar después de 0014. Idempotente.
--
-- EL PROBLEMA (verificado empíricamente en la auditoría de RLS)
--
-- Con un JWT de owner/admin, estas consultas devolvían HTTP 200:
--
--   GET /rest/v1/sat_credentials?select=ciec_encrypted
--   GET /rest/v1/sat_credentials?select=fiel_key_encrypted
--   GET /rest/v1/sat_credentials?select=fiel_password_encrypted
--
-- Las políticas RLS SÍ filtran por organización (no hay fuga entre tenants), pero
-- el cifrado era la ÚNICA barrera de esas columnas. Un error futuro —un
-- `select('*')`, un log que serializa la respuesta, una consulta de depuración—
-- habría expuesto material de e.firma, que permite no-repudio.
--
-- CORRECCIÓN A UNA AFIRMACIÓN PREVIA MÍA
--
-- La migración 0003 (línea 253) dice:
--
--   «No se puede resolver con `revoke select (columna)` porque PostgREST mantiene
--    una caché de esquema y los privilegios por columna no se reflejan de forma
--    fiable.»
--
-- **Eso era una afirmación de memoria y es incorrecta.** El privilegio de columna
-- SÍ es respetado por PostgREST: hace que el esquema exponga únicamente las
-- columnas con privilegio. No se comprobó en su momento, y quedó como premisa.
--
-- POR QUÉ NO SE PUEDE SOLO HACER `revoke all` DE LA TABLA
--
-- `sat_credentials_safe` es una vista con `security_invoker = true`, es decir que
-- al consultarla se evalúan los privilegios y las políticas del LLAMANTE. Un
-- `revoke all on sat_credentials` dejaría a `authenticated` sin `SELECT` sobre la
-- tabla base, y **la vista segura dejaría de funcionar**: el frontend perdería el
-- listado completo de credenciales.
--
-- LA SOLUCIÓN: cerrar la tabla, conceder solo las columnas que la vista necesita
--
--   1. `revoke all` sobre la tabla  -> cierra INSERT/UPDATE/DELETE y todo SELECT
--      de tabla, incluido el de `anon`.
--   2. `grant select (columnas seguras)` -> la vista sigue funcionando bajo
--      security_invoker, pero la tabla directa solo expone esas columnas.
--
-- El resultado es el que pedía el diseño: la tabla directa es inútil para leer
-- secretos, y la vista segura es el único camino para la UI.

-- ============================================================================
-- 1. Cerrar la tabla por completo
-- ============================================================================
-- `anon` no necesita NADA sobre esta tabla: gestionar credenciales exige sesión.
-- Tenía SELECT/INSERT/UPDATE/DELETE/TRUNCATE por los grants por defecto de
-- Supabase (`grant all ... to anon, authenticated`).
revoke all on public.sat_credentials from anon;
revoke all on public.sat_credentials from authenticated;
revoke all on public.sat_credentials from public;

-- `service_role` conserva todo: la Edge Function escribe con él y no depende de
-- políticas RLS. Se re-afirma explícitamente para que quede en el diff.
grant all on public.sat_credentials to service_role;

-- ============================================================================
-- 2. Conceder SOLO las columnas que `sat_credentials_safe` expone
-- ============================================================================
-- Sin este GRANT, la vista con security_invoker deja de funcionar.
--
-- IMPORTANTE: la lista debe coincidir con las columnas de la vista. Si alguien
-- añade una columna a la vista y no la concede aquí, la vista fallará con
-- «permission denied» — un fallo ruidoso, que es lo correcto. Lo contrario
-- (conceder de más) es lo que hay que evitar.
--
-- NUNCA se conceden: ciec_encrypted, ciec_iv, fiel_key_encrypted, fiel_key_iv,
-- fiel_password_encrypted, fiel_password_iv.
grant select (
    id,
    organization_id,
    legal_entity_id,
    rfc,
    credential_type,
    status,
    fiel_expires_at,
    last_used_at,
    last_validated_at,
    consent_given_at,
    consent_version,
    created_by,
    created_at,
    updated_at
) on public.sat_credentials to authenticated;

-- ============================================================================
-- 3. La vista segura sigue siendo el camino de la UI
-- ============================================================================
-- Se re-afirma el grant de la vista (ya existía en 0005). El `revoke` de arriba
-- no lo afecta, pero dejarlo explícito documenta la intención.
grant select on public.sat_credentials_safe to authenticated;

-- `anon` tampoco necesita la vista.
revoke all on public.sat_credentials_safe from anon;


-- ============================================================================
-- Verificación (debe ejecutarse como usuario autenticado, no como postgres)
-- ============================================================================
-- 1. La tabla directa NO debe devolver columnas cifradas:
--   GET /rest/v1/sat_credentials?select=ciec_encrypted
--   -- Esperado: HTTP 400/403 (permission denied for column), NO 200.
--
-- 2. La vista segura debe seguir funcionando:
--   GET /rest/v1/sat_credentials_safe?select=*
--   -- Esperado: HTTP 200 con 14 columnas + 3 flags, sin columnas cifradas.
--
-- 3. Las columnas permitidas de la tabla directa sí se pueden leer:
--   GET /rest/v1/sat_credentials?select=id,rfc,status
--   -- Esperado: HTTP 200.
--
-- 4. `anon` no accede a ninguna de las dos:
--   GET /rest/v1/sat_credentials?select=id        (con clave anónima)
--   GET /rest/v1/sat_credentials_safe?select=id   (con clave anónima)
--   -- Esperado: HTTP 401/403 en ambas.
--
-- 5. Privilegios por columna concedidos a authenticated:
--   select count(*) from information_schema.column_privileges
--    where table_schema='public' and table_name='sat_credentials'
--      and grantee='authenticated' and privilege_type='SELECT';
--   -- Esperado: 14 (no 25).
