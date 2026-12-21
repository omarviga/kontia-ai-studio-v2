-- ============================================================================
-- KONTIA — Migración 0020: evidencia de la prestación del servicio
-- ----------------------------------------------------------------------------
-- Aplicar después de 0019. Idempotente.
--
-- POR QUÉ
--
-- Un CFDI prueba que se EMITIÓ un comprobante, no que el servicio se PRESTÓ. Para
-- deducir el gasto y acreditar el IVA, el SAT exige demostrar la materialidad de
-- la operación: contrato, orden de servicio, reporte, entregable, fotos, acuses.
-- Sin esa evidencia, el gasto es vulnerable en una auditoría aunque el CFDI sea
-- válido y esté vigente.
--
-- El caso conocido que lo motiva: facturas de una persona física por «SERVICIO»
-- de refrigeración. El CFDI dice «SERVICIO» y nada más. No hay orden de trabajo,
-- ni reporte, ni entregable asociado. Fiscalmente es un hueco.
--
-- QUÉ NO HACE ESTA MIGRACIÓN
--
-- No obliga a que toda factura tenga evidencia: eso rompería la importación en
-- masa y los CFDI que no lo requieren (mercancía). La exigencia se aplica como
-- VALIDACIÓN, por tipo de operación, y se reporta como hallazgo. La tabla sólo
-- guarda la evidencia cuando existe.
--
-- DIFERENCIA CON `xml_storage_path`
--
-- `cfdi_documents.xml_storage_path` apunta al XML del comprobante, que es el
-- documento FISCAL. La evidencia es otra cosa: el soporte de que la operación
-- ocurrió. Por eso va en su propia tabla y puede haber varias piezas por factura.

create table if not exists public.cfdi_evidence (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
    cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,

    -- Tipo de soporte. Cerrado a una lista: un campo libre se llena de variantes y
    -- deja de poder validarse.
    evidence_type text not null check (evidence_type in (
        'contrato',
        'orden_servicio',
        'reporte',
        'entregable',
        'foto',
        'correo',
        'acuse',
        'otro'
    )),

    -- Descripción obligatoria: aunque no se adjunte archivo, debe quedar registrado
    -- QUÉ evidencia la prestación. Una fila sin descripción no prueba nada.
    description text not null check (length(trim(description)) > 0),

    -- Ruta del archivo en Supabase Storage o en el sistema de archivos. Opcional:
    -- puede registrarse sólo la referencia documental (p. ej. «orden de trabajo
    -- folio 1234, en resguardo físico»).
    storage_path text,

    -- Cuándo se prestó el servicio, si difiere de la fecha de emisión del CFDI.
    evidence_date date,

    -- Autor del registro. NOT NULL, igual que en el resto del esquema: la evidencia
    -- sin responsable no es auditable.
    created_by uuid not null references auth.users(id),
    created_at timestamptz not null default now(),

    -- La misma evidencia no se repite dentro de una factura.
    constraint cfdi_evidence_unica unique (cfdi_document_id, evidence_type, description)
);

comment on table public.cfdi_evidence is
    'Soporte documental de que el servicio se prestó (materialidad). Distinto del '
    'XML del CFDI, que sólo prueba que el comprobante se emitió.';

create index if not exists cfdi_evidence_cfdi_idx
    on public.cfdi_evidence (cfdi_document_id);
create index if not exists cfdi_evidence_org_idx
    on public.cfdi_evidence (organization_id);

-- ============================================================================
-- RLS: mismo patrón que el resto del esquema
-- ============================================================================
alter table public.cfdi_evidence enable row level security;

drop policy if exists cfdi_evidence_select on public.cfdi_evidence;
create policy cfdi_evidence_select on public.cfdi_evidence
    for select using (public.is_org_member(organization_id));

-- Escritura reservada a quien captura o revisa información fiscal.
drop policy if exists cfdi_evidence_insert on public.cfdi_evidence;
create policy cfdi_evidence_insert on public.cfdi_evidence
    for insert with check (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

drop policy if exists cfdi_evidence_update on public.cfdi_evidence;
create policy cfdi_evidence_update on public.cfdi_evidence
    for update using (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

drop policy if exists cfdi_evidence_delete on public.cfdi_evidence;
create policy cfdi_evidence_delete on public.cfdi_evidence
    for delete using (
        public.has_org_role(organization_id, array['owner', 'admin', 'accountant'])
    );

grant select, insert, update, delete on public.cfdi_evidence to authenticated;

-- ============================================================================
-- Función: ¿la factura tiene evidencia de la prestación?
-- ============================================================================
-- Devuelve un resumen por factura para que las validaciones no tengan que hacer
-- N consultas. `security invoker` a propósito: respeta RLS y no amplía privilegios.
create or replace function public.cfdi_evidence_status(p_legal_entity_id uuid)
returns table (
    cfdi_document_id uuid,
    piezas integer,
    tipos text[]
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
    select
        e.cfdi_document_id,
        count(*)::integer as piezas,
        array_agg(distinct e.evidence_type order by e.evidence_type) as tipos
      from public.cfdi_evidence e
     where e.legal_entity_id = p_legal_entity_id
     group by e.cfdi_document_id;
$$;

comment on function public.cfdi_evidence_status(uuid) is
    'Cuántas piezas de evidencia y de qué tipo tiene cada CFDI de la entidad.';

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La tabla existe con RLS:
--   select relname, relrowsecurity from pg_class where relname='cfdi_evidence';
--   -- Esperado: relrowsecurity = true.
--
-- 2. Políticas creadas:
--   select policyname from pg_policies where tablename='cfdi_evidence';
--   -- Esperado: 4.
--
-- 3. La función responde:
--   select * from public.cfdi_evidence_status('<entidad>');
--
-- 4. El CHECK rechaza un tipo inventado:
--   insert into public.cfdi_evidence
--     (organization_id, legal_entity_id, cfdi_document_id, evidence_type,
--      description, created_by)
--   values ('<org>','<ent>','<cfdi>','inventado','x','<usuario>');
--   -- Esperado: ERROR check_violation.
--
-- 5. El CHECK rechaza una descripción vacía (evidencia sin contenido no prueba nada).
--   Verificado por test:retenciones-expediente.
