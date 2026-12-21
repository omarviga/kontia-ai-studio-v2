
-- ==== 0227_classification_rules_source.sql ====
-- ============================================================================
-- KONTIA — Origen de las reglas de clasificación (B4, encargo 2026-12-12)
-- ----------------------------------------------------------------------------
-- Hasta ahora `classification_rules` no decía quién creó una regla ni de dónde
-- salió. Para un sistema fiscal importa: una regla sembrada a mano por el
-- despacho no es lo mismo que una aprendida de una corrección del contador.
--
--   source     : 'manual' (sembrada/administrada) | 'aprendida' (B4)
--   updated_by : usuario que la tocó por última vez (nullable: las sembradas
--                a mano no tienen autor conocido en la app).
--
-- Defensiva e idempotente, como 0226: tolera que las columnas ya existan y no
-- altera reglas existentes (a las previas se les deja source='manual' por el
-- default).
-- ============================================================================

alter table public.classification_rules
    add column if not exists source text not null default 'manual',
    add column if not exists updated_by uuid references auth.users (id);

do $$
declare
    r record;
begin
    -- Quita cualquier CHECK previo sobre source y crea el correcto.
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'classification_rules'
          and c.contype = 'c'
          and pg_get_constraintdef(c.oid) ilike '%source%'
    loop
        execute format('alter table public.classification_rules drop constraint %I', r.conname);
        raise notice 'DROP CHECK source: %', r.conname;
    end loop;

    -- Normaliza valores fuera de rango antes de validar.
    update public.classification_rules
       set source = 'manual'
     where source is not null and source not in ('manual', 'aprendida');

    alter table public.classification_rules
        add constraint classification_rules_source_chk
        check (source in ('manual', 'aprendida'));
end $$;

comment on column public.classification_rules.source is
    'Origen de la regla: manual (administrada) o aprendida (confirmación del contador, B4).';
comment on column public.classification_rules.updated_by is
    'Último usuario que modificó la regla; null para las sembradas a mano.';

-- El upsert de aprendizaje se apoya en la llave única de 0220; este índice
-- acelera la lectura de reglas aprendidas por cliente.
create index if not exists classification_rules_source_idx
    on public.classification_rules (tenant_id, client_rfc, source);


-- ==== 0228_fix_classification_rules_constraints.sql ====
-- ============================================================================
-- KONTIA — Corrección de constraints de classification_rules (2026-12-12)
-- ----------------------------------------------------------------------------
-- PROBLEMA EN PRODUCCIÓN: la tabla classification_rules existía ANTES de la
-- migración 0220, así que su `create table if not exists` la saltó en silencio.
-- Las constraints reales son más estrechas que las que define 0220:
--
--   · classification_rules_business_context_check
--       {gasto_general, gasto_venta, financiero, costo}  → falta `ingreso`
--   · classification_rules_target_submodule_check
--       {gastos, viaticos, caja_chica, activos_fijos, nomina, inventarios,
--        compras}                                         → falta `ventas`
--   · classification_rules_sat_grouping_code_fkey
--       FK a sat_catalog_grouping_codes (tabla vieja, 15 filas) con
--       ON DELETE RESTRICT → `401.04` no está entre las 15 y el upsert del
--       aprendizaje B4 falla por FK aunque se arreglen los checks.
--
-- Misma deriva que el drawer (0226): objetos creados fuera de migraciones y
-- saltados por los `if not exists`. Se corrige buscando por pg_constraint, sin
-- asumir nombres.
--
-- NO toca: match_level (ya completo), longitud/numérico de prefijo, la llave
-- única uq_rules_scope, RLS ni datos de negocio. NO borra la tabla vieja.
-- Idempotente: cada `add constraint` va precedido de su loop de `drop`.
-- ============================================================================

do $$
declare
    r record;
    filas integer;
