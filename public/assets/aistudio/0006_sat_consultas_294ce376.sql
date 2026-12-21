-- ============================================================================
-- KONTIA — Migración 0006: consultas SAT (caché + listados 69-B)
-- ----------------------------------------------------------------------------
-- Aplicar después de 0005. Idempotente.
--
-- CONTEXTO — qué se verificó antes de escribir esto
--
-- 1. El listado público de 69-B RESPONDE y es usable:
--      http://omawww.sat.gob.mx/cifras_sat/Documents/Listado_Completo_69-B.csv
--      HTTP 200 · 4.5 MB · 14 247 filas · 14 054 RFCs únicos
--    Tres características que condicionan el diseño:
--      a) Es HTTP (la variante HTTPS falla) — el fetch debe permitirlo.
--      b) Está en LATIN-1, no UTF-8. Decodificar como UTF-8 corrompe acentos.
--      c) NO son tres listados: es UNO con una columna "Situación del
--         contribuyente". Distribución real medida:
--            11197  "Definitivo"
--             1635  "Sentencia Favorable"
--              970  "Presunto"
--              340  "Desvirtuado"
--    Los valores "Sentencia Favorable" y "Desvirtuado" no estaban en el diseño
--    original. Además, un mismo RFC puede aparecer con VARIAS situaciones a lo
--    largo del tiempo: el scoring debe usar la MÁS RECENTE.
--
-- 2. NO se encontró endpoint público para consultar el padrón RFC:
--      rfc.sat.gob.mx/... -> no resuelve
--      ConsultaCFDIService.svc -> su única operación es `Consulta`, que valida
--      un CFDI por expresionImpresa, NO consulta el padrón.
--    Por eso esta migración NO crea tablas para el padrón RFC: no hay fuente.
--    `consulta_type` deja el valor 'rfc' preparado para cuando se resuelva (con
--    CIEC o con un endpoint verificado).
-- ============================================================================


-- ============================================================================
-- 1. Caché de consultas SAT
-- ============================================================================
-- Evita golpear al SAT en cada consulta. La escribe y la lee SÓLO el backend
-- (Edge Functions con service_role), por eso RLS activo y sin políticas.
create table if not exists public.sat_consulta_cache (
    id uuid primary key default gen_random_uuid(),
    consulta_type text not null check (consulta_type in (
        'rfc', 'opinion_32d', 'buzon', 'declaraciones', 'listado_69b', 'cfdi_uuid'
    )),
    -- Clave de la consulta. Ej: 'rfc:GIM940218AA1', 'cfdi:<uuid>'.
    query_key text not null,
    result jsonb not null,
    -- Marca de tiempo de la fuente, para saber si el dato envejeció.
    fetched_at timestamptz not null default now(),
    expires_at timestamptz not null,
    created_at timestamptz not null default now(),
    unique (consulta_type, query_key)
);

create index if not exists idx_sat_cache_lookup
  on public.sat_consulta_cache (consulta_type, query_key);
-- Permite purgar lo vencido sin recorrer la tabla.
create index if not exists idx_sat_cache_expiry
  on public.sat_consulta_cache (expires_at);

alter table public.sat_consulta_cache enable row level security;
-- Sin políticas a propósito: sólo service_role (que salta RLS) la usa.


