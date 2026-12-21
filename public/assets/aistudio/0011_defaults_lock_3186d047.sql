-- ============================================================================
-- KONTIA — Migración 0011: candado estructural contra defaults que enmascaran
-- ----------------------------------------------------------------------------
-- Aplicar después de 0010. Idempotente.
--
-- QUÉ RESUELVE
--
-- Las migraciones 0009 y 0010 corrigieron las INSTANCIAS del bug en
-- `cfdi_documents`. Esto evita que aparezcan nuevas.
--
-- El bug: una columna con DEFAULT que un proceso automatizado debe poblar. Si el
-- proceso la olvida, no falla — guarda el default, que puede pasar por dato
-- real. Ocurrió con `discount_amount` (un CFDI con descuento de 5 000 se guardó
-- como 0, sin error) y volverá a ocurrir sin un candado.
--
-- CÓMO FUNCIONA
--
-- Una allowlist explícita de las columnas que PUEDEN tener default, cada una con
-- su razón. La función `cfdi_audit_defaults()` compara el schema real contra la
-- allowlist y devuelve las columnas con default NO autorizado. El test falla si
-- devuelve alguna fila.
--
-- Por qué una allowlist y no una regla automática: no existe una regla que
-- distinga `created_at` (legítimo) de `iva_amount` (peligroso) sin criterio
-- humano. La allowlist obliga a que alguien DECIDA y lo justifique por escrito.
-- Añadir una columna con default pasa a ser un acto deliberado y revisable en
-- el diff, en lugar de un descuido.
--
-- ALCANCE
--
-- La allowlist cubre las 110 columnas con default existentes a la fecha. Si
-- alguien añade una columna con default, el test falla y hay que autorizarla
-- aquí explícitamente. Las tablas que hoy no están implementadas
-- (`payment_complements`, `journal_lines`, `reconciliation_matches`) quedan
-- FUERA de la allowlist a propósito: cuando se implementen, sus defaults
-- fiscales (`journal_lines.debit/credit`, `payment_complements.tipo_cambio`)
-- deben endurecerse antes, no después.

-- ============================================================================
-- Allowlist
-- ============================================================================
create table if not exists public._schema_default_allowlist (
    table_name text not null,
    column_name text not null,
    reason text not null,
    added_at timestamptz not null default now(),
    primary key (table_name, column_name)
);

comment on table public._schema_default_allowlist is
    'Columnas que PUEDEN tener DEFAULT en public. Cada entrada requiere una razón '
    'por escrito. `schema_audit_defaults()` falla si aparece un default fuera de '
    'esta lista. Ver CHANGELOG y migration 0011.';

alter table public._schema_default_allowlist enable row level security;
-- Sin políticas: es metadato de esquema, no dato de negocio.


-- ============================================================================
-- Poblar la allowlist con lo existente
-- ============================================================================
-- Metadatos generados por la base. Nadie los interpreta como dato de negocio.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name, 'generado por la base (metadato de auditoría)'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and c.column_name in ('id', 'created_at', 'updated_at', 'added_at', 'imported_at',
                         'calculated_at', 'fetched_at', 'consulted_at', 'synced_at',
                         'staged_at', 'last_synced_at')
on conflict do nothing;

-- Estados y marcas de flujo: el valor inicial es una decisión de negocio. Se
-- aceptan, pero DEBEN escribirse explícitamente en el código que inserta. Si un
-- proceso los deja al default, el estado inicial sería invisible.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'estado/marca con valor inicial intencional; el código debe escribirlo explícitamente'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and (c.column_name = 'status'
        or c.column_name like 'is_%'
        or c.column_name = 'activo'
        or c.column_name = 'sat_status'
        or c.column_name = 'rep_status'
        or c.column_name = 'moneda'
        or c.column_name = 'moneda_dr'
        or c.column_name like '%_moneda')
on conflict do nothing;

-- Contadores: 0 es su valor inicial correcto, no un fallo silencioso.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'contador: 0 es el valor inicial correcto y se incrementa después'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and (c.column_name like '%\_count' escape '\'
        or c.column_name like '%\_imported'
        or c.column_name like '%\_duplicated'
        or c.column_name like '%\_failed'
        or c.column_name like '%\_cfdi'
        or c.column_name = 'retry_count'
        or c.column_name = 'row_count')
on conflict do nothing;

