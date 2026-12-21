-- ============================================================================
-- KONTIA — Migración 0018: el certificado de la e.firma
-- ----------------------------------------------------------------------------
-- Aplicar después de 0017. Idempotente.
--
-- EL BUG QUE CORRIGE (reproducido contra la API desplegada)
--
-- `sat-credentials` declara `fiel_data.cer_base64` en su tipo `RequestBody`
-- (línea 66) pero **nunca lee ese campo**. Medido:
--
--   POST create con cer_base64 + key_base64 + password -> HTTP 201
--   select fiel_cer_path ...                           -> NULL
--
-- La credencial de e.firma queda con la LLAVE y la CONTRASEÑA cifradas, pero sin
-- el CERTIFICADO. Y la autenticación del SAT exige el par completo: sin el `.cer`
-- no se puede firmar WS-Security, así que **la credencial es inservible para
-- descargar CFDI**.
--
-- Lo peor no es el hueco: es que **no hay error**. El cliente envía los tres
-- campos, la API responde 201, y el certificado se pierde sin aviso. Es el mismo
-- patrón de fallo silencioso que `discount_amount`.
--
-- POR QUÉ COLUMNAS NUEVAS Y NO `fiel_cer_path`
--
-- Existía `fiel_cer_path text` (nullable), y era tentador meter ahí el
-- certificado. No se hizo, por una razón de esquema:
--
--   · El nombre dice «path»: sugiere una RUTA, no material.
--   · Es `text` sin restricción: aceptaría tanto una ruta como base64 cifrado, así
--     que el significado de un `NULL` quedaría ambiguo.
--
-- Con columnas propias y explícitas, `fiel_cer_encrypted IS NULL` significa UNA
-- sola cosa: la credencial e.firma está incompleta. `fiel_cer_path` queda
-- reservada para una referencia opcional en Supabase Storage (documentos
-- grandes), y se documenta como tal.
--
-- Por qué se guarda CIFRADO aunque el certificado sea público:
--   · Un `.cer` es información pública — sale de cualquier CFDI firmado con él.
--     Cifrarlo no aporta confidencialidad estricta.
--   · Se cifra por UNIFORMIDAD de manejo: así no hay un camino que trate material
--     de e.firma en claro, y si mañana se añade otro documento sensible el patrón
--     ya está establecido. El costo es tres columnas.
alter table public.sat_credentials
    add column if not exists fiel_cer_encrypted text,
    add column if not exists fiel_cer_iv text,
    add column if not exists fiel_cer_key_version integer;

comment on column public.sat_credentials.fiel_cer_encrypted is
    'Certificado .cer (base64) cifrado con el sobre de la entidad. NULL = '
    'credencial e.firma incompleta: sin certificado no se puede autenticar.';
comment on column public.sat_credentials.fiel_cer_iv is
    'Nonce (hex, 12 bytes) del certificado cifrado.';
comment on column public.sat_credentials.fiel_cer_key_version is
    'Versión de la clave usada para el certificado.';

comment on column public.sat_credentials.fiel_cer_path is
    'Referencia OPCIONAL a un documento en Supabase Storage. NO almacena el '
    'certificado: ese va en `fiel_cer_encrypted`. Se conserva para documentos '
    'grandes; hoy el flujo lo deja NULL.';

-- ============================================================================
-- Constraint: una credencial e.firma debe tener el par completo
-- ============================================================================
-- Un `CHECK` que evite guardar una e.firma incompleta — el estado que produjo el
-- bug. Se exige que si hay UNO de los tres campos, estén los tres.
--
-- No se exige que estén siempre: una credencial de tipo `ciec` no los tiene. Por
-- eso el CHECK es condicional al tipo y a que el primero no sea NULL.
--
-- Los `NOT VALID` no se usan: la tabla se comprobó vacía antes de aplicar esto,
-- así que el CHECK puede validarse desde el inicio. Verificado: 0 filas.
alter table public.sat_credentials
    drop constraint if exists sat_credentials_fiel_completa;

alter table public.sat_credentials
    add constraint sat_credentials_fiel_completa check (
        -- Si es CIEC, no aplica.
        credential_type <> 'fiel'
        -- Si no se ha subido ningún material de FIEL, no aplica (fila parcial en
        -- creación; la Edge Function inserta todo de una vez, así que en la
        -- práctica siempre vendrá completo).
        or (fiel_cer_encrypted is null and fiel_key_encrypted is null
            and fiel_password_encrypted is null)
        -- Si hay cualquier material de FIEL, deben estar los tres.
        or (fiel_cer_encrypted is not null
            and fiel_key_encrypted is not null
            and fiel_password_encrypted is not null)
    );


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Columnas nuevas:
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='sat_credentials'
--      and column_name in ('fiel_cer_encrypted','fiel_cer_iv','fiel_cer_key_version');
--   -- Esperado: 3 filas.
--
-- 2. El CHECK existe:
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conrelid='public.sat_credentials'::regclass
--      and conname='sat_credentials_fiel_completa';
--
-- 3. El CHECK RECHAZA una e.firma incompleta (llave sin certificado):
--   insert into public.sat_credentials
--     (organization_id, legal_entity_id, rfc, credential_type,
--      fiel_key_encrypted, fiel_key_iv, consent_given_at, consent_version, created_by)
--   values (gen_random_uuid(), gen_random_uuid(), 'AAA010101AAA', 'fiel',
--           'x', 'y', now(), 'v1', gen_random_uuid());
--   -- Esperado: ERROR de check_violation. Verificado por test:fiel-certificate.
