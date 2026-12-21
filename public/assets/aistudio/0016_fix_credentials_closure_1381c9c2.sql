-- ============================================================================
-- KONTIA — Migración 0016: corregir el cierre de sat_credentials
-- ----------------------------------------------------------------------------
-- Aplicar después de 0015. Idempotente.
--
-- QUÉ FALLÓ EN 0015 (verificado con ataque activo, no deducido)
--
-- 0015 hacía `revoke all` sobre la tabla y concedía SOLO las 14 columnas seguras,
-- esperando que la vista `sat_credentials_safe` siguiera funcionando bajo
-- `security_invoker`. **No funciona.** Resultado medido:
--
--   GET /rest/v1/sat_credentials_safe   -> HTTP 403
--     "Grant the required privileges to the current role with:
--      GRANT SELECT ON public.sat_credentials TO authenticated"
--
--   Edge Function `list`                -> HTTP 403
--     "permission denied for table sat_credentials"
--
-- **PostgreSQL exige privilegio de TABLA (no de columna) para una vista con
-- `security_invoker`, aunque la vista sólo lea columnas concedidas.** El grant de
-- columna no satisface el requisito de la vista. Además, 0015 rompió la
-- aplicación: el listado de credenciales dejó de funcionar.
--
-- SEGUNDA CORRECCIÓN A MI PROPIA AFIRMACIÓN
--
-- La migración 0003 decía que el privilegio de columna «no es fiable con
-- PostgREST». En 0015 afirmé lo contrario: que sí funcionaba. **Las dos
-- afirmaciones eran de memoria.** La medición dice algo más preciso:
--
--   · El privilegio de columna SÍ se aplica cuando se consulta la TABLA directa
--     (las 6 columnas cifradas devolvieron HTTP 403 — verificado).
--   · Pero NO permite que una vista `security_invoker` lea la tabla base.
--
-- Es decir: el privilegio de columna funciona donde se creía que no, y no sirve
-- para el objetivo que se le quería dar. Ninguna de las dos afirmaciones previas
-- era correcta.
--
-- LO QUE SÍ SE PUEDE CERRAR, Y SE CIERRA AQUÍ
--
--   1. `anon`: acceso CERO a la tabla y a la vista. Gestionar credenciales exige
--      sesión; 0015 ya lo consiguió y se conserva.
--   2. Escrituras de `authenticated`: CERO (INSERT/UPDATE/DELETE). La Edge
--      Function escribe con `service_role`, así que no se pierde funcionalidad y
--      se elimina la superficie de escritura directa por REST.
--   3. `SELECT` de tabla para `authenticated`: se RESTAURA, porque la vista con
--      `security_invoker` lo necesita.
--
-- LO QUE NO SE PUEDE CERRAR POR ESTA VÍA, Y QUEDA DECLARADO
--
-- Un owner/admin de una organización sigue pudiendo leer el ciphertext de SU
-- organización con un `select` directo sobre la tabla. Es el hallazgo original,
-- y no se resuelve con privilegios porque:
--
--   · REVOKE de columna + vista security_invoker -> la vista se rompe (medido).
--   · REVOKE de tabla                            -> la vista se rompe (medido).
--
-- La vía correcta es una FUNCIÓN `security definer` que lea la tabla, compruebe
-- la membresía y devuelva sólo columnas seguras. Eso desacopla el privilegio de
-- tabla del acceso del llamante. Requiere rediseñar la lectura de la Edge
-- Function y merece su propia migración y su propia verificación. Se propone, no
-- se improvisa aquí.

-- ============================================================================
-- 1. `anon`: sin acceso. Se conserva de 0015.
-- ============================================================================
revoke all on public.sat_credentials from anon;
revoke all on public.sat_credentials_safe from anon;

-- ============================================================================
-- 2. `authenticated`: escrituras cerradas, lectura restaurada
-- ============================================================================
-- Escrituras: la Edge Function usa `service_role`. Ningún cliente escribe
-- credenciales directamente.
revoke insert, update, delete, truncate, references, trigger
    on public.sat_credentials from authenticated;

-- El privilegio de columna de 0015 no permite que la vista funcione: se retira
-- para no dejar un grant que sugiere una protección inexistente.
revoke select on public.sat_credentials from authenticated;

-- Se restaura SELECT de tabla. Es lo que exige la vista con `security_invoker`.
-- Concesión consciente: es lo que permite el listado de credenciales.
grant select on public.sat_credentials to authenticated;

-- La vista sigue siendo el camino de lectura de la UI.
grant select on public.sat_credentials_safe to authenticated;

-- ============================================================================
-- 3. `service_role`: sin cambios
-- ============================================================================
grant all on public.sat_credentials to service_role;


-- ============================================================================
-- Verificación (ejecutada por test:credentials-closure, con ataque activo)
-- ============================================================================
-- 1. La vista funciona y no expone columnas cifradas:
--   GET sat_credentials_safe?select=*   -> 200, sin ciphertext
-- 2. La tabla NO acepta escrituras de authenticated:
--   POST/PATCH/DELETE sat_credentials   -> 401/403
-- 3. anon no accede a ninguna de las dos  -> 401/403
-- 4. La Edge Function `list` responde 200 -> la app sigue funcionando
-- 5. PENDIENTE CONOCIDO: la tabla directa SÍ permite leer las columnas cifradas
--    al owner/admin de esa organización. Ver la nota de arriba.