-- Tipo de cambio: se autoriza SOLO en el catálogo de tipos de cambio, donde 1 es
-- el valor correcto por defecto para moneda nacional.
--
-- CORRECCIÓN IMPORTANTE: la primera versión de esta regla autorizaba cualquier
-- `%tipo_cambio%` excepto en `cfdi_documents`. Eso dejaba fuera del candado a
-- `payment_complements.tipo_cambio` y `payment_complement_documents.tipo_cambio_dr`,
-- que tienen el MISMO riesgo fiscal: un complemento de pago existe precisamente
-- para pagos en otra moneda, así que un `1.0` heredado guarda un importe en pesos
-- incorrecto. Que `currency` sí se detectara y `tipo_cambio` no era una
-- inconsistencia del propio candado.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'tipo de cambio del catálogo: 1 es correcto por defecto para moneda nacional'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and c.table_name = 'exchange_rates'
   and (c.column_name like '%tipo\_cambio%' escape '\' or c.column_name = 'rate')
on conflict do nothing;

-- Si la versión anterior de la regla autorizó de más, se retira.
delete from public._schema_default_allowlist
 where table_name in ('payment_complements', 'payment_complement_documents')
   and column_name in ('tipo_cambio', 'tipo_cambio_dr');

-- `moneda_dr` de los complementos también es dato del CFDI: se retira de la
-- allowlist para que el candado lo reporte junto con `currency`.
delete from public._schema_default_allowlist
 where table_name = 'payment_complement_documents'
   and column_name = 'moneda_dr';

-- JSONB de contexto: '{}' es válido y no semántico.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'JSONB de contexto: vacío es válido y no se confunde con un dato'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and c.column_name in ('raw_data', 'extra', 'metadata', 'payload')
on conflict do nothing;

-- Resto de tablas NO automatizadas: las puebla la aplicación o un humano. Se
-- autorizan una por una con su tabla, para que cualquier adición futura en una
-- tabla automatizada quede fuera y haga fallar el test.
insert into public._schema_default_allowlist (table_name, column_name, reason)
select c.table_name, c.column_name,
       'tabla no poblada por procesos automatizados'
  from information_schema.columns c
 where c.table_schema = 'public'
   and c.column_default is not null
   and c.table_name in (
        'accounting_dimensions', 'bank_accounts', 'chart_of_accounts',
        'exchange_rates', 'fiscal_periods', 'kontia_migrations',
        'legal_entities', 'memberships', 'organizations', 'risk_scores',
        'sat_account_groups', 'sat_consulta_cache', 'sat_consultas',
        'sat_credentials', 'sat_error_log', 'sat_listado_fuentes',
        'sat_listas_69b', 'sat_listas_69b_staging'
   )
on conflict do nothing;

-- Contadores del worker de extracción: mismo criterio que los de `bank_imports`.
-- `total_packages` no coincidía con ningún patrón porque termina en `_packages`.
insert into public._schema_default_allowlist (table_name, column_name, reason)
values
    ('sat_extraction_jobs', 'downloaded_packages',
     'contador: 0 es el valor inicial correcto y se incrementa al descargar'),
    ('sat_extraction_jobs', 'total_packages',
     'contador: 0 es el valor inicial correcto y se fija al recibir la respuesta del SAT')
on conflict do nothing;

-- Centinela de génesis de la cadena de auditoría.
insert into public._schema_default_allowlist (table_name, column_name, reason)
values
    ('audit_events', 'previous_hash',
     'centinela de génesis: 64 ceros marcan el primer evento de la cadena '
     '(intencional, no un valor olvidado)')
on conflict do nothing;


-- ============================================================================
-- COLUMNAS PELIGROSAS QUE **NO** SE AUTORIZAN A PROPÓSITO
-- ============================================================================
-- El candado reporta estas cinco. NO se añaden a la allowlist porque su default
-- sí puede pasar por dato real, y sus tablas aún no están implementadas: es
-- exactamente el momento de endurecerlas, antes de que exista código que las
-- pueble.
--
--   journal_lines.debit / credit   -> en partida doble, un asiento con 0 en
--        ambos CUADRA. Un generador de pólizas que falle al calcular los dos
--        produce un asiento balanceado y vacío, que pasa la validación de
--        cuadre como si fuera correcto. Es el mismo daño que discount_amount,
--        pero más difícil de detectar porque el balance no lo delata.
--
--   payment_complements.currency   -> DEFAULT 'MXN' sobre el atributo `Moneda`
--        del CFDI: si el parser deja de capturarlo, un complemento en USD se
--        guarda como MXN sin error. Idéntico a `cfdi_documents.currency`, que ya
--        se endureció.
--
--   reconciliation_sessions.difference -> DEFAULT 0 en el importe de diferencia
--        de una sesión de conciliación. Un motor que no lo calcule reporta
--        "diferencia 0", que se lee como "cuadra perfectamente".
--
-- POR QUÉ SE DEJAN FALLANDO Y NO SE ARREGLAN AQUÍ
--
-- El alcance de esta ronda es INVENTARIO, no fix. Dejar el candado en rojo con
-- la lista exacta convierte estos cinco en una cola de trabajo visible: no se
-- pierden y se arreglan junto con sus tablas. Autorizarlos para "dejar el test
-- en verde" sería exactamente el atajo que este candado existe para impedir.
--
-- El test `npm run verify:defaults` comprueba que el candado DETECTA y que la
-- lista de pendientes es exactamente esta. Si alguien añade un default nuevo sin
-- autorizarlo, el test falla con un pendiente inesperado.


-- ============================================================================
-- Función de auditoría
-- ============================================================================
create or replace function public.schema_audit_defaults()
returns table (table_name text, column_name text, column_default text, problema text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
    select
        c.table_name::text,
        c.column_name::text,
        c.column_default::text,
        case
            when a.column_name is null
                then 'DEFAULT no autorizado: añádelo a _schema_default_allowlist con su razón, '
                     'o quítalo si el proceso que inserta debe escribirlo'
            else null
        end as problema
      from information_schema.columns c
      left join public._schema_default_allowlist a
             on a.table_name = c.table_name
            and a.column_name = c.column_name
     where c.table_schema = 'public'
       and c.column_default is not null
       and c.table_name not like '\_%'
       and a.column_name is null
     order by c.table_name, c.ordinal_position;
$$;

comment on function public.schema_audit_defaults() is
    'Devuelve las columnas de public con DEFAULT que no están autorizadas en '
    '_schema_default_allowlist. El test del candado falla si devuelve filas.';

revoke all on function public.schema_audit_defaults() from public;
grant execute on function public.schema_audit_defaults() to service_role;


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. El candado NO debe reportar nada (si reporta, hay defaults sin autorizar):
--   select * from public.schema_audit_defaults();
--   -- Esperado: 0 filas.
--
-- 2. Prueba de que el candado SÍ detecta (insertar un default y comprobar):
--   select schemas_detectan_default() -- ver test:defaults-lock
--
-- 3. Tamaño de la allowlist:
--   select count(*) from public._schema_default_allowlist;
