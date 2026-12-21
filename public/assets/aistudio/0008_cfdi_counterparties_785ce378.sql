-- ============================================================================
-- KONTIA — Migración 0008: código postal del domicilio fiscal del receptor
-- ----------------------------------------------------------------------------
-- Aplicar después de 0007. Idempotente.
--
-- POR QUÉ
--
-- El CFDI 4.0 incluye `DomicilioFiscalReceptor` en el nodo Receptor: es el
-- código postal del domicilio fiscal del receptor, y es OBLIGATORIO en la
-- versión 4.0. El parser lo leía implícitamente (vía el nodo) pero no se
-- persistía, así que se perdía.
--
-- ALCANCE — qué es y qué NO es este dato
--
-- Es un CÓDIGO POSTAL de 5 dígitos, no una dirección. La dirección completa
-- (calle, número, colonia) sólo existe en la Constancia de Situación Fiscal.
-- Verificado: el Anexo 29 de la RMF también expone únicamente el código postal
-- como "domicilio fiscal" en la LRFC. Este campo sirve para segmentación
-- geográfica y para detectar la franja fronteriza (que determina la tasa de IVA
-- del 8%), NO para reconstruir un domicilio.
alter table public.cfdi_documents
    add column if not exists receiver_domicilio_cp text;

comment on column public.cfdi_documents.receiver_domicilio_cp is
    'Código postal del domicilio fiscal del receptor (CFDI 4.0, atributo '
    'DomicilioFiscalReceptor). Es sólo el CP, no la dirección completa.';

-- Índice para segmentación por CP y detección de franja fronteriza.
create index if not exists idx_cfdi_receiver_cp
    on public.cfdi_documents (receiver_domicilio_cp)
    where receiver_domicilio_cp is not null;


-- ============================================================================
-- Vista de contrapartes
-- ============================================================================
-- No se justifica una tabla propia: los datos ya están en `cfdi_documents` y
-- duplicarlos crearía un segundo lugar que mantener sincronizado. Una vista
-- agregada da la red de contrapartes sin riesgo de desincronización.
--
-- Interpretación de `rol`:
--   emisor    -> la contraparte EMITIÓ el CFDI. Si el contribuyente es el
--                receptor, es un PROVEEDOR.
--   receptor  -> la contraparte RECIBIÓ el CFDI. Si el contribuyente es el
--                emisor, es un CLIENTE.
create or replace view public.cfdi_counterparties
with (security_invoker = true) as
with lados as (
    -- La contraparte actúa como emisor
    select
        organization_id,
        legal_entity_id,
        issuer_rfc as rfc,
        issuer_name as nombre,
        issuer_tax_regime as regimen_fiscal,
        'emisor'::text as rol,
        issue_date,
        total_amount,
        cfdi_type
    from public.cfdi_documents
    union all
    -- La contraparte actúa como receptor
    select
        organization_id,
        legal_entity_id,
        receiver_rfc as rfc,
        receiver_name as nombre,
        receiver_tax_regime as regimen_fiscal,
        'receptor'::text as rol,
        issue_date,
        total_amount,
        cfdi_type
    from public.cfdi_documents
)
select
    organization_id,
    legal_entity_id,
    rfc,
    -- El nombre más reciente observado es el que más probabilidad tiene de estar
    -- correcto: las razones sociales cambian y un nombre viejo es peor que ninguno.
    (array_agg(nombre order by issue_date desc))[1] as nombre,
    (array_agg(regimen_fiscal order by issue_date desc)
        filter (where regimen_fiscal is not null))[1] as regimen_fiscal,
    rol,
    count(*)::bigint as cfdi_count,
    min(issue_date) as primera_operacion,
    max(issue_date) as ultima_operacion,
    sum(case when cfdi_type = 'I' then total_amount else 0 end) as total_ingresos,
    sum(case when cfdi_type = 'E' then total_amount else 0 end) as total_egresos
from lados
group by organization_id, legal_entity_id, rfc, rol;

comment on view public.cfdi_counterparties is
    'Red de contrapartes derivada de cfdi_documents. rol=emisor: la contraparte '
    'emitió el CFDI (proveedor si el contribuyente es receptor). rol=receptor: '
    'la contraparte lo recibió (cliente si el contribuyente es emisor).';


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La columna existe:
--   select column_name, data_type from information_schema.columns
--    where table_schema='public' and table_name='cfdi_documents'
--      and column_name='receiver_domicilio_cp';
--
-- 2. La vista existe y tiene security_invoker:
--   select c.relname, c.reloptions from pg_class c
--     join pg_namespace n on n.oid = c.relnamespace
--    where n.nspname='public' and c.relname='cfdi_counterparties';
--   -- Esperado: reloptions = {security_invoker=true}
--
-- 3. La vista respeta RLS (con un usuario sin políticas no debe devolver filas):
--   select count(*) from public.cfdi_counterparties;
