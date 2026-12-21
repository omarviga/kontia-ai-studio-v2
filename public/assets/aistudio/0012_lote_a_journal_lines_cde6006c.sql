-- ============================================================================
-- KONTIA — Migración 0012: Lote A — defaults muertos en journal_lines
-- ----------------------------------------------------------------------------
-- Aplicar después de 0011. Idempotente.
--
-- CORRECCIÓN AL DIAGNÓSTICO PREVIO
--
-- La auditoría marcó `journal_lines.debit` y `journal_lines.credit` como el
-- hallazgo más grave (P0), razonando que «un asiento con 0 en ambos lados cuadra
-- y pasa la validación de cuadre».
--
-- **Eso era incorrecto, y comprobarlo cambió la conclusión.** La tabla ya tiene:
--
--   CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0))
--   trg_validate_journal_balance   -> cuadre, diferido, sólo si status='posted'
--   trg_journal_entries_validate_post -> cuadre + mínimo 2 partidas al postear
--
-- El CHECK hace IMPOSIBLE una línea con los dos en 0. Un asiento 0/0 no cuadra:
-- es rechazado. La protección ya existía y mi diagnóstico la ignoraba.
--
-- NATURALEZA REAL DEL PROBLEMA
--
-- Con el CHECK en su sitio, los DEFAULT 0 son **inalcanzables**: cualquier valor
-- que produzca el default en `debit` o `credit` viola el CHECK, porque exige que
-- exactamente uno de los dos sea > 0. Un default inválido por construcción es un
-- **default muerto**: no puede guardar un dato falso (no hay caso en que se
-- aplique con éxito), pero sí comunica algo falso a quien lee el esquema: sugiere
-- que una línea puede existir sin importe.
--
-- Por eso el fix es de HIGIENE, no de integridad. Se quitan para que el esquema
-- diga la verdad: una línea de póliza SIEMPRE lleva un importe, en uno de los dos
-- lados.
--
-- RIESGO DEL CAMBIO: nulo. La tabla está vacía (0 filas) y no existe código que
-- la pueble. Verificado antes de aplicar.
alter table public.journal_lines alter column debit drop default;
alter table public.journal_lines alter column credit drop default;

comment on column public.journal_lines.debit is
    'Importe al Debe. NOT NULL sin default: una línea de póliza siempre lleva '
    'importe. El CHECK exige que exactamente uno de debit/credit sea > 0.';
comment on column public.journal_lines.credit is
    'Importe al Haber. NOT NULL sin default: una línea de póliza siempre lleva '
    'importe. El CHECK exige que exactamente uno de debit/credit sea > 0.';


-- ============================================================================
-- Candado del lote
-- ============================================================================
-- Las columnas de importe de una póliza no deben poder quedar en un valor
-- implícito. Se comprueba en `verify:defaults`, pero se documenta aquí para que
-- la regla viaje con la migración.
--
-- Regla: en `journal_lines`, `debit` y `credit` no tienen default. Si alguien lo
-- vuelve a añadir, `schema_audit_defaults()` lo reporta como no autorizado y
-- `npm run verify:defaults` falla (no está en `_schema_default_allowlist`).


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Ya no tienen default:
--   select column_name, column_default from information_schema.columns
--    where table_schema='public' and table_name='journal_lines'
--      and column_name in ('debit','credit');
--   -- Esperado: column_default = null en ambas.
--
-- 2. Siguen siendo NOT NULL:
--   -- Esperado: is_nullable = 'NO' en ambas.
--
-- 3. El CHECK sigue vigente (no se tocó):
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conrelid='public.journal_lines'::regclass and conname='journal_lines_check';
--
-- 4. Un insert que omita `debit` ahora falla por NOT NULL en lugar de por CHECK
--    (ambos son fallos ruidosos; el cambio sólo hace explícita la intención):
--   insert into public.journal_lines
--     (organization_id, legal_entity_id, journal_entry_id, account_id, line_number)
--   values (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
--           gen_random_uuid(), 1);
--   -- Esperado antes: ERROR por CHECK. Ahora: ERROR por NOT NULL.
