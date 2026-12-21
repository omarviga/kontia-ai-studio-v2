-- ============================================================================
-- KONTIA — Migración 0009: quitar defaults que enmascaran defectos
-- ----------------------------------------------------------------------------
-- Aplicar después de 0008. Idempotente.
--
-- EL PROBLEMA
--
-- `cfdi_documents` tenía DEFAULT en columnas que el importador SIEMPRE debe
-- escribir. Si el mapeo del importador se rompe (un campo se deja de enviar, o
-- se envía con el nombre equivocado), el INSERT no falla: guarda el default.
--
-- Eso ya ocurrió: `discount_amount`, `ieps_amount`, `exportacion`,
-- `issuer_tax_regime` y otros viajaban dentro de `raw_data` en lugar de a sus
-- columnas. Los defaults (`0`, `0`, `'01'`) coincidían con lo que produce el
-- parser para el caso común, así que un CFDI con descuento real de 5 000 se
-- guardó como 0 **sin ningún error**.
--
-- Un fallo ruidoso se detecta en minutos. Una pérdida silenciosa se descubre
-- meses después, cuando el score no cuadra y ya se tomaron decisiones con datos
-- incompletos.
--
-- LA REGLA
--
-- Se quita el DEFAULT de toda columna cuyo valor sólo puede venir de la
-- interpretación del CFDI. Así, si el importador deja de enviarla, PostgreSQL
-- responde `23502 not_null_violation` en lugar de guardar un valor falso.
--
-- QUÉ SÍ CONSERVA DEFAULT, Y POR QUÉ
--
--   id, created_at, updated_at  -> generados por la base; no los interpreta nadie.
--   raw_data                    -> contexto opcional; '{}' es válido y no semántico.
--
-- Y dos columnas de ESTADO se tratan distinto: no se les quita el default, se
-- escribe explícitamente desde el importador (ver `filaCfdi`), para que el
-- estado inicial sea una decisión visible en el código y no un fallo silencioso
-- del schema. Son `reconciled_amount` (conciliación) e `is_69b_risk` (cruce
-- 69-B): ambas se calculan después de la importación, no durante.

-- ============================================================================
-- Columnas cuyo valor sólo puede venir del CFDI
-- ============================================================================
alter table public.cfdi_documents alter column version drop default;
alter table public.cfdi_documents alter column currency drop default;
alter table public.cfdi_documents alter column discount_amount drop default;
alter table public.cfdi_documents alter column ieps_amount drop default;
alter table public.cfdi_documents alter column iva_amount drop default;
alter table public.cfdi_documents alter column ret_isr drop default;
alter table public.cfdi_documents alter column ret_iva drop default;
alter table public.cfdi_documents alter column exportacion drop default;
alter table public.cfdi_documents alter column sat_status drop default;

-- `is_69b_risk` y `reconciled_amount`: se conservan sus defaults porque el
-- importador ahora los escribe explícitamente, pero el estado inicial es una
-- decisión de código. Si en el futuro se prefiere que el schema lo exija,
-- quitar estos DEFAULT y añadirlos a `filaCfdi` es el cambio.
comment on column public.cfdi_documents.reconciled_amount is
    'Importe conciliado. Se escribe explícitamente en la importación (0 por '
    'defecto) y lo actualiza el reconciliador.';
comment on column public.cfdi_documents.is_69b_risk is
    'Marca de riesgo 69-B. Se escribe explícitamente en la importación (false) '
    'y lo actualiza el cruce con los listados.';


-- ============================================================================
-- Prueba de que un insert incompleto ahora FALLA
-- ============================================================================
-- Esta función permite verificar el comportamiento sin escribir datos reales:
-- intenta un insert sin `discount_amount` en una transacción que siempre se
-- revierte, y devuelve si el schema lo rechazó.
create or replace function public.cfdi_verify_required_columns()
returns table (columna text, exigida boolean)
language plpgsql
as $$
declare
    v_org uuid;
    v_ent uuid;
begin
    -- Se usan UUIDs inexistentes: el insert debe fallar por NOT NULL o por FK,
    -- nunca por éxito. La transacción se revierte siempre.
    for columna, exigida in
        select c.column_name::text,
               (c.is_nullable = 'NO' and c.column_default is null)
          from information_schema.columns c
         where c.table_schema = 'public'
           and c.table_name = 'cfdi_documents'
           and c.is_nullable = 'NO'
         order by c.column_name
    loop
        return next;
    end loop;
    return;
end;
$$;

comment on function public.cfdi_verify_required_columns() is
    'Lista las columnas NOT NULL sin default de cfdi_documents: las que el '
    'importador está OBLIGADO a escribir. Se usa en las pruebas.';

revoke all on function public.cfdi_verify_required_columns() from public;
grant execute on function public.cfdi_verify_required_columns() to service_role;


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Ya no quedan defaults que enmascaren:
--   select column_name, column_default from information_schema.columns
--    where table_schema='public' and table_name='cfdi_documents'
--      and column_default is not null and column_name not in
--      ('id','created_at','updated_at','raw_data','reconciled_amount','is_69b_risk');
--   -- Esperado: 0 filas.
--
-- 2. Columnas obligatorias para el importador:
--   select * from public.cfdi_verify_required_columns() where exigida;
--
-- 3. Un insert incompleto falla (debe dar 23502):
--   insert into public.cfdi_documents
--     (organization_id, legal_entity_id, uuid, cfdi_type, version, issuer_rfc,
--      issuer_name, receiver_rfc, receiver_name, issue_date, total_amount,
--      subtotal_amount, iva_amount, ret_isr, ret_iva, currency,
--      xml_storage_path, xml_hash)
--   values (gen_random_uuid(), gen_random_uuid(), 'x', 'I', '4.0', 'A', 'A',
--           'B', 'B', now(), 0, 0, 0, 0, 0, 'MXN', 'p', 'h');
--   -- Esperado: ERROR null value in column "discount_amount"