begin
    -- ---- 1. business_context: quitar cualquier CHECK y recrear con `ingreso`
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'classification_rules'
          and c.contype = 'c'
          and pg_get_constraintdef(c.oid) ilike '%business_context%'
    loop
        execute format('alter table public.classification_rules drop constraint %I', r.conname);
        raise notice 'DROP CHECK business_context: %', r.conname;
    end loop;

    update public.classification_rules
       set business_context = 'gasto_general'
     where business_context is not null
       and business_context not in ('gasto_general', 'gasto_venta', 'financiero', 'costo', 'ingreso');
    get diagnostics filas = row_count;
    if filas > 0 then
        raise notice 'business_context normalizados: %', filas;
    end if;

    alter table public.classification_rules
        add constraint classification_rules_business_context_chk
        check (business_context in ('gasto_general', 'gasto_venta', 'financiero', 'costo', 'ingreso'));

    -- ---- 2. target_submodule: quitar cualquier CHECK y recrear con `ventas`
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'classification_rules'
          and c.contype = 'c'
          and pg_get_constraintdef(c.oid) ilike '%target_submodule%'
    loop
        execute format('alter table public.classification_rules drop constraint %I', r.conname);
        raise notice 'DROP CHECK target_submodule: %', r.conname;
    end loop;

    update public.classification_rules
       set target_submodule = 'gastos'
     where target_submodule is not null
       and target_submodule not in ('gastos', 'viaticos', 'caja_chica', 'activos_fijos', 'nomina', 'inventarios', 'compras', 'ventas');
    get diagnostics filas = row_count;
    if filas > 0 then
        raise notice 'target_submodule normalizados: %', filas;
    end if;

    alter table public.classification_rules
        add constraint classification_rules_target_submodule_chk
        check (target_submodule in ('gastos', 'viaticos', 'caja_chica', 'activos_fijos', 'nomina', 'inventarios', 'compras', 'ventas'));

    -- ---- 3. sat_grouping_code: quitar la FK a la tabla vieja
    -- El diseño de 0220 es referencia LÓGICA a sat_account_groups (1,081
    -- códigos), igual que se hizo en cfdi_documents con la 0226.
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'classification_rules'
          and c.contype = 'f'
          and pg_get_constraintdef(c.oid) ilike '%sat_grouping_code%'
    loop
        execute format('alter table public.classification_rules drop constraint %I', r.conname);
        raise notice 'DROP FK sat_grouping_code: %', r.conname;
    end loop;
end $$;

comment on constraint classification_rules_business_context_chk on public.classification_rules is
    'Rama contable del SAT, incluida ingreso (B1). Recreada en 0228 sobre la deriva de producción.';
comment on constraint classification_rules_target_submodule_chk on public.classification_rules is
    'Submódulo destino, incluido ventas (B1). Recreada en 0228 sobre la deriva de producción.';