-- ============================================================================
-- 2. Listados 69-B
-- ============================================================================
-- Modelo por FILA del listado, no por RFC: un contribuyente puede aparecer en
-- varias publicaciones con situaciones distintas (Presunto -> Definitivo, o
-- Presunto -> Desvirtuado). Guardar sólo la última perdería la trazabilidad y
-- haría imposible reconstruir por qué se marcó un RFC.
create table if not exists public.sat_listas_69b (
    id uuid primary key default gen_random_uuid(),
    lista_type text not null check (lista_type in (
        'presunto', 'definitivo', 'desvirtuado', 'sentencia_favorable'
    )),
    rfc text not null,
    nombre_contribuyente text,
    -- Fecha de la publicación en el DOF/SAT, para ordenar la vigencia.
    fecha_publicacion date,
    -- Oficio global (texto libre): identifica la resolución.
    oficio_global text,
    -- Fila completa del CSV, por si se necesita para auditoría.
    datos_completos jsonb,
    -- Fecha del archivo del que salió la fila (columna "Información actualizada al").
    archivo_fecha date,
    created_at timestamptz not null default now(),
    -- Una misma situación para un RFC aparece una sola vez por archivo.
    -- `fecha_publicacion` puede ser NULL, y en PostgreSQL los NULL no colisionan
    -- entre sí en un unique: para esa fila la unicidad la aporta el índice
    -- parcial de abajo, que usa `archivo_fecha` como desempate.
    unique (lista_type, rfc, fecha_publicacion)
);

-- Unicidad cuando `fecha_publicacion` es NULL (el unique no cubre NULLs).
create unique index if not exists uq_sat_69b_sin_fecha
  on public.sat_listas_69b (lista_type, rfc, archivo_fecha)
  where fecha_publicacion is null;

create index if not exists idx_sat_69b_rfc on public.sat_listas_69b (rfc);
create index if not exists idx_sat_69b_tipo on public.sat_listas_69b (lista_type);
-- El scoring consulta el RFC y ordena por fecha: este índice cubre ambos.
create index if not exists idx_sat_69b_rfc_fecha
  on public.sat_listas_69b (rfc, fecha_publicacion desc nulls last);

alter table public.sat_listas_69b enable row level security;

-- Lectura pública para usuarios autenticados: el listado 69-B es público por ley
-- (Art. 69-B del CFF), así que cualquier miembro puede consultarlo.
drop policy if exists sat_listas_69b_read on public.sat_listas_69b;
create policy sat_listas_69b_read on public.sat_listas_69b
for select to authenticated
using ( true );


-- ============================================================================
-- 3. Control de sincronización de los listados
-- ============================================================================
-- Las URLs de los listados cambian con los años, así que se registran aquí en
-- lugar de codificarlas en el código: actualizar la fuente no debe requerir un
-- despliegue.
create table if not exists public.sat_listado_fuentes (
    id uuid primary key default gen_random_uuid(),
    nombre text not null unique,
    url text not null,
    -- Codificación del archivo. Verificado: el listado 69-B viene en latin1.
    encoding text not null default 'latin1',
    is_active boolean not null default true,
    -- Última sincronización correcta y su resultado.
    last_synced_at timestamptz,
    last_row_count int,
    last_error text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.sat_listado_fuentes enable row level security;
-- Sólo backend.

-- Fuente verificada el 2026-10-15 (HTTP 200, 14 247 filas, latin-1).
insert into public.sat_listado_fuentes (nombre, url, encoding)
values (
    'listado_completo_69b',
    'http://omawww.sat.gob.mx/cifras_sat/Documents/Listado_Completo_69-B.csv',
    'latin1'
)
on conflict (nombre) do nothing;


-- ============================================================================
-- 4. Trigger de updated_at para las fuentes
-- ============================================================================
-- Reutiliza la función creada en la migración 0003.
drop trigger if exists trg_sat_listado_fuentes_updated_at on public.sat_listado_fuentes;
create trigger trg_sat_listado_fuentes_updated_at
  before update on public.sat_listado_fuentes
  for each row execute function public.touch_updated_at();


-- ============================================================================
-- 5. Verificación
-- ============================================================================
-- 5.1 Ninguna tabla sin RLS:
--   select tablename from pg_tables
--    where schemaname='public' and rowsecurity=false;   -- 0 filas
--
-- 5.2 Las tres tablas nuevas existen con RLS:
--   select tablename, rowsecurity from pg_tables
--    where schemaname='public'
--      and tablename in ('sat_consulta_cache','sat_listas_69b','sat_listado_fuentes');
--
-- 5.3 La fuente quedó registrada:
--   select nombre, url, encoding, is_active from public.sat_listado_fuentes;