-- ==== 0229_vista_reglas_faltantes.sql ====
-- ============================================================================
-- KONTIA — Detector de reglas faltantes (B15, encargo 2026-12-12)
-- ----------------------------------------------------------------------------
-- Qué enseñar a continuación: las clases de ClaveProdServ (6 dígitos, el nivel
-- que aprende B4) que caen en revisión sin una regla que las resuelva,
-- ordenadas por impacto (# CFDI y luego importe).
--
-- Es una VISTA con `security invoker`: corre con los permisos y el RLS del
-- usuario que consulta, así que el aislamiento por contribuyente lo aplica
-- Postgres, no la aplicación.
--
-- La fila es por (legal_entity_id, clase): el panel filtra por la empresa
-- activa y así el contribuyente con varias entidades no mezcla datos.
--
-- Equivalencia con los niveles del motor (la cobertura se resuelve en SQL):
--   class (6) > family (4) > segment (2) > sin_regla.
--   `key` (8) no aplica a nivel clase: una clase de 6 dígitos no puede estar
--   "cubierta por key" porque key es más específico que la clase.
--   Una regla cubre la clase si left(clave, length(prefijo)) = prefijo.
--
-- Importes: se suman los totales de CFDI DISTINTOS por clase (un CFDI con dos
-- conceptos de la misma clase cuenta una sola vez su total).
-- ============================================================================

create or replace view public.reglas_faltantes_por_clase
with (security_invoker = true)
as
with cfdi_en_revision as (
    select id, organization_id, legal_entity_id, coalesce(total_amount, 0) as total_amount
    from public.cfdi_documents
    where classification_status in ('review', 'ambiguous')
),
-- Un par (CFDI, clase) por cada clase presente en sus conceptos.
cfdi_clase as (
    select distinct
        r.id as cfdi_id,
        r.legal_entity_id,
        left(c.clave_prodserv, 6) as clase
    from cfdi_en_revision r
    join public.cfdi_conceptos c on c.cfdi_document_id = r.id
    where c.clave_prodserv ~ '^[0-9]{6,}$'
),
conteo as (
    select
        cc.legal_entity_id,
        cc.clase,
        count(distinct cc.cfdi_id) as cfdis_en_revision,
        -- Un total por CFDI distinto: el join por clase no duplica.
        sum(r.total_amount) as importe_total,
        -- PostgreSQL no tiene min(uuid): se ordena como texto y se regresa a uuid.
        (min(cc.cfdi_id::text))::uuid as cfdi_ejemplo_id
    from cfdi_clase cc
    join cfdi_en_revision r on r.id = cc.cfdi_id
    group by cc.legal_entity_id, cc.clase
),
-- Descripción de ejemplo: concepto más frecuente de la clase en revisión.
descripcion as (
    select legal_entity_id, clase, descripcion_cfdi
    from (
        select
            r.legal_entity_id,
            left(c.clave_prodserv, 6) as clase,
            c.descripcion_cfdi,
            row_number() over (
                partition by r.legal_entity_id, left(c.clave_prodserv, 6)
                order by count(*) desc, c.descripcion_cfdi asc
            ) as rn
        from cfdi_en_revision r
        join public.cfdi_conceptos c on c.cfdi_document_id = r.id
        where c.clave_prodserv ~ '^[0-9]{6,}$'
          and coalesce(c.descripcion_cfdi, '') <> ''
        group by r.legal_entity_id, left(c.clave_prodserv, 6), c.descripcion_cfdi
    ) t
    where rn = 1
),
-- Mejor cobertura de regla activa del cliente para cada (CFDI, clase).
cobertura as (
    select
        cc.cfdi_id,
        cc.legal_entity_id,
        cc.clase,
        min(case rl.match_level
                when 'class' then 1
                when 'family' then 2
                when 'segment' then 3
                else 9
            end) as nivel_rank
    from cfdi_clase cc
    join cfdi_en_revision r on r.id = cc.cfdi_id
    join public.legal_entities le on le.id = r.legal_entity_id
    join public.classification_rules rl
      on rl.tenant_id = r.organization_id
     and rl.client_rfc = upper(le.rfc)
     and rl.is_active
     and rl.match_level in ('class', 'family', 'segment')
     and left(cc.clase, length(rl.product_service_prefix)) = rl.product_service_prefix
    group by cc.cfdi_id, cc.legal_entity_id, cc.clase
),
cobertura_clase as (
    select legal_entity_id, clase, min(nivel_rank) as nivel_rank
    from cobertura
    group by legal_entity_id, clase
)
select
    c.legal_entity_id,
    c.clase,
    d.descripcion_cfdi as descripcion_ejemplo,
    c.cfdis_en_revision,
    c.importe_total,
    case
        when cob.nivel_rank = 1 then 'class'
        when cob.nivel_rank = 2 then 'family'
        when cob.nivel_rank = 3 then 'segment'
        else 'sin_regla'
    end as cobertura,
    c.cfdi_ejemplo_id
from conteo c
left join descripcion d
       on d.legal_entity_id = c.legal_entity_id and d.clase = c.clase
left join cobertura_clase cob
       on cob.legal_entity_id = c.legal_entity_id and cob.clase = c.clase
order by c.cfdis_en_revision desc, c.importe_total desc, c.clase asc;

comment on view public.reglas_faltantes_por_clase is
    'B15: clases de ClaveProdServ (6 dígitos) en revisión por contribuyente, ordenadas por impacto, con la mejor cobertura de regla del cliente. security invoker: respeta RLS.';


-- ==== 0230_classification_rules_direccion.sql ====
-- ============================================================================
-- KONTIA — Dirección en la identidad de la regla (Encargo A, 2026-12-13)
-- ----------------------------------------------------------------------------
-- PROBLEMA: `direccion` se calculaba en los llamadores pero el motor no la leía.
-- Una regla de gasto se aplicaba a un CFDI emitido (caso vivo 0902860E:
-- dirección ingreso, sugerencia 601.50 gasto_general/viaticos).
--
-- DECISIÓN DE DISEÑO: no basta filtrar por business_context. La misma clase
-- necesita dos reglas legítimas:
--   901015 emitida  → ingreso/ventas
--   901015 recibida → gasto/viáticos
-- El UNIQUE de 0220 (tenant_id, client_rfc, product_service_prefix, match_level)
-- impide guardar ambas y B4 sobrescribiría una con la otra. Por tanto la
-- dirección pasa a formar PARTE DE LA IDENTIDAD de la regla.
--
-- Relleno de las existentes (sin adivinar):
--   ingreso                              → emitida
--   gasto_general, gasto_venta, costo    → recibida
--   financiero                           → por código: 702/704 (productos) →
--                                          emitida; resto (701/703, gastos) →
--                                          recibida. Si el código no permite
--                                          inferirlo, la regla se deja
--                                          INACTIVA y se reporta.
-- No se borra ninguna regla. Defensiva e idempotente.
-- ============================================================================

alter table public.classification_rules
    add column if not exists direccion text;

do $$
declare
    r record;
    ambiguas integer := 0;
begin
    -- ---- 1. Relleno por rama
    update public.classification_rules
       set direccion = 'emitida'
     where direccion is null and business_context = 'ingreso';

    update public.classification_rules
       set direccion = 'recibida'
     where direccion is null
       and business_context in ('gasto_general', 'gasto_venta', 'costo');

    -- ---- 2. Financiero: depende del código agrupador (701/703 gasto,
    --         702/704 producto). Se usa left(...,3) porque el código puede ser
    --         "702" o "702.03".
    update public.classification_rules
       set direccion = 'emitida'
     where direccion is null
       and business_context = 'financiero'
       and left(sat_grouping_code, 3) in ('702', '704');

    update public.classification_rules
       set direccion = 'recibida'
     where direccion is null
       and business_context = 'financiero'
       and left(sat_grouping_code, 3) in ('701', '703');

    -- ---- 3. Lo que no se pudo inferir: se deja inactiva y se reporta.
    select count(*) into ambiguas
      from public.classification_rules
     where direccion is null;
    if ambiguas > 0 then
        update public.classification_rules
           set is_active = false
         where direccion is null;
        raise notice 'Reglas con dirección no inferible: % (se dejaron inactivas). Revisar y asignar dirección manualmente.', ambiguas;
    end if;

    -- ---- 4. Check de valores
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'classification_rules'
          and c.contype = 'c'
          and pg_get_constraintdef(c.oid) ilike '%direccion%'
    loop
        execute format('alter table public.classification_rules drop constraint %I', r.conname);
        raise notice 'DROP CHECK direccion: %', r.conname;
    end loop;

    alter table public.classification_rules
        add constraint classification_rules_direccion_chk
        check (direccion in ('emitida', 'recibida'));

    -- ---- 5. Nueva llave única con dirección en la identidad.
    -- Se busca por catálogo la constraint UNIQUE anterior para no asumir nombre.
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'classification_rules'
          and c.contype = 'u'
          and pg_get_constraintdef(c.oid) ilike '%tenant_id%client_rfc%product_service_prefix%match_level%'
          and pg_get_constraintdef(c.oid) not ilike '%direccion%'
    loop
        execute format('alter table public.classification_rules drop constraint %I', r.conname);
        raise notice 'DROP UNIQUE previo: %', r.conname;
    end loop;

    if not exists (
        select 1
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'classification_rules'
          and c.contype in ('u', 'x')
          and pg_get_constraintdef(c.oid) ilike '%direccion%'
    ) then
        alter table public.classification_rules
            add constraint classification_rules_identidad_uk
            unique (tenant_id, client_rfc, product_service_prefix, match_level, direccion);
    end if;
end $$;

comment on column public.classification_rules.direccion is
    'Dirección del CFDI a la que aplica la regla (emitida/recibida). Parte de la identidad: la misma clase puede tener una regla de venta y otra de gasto.';

create index if not exists classification_rules_direccion_idx
    on public.classification_rules (tenant_id, client_rfc, direccion);


-- ==== 0231_b15_cobertura_por_direccion.sql ====
-- ============================================================================
-- KONTIA — B15 con dirección (Encargo A, 2026-12-13) — CORREGIDO
-- ----------------------------------------------------------------------------
-- Correcciones al bloqueante del PR #138:
--   1. `DROP VIEW` + `CREATE VIEW` (en vez de CREATE OR REPLACE) porque no se
--      puede insertar una columna en medio de una vista existente.
--   2. `min(cc.cfdi_id)::text` para que el panel reciba el UUID como texto.
--   3. La cobertura filtra por `client_rfc` del contribuyente activo, además de
--      tenant y dirección: una regla de otro cliente del mismo tenant no aplica.
--
-- La fila es por (legal_entity_id, clase, direccion). `direccion` se calcula
-- contra el RFC del contribuyente (nunca se asume recibida).
-- security invoker: RLS y aislamiento por contribuyente los aplica Postgres.
-- ============================================================================

drop view if exists public.reglas_faltantes_por_clase;

create view public.reglas_faltantes_por_clase
with (security_invoker = true)
as
with cfdi_en_revision as (
    select
        d.id,
        d.organization_id,
        d.legal_entity_id,
        coalesce(d.total_amount, 0) as total_amount,
        upper(le.rfc) as rfc_contribuyente,
        upper(d.issuer_rfc) as issuer_rfc,
        upper(d.receiver_rfc) as receiver_rfc
    from public.cfdi_documents d
    join public.legal_entities le on le.id = d.legal_entity_id
    where d.classification_status in ('review', 'ambiguous')
),
-- Dirección por CFDI. `indeterminada` cuando no se puede decidir.
cfdi_con_direccion as (
    select
        id, organization_id, legal_entity_id, total_amount,
        rfc_contribuyente,
        case
            when rfc_contribuyente <> '' and issuer_rfc = rfc_contribuyente then 'emitida'
            when rfc_contribuyente <> '' and receiver_rfc = rfc_contribuyente
                 and issuer_rfc <> rfc_contribuyente then 'recibida'
            else 'indeterminada'
        end as direccion
    from cfdi_en_revision
),
cfdi_clase as (
    select distinct
        r.id as cfdi_id,
        r.legal_entity_id,
        r.direccion,
        left(c.clave_prodserv, 6) as clase
    from cfdi_con_direccion r
    join public.cfdi_conceptos c on c.cfdi_document_id = r.id
    where c.clave_prodserv ~ '^[0-9]{6,}$'
),
conteo as (
    select
        cc.legal_entity_id,
        cc.clase,
        cc.direccion,
        count(distinct cc.cfdi_id) as cfdis_en_revision,
        sum(r.total_amount) as importe_total,
        min(cc.cfdi_id::text) as cfdi_ejemplo_id
    from cfdi_clase cc
    join cfdi_con_direccion r on r.id = cc.cfdi_id
    group by cc.legal_entity_id, cc.clase, cc.direccion
),
descripcion as (
    select legal_entity_id, clase, direccion, descripcion_cfdi
    from (
        select
            r.legal_entity_id,
            left(c.clave_prodserv, 6) as clase,
            r.direccion,
            c.descripcion_cfdi,
            row_number() over (
                partition by r.legal_entity_id, left(c.clave_prodserv, 6), r.direccion
                order by count(*) desc, c.descripcion_cfdi asc
            ) as rn
        from cfdi_con_direccion r
        join public.cfdi_conceptos c on c.cfdi_document_id = r.id
        where c.clave_prodserv ~ '^[0-9]{6,}$'
          and coalesce(c.descripcion_cfdi, '') <> ''
        group by r.legal_entity_id, left(c.clave_prodserv, 6), r.direccion, c.descripcion_cfdi
    ) t
    where rn = 1
),
-- Cobertura SOLO con reglas de la misma dirección y del MISMO client_rfc.
cobertura as (
    select
        cc.cfdi_id,
        cc.legal_entity_id,
        cc.clase,
        cc.direccion,
        min(case rl.match_level
                when 'class' then 1
                when 'family' then 2
                when 'segment' then 3
                else 9
            end) as nivel_rank
    from cfdi_clase cc
    join cfdi_con_direccion r on r.id = cc.cfdi_id
    join public.classification_rules rl
      on rl.tenant_id = r.organization_id
     and rl.is_active
     and rl.direccion = cc.direccion
     and rl.client_rfc = r.rfc_contribuyente
     and rl.match_level in ('class', 'family', 'segment')
     and left(cc.clase, length(rl.product_service_prefix)) = rl.product_service_prefix
    where cc.direccion <> 'indeterminada'
    group by cc.cfdi_id, cc.legal_entity_id, cc.clase, cc.direccion
),
cobertura_clase as (
    select legal_entity_id, clase, direccion, min(nivel_rank) as nivel_rank
    from cobertura
    group by legal_entity_id, clase, direccion
)
select
    c.legal_entity_id,
    c.clase,
    d.descripcion_cfdi as descripcion_ejemplo,
    c.cfdis_en_revision,
    c.importe_total,
    case
        when cob.nivel_rank = 1 then 'class'
        when cob.nivel_rank = 2 then 'family'
        when cob.nivel_rank = 3 then 'segment'
        else 'sin_regla'
    end as cobertura,
    c.cfdi_ejemplo_id,
    c.direccion
from conteo c
left join descripcion d
       on d.legal_entity_id = c.legal_entity_id
      and d.clase = c.clase
      and d.direccion = c.direccion
left join cobertura_clase cob
       on cob.legal_entity_id = c.legal_entity_id
      and cob.clase = c.clase
      and cob.direccion = c.direccion
order by c.cfdis_en_revision desc, c.importe_total desc, c.clase asc, c.direccion asc;

comment on view public.reglas_faltantes_por_clase is
    'B15: clases de ClaveProdServ en revisión por contribuyente y dirección (emitida/recibida/indeterminada), con la mejor cobertura de regla de esa misma dirección y client_rfc. security invoker: respeta RLS.';


-- ==== 0232_retenciones_subtipo.sql ====
-- ============================================================================
-- KONTIA — Retenciones por subtipo y RESICO sobre bienes (2026-12-13)
-- ----------------------------------------------------------------------------
-- Corrección del PR #139. Dos cambios de DATOS con criterio ya aprobado, más
-- una columna de ESQUEMA mínima para expresar el subtipo de las reglas.
--
-- 1. RET-ISR-626 → naturaleza_concepto = 'cualquiera', versión 2. El ISR RESICO
--    (Art. 113-J LISR) también aplica a actividad empresarial con bienes, no
--    sólo a servicios.
--
-- 2. `subtipo_concepto` en sat_reglas_retencion: distingue cuándo una regla de
--    `servicio` aplica. Sin esta columna, "comercial" y "profesional" se
--    traducen ambos a `servicio` y un servicio comercial en 612 dispararía el
--    10% de ISR y el 2/3 de IVA, que son sólo para profesionales.
--       · RET-ISR-612 y RET-IVA-PF se marcan subtipo_concepto = 'profesional'.
--       · Una regla sin subtipo aplica a cualquier servicio (comportamiento
--         anterior); se deja así para no romper otras reglas.
--
-- Defensiva e idempotente. No borra nada.
-- ============================================================================

alter table public.sat_reglas_retencion
    add column if not exists subtipo_concepto text;

-- Check de valores del subtipo. Se quita cualquier CHECK previo y se recrea.
do $$
declare
    r record;
begin
    for r in
        select c.conname
        from pg_constraint c
        join pg_class t on t.oid = c.conrelid
        join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = 'public'
          and t.relname = 'sat_reglas_retencion'
          and c.contype = 'c'
          and pg_get_constraintdef(c.oid) ilike '%subtipo_concepto%'
    loop
        execute format('alter table public.sat_reglas_retencion drop constraint %I', r.conname);
        raise notice 'DROP CHECK subtipo_concepto: %', r.conname;
    end loop;

    alter table public.sat_reglas_retencion
        add constraint sat_reglas_retencion_subtipo_chk
        check (subtipo_concepto is null or subtipo_concepto in
            ('profesional', 'arrendamiento', 'autotransporte', 'comercial', 'bien'));
end $$;

-- 1. RESICO ISR → cualquiera (aplica a bienes y servicios), versión 2.
update public.sat_reglas_retencion
   set naturaleza_concepto = 'cualquiera',
       version = 2,
       fundamento = 'Art. 113-J LISR — retención del 1.25% en el régimen simplificado de confianza de personas físicas, aplicable a servicios y a actividad empresarial con bienes.',
       actualizado_en = now()
 where codigo = 'RET-ISR-626'
   and estado = 'aprobada';

-- 2. Las reglas de profesionales se acotan por subtipo para no atrapar
--    servicios comerciales u oficios.
update public.sat_reglas_retencion
   set subtipo_concepto = 'profesional',
       version = version + 1,
       actualizado_en = now()
 where codigo in ('RET-ISR-612', 'RET-IVA-PF')
   and estado = 'aprobada';

comment on column public.sat_reglas_retencion.subtipo_concepto is
    'Subclasificación del concepto a la que aplica la regla (profesional, arrendamiento, autotransporte, comercial, bien). NULL = aplica a cualquier servicio de la naturaleza base.';

