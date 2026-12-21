
-- ==== 0031_estrategia_manual.sql ====
-- ============================================================================
-- KONTIA — Migración 0031: estrategia `manual` para conciliaciones humanas
-- ----------------------------------------------------------------------------
-- Aplicar después de 0030. Idempotente.
--
-- POR QUÉ
--
-- El motor automático sólo puede emitir las estrategias que conoce
-- (`exact_1_1`, `fuzzy`, `fx_tolerance`, `n_m_global`, `n_m_partial`,
-- `contextual`, `compositional`). No existe ninguna que represente «un humano
-- eligió este CFDI».
--
-- El caso real que obligó: un pago de $289,000.00 con la leyenda del banco
-- «PAGO CUENTA DE TERCERO ... moto honda» tiene TRES CFDI de POWER MOTO por
-- exactamente $289,000.00 — anticipo (I), aplicación del anticipo (E) y factura del
-- vehículo (I). El empate por importe es ambiguo por construcción: el motor hace bien
-- en no proponer, y la decisión es humana.
--
-- Sin esta estrategia, esa decisión se registraba con una estrategia automática falsa
-- (`exact_1_1`) o no se registraba. Un match manual debe distinguirse de una
-- estimación del motor: es una decisión atribuible a un usuario.
--
-- El estado ya contemplaba el caso: `reconciliation_matches.status` acepta
-- `manual_override` desde su definición original. Ese estado es el que se usa, y el
-- motor automático lo PRESERVA al re-ejecutar.

alter table public.reconciliation_matches
    drop constraint if exists reconciliation_matches_strategy_check;

alter table public.reconciliation_matches
    add constraint reconciliation_matches_strategy_check
    check (strategy in (
        'exact_1_1',
        'fuzzy',
        'fx_tolerance',
        'n_m_global',
        'n_m_partial',
        'contextual',
        'compositional',
        -- Decisión humana: no es una estimación del motor.
        'manual'
    ));

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La restricción admite `manual` y sigue rechazando valores inventados:
--   insert ... strategy = 'manual'  -> OK
--   insert ... strategy = 'inventado' -> ERROR 23514
--
-- 2. Un match manual usa `status = 'manual_override'` y no se borra al re-ejecutar
--    la conciliación automática.
--
-- 3. Los matches existentes conservan su estrategia (la restricción es más amplia,
--    no más estricta).
--
-- Verificado por test:conciliacion-invariantes.


-- ==== 0032_sat_listado_fuentes_read.sql ====
/**
 * 0032 — Lectura del estado de los listados del SAT
 * ---------------------------------------------------------------------------
 * DEFECTO QUE CORRIGE
 *
 * `sat_listado_fuentes` tenía RLS activado y **ninguna política**, así que ninguna
 * consulta con JWT de usuario podía leerla: la aplicación no podía saber cuándo se
 * sincronizó por última vez el listado 69-B ni cuántos renglones trae.
 *
 * Consecuencia real: el motor emitía (o dejaba de emitir) hallazgos del 69-B sin poder
 * decir en el dictamen si el cruce se hizo contra una lista de ayer o de hace un año.
 * Lo detectó `test:69b`: `estadoLista69B()` devolvía `null`.
 *
 * POR QUÉ ES SÓLO LECTURA
 *
 * Es dato de referencia GLOBAL (no por organización), igual que `sat_listas_69b`. Se
 * escribe únicamente desde la Edge Function `sync-69b-lists` con service_role. Exponer
 * INSERT aquí permitiría falsear la procedencia del listado.
 */

grant select on public.sat_listado_fuentes to authenticated;

drop policy if exists sat_listado_fuentes_read on public.sat_listado_fuentes;
create policy sat_listado_fuentes_read
  on public.sat_listado_fuentes
  for select
  to authenticated
  using (true);

comment on table public.sat_listado_fuentes is
  'Fuentes de los listados públicos del SAT (69-B). Dato global de referencia: sólo lectura para usuarios; escribe el sincronizador con service_role.';


-- ==== 0033_catalogos_pago.sql ====
/**
 * 0033 — Catálogos de Forma de Pago y Método de Pago
 * ---------------------------------------------------------------------------
 * MOTIVO
 *
 * `cfdi_documents.payment_form` y `payment_method` se guardaban como texto libre. Nada
 * validaba que «03» fuera transferencia ni que un PPD no debiera traer forma de pago:
 * el importador copiaba lo que el XML dijera, aunque dijera «99» en un PUE o una clave
 * inexistente.
 *
 * FUENTE DE LAS CLAVES
 *
 * Los valores son los del `c_FormaPago` y `c_MetodoPago` de la publicación oficial del
 * SAT (`catCFDI.xsd`, CFDI 4.0). Son enumeraciones pequeñas y estables desde CFDI 3.3.
 *
 * Esta migración las SEMBRRA para no dejar el sistema bloqueado esperando una descarga;
 * `scripts/cargar-catalogo-sat.py` las refresca desde el XSD oficial, que es la
 * autoridad. Si una clave cambia en el SAT, la recarga lo corrige sin migración.
 *
 * POR QUÉ SON TABLAS Y NO UN `CHECK` EN `cfdi_documents`
 *
 * Un `check` con la lista incrustada obligaría a migrar para añadir una clave nueva del
 * SAT, y no dejaría registrar la descripción para mostrarla en la UI. Además el catálogo
 * es dato de referencia compartido y versionable.
 */

create table if not exists public.sat_forma_pago (
  clave text primary key,
  descripcion text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.sat_metodo_pago (
  clave text primary key,
  descripcion text not null,
  updated_at timestamptz not null default now()
);

alter table public.sat_forma_pago enable row level security;
alter table public.sat_metodo_pago enable row level security;

grant select on public.sat_forma_pago to authenticated;
grant select on public.sat_metodo_pago to authenticated;

drop policy if exists sat_forma_pago_read on public.sat_forma_pago;
create policy sat_forma_pago_read
  on public.sat_forma_pago for select to authenticated using (true);

drop policy if exists sat_metodo_pago_read on public.sat_metodo_pago;
create policy sat_metodo_pago_read
  on public.sat_metodo_pago for select to authenticated using (true);

comment on table public.sat_forma_pago is
  'c_FormaPago del SAT (CFDI 4.0). Dato de referencia global: sólo lectura para usuarios; lo refresca cargar-catalogo-sat.py desde catCFDI.xsd.';
comment on table public.sat_metodo_pago is
  'c_MetodoPago del SAT (PUE/PPD). Dato de referencia global: sólo lectura para usuarios.';

insert into public.sat_forma_pago (clave, descripcion) values
  ('01', 'Efectivo'),
  ('02', 'Cheque nominativo'),
  ('03', 'Transferencia electrónica de fondos'),
  ('04', 'Tarjeta de crédito'),
  ('05', 'Monedero electrónico'),
  ('06', 'Dinero electrónico'),
  ('08', 'Vales de despensa'),
  ('12', 'Dación en pago'),
  ('13', 'Pago por subrogación'),
  ('14', 'Pago por consignación'),
  ('15', 'Condonación'),
  ('17', 'Compensación'),
  ('23', 'Novación'),
  ('24', 'Confusión'),
  ('25', 'Remisión de deuda'),
  ('26', 'Prescripción o caducidad'),
  ('27', 'A satisfacción del acreedor'),
  ('28', 'Tarjeta de débito'),
  ('29', 'Tarjeta de servicios'),
  ('30', 'Aplicación de anticipos'),
  ('31', 'Intermediario pagos'),
  ('99', 'Por definir')
on conflict (clave) do update set
  descripcion = excluded.descripcion,
  updated_at = now();

insert into public.sat_metodo_pago (clave, descripcion) values
  ('PUE', 'Pago en una sola exhibición'),
  ('PPD', 'Pago en parcialidades o diferido')
on conflict (clave) do update set
  descripcion = excluded.descripcion,
  updated_at = now();

-- Registro de la carga, igual que el resto de catálogos del SAT.
insert into public.sat_catalogo_cargas (catalogo, version, claves, descripciones, origen, hash_fuente)
values
  ('FormaPago', 'anexo20-cfdi40', 22, 22, 'semilla migración 0033', null),
  ('MetodoPago', 'anexo20-cfdi40', 2, 2, 'semilla migración 0033', null)
on conflict do nothing;


-- ==== 0034_nomina_dispersion.sql ====
/**
 * 0034 — Dispersión bancaria de nómina
 * ---------------------------------------------------------------------------
 * MOTIVO
 *
 * Kontia tiene movimientos bancarios de nómina ($55,593.60 · $56,692.00 · $56,177.60 en
 * abril 2024) que **no se pueden conciliar con nada**: no hay CFDI de nómina importado y
 * el motor de conciliación solo cruza movimientos contra comprobantes. Esos tres pagos
 * quedan huérfanos para siempre.
 *
 * Chekdor (`chekador-v2/`) resuelve el origen: genera un archivo de **dispersión
 * bancaria** que dice, por trabajador, cuánto debía salir:
 *
 *   SEC|CLABE_18|MONTO|NOMBRE|CONCEPTO_SPEI|RFC
 *
 * Con esa lista, el movimiento del banco (que es un solo importe global) se puede
 * conciliar contra la SUMA de la dispersión. Si difieren, la diferencia es el hallazgo:
 * el banco pagó algo que no está en la dispersión (o al revés).
 *
 * POR QUÉ TABLAS PROPIAS Y NO `cfdi_hallazgos`
 *
 * `cfdi_hallazgos.cfdi_document_id` es NOT NULL y la nómina no genera CFDI en este flujo.
 * Forzar el hallazgo dentro de esa tabla obligaría a inventar un CFDI o a relajar la
 * llave. El resultado de la conciliación vive en la cabecera de la dispersión
 * (`estado`, `diferencia`), que es donde se consulta.
 *
 * IDEMPOTENCIA
 *
 * `unique (legal_entity_id, file_hash)`: reimportar el mismo archivo actualiza, no duplica.
 */

create table if not exists public.payroll_disbursements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  legal_entity_id uuid not null,
  /** Fecha en que se ejecutó el pago (no la del archivo: el layout no la trae). */
  period_date date not null,
  source text not null default 'chekdor_dispersion',
  /** SHA-256 del archivo importado: identifica la dispersión y da idempotencia. */
  file_hash text not null,
  total numeric(14, 2) not null,
  lineas integer not null,
  /** Concepto SPEI observado; sirve para rastrear el origen. */
  concepto text,
  /** Movimiento bancario conciliado contra esta dispersión. */
  bank_transaction_id uuid references public.bank_transactions(id) on delete set null,
  /** banco − dispersión. Positivo: el banco pagó de más. */
  diferencia numeric(14, 2),
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'conciliado', 'diferencia', 'sin_movimiento')),
  nota text,
  imported_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  unique (legal_entity_id, file_hash)
);

create table if not exists public.payroll_disbursement_lines (
  id uuid primary key default gen_random_uuid(),
  disbursement_id uuid not null
    references public.payroll_disbursements(id) on delete cascade,
  sec integer not null,
  clabe text not null,
  monto numeric(14, 2) not null,
  nombre text not null,
  concepto text not null,
  rfc text not null,
  created_at timestamptz not null default now(),
  unique (disbursement_id, sec)
);

create index if not exists idx_payroll_disbursements_entidad
  on public.payroll_disbursements (legal_entity_id, period_date desc);
create index if not exists idx_payroll_disbursements_movimiento
  on public.payroll_disbursements (bank_transaction_id);
create index if not exists idx_payroll_disbursement_lines_disp
  on public.payroll_disbursement_lines (disbursement_id);

alter table public.payroll_disbursements enable row level security;
alter table public.payroll_disbursement_lines enable row level security;

grant select, insert, update, delete on public.payroll_disbursements to authenticated;
grant select, insert, update, delete on public.payroll_disbursement_lines to authenticated;

-- Lectura: cualquier miembro de la organización.
drop policy if exists payroll_disbursements_select_member on public.payroll_disbursements;
create policy payroll_disbursements_select_member
  on public.payroll_disbursements for select to authenticated
  using (is_org_member(organization_id));

-- Escritura: mismos roles que el resto del módulo fiscal.
drop policy if exists payroll_disbursements_insert_writer on public.payroll_disbursements;
create policy payroll_disbursements_insert_writer
  on public.payroll_disbursements for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists payroll_disbursements_update_writer on public.payroll_disbursements;
create policy payroll_disbursements_update_writer
  on public.payroll_disbursements for update to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists payroll_disbursements_delete_writer on public.payroll_disbursements;
create policy payroll_disbursements_delete_writer
  on public.payroll_disbursements for delete to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

-- Líneas: heredan el permiso de su cabecera.
drop policy if exists payroll_disbursement_lines_select_member on public.payroll_disbursement_lines;
create policy payroll_disbursement_lines_select_member
  on public.payroll_disbursement_lines for select to authenticated
  using (exists (
    select 1 from public.payroll_disbursements d
    where d.id = disbursement_id and is_org_member(d.organization_id)
  ));

drop policy if exists payroll_disbursement_lines_insert_writer on public.payroll_disbursement_lines;
create policy payroll_disbursement_lines_insert_writer
  on public.payroll_disbursement_lines for insert to authenticated
  with check (exists (
    select 1 from public.payroll_disbursements d
    where d.id = disbursement_id
      and has_org_role(d.organization_id, array['owner','admin','accountant','treasury'])
  ));

drop policy if exists payroll_disbursement_lines_update_writer on public.payroll_disbursement_lines;
create policy payroll_disbursement_lines_update_writer
  on public.payroll_disbursement_lines for update to authenticated
  using (exists (
    select 1 from public.payroll_disbursements d
    where d.id = disbursement_id
      and has_org_role(d.organization_id, array['owner','admin','accountant','treasury'])
  ));

drop policy if exists payroll_disbursement_lines_delete_writer on public.payroll_disbursement_lines;
create policy payroll_disbursement_lines_delete_writer
  on public.payroll_disbursement_lines for delete to authenticated
  using (exists (
    select 1 from public.payroll_disbursements d
    where d.id = disbursement_id
      and has_org_role(d.organization_id, array['owner','admin','accountant','treasury'])
  ));

comment on table public.payroll_disbursements is
  'Dispersión bancaria de nómina (layout Chekdor). Permite conciliar el movimiento bancario global contra la suma por trabajador.';
comment on column public.payroll_disbursements.diferencia is
  'banco − dispersión. Positivo significa que el banco pagó más de lo que se dispersó.';


-- ==== 0035_journal_imports.sql ====
/**
 * 0035 — Pólizas contables importadas (CONTPAQi)
 * ---------------------------------------------------------------------------
 * MOTIVO
 *
 * Kontia ya cruza recibos de nómina → dispersión → banco. Falta el eslabón contable: la
 * PÓLIZA. Sin ella no se puede responder la pregunta que un contador hace primero:
 * «¿lo que dice la contabilidad coincide con lo que dicen los recibos y el banco?».
 *
 * La póliza es la fuente contable autoritativa. El ejemplo real que se usa para validar:
 *
 *   P 30/04/2024 ... "Provisión Nómina Abril 2024" 76,669.56 0 0
 *   M 510001001 "Sueldos y Salarios" 66,261.68 0 1 ""
 *   ...
 *   M 110001002 "Sueldos x Pagar SPEI" 0 64,573.20 1 ""
 *
 * Ese «Sueldos x Pagar SPEI» de 64,573.20 NO coincide con ningún corte de recibos que
 * tengamos (56,177.60 del 16–30 de abril; 116,235.20 de todo abril). La póliza existe
 * justamente para poder perseguir esa diferencia.
 *
 * POR QUÉ SE GUARDAN LOS MOVIMIENTOS
 *
 * Una póliza balanceada de la que sólo se guarda el total no permite nada: hay que poder
 * ver a qué cuenta fue cada cargo/abono para cruzarla contra banco y nómina.
 *
 * IDEMPOTENCIA
 *
 * `unique (legal_entity_id, file_hash)`: reimportar la misma póliza actualiza, no duplica.
 */

create table if not exists public.journal_imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  legal_entity_id uuid not null,
  /** Fecha de la póliza (dd/mm/aaaa en el archivo → date aquí). */
  fecha date not null,
  /** Folio/número de póliza tal como viene en el archivo. */
  folio text,
  /** Clase de póliza (ingresos/egresos/diario) si el layout la trae. */
  clase text,
  concepto text not null,
  total_debe numeric(14, 2) not null,
  total_haber numeric(14, 2) not null,
  /** Resultado de la validación de cuadre, persistido para poder filtrar. */
  cuadra boolean not null,
  diferencia numeric(14, 2) not null,
  source text not null default 'contpaqi',
  file_hash text not null,
  imported_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  unique (legal_entity_id, file_hash)
);

create table if not exists public.journal_import_lines (
  id uuid primary key default gen_random_uuid(),
  journal_import_id uuid not null
    references public.journal_imports(id) on delete cascade,
  /** Orden dentro de la póliza (el del archivo). */
  numero integer not null,
  cuenta text not null,
  concepto text not null,
  debe numeric(14, 2) not null,
  haber numeric(14, 2) not null,
  /** Referencia libre del layout (UUID, folio, etc.). */
  referencia text,
  created_at timestamptz not null default now(),
  unique (journal_import_id, numero)
);

create index if not exists idx_journal_imports_entidad
  on public.journal_imports (legal_entity_id, fecha desc);
create index if not exists idx_journal_import_lines_import
  on public.journal_import_lines (journal_import_id);
create index if not exists idx_journal_import_lines_cuenta
  on public.journal_import_lines (cuenta);

alter table public.journal_imports enable row level security;
alter table public.journal_import_lines enable row level security;

grant select, insert, update, delete on public.journal_imports to authenticated;
grant select, insert, update, delete on public.journal_import_lines to authenticated;

drop policy if exists journal_imports_select_member on public.journal_imports;
create policy journal_imports_select_member
  on public.journal_imports for select to authenticated
  using (is_org_member(organization_id));

drop policy if exists journal_imports_insert_writer on public.journal_imports;
create policy journal_imports_insert_writer
  on public.journal_imports for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists journal_imports_update_writer on public.journal_imports;
create policy journal_imports_update_writer
  on public.journal_imports for update to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists journal_imports_delete_writer on public.journal_imports;
create policy journal_imports_delete_writer
  on public.journal_imports for delete to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists journal_import_lines_select_member on public.journal_import_lines;
create policy journal_import_lines_select_member
  on public.journal_import_lines for select to authenticated
  using (exists (
    select 1 from public.journal_imports j
    where j.id = journal_import_id and is_org_member(j.organization_id)
  ));

drop policy if exists journal_import_lines_insert_writer on public.journal_import_lines;
create policy journal_import_lines_insert_writer
  on public.journal_import_lines for insert to authenticated
  with check (exists (
    select 1 from public.journal_imports j
    where j.id = journal_import_id
      and has_org_role(j.organization_id, array['owner','admin','accountant','treasury'])
  ));

drop policy if exists journal_import_lines_update_writer on public.journal_import_lines;
create policy journal_import_lines_update_writer
  on public.journal_import_lines for update to authenticated
  using (exists (
    select 1 from public.journal_imports j
    where j.id = journal_import_id
      and has_org_role(j.organization_id, array['owner','admin','accountant','treasury'])
  ));

drop policy if exists journal_import_lines_delete_writer on public.journal_import_lines;
create policy journal_import_lines_delete_writer
  on public.journal_import_lines for delete to authenticated
  using (exists (
    select 1 from public.journal_imports j
    where j.id = journal_import_id
      and has_org_role(j.organization_id, array['owner','admin','accountant','treasury'])
  ));

comment on table public.journal_imports is
  'Pólizas contables importadas (layout CONTPAQi). Permiten cruzar contabilidad ↔ recibos ↔ dispersión ↔ banco.';
comment on column public.journal_imports.cuadra is
  'true si total_debe = total_haber (tolerancia de un centavo). Una póliza que no cuadra se importa igual, marcada.';


-- ==== 0036_payroll_coverages.sql ====
/**
 * 0036 — Cobertura de una dispersión con varios medios de pago
 * ---------------------------------------------------------------------------
 * MOTIVO
 *
 * Una nómina no siempre se paga en un solo movimiento bancario. Caso real de este cliente:
 *
 *   Dispersión del 15/04/2024 (16 recibos) ................. $60,057.60
 *   Pago SPEI del 15/04 ................................... $56,692.00
 *   Cheque 62 a LUIS SERVANDO PEREZ TINAJERO (finiquito) ... $3,365.67
 *
 * El banco pagó $3,365.60 menos por SPEI porque a ese trabajador se le pagó aparte con
 * cheque. Hasta ahora el sistema veía una diferencia de −$3,365.60 como un descuadre sin
 * explicación; en realidad está **cubierta por otro medio de pago**.
 *
 * La cobertura se modela como una tabla aparte (no como columnas en la dispersión) porque
 * un periodo puede cubrirse con N movimientos: SPEI + cheque + efectivo.
 *
 * REGLAS
 *
 *  - `unique (bank_transaction_id)`: un movimiento del banco no puede cubrir dos
 *    dispersiones. Sin esto, el mismo cheque "explicaría" dos diferencias.
 *  - El importe de la cobertura se guarda explícito para poder comparar contra el cargo
 *    del banco sin depender de que coincida al centavo.
 */

create table if not exists public.payroll_disbursement_coverages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  legal_entity_id uuid not null,
  disbursement_id uuid not null
    references public.payroll_disbursements(id) on delete cascade,
  bank_transaction_id uuid not null
    references public.bank_transactions(id) on delete cascade,
  /** Importe del movimiento que cubre la diferencia (puede diferir en centavos). */
  monto numeric(14, 2) not null,
  /** Medio de pago: cheque, efectivo, transferencia aparte, otro. */
  motivo text not null,
  /** Referencia del medio (número de cheque, folio, etc.). */
  referencia text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  unique (bank_transaction_id)
);

create index if not exists idx_payroll_coverages_disp
  on public.payroll_disbursement_coverages (disbursement_id);

alter table public.payroll_disbursement_coverages enable row level security;

grant select, insert, update, delete on public.payroll_disbursement_coverages
  to authenticated;

drop policy if exists payroll_coverages_select_member on public.payroll_disbursement_coverages;
create policy payroll_coverages_select_member
  on public.payroll_disbursement_coverages for select to authenticated
  using (is_org_member(organization_id));

drop policy if exists payroll_coverages_insert_writer on public.payroll_disbursement_coverages;
create policy payroll_coverages_insert_writer
  on public.payroll_disbursement_coverages for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists payroll_coverages_delete_writer on public.payroll_disbursement_coverages;
create policy payroll_coverages_delete_writer
  on public.payroll_disbursement_coverages for delete to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

comment on table public.payroll_disbursement_coverages is
  'Movimientos bancarios adicionales que cubren una dispersión de nómina (pago mixto: SPEI + cheque + efectivo).';


-- ==== 0037_collection_payments.sql ====
/**
 * 0037 — Cobranza: pagos de clientes vinculados a su CFDI
 * ---------------------------------------------------------------------------
 * MOTIVO
 *
 * Todo lo construido hasta ahora mira las SALIDAS: nómina, pólizas, SPEI, cheques. El estado
 * de cuenta tiene otra mitad —el dinero que ENTRA— y el sistema no la conocía.
 *
 * El reporte de BBVA «Movimientos por Cuenta Bancaria» trae cada pago de cliente con el
 * **UUID de la factura que se pagó**. Ese es el enlace que permite responder:
 *
 *   - ¿qué facturas están cobradas y cuáles no?
 *   - ¿entró dinero sin factura que lo ampare? (riesgo fiscal)
 *   - ¿se cobró dos veces la misma factura?
 *
 * ESTADOS (por qué no se llama «conciliado»)
 *
 * Un pago puede estar:
 *   - `aplicado` ............ el UUID existe entre los CFDI importados: se puede verificar.
 *   - `cfdi_no_importado` ... el UUID no está en la base **porque falta importar ese CFDI**,
 *                             no porque no exista. Marcarlo como «sin factura» sería un
 *                             falso positivo: hoy sólo hay CFDI de abril 2024.
 *   - `sin_referencia` ...... el pago no trae UUID; candidato a ingreso sin factura, pero
 *                             requiere revisión humana.
 *
 * Esta distinción es la diferencia entre un hallazgo y una alarma falsa.
 */

create table if not exists public.collection_payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  legal_entity_id uuid not null,
  fecha date not null,
  monto numeric(14, 2) not null,
  rfc_cliente text,
  cliente text,
  forma_pago text,
  /** Folio u operación bancaria. */
  referencia text,
  /** UUID del CFDI pagado, tal como lo reporta el banco. */
  cfdi_uuid uuid,
  /** Movimiento bancario equivalente, si ya está importado en `bank_transactions`. */
  bank_transaction_id uuid references public.bank_transactions(id) on delete set null,
  estado text not null
    check (estado in ('aplicado', 'cfdi_no_importado', 'sin_referencia')),
  source text not null default 'bbva_cobranza',
  content_hash text not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  /** Un mismo movimiento no puede importarse dos veces. */
  unique (legal_entity_id, content_hash)
);

create index if not exists idx_collection_payments_entidad
  on public.collection_payments (legal_entity_id, fecha desc);
create index if not exists idx_collection_payments_uuid
  on public.collection_payments (cfdi_uuid);

alter table public.collection_payments enable row level security;

grant select, insert, update, delete on public.collection_payments to authenticated;

drop policy if exists collection_payments_select_member on public.collection_payments;
create policy collection_payments_select_member
  on public.collection_payments for select to authenticated
  using (is_org_member(organization_id));

drop policy if exists collection_payments_insert_writer on public.collection_payments;
create policy collection_payments_insert_writer
  on public.collection_payments for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists collection_payments_update_writer on public.collection_payments;
create policy collection_payments_update_writer
  on public.collection_payments for update to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists collection_payments_delete_writer on public.collection_payments;
create policy collection_payments_delete_writer
  on public.collection_payments for delete to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

comment on table public.collection_payments is
  'Pagos de clientes (cobranza) con el UUID del CFDI pagado, para cruzar ingresos contra facturación.';
comment on column public.collection_payments.estado is
  'aplicado = UUID verificado en CFDI importados; cfdi_no_importado = falta importar ese CFDI (NO es «sin factura»); sin_referencia = el pago no trae UUID.';


-- ==== 0038_crm_providers.sql ====
/**
 * 0038 — CRM Fiscal de Proveedores
 * ---------------------------------------------------------------------------
 * Diseño: docs/MODULO-2-CRM-FISCAL.md (documento de diseño del PO). Esta migración lo
 * implementa con las cuatro tablas propuestas.
 *
 * QUÉ RESUELVE
 *
 * Hasta ahora el proveedor existía sólo como un RFC dentro de un CFDI. No había expediente:
 * ni constancia de situación fiscal, ni opinión 32-D, ni alertas de riesgo. El módulo le da
 * identidad y ciclo de vida.
 *
 * LAS LISTAS 69-B TIENEN CUATRO ESTADOS, NO DOS
 *
 * `sat_listas_69b.lista_type` distingue:
 *
 *   definitivo ............ riesgo confirmado por el SAT
 *   presunto .............. en proceso, riesgo probable
 *   desvirtuado ........... el contribuyente desvirtuó la presunción → NO es riesgo
 *   sentencia_favorable ... amparo ganado → NO es riesgo
 *
 * Marcar como riesgoso a un `desvirtuado` es un error grave y frecuente: acusa a un
 * proveedor que ya se defendió. El servicio de sincronización sólo marca las dos primeras
 * y **limpia la marca** si aparece una posterior de las dos últimas.
 *
 * BORRADO LÓGICO
 *
 * `providers`, `retention_rules` y `provider_alerts` no admiten DELETE: el histórico fiscal
 * (CFDI, DIOT, pólizas) debe sobrevivir. Se desactivan con `status`.
 */

create table if not exists public.providers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  rfc text not null,
  legal_name text not null,
  commercial_name text,
  tax_regime text,
  sat_status text check (sat_status in ('active', 'suspended', 'cancelled', 'unknown')),
  sat_status_checked_at timestamptz,
  is_69b boolean default false,
  is_69b_definitive boolean default false,
  is_69b_checked_at timestamptz,
  opinion_32d text check (opinion_32d in ('positive', 'negative', 'unknown')),
  opinion_32d_checked_at timestamptz,
  risk_score int check (risk_score between 0 and 100),
  contact_name text,
  contact_email text,
  contact_phone text,
  payment_terms_days int default 30,
  default_payment_method text check (default_payment_method in ('PUE', 'PPD')),
  default_currency text default 'MXN',
  status text default 'active' check (status in ('active', 'inactive', 'blocked')),
  notes text,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),

  unique (legal_entity_id, rfc),
  unique (organization_id, legal_entity_id, id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create table if not exists public.provider_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  provider_id uuid not null references public.providers(id) on delete cascade,
  document_type text not null check (document_type in (
    'csf', 'opinion_32d', 'acta_constitutiva', 'poder_notarial',
    'comprobante_domicilio', 'caratula_bancaria', 'contrato', 'ine_representante'
  )),
  file_storage_path text not null,
  file_hash text not null,
  valid_from date,
  valid_to date,
  status text default 'valid' check (status in ('valid', 'expired', 'pending', 'rejected')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  created_at timestamptz default now(),

  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, provider_id)
    references public.providers(organization_id, legal_entity_id, id) on delete cascade
);

create table if not exists public.retention_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  provider_type text not null check (provider_type in (
    'persona_fisica', 'persona_moral', 'resico', 'foreign'
  )),
  service_type text not null check (service_type in (
    'honorarios', 'arrendamiento', 'fletes', 'comisiones',
    'servicios_profesionales', 'otros'
  )),
  retention_isr_rate numeric(5, 4) not null default 0,
  retention_iva_rate numeric(5, 4) not null default 0,
  is_active boolean default true,
  valid_from date not null default current_date,
  valid_to date,
  legal_reference text,

  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create table if not exists public.provider_alerts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  provider_id uuid not null references public.providers(id) on delete cascade,
  alert_type text not null,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  title text not null,
  message text not null,
  metadata jsonb default '{}',
  status text default 'active' check (status in (
    'active', 'acknowledged', 'resolved', 'dismissed'
  )),
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz default now(),

  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, provider_id)
    references public.providers(organization_id, legal_entity_id, id) on delete cascade
);

-- ---------------------------------------------------------------------------
-- Índices
-- ---------------------------------------------------------------------------
create index if not exists idx_providers_rfc
  on public.providers (organization_id, rfc);

create index if not exists idx_providers_risk
  on public.providers (organization_id, risk_score desc)
  where status = 'active';

create index if not exists idx_providers_69b
  on public.providers (organization_id)
  where is_69b = true;

create index if not exists idx_provider_docs_provider
  on public.provider_documents (provider_id);

create index if not exists idx_provider_docs_expiry
  on public.provider_documents (valid_to)
  where status = 'valid';

create index if not exists idx_provider_alerts_active
  on public.provider_alerts (organization_id, severity)
  where status = 'active';

-- Un proveedor no debe acumular la MISMA alerta activa dos veces al resincronizar.
create unique index if not exists uq_provider_alert_activa
  on public.provider_alerts (provider_id, alert_type)
  where status = 'active';

-- ---------------------------------------------------------------------------
-- RLS, GRANT y revokes
-- ---------------------------------------------------------------------------
alter table public.providers enable row level security;
alter table public.provider_documents enable row level security;
alter table public.retention_rules enable row level security;
alter table public.provider_alerts enable row level security;

grant select, insert, update, delete on public.providers to authenticated;
grant select, insert, update, delete on public.provider_documents to authenticated;
grant select, insert, update, delete on public.retention_rules to authenticated;
grant select, insert, update, delete on public.provider_alerts to authenticated;

revoke all on public.providers,
  public.provider_documents,
  public.retention_rules,
  public.provider_alerts
  from anon;

-- Borrado lógico obligatorio en el histórico.
revoke delete on public.providers from authenticated;
revoke delete on public.retention_rules from authenticated;
revoke delete on public.provider_alerts from authenticated;

drop policy if exists providers_select_member on public.providers;
create policy providers_select_member on public.providers
  for select to authenticated
  using (is_org_member(organization_id));

drop policy if exists providers_insert_writer on public.providers;
create policy providers_insert_writer on public.providers
  for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists providers_update_writer on public.providers;
create policy providers_update_writer on public.providers
  for update to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists provider_documents_select_member on public.provider_documents;
create policy provider_documents_select_member on public.provider_documents
  for select to authenticated
  using (is_org_member(organization_id));

drop policy if exists provider_documents_insert_writer on public.provider_documents;
create policy provider_documents_insert_writer on public.provider_documents
  for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists provider_documents_update_writer on public.provider_documents;
create policy provider_documents_update_writer on public.provider_documents
  for update to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists provider_documents_delete_writer on public.provider_documents;
create policy provider_documents_delete_writer on public.provider_documents
  for delete to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists retention_rules_select_member on public.retention_rules;
create policy retention_rules_select_member on public.retention_rules
  for select to authenticated
  using (is_org_member(organization_id));

drop policy if exists retention_rules_insert_writer on public.retention_rules;
create policy retention_rules_insert_writer on public.retention_rules
  for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists retention_rules_update_writer on public.retention_rules;
create policy retention_rules_update_writer on public.retention_rules
  for update to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists provider_alerts_select_member on public.provider_alerts;
create policy provider_alerts_select_member on public.provider_alerts
  for select to authenticated
  using (is_org_member(organization_id));

drop policy if exists provider_alerts_insert_writer on public.provider_alerts;
create policy provider_alerts_insert_writer on public.provider_alerts
  for insert to authenticated
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists provider_alerts_update_writer on public.provider_alerts;
create policy provider_alerts_update_writer on public.provider_alerts
  for update to authenticated
  using (has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (has_org_role(organization_id, array['owner','admin','accountant','treasury']));

comment on table public.providers is
  'Expediente maestro del proveedor. Borrado lógico: el histórico fiscal debe sobrevivir.';
comment on column public.providers.is_69b is
  'true sólo para lista 69-B en estado definitivo o presunto. desvirtuado y sentencia_favorable NO son riesgo.';
comment on column public.providers.risk_score is
  '0-100. Se calcula con señales verificadas (69-B); no se inventan puntajes por falta de datos.';


-- ==== 0039_fix_sat_grouping_codes.sql ====
/**
 * 0039 — Corrección de códigos agrupadores inválidos en el catálogo contable
 * ---------------------------------------------------------------------------
 * PROBLEMA ENCONTRADO
 *
 * `seed_standard_chart_of_accounts()` (migración 0019) insertó 6 cuentas con 4 códigos
 * agrupadores que **no existen** en el catálogo SAT cargado (`sat_account_groups`):
 *
 *   cuenta                                         código usado   código válido
 *   ---------------------------------------------- -------------- --------------
 *   Clientes Nacionales - Cartera General          105.01         104.01
 *   IVA Acreditable Efectivamente Pagado           118.01         106.01
 *   IVA Trasladado Efectivamente Cobrado           208.01         203.01
 *   Gastos Financieros - Comisiones Bancarias      601.84         603.01
 *
 * POR QUÉ IMPORTA
 *
 * En contabilidad electrónica cada cuenta de la póliza debe mapear a un código agrupador
 * válido del Anexo 24. Un código inexistente hace que la póliza se rechace (o se acepte con
 * una advertencia que nadie revisa). No es cosmético: es el documento que se envía al SAT.
 *
 * ORIGEN
 *
 * No vino de un import de CONTPAQi: lo escribimos nosotros en la migración 0019. Se corrige
 * aquí la función (para entidades nuevas) y los datos ya insertados (para la entidad actual).
 *
 * NO SE INVENTA NINGÚN CÓDIGO: todos los códigos destino existen en `sat_account_groups`
 * y son hojas postables. Los nombres de cuenta NO se tocan: el motor de conciliación busca
 * las cuentas por nombre y renombrarlas rompería la generación de pólizas.
 */

-- ---------------------------------------------------------------------------
-- 1. Corregir la función para entidades nuevas
-- ---------------------------------------------------------------------------
create or replace function public.seed_standard_chart_of_accounts(
    p_organization_id uuid,
    p_legal_entity_id uuid
)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_insertadas integer := 0;
begin
    if not public.has_org_role(p_organization_id, array['owner', 'admin']) then
        raise exception 'No autorizado para inicializar el catálogo de la organización %',
            p_organization_id
            using errcode = '42501';
    end if;

    if not exists (
        select 1 from public.legal_entities
         where id = p_legal_entity_id and organization_id = p_organization_id
    ) then
        raise exception 'La entidad % no pertenece a la organización %',
            p_legal_entity_id, p_organization_id
            using errcode = '23503';
    end if;

    insert into public.chart_of_accounts
        (organization_id, legal_entity_id, account_code, account_name,
         account_type, sat_grouping_code, is_active)
    values
        (p_organization_id, p_legal_entity_id, '112000100000',
         'Bancos Nacionales - BBVA Operativa MXN', 'asset', '102.01', true),
        (p_organization_id, p_legal_entity_id, '115000100000',
         'Clientes Nacionales - Cartera General', 'asset', '104.01', true),
        (p_organization_id, p_legal_entity_id, '211000100000',
         'Proveedores Nacionales - Cuentas por Pagar', 'liability', '201.01', true),
        (p_organization_id, p_legal_entity_id, '118000100000',
         'IVA Acreditable Efectivamente Pagado', 'asset', '106.01', true),
        (p_organization_id, p_legal_entity_id, '218000100000',
         'IVA Trasladado Efectivamente Cobrado', 'liability', '203.01', true),
        (p_organization_id, p_legal_entity_id, '610000100000',
         'Gastos Financieros - Comisiones Bancarias', 'expense', '603.01', true)
    on conflict (legal_entity_id, account_code) do nothing;

    get diagnostics v_insertadas = row_count;
    return v_insertadas;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Corregir las cuentas ya insertadas con códigos inválidos
--
-- El UPDATE exige DOS condiciones: que el código actual no exista en el catálogo SAT y que
-- el código actual sea exactamente uno de los cuatro inválidos conocidos. Así no se toca
-- ninguna cuenta que el cliente haya configurado con un criterio propio.
-- ---------------------------------------------------------------------------
update public.chart_of_accounts ca
   set sat_grouping_code = case ca.sat_grouping_code
        when '105.01' then '104.01'
        when '118.01' then '106.01'
        when '208.01' then '203.01'
        when '601.84' then '603.01'
   end
 where ca.sat_grouping_code in ('105.01', '118.01', '208.01', '601.84')
   and not exists (
        select 1 from public.sat_account_groups sag where sag.code = ca.sat_grouping_code
   );

do $$
declare
    v_restantes integer;
begin
    select count(*) into v_restantes
      from public.chart_of_accounts ca
     where ca.sat_grouping_code is not null
       and not exists (
            select 1 from public.sat_account_groups sag where sag.code = ca.sat_grouping_code
       );

    if v_restantes > 0 then
        raise warning
            '% cuenta(s) del catálogo siguen con un código agrupador fuera del catálogo SAT. '
            'Revisar: select account_code, account_name, sat_grouping_code from chart_of_accounts '
            'where sat_grouping_code not in (select code from sat_account_groups);', v_restantes;
    end if;
end
$$;

comment on function public.seed_standard_chart_of_accounts(uuid, uuid) is
    'Crea el catálogo contable estándar (6 cuentas) para una entidad legal. '
    'Idempotente. Los códigos agrupadores fueron corregidos en 0039: deben existir en '
    'sat_account_groups (105.01→104.01, 118.01→106.01, 208.01→203.01, 601.84→603.01).';


-- ==== 0040_account_type_cost.sql ====
/**
 * 0040 — Permitir el tipo de cuenta «cost» en el catálogo
 * ---------------------------------------------------------------------------
 * PROBLEMA
 *
 * `chart_of_accounts.account_type` sólo admitía asset / liability / equity / revenue /
 * expense. La capa de cálculo contable (Fase 11.2) distingue COSTO de GASTO porque sin esa
 * separación no se puede calcular la utilidad bruta (ingresos − costo) ni presentar un estado
 * de resultados con la estructura que espera un contador.
 *
 * La semilla incluye «Costo de ventas» y la inserción falló con:
 *   violates check constraint "chart_of_accounts_account_type_check"
 *
 * No se podía resolver mapeando costo → gasto: eso perdería la utilidad bruta y haría que el
 * reporte no cuadrara con el estado de resultados de la capa de cálculo.
 *
 * Se amplía el CHECK. Los valores existentes siguen siendo válidos; sólo se agrega uno.
 */
alter table public.chart_of_accounts
  drop constraint if exists chart_of_accounts_account_type_check;

alter table public.chart_of_accounts
  add constraint chart_of_accounts_account_type_check
  check (account_type in ('asset', 'liability', 'equity', 'revenue', 'expense', 'cost'));


-- ==== 0041_period_close.sql ====
/**
 * 0041 — Cierre y reapertura de período
 * ---------------------------------------------------------------------------
 * POR QUÉ ES PL/PGSQL
 *
 * El cierre son cuatro operaciones que deben ser atómicas:
 *
 *   1. Generar la póliza de cierre (cancelar resultado contra capital).
 *   2. Materializar los saldos iniciales del siguiente período.
 *   3. Bloquear el período.
 *   4. (Con el bloqueo) impedir pólizas retroactivas.
 *
 * Si una falla, las otras deben revertirse. En PL/pgSQL eso es el `begin/commit` de la propia
 * función: cualquier `raise exception` revierte todo. Hacerlo desde una Edge Function exigiría
 * coordinar varias llamadas y compensar a mano; ahí la atomicidad se pierde.
 *
 * LA AUDITORÍA NO SE ESCRIBE AQUÍ
 *
 * `append_audit_event` exige el `previous_hash` de la cadena, que se calcula en un solo lugar
 * (`src/services/auditService.ts`). Reimplementar el hash en SQL sería dos fuentes para lo
 * mismo, y la primera que diverja rompe `verify_audit_chain()`. La función devuelve los datos
 * y el llamador (servicio/CLI) registra el evento con el helper existente.
 *
 * REVERSIBLE CON RESTRICCIONES
 *
 * Reabrir sólo es posible si el período siguiente **no tiene pólizas**. Si ya hay actividad
 * posterior, reabrir dejaría esos saldos huérfanos. El mensaje de error dice qué hacer.
 */

-- ---------------------------------------------------------------------------
-- Saldos iniciales materializados al cierre
-- ---------------------------------------------------------------------------
create table if not exists public.period_opening_balances (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  fiscal_period_id uuid not null,
  account_id uuid not null references public.chart_of_accounts(id),
  /** Saldo natural firmado: debe − haber (activo/gasto positivo; pasivo/ingreso negativo). */
  saldo numeric(18, 2) not null default 0,
  /** Período cuyo cierre generó este saldo inicial. Permite revertirlo con precisión. */
  origen_periodo_id uuid,
  created_at timestamptz not null default now(),
  created_by uuid,

  unique (fiscal_period_id, account_id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, fiscal_period_id)
    references public.fiscal_periods(organization_id, legal_entity_id, id) on delete cascade
);

create index if not exists idx_opening_balances_periodo
  on public.period_opening_balances (legal_entity_id, fiscal_period_id);

create index if not exists idx_opening_balances_origen
  on public.period_opening_balances (origen_periodo_id);

alter table public.period_opening_balances enable row level security;

grant select, insert, update, delete on public.period_opening_balances to authenticated;
revoke all on public.period_opening_balances from anon;

drop policy if exists opening_balances_select_member on public.period_opening_balances;
create policy opening_balances_select_member on public.period_opening_balances
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists opening_balances_insert_writer on public.period_opening_balances;
create policy opening_balances_insert_writer on public.period_opening_balances
  for insert to authenticated
  with check (public.has_org_role(organization_id, array['owner','admin','accountant']));

drop policy if exists opening_balances_delete_writer on public.period_opening_balances;
create policy opening_balances_delete_writer on public.period_opening_balances
  for delete to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant']));

-- ---------------------------------------------------------------------------
-- Helper: número de período absoluto (año*12+mes) para comparar meses sin fechas
-- ---------------------------------------------------------------------------
create or replace function public.numero_periodo(p_anio integer, p_mes integer)
returns integer
language sql
immutable
as $$ select p_anio * 12 + p_mes $$;

-- ---------------------------------------------------------------------------
-- Cerrar período
-- ---------------------------------------------------------------------------
create or replace function public.cerrar_periodo(
    p_organization_id uuid,
    p_legal_entity_id uuid,
    p_period_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_periodo public.fiscal_periods%rowtype;
    v_inicio date;
    v_fin date;
    v_drafts integer;
    v_draft_lista text;
    v_anterior record;
    v_siguiente public.fiscal_periods%rowtype;
    v_entries_siguiente integer;
    v_apertura boolean;
    v_autocerrados jsonb := '[]'::jsonb;
    v_ingresos numeric(18,2) := 0;
    v_costos numeric(18,2) := 0;
    v_gastos numeric(18,2) := 0;
    v_utilidad numeric(18,2) := 0;
    v_cuenta_resultado uuid;
    v_cierre_id uuid;
    v_cierre_numero integer;
    v_materializados integer := 0;
    v_actor uuid := auth.uid();
begin
    if not public.has_org_role(p_organization_id, array['owner','admin','accountant']) then
        raise exception 'No autorizado para cerrar períodos de la organización %', p_organization_id
            using errcode = '42501';
    end if;

    select * into v_periodo
      from public.fiscal_periods
     where id = p_period_id
       and organization_id = p_organization_id
       and legal_entity_id = p_legal_entity_id;

    if not found then
        raise exception 'El período % no existe en esta entidad.', p_period_id using errcode = 'P0002';
    end if;
    if v_periodo.status = 'closed' then
        raise exception 'El período %-% ya está cerrado.', v_periodo.fiscal_year, lpad(v_periodo.month::text, 2, '0')
            using errcode = 'P0001';
    end if;

    v_inicio := make_date(v_periodo.fiscal_year, v_periodo.month, 1);
    v_fin := (v_inicio + interval '1 month - 1 day')::date;

    -- 1. Sin borradores en el período.
    select count(*), string_agg(entry_number::text, ', ' order by entry_number)
      into v_drafts, v_draft_lista
      from public.journal_entries
     where fiscal_period_id = p_period_id
       and status <> 'posted';
    if v_drafts > 0 then
        raise exception 'Hay % póliza(s) en borrador en %-% (números: %). Contabilízalas o elimínalas antes de cerrar.',
            v_drafts, v_periodo.fiscal_year, lpad(v_periodo.month::text, 2, '0'), v_draft_lista
            using errcode = 'P0001';
    end if;

    -- 2. Apertura presente cuando el período tiene actividad.
    select exists (
        select 1 from public.journal_entries
         where legal_entity_id = p_legal_entity_id
           and sat_poliza_type = 'A'
           and status = 'posted'
    ) into v_apertura;
    if not v_apertura and exists (
        select 1 from public.journal_entries
         where fiscal_period_id = p_period_id and status = 'posted'
    ) then
        raise exception 'El período %-% tiene pólizas contabilizadas pero no existe póliza de apertura (tipo A). '
                        'Sin saldos iniciales el balance no es confiable: regístrala antes de cerrar.',
            v_periodo.fiscal_year, lpad(v_periodo.month::text, 2, '0')
            using errcode = 'P0001';
    end if;

    -- 3. Sin períodos anteriores abiertos con actividad. Los anteriores vacíos se autocierran.
    for v_anterior in
        select id, fiscal_year, month
          from public.fiscal_periods
         where legal_entity_id = p_legal_entity_id
           and numero_periodo(fiscal_year, month) < numero_periodo(v_periodo.fiscal_year, v_periodo.month)
           and status <> 'closed'
         order by fiscal_year, month
    loop
        if exists (select 1 from public.journal_entries where fiscal_period_id = v_anterior.id) then
            raise exception 'El período anterior %-% está abierto y tiene pólizas. Ciérralo antes de cerrar %-%.',
                v_anterior.fiscal_year, lpad(v_anterior.month::text, 2, '0'),
                v_periodo.fiscal_year, lpad(v_periodo.month::text, 2, '0')
                using errcode = 'P0001';
        end if;
        update public.fiscal_periods
           set status = 'closed', closed_at = now(), closed_by = v_actor
         where id = v_anterior.id;
        v_autocerrados := v_autocerrados || jsonb_build_object(
            'periodo_id', v_anterior.id,
            'anio', v_anterior.fiscal_year,
            'mes', v_anterior.month
        );
    end loop;

    -- 4. El siguiente período no debe tener pólizas (quedarían huérfanas).
    select * into v_siguiente
      from public.fiscal_periods
     where legal_entity_id = p_legal_entity_id
       and numero_periodo(fiscal_year, month) =
           numero_periodo(v_periodo.fiscal_year, v_periodo.month) + 1;
    if found then
        select count(*) into v_entries_siguiente
          from public.journal_entries
         where fiscal_period_id = v_siguiente.id;
        if v_entries_siguiente > 0 then
            raise exception 'El período siguiente %-% ya tiene % póliza(s). Ciérralo o elimínalas primero.',
                v_siguiente.fiscal_year, lpad(v_siguiente.month::text, 2, '0'), v_entries_siguiente
                using errcode = 'P0001';
        end if;
    end if;

    -- 5. Resultado del período y póliza de cierre.
    select
        coalesce(sum(case when ca.account_type = 'revenue' then jl.credit - jl.debit else 0 end), 0),
        coalesce(sum(case when ca.account_type = 'cost' then jl.debit - jl.credit else 0 end), 0),
        coalesce(sum(case when ca.account_type = 'expense' then jl.debit - jl.credit else 0 end), 0)
      into v_ingresos, v_costos, v_gastos
      from public.journal_lines jl
      join public.journal_entries je on je.id = jl.journal_entry_id
      join public.chart_of_accounts ca on ca.id = jl.account_id
     where je.fiscal_period_id = p_period_id
       and je.status = 'posted'
       and je.sat_poliza_type is distinct from 'C'
       and ca.account_type in ('revenue', 'cost', 'expense');

    v_utilidad := round(v_ingresos - v_costos - v_gastos, 2);

    if v_utilidad <> 0 then
        -- Cuenta de capital donde se traspasa el resultado.
        select id into v_cuenta_resultado
          from public.chart_of_accounts
         where legal_entity_id = p_legal_entity_id
           and account_type = 'equity'
           and is_active = true
         order by (case when account_name ilike '%resultado%' then 0 else 1 end), account_code
         limit 1;
        if v_cuenta_resultado is null then
            raise exception 'No hay cuenta de capital activa para traspasar el resultado del período.'
                using errcode = 'P0001';
        end if;

        select coalesce(max(entry_number), 0) + 1 into v_cierre_numero
          from public.journal_entries
         where legal_entity_id = p_legal_entity_id
           and entry_type = 'diario';

        insert into public.journal_entries
            (organization_id, legal_entity_id, fiscal_period_id, entry_number, entry_date,
             entry_type, sat_poliza_type, concept, status, posted_at, posted_by, created_by)
        values
            (p_organization_id, p_legal_entity_id, p_period_id, v_cierre_numero, v_fin,
             'diario', 'C',
             format('Póliza de cierre — %s-%s', v_periodo.fiscal_year, lpad(v_periodo.month::text, 2, '0')),
             'posted', now(), v_actor, v_actor)
        returning id into v_cierre_id;

        -- Cancelar cuentas de resultado contra capital (partida doble exacta).
        insert into public.journal_lines
            (organization_id, legal_entity_id, journal_entry_id, account_id, concept,
             debit, credit, line_number)
        select
            p_organization_id, p_legal_entity_id, v_cierre_id, ca.id, 'Cierre de resultado',
            case
                when ca.account_type = 'revenue' then round(sum(jl.credit - jl.debit), 2)
                else 0
            end,
            case
                when ca.account_type in ('cost', 'expense') then round(sum(jl.debit - jl.credit), 2)
                else 0
            end,
            row_number() over (order by ca.account_code)
          from public.journal_lines jl
          join public.journal_entries je on je.id = jl.journal_entry_id
          join public.chart_of_accounts ca on ca.id = jl.account_id
         where je.fiscal_period_id = p_period_id
           and je.status = 'posted'
           and je.sat_poliza_type is distinct from 'C'
           and ca.account_type in ('revenue', 'cost', 'expense')
         group by ca.id, ca.account_code, ca.account_type
        having round(sum(jl.credit - jl.debit), 2) <> 0
            or round(sum(jl.debit - jl.credit), 2) <> 0;

        -- Resultado contra capital: utilidad → haber; pérdida → debe.
        insert into public.journal_lines
            (organization_id, legal_entity_id, journal_entry_id, account_id, concept,
             debit, credit, line_number)
        values
            (p_organization_id, p_legal_entity_id, v_cierre_id, v_cuenta_resultado,
             'Traspaso del resultado del ejercicio',
             case when v_utilidad < 0 then abs(v_utilidad) else 0 end,
             case when v_utilidad > 0 then v_utilidad else 0 end,
             9999);
    end if;

    -- 6. Materializar saldos iniciales del siguiente período.
    if v_siguiente.id is not null then
        delete from public.period_opening_balances
         where fiscal_period_id = v_siguiente.id
           and origen_periodo_id = p_period_id;

        insert into public.period_opening_balances
            (organization_id, legal_entity_id, fiscal_period_id, account_id, saldo,
             origen_periodo_id, created_by)
        select
            p_organization_id, p_legal_entity_id, v_siguiente.id, x.account_id,
            round(sum(x.saldo), 2), p_period_id, v_actor
          from (
            select jl.account_id, sum(jl.debit - jl.credit) as saldo
              from public.journal_lines jl
              join public.journal_entries je on je.id = jl.journal_entry_id
             where je.legal_entity_id = p_legal_entity_id
               and je.status = 'posted'
               and je.entry_date <= v_fin
             group by jl.account_id
          ) x
         group by x.account_id
        having round(sum(x.saldo), 2) <> 0;
        get diagnostics v_materializados = row_count;
    end if;

    -- 7. Bloquear el período.
    update public.fiscal_periods
       set status = 'closed', closed_at = now(), closed_by = v_actor
     where id = p_period_id;

    return jsonb_build_object(
        'periodo_id', p_period_id,
        'anio', v_periodo.fiscal_year,
        'mes', v_periodo.month,
        'poliza_cierre_id', v_cierre_id,
        'poliza_cierre_numero', v_cierre_numero,
        'utilidad', v_utilidad,
        'ingresos', round(v_ingresos, 2),
        'costos', round(v_costos, 2),
        'gastos', round(v_gastos, 2),
        'saldos_materializados', v_materializados,
        'periodos_autocerrados', v_autocerrados
    );
end;
$$;

comment on function public.cerrar_periodo(uuid, uuid, uuid) is
    'Cierre atómico: valida borradores/apertura/períodos, genera póliza C, materializa saldos '
    'iniciales del siguiente período y bloquea el período. Todo en una transacción.';

-- ---------------------------------------------------------------------------
-- Reabrir período
-- ---------------------------------------------------------------------------
create or replace function public.reabrir_periodo(
    p_organization_id uuid,
    p_legal_entity_id uuid,
    p_period_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_periodo public.fiscal_periods%rowtype;
    v_siguiente public.fiscal_periods%rowtype;
    v_entries_siguiente integer;
    v_cierre_ids uuid[];
    v_actor uuid := auth.uid();
begin
    if not public.has_org_role(p_organization_id, array['owner','admin','accountant']) then
        raise exception 'No autorizado para reabrir períodos de la organización %', p_organization_id
            using errcode = '42501';
    end if;

    select * into v_periodo
      from public.fiscal_periods
     where id = p_period_id
       and organization_id = p_organization_id
       and legal_entity_id = p_legal_entity_id;
    if not found then
        raise exception 'El período % no existe en esta entidad.', p_period_id using errcode = 'P0002';
    end if;
    if v_periodo.status <> 'closed' then
        raise exception 'El período %-% no está cerrado (estado: %).', v_periodo.fiscal_year,
            lpad(v_periodo.month::text, 2, '0'), v_periodo.status using errcode = 'P0001';
    end if;

    select * into v_siguiente
      from public.fiscal_periods
     where legal_entity_id = p_legal_entity_id
       and numero_periodo(fiscal_year, month) =
           numero_periodo(v_periodo.fiscal_year, v_periodo.month) + 1;
    if found then
        select count(*) into v_entries_siguiente
          from public.journal_entries
         where fiscal_period_id = v_siguiente.id;
        if v_entries_siguiente > 0 then
            raise exception 'No se puede reabrir %-%: el período siguiente %-% tiene % póliza(s). '
                            'Revierte primero el cierre siguiente.',
                v_periodo.fiscal_year, lpad(v_periodo.month::text, 2, '0'),
                v_siguiente.fiscal_year, lpad(v_siguiente.month::text, 2, '0'),
                v_entries_siguiente
                using errcode = 'P0001';
        end if;
    end if;

    select array_agg(id) into v_cierre_ids
      from public.journal_entries
     where fiscal_period_id = p_period_id
       and sat_poliza_type = 'C';

    if v_cierre_ids is not null then
        delete from public.journal_lines where journal_entry_id = any(v_cierre_ids);
        delete from public.journal_entries where id = any(v_cierre_ids);
    end if;

    if v_siguiente.id is not null then
        delete from public.period_opening_balances
         where fiscal_period_id = v_siguiente.id
           and origen_periodo_id = p_period_id;
    end if;

    update public.fiscal_periods
       set status = 'open', closed_at = null, closed_by = null
     where id = p_period_id;

    return jsonb_build_object(
        'periodo_id', p_period_id,
        'anio', v_periodo.fiscal_year,
        'mes', v_periodo.month,
        'polizas_cierre_eliminadas', coalesce(array_length(v_cierre_ids, 1), 0)
    );
end;
$$;

comment on function public.reabrir_periodo(uuid, uuid, uuid) is
    'Reapertura con restricción: falla si el período siguiente tiene pólizas. Elimina la póliza '
    'de cierre y los saldos iniciales materializados por ese cierre.';

-- ---------------------------------------------------------------------------
-- Autocierre de períodos vacíos anteriores
-- ---------------------------------------------------------------------------
create or replace function public.cerrar_periodos_vacios(
    p_organization_id uuid,
    p_legal_entity_id uuid,
    p_hasta_anio integer,
    p_hasta_mes integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_actor uuid := auth.uid();
    v_cerrados jsonb := '[]'::jsonb;
    v_periodo record;
begin
    if not public.has_org_role(p_organization_id, array['owner','admin','accountant']) then
        raise exception 'No autorizado para cerrar períodos de la organización %', p_organization_id
            using errcode = '42501';
    end if;

    for v_periodo in
        select id, fiscal_year, month
          from public.fiscal_periods
         where organization_id = p_organization_id
           and legal_entity_id = p_legal_entity_id
           and status = 'open'
           and numero_periodo(fiscal_year, month) < numero_periodo(p_hasta_anio, p_hasta_mes)
           and not exists (
                select 1 from public.journal_entries je where je.fiscal_period_id = fiscal_periods.id
           )
         order by fiscal_year, month
    loop
        update public.fiscal_periods
           set status = 'closed', closed_at = now(), closed_by = v_actor
         where id = v_periodo.id;
        v_cerrados := v_cerrados || jsonb_build_object(
            'periodo_id', v_periodo.id,
            'anio', v_periodo.fiscal_year,
            'mes', v_periodo.month
        );
    end loop;

    return jsonb_build_object('cerrados', v_cerrados, 'total', jsonb_array_length(v_cerrados));
end;
$$;

comment on function public.cerrar_periodos_vacios(uuid, uuid, integer, integer) is
    'Cierra períodos vacíos anteriores a (año, mes). No toca períodos con pólizas ni posteriores.';

revoke all on function public.cerrar_periodo(uuid, uuid, uuid) from public;
revoke all on function public.reabrir_periodo(uuid, uuid, uuid) from public;
revoke all on function public.cerrar_periodos_vacios(uuid, uuid, integer, integer) from public;
revoke all on function public.cerrar_periodo(uuid, uuid, uuid) from anon;
revoke all on function public.reabrir_periodo(uuid, uuid, uuid) from anon;
revoke all on function public.cerrar_periodos_vacios(uuid, uuid, integer, integer) from anon;
grant execute on function public.cerrar_periodo(uuid, uuid, uuid) to authenticated;
grant execute on function public.reabrir_periodo(uuid, uuid, uuid) to authenticated;
grant execute on function public.cerrar_periodos_vacios(uuid, uuid, integer, integer) to authenticated;


-- ==== 0042_fix_reabrir_reversion.sql ====
/**
 * 0042 — Reapertura: revertir la póliza de cierre en lugar de borrarla
 * ---------------------------------------------------------------------------
 * DEFECTO QUE CORRIGE
 *
 * La reapertura de 0041 intentaba `delete from journal_lines ...` sobre la póliza de cierre.
 * El trigger `trg_journal_lines_prevent_modification` lo impide:
 *
 *   «No se pueden modificar partidas de una póliza contabilizada. Use una póliza de reversión.»
 *
 * Y el trigger tenía razón: una póliza contabilizada no se borra. El camino correcto es
 * marcarla como `reversed`. `prevent_posted_entry_modification()` permite exactamente esa
 * transición (`posted → reversed`) y prohíbe la vuelta (`reversed → posted`), que es lo que
 * garantiza que una reversión sea definitiva.
 *
 * EFECTO EN LOS REPORTES
 *
 * Los cálculos (`calcularBalanza`, `calcularBalanceGeneral`, `calcularEstadoResultados`) sólo
 * consideran pólizas con status `posted`. Al revertir la póliza de cierre, deja de contar y los
 * saldos vuelven a su estado anterior. Es el mismo resultado que borrarla, sin destruir el
 * rastro: se puede auditar que hubo un cierre y que se revirtió.
 */

create or replace function public.reabrir_periodo(
    p_organization_id uuid,
    p_legal_entity_id uuid,
    p_period_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_periodo public.fiscal_periods%rowtype;
    v_siguiente public.fiscal_periods%rowtype;
    v_entries_siguiente integer;
    v_cierre_ids uuid[];
    v_revertidas integer := 0;
    v_actor uuid := auth.uid();
begin
    if not public.has_org_role(p_organization_id, array['owner','admin','accountant']) then
        raise exception 'No autorizado para reabrir períodos de la organización %', p_organization_id
            using errcode = '42501';
    end if;

    select * into v_periodo
      from public.fiscal_periods
     where id = p_period_id
       and organization_id = p_organization_id
       and legal_entity_id = p_legal_entity_id;
    if not found then
        raise exception 'El período % no existe en esta entidad.', p_period_id using errcode = 'P0002';
    end if;
    if v_periodo.status <> 'closed' then
        raise exception 'El período %-% no está cerrado (estado: %).', v_periodo.fiscal_year,
            lpad(v_periodo.month::text, 2, '0'), v_periodo.status using errcode = 'P0001';
    end if;

    select * into v_siguiente
      from public.fiscal_periods
     where legal_entity_id = p_legal_entity_id
       and numero_periodo(fiscal_year, month) =
           numero_periodo(v_periodo.fiscal_year, v_periodo.month) + 1;
    if found then
        select count(*) into v_entries_siguiente
          from public.journal_entries
         where fiscal_period_id = v_siguiente.id;
        if v_entries_siguiente > 0 then
            raise exception 'No se puede reabrir %-%: el período siguiente %-% tiene % póliza(s). '
                            'Revierte primero el cierre siguiente.',
                v_periodo.fiscal_year, lpad(v_periodo.month::text, 2, '0'),
                v_siguiente.fiscal_year, lpad(v_siguiente.month::text, 2, '0'),
                v_entries_siguiente
                using errcode = 'P0001';
        end if;
    end if;

    select array_agg(id) into v_cierre_ids
      from public.journal_entries
     where fiscal_period_id = p_period_id
       and sat_poliza_type = 'C'
       and status = 'posted';

    -- Revertir (no borrar): el trigger sólo permite cambiar el status.
    if v_cierre_ids is not null then
        update public.journal_entries
           set status = 'reversed'
         where id = any(v_cierre_ids);
        get diagnostics v_revertidas = row_count;
    end if;

    if v_siguiente.id is not null then
        delete from public.period_opening_balances
         where fiscal_period_id = v_siguiente.id
           and origen_periodo_id = p_period_id;
    end if;

    update public.fiscal_periods
       set status = 'open', closed_at = null, closed_by = null
     where id = p_period_id;

    return jsonb_build_object(
        'periodo_id', p_period_id,
        'anio', v_periodo.fiscal_year,
        'mes', v_periodo.month,
        'polizas_cierre_revertidas', v_revertidas,
        'actor', v_actor
    );
end;
$$;

comment on function public.reabrir_periodo(uuid, uuid, uuid) is
    'Reapertura con restricción: falla si el período siguiente tiene pólizas. Revierte la póliza '
    'de cierre (posted→reversed, nunca la borra) y elimina los saldos iniciales materializados.';

revoke all on function public.reabrir_periodo(uuid, uuid, uuid) from public;
revoke all on function public.reabrir_periodo(uuid, uuid, uuid) from anon;
grant execute on function public.reabrir_periodo(uuid, uuid, uuid) to authenticated;


-- ==== 0043_provider_documents_storage.sql ====
/**
 * 0043 — Expediente documental de proveedores (Storage + políticas)
 * ---------------------------------------------------------------------------
 * QUÉ FALTABA
 *
 * La tabla `provider_documents` existe desde Fase 10, pero no había dónde guardar el archivo
 * ni cómo subirlo: por eso los 37 proveedores aparecían «sin expediente». Sin CSF y sin opinión
 * 32-D no se puede afirmar que una deducción sea válida (Art. 27 LISR y Art. 69-B CFF), así que
 * el expediente no es un adorno: es el respaldo documental de la deducción.
 *
 * POR QUÉ BUCKET PRIVADO
 *
 * Una CSF contiene RFC, régimen, domicilio y datos del representante legal. Público sería una
 * fuga por diseño. El bucket es privado y el acceso se resuelve con URLs firmadas de corta
 * duración.
 *
 * CONVENCIÓN DE RUTA (la RLS depende de ella)
 *
 *   {organization_id}/{legal_entity_id}/{provider_id}/{timestamp}-{archivo}
 *
 * La política lee el primer segmento como organización y exige membresía. Si la ruta no sigue
 * la convención, el objeto no se puede leer: es intencional.
 */

-- ---------------------------------------------------------------------------
-- Bucket privado
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'provider-documents',
  'provider-documents',
  false,
  10485760, -- 10 MB: una CSF escaneada no pasa de ahí
  array['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'application/xml', 'text/xml']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- Políticas sobre storage.objects
--
-- Se exige que el primer segmento de la ruta sea una organización donde el usuario es miembro.
-- ---------------------------------------------------------------------------
drop policy if exists provider_docs_select on storage.objects;
create policy provider_docs_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'provider-documents'
    and public.is_org_member(((storage.foldername(name))[1])::uuid)
  );

drop policy if exists provider_docs_insert on storage.objects;
create policy provider_docs_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'provider-documents'
    and public.has_org_role(((storage.foldername(name))[1])::uuid,
        array['owner','admin','accountant','treasury'])
  );

drop policy if exists provider_docs_update on storage.objects;
create policy provider_docs_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'provider-documents'
    and public.has_org_role(((storage.foldername(name))[1])::uuid,
        array['owner','admin','accountant','treasury'])
  );

drop policy if exists provider_docs_delete on storage.objects;
create policy provider_docs_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'provider-documents'
    and public.has_org_role(((storage.foldername(name))[1])::uuid,
        array['owner','admin','accountant','treasury'])
  );

comment on table public.provider_documents is
  'Expediente documental del proveedor (CSF, 32-D, acta, contrato). El archivo vive en el '
  'bucket privado provider-documents; aquí se guarda la ruta y el hash SHA-256 para detectar '
  'sustituciones.';


-- ==== 0044_open_banking.sql ====
/**
 * 0044 — Open Banking: conexiones, cuentas y origen de importación
 * ---------------------------------------------------------------------------
 * QUÉ AGREGA
 *
 *  1. `bank_connections`: consentimiento por conexión (provider, estado, revocación, última
 *     sincronización). Un consentimiento revocado no puede seguir sincronizando: el estado es
 *     la fuente de verdad, no la UI.
 *  2. `bank_connection_accounts`: cuentas que expone el proveedor, ligadas a `bank_accounts`.
 *     Se guarda el `external_account_id` para no re-crear cuentas en cada sincronización.
 *  3. `bank_imports.source`: 'file' | 'open_banking'. Una sincronización de Open Banking no tiene
 *     archivo: los campos `file_*` pasan a nullable y se distingue el origen con `source`. Antes
 *     habría que inventar un nombre de archivo y un path que no existen.
 *
 * LOS MOVIMIENTOS SE INSERTAN EN `bank_transactions`
 *
 * El motor de conciliación ya trabaja sobre esa tabla: si Open Banking creara su propia tabla,
 * habría dos mundos que no se cruzan. La deduplicación la garantiza el índice único existente
 * `(bank_account_id, content_hash)`.
 */

-- ---------------------------------------------------------------------------
-- 1. Origen de importación
-- ---------------------------------------------------------------------------
alter table public.bank_imports
  add column if not exists source text not null default 'file';

alter table public.bank_imports
  drop constraint if exists bank_imports_source_check;

alter table public.bank_imports
  add constraint bank_imports_source_check
  check (source in ('file', 'open_banking'));

-- Una sincronización no tiene archivo: se permiten nulos y se documenta el porqué.
alter table public.bank_imports
  alter column file_name drop not null,
  alter column file_hash drop not null,
  alter column file_size_bytes drop not null,
  alter column file_storage_path drop not null;

comment on column public.bank_imports.source is
  'Origen del lote: archivo del banco o sincronización vía Open Banking. Para open_banking los '
  'campos file_* son nulos: no existe archivo.';
comment on column public.bank_imports.file_hash is
  'SHA-256 del archivo para importaciones de archivo. En open_banking guarda el hash del payload '
  'sincronizado, para poder reproducir qué se recibió.';

-- ---------------------------------------------------------------------------
-- 2. Conexiones
-- ---------------------------------------------------------------------------
create table if not exists public.bank_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  provider text not null check (provider in ('sandbox', 'belvo')),
  external_id text not null,
  display_name text,
  status text not null default 'active' check (status in ('pending', 'active', 'revoked', 'error')),
  consent_url text,
  consented_at timestamptz,
  revoked_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  metadata jsonb not null default '{}'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  unique (legal_entity_id, provider, external_id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create table if not exists public.bank_connection_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  connection_id uuid not null references public.bank_connections(id) on delete cascade,
  bank_account_id uuid not null references public.bank_accounts(id) on delete cascade,
  external_account_id text not null,
  account_number_mask text,
  currency text not null default 'MXN',
  last_sync_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),

  unique (connection_id, external_account_id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade
);

create index if not exists idx_bank_connections_entity
  on public.bank_connections (legal_entity_id, status);

create index if not exists idx_bank_conn_accounts_connection
  on public.bank_connection_accounts (connection_id);

-- ---------------------------------------------------------------------------
-- 3. RLS, GRANT y políticas
-- ---------------------------------------------------------------------------
alter table public.bank_connections enable row level security;
alter table public.bank_connection_accounts enable row level security;

grant select, insert, update, delete on public.bank_connections to authenticated;
grant select, insert, update, delete on public.bank_connection_accounts to authenticated;
revoke all on public.bank_connections from anon;
revoke all on public.bank_connection_accounts from anon;

drop policy if exists bank_connections_select_member on public.bank_connections;
create policy bank_connections_select_member on public.bank_connections
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists bank_connections_insert_writer on public.bank_connections;
create policy bank_connections_insert_writer on public.bank_connections
  for insert to authenticated
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists bank_connections_update_writer on public.bank_connections;
create policy bank_connections_update_writer on public.bank_connections
  for update to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists bank_conn_accounts_select_member on public.bank_connection_accounts;
create policy bank_conn_accounts_select_member on public.bank_connection_accounts
  for select to authenticated
  using (public.is_org_member(organization_id));

drop policy if exists bank_conn_accounts_insert_writer on public.bank_connection_accounts;
create policy bank_conn_accounts_insert_writer on public.bank_connection_accounts
  for insert to authenticated
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists bank_conn_accounts_update_writer on public.bank_connection_accounts;
create policy bank_conn_accounts_update_writer on public.bank_connection_accounts
  for update to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']))
  with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

drop policy if exists bank_conn_accounts_delete_writer on public.bank_connection_accounts;
create policy bank_conn_accounts_delete_writer on public.bank_connection_accounts
  for delete to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));

comment on table public.bank_connections is
  'Consentimiento Open Banking. status=revoked impide sincronizar: el estado es la fuente de '
  'verdad, no la pantalla.';
comment on table public.bank_connection_accounts is
  'Cuentas expuestas por el proveedor, ligadas a bank_accounts. external_account_id evita '
  're-crear cuentas en cada sincronización.';


-- ==== 0045_bank_connections_delete.sql ====
/**
 * 0045 — Política de borrado de conexiones bancarias
 * ---------------------------------------------------------------------------
 * POR QUÉ
 *
 * Una conexión no debe borrarse por rutina: se revoca y queda el histórico. Pero sí debe poder
 * eliminarse cuando es una conexión de prueba o cuando el cliente ejerce un borrado. Sin política
 * de DELETE, el borrado falla en silencio (RLS filtra 0 filas), que es el peor resultado posible:
 * la UI dice "eliminado" y la fila sigue ahí.
 *
 * Sólo owner/admin. El historial de sincronización sigue en `audit_events`, que es append-only.
 */
drop policy if exists bank_connections_delete_admin on public.bank_connections;
create policy bank_connections_delete_admin on public.bank_connections
  for delete to authenticated
  using (public.has_org_role(organization_id, array['owner','admin']));


-- ==== 0046_posteo_polizas.sql ====
-- ============================================================================
-- KONTIA — Migración 0046: posteo de pólizas y contabilización de pólizas importadas
-- ----------------------------------------------------------------------------
-- Aplicar después de 0045. Idempotente.
--
-- EL HUECO QUE CIERRA
--
-- 1) Las pólizas importadas de CONTPAQi (`journal_imports`) se validaban y se cruzaban
--    contra nómina, pero NO se convertían en asientos contables (`journal_entries` /
--    `journal_lines`). Por eso la balanza, el estado de resultados, el balance general
--    y el cierre NO las veían: el documento existía, la contabilidad no avanzaba.
--
--    `journal_imports.journal_entry_id` liga la póliza importada con el asiento que la
--    contabiliza. UNIQUE parcial: una póliza importada produce UN asiento; dos importaciones
--    del mismo documento ya son imposibles por `unique (legal_entity_id, file_hash)`.
--
-- 2) Nada impedía contabilizar en un período CERRADO. La validación de cierre vivía sólo
--    en `cerrar_periodo` (migración 0041) y protege el momento del cierre, no el posteo
--    posterior. Un UPDATE directo a `status='posted'` sobre una póliza de mayo 2021
--    (período cerrado) pasaba sin objeción: la contabilidad de un mes ya dictaminado podía
--    cambiar sin dejar rastro y sin reabrir.
--
--    `trg_journal_entries_open_period` lo impide en la base, no sólo en el servicio. La
--    validación en TypeScript puede olvidarse; el trigger no.
--
-- POR QUÉ UN TRIGGER Y NO UN CHECK
--
-- El estado que importa (`fiscal_periods.status`) está en otra tabla. Un CHECK no puede
-- consultarlo; un trigger sí. Además el trigger cubre cualquier vía de escritura (REST,
-- RPC, SQL directo), no sólo la que usa la aplicación.
--
-- QUÉ NO HACE
--
-- No impide crear pólizas en borrador en períodos cerrados: un borrador no afecta saldos.
-- Tampoco bloquea revertir un asiento contabilizado (posted -> draft), que es la operación
-- necesaria para corregir y que `revertirAprobacion` ya usa.
-- ============================================================================

-- ============================================================================
-- 1. Liga póliza importada <-> asiento contable
-- ============================================================================
alter table public.journal_imports
  add column if not exists journal_entry_id uuid;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'journal_imports_journal_entry_fk'
  ) then
    alter table public.journal_imports
      add constraint journal_imports_journal_entry_fk
      foreign key (organization_id, legal_entity_id, journal_entry_id)
      references public.journal_entries (organization_id, legal_entity_id, id)
      on delete set null;
  end if;
end $$;

-- Un asiento no puede ser la contabilización de dos pólizas importadas distintas.
create unique index if not exists uq_journal_imports_entry
  on public.journal_imports (journal_entry_id)
  where journal_entry_id is not null;

create index if not exists idx_journal_imports_entry
  on public.journal_imports (journal_entry_id);

comment on column public.journal_imports.journal_entry_id is
  'Asiento contable (journal_entries) que contabiliza esta póliza importada. NULL = aún no contabilizada.';

-- ============================================================================
-- 2. Candado: no se contabiliza en un período cerrado
-- ============================================================================
create or replace function public.enforce_open_period_on_post()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_status text;
begin
  if NEW.status = 'posted' and (TG_OP = 'INSERT' or OLD.status is distinct from 'posted') then
    select status into v_status
      from public.fiscal_periods
     where id = NEW.fiscal_period_id;

    if v_status = 'closed' then
      raise exception
        'No se puede contabilizar la póliza %: el período fiscal está cerrado. Reábrelo primero.',
        NEW.id
        using errcode = '23514';
    end if;

    if v_status is null then
      raise exception
        'No se puede contabilizar la póliza %: no existe el período fiscal %.',
        NEW.id, NEW.fiscal_period_id
        using errcode = '23503';
    end if;
  end if;

  return NEW;
end;
$$;

comment on function public.enforce_open_period_on_post() is
  'Impide contabilizar (status=posted) una póliza cuyo período fiscal está cerrado. '
  'Cubre INSERT y el UPDATE draft->posted, por cualquier vía de escritura.';

drop trigger if exists trg_journal_entries_open_period on public.journal_entries;
create trigger trg_journal_entries_open_period
  before insert or update of status, fiscal_period_id on public.journal_entries
  for each row execute function public.enforce_open_period_on_post();

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. La columna y la FK existen:
--   select column_name from information_schema.columns
--    where table_schema='public' and table_name='journal_imports'
--      and column_name='journal_entry_id';
--   select conname from pg_constraint where conname='journal_imports_journal_entry_fk';
--
-- 2. El trigger está activo:
--   select tgname from pg_trigger
--    where tgrelid='public.journal_entries'::regclass and not tgisinternal;
--   -- Esperado: incluye trg_journal_entries_open_period.
--
-- 3. Un UPDATE a posted en un período cerrado falla con el mensaje del candado
--    (probar en una transacción y hacer ROLLBACK).


-- ==== 0047_sat_metadata_documents.sql ====
-- ============================================================================
-- KONTIA — Migración 0047: staging de metadata CFDI del SAT
-- ----------------------------------------------------------------------------
-- Aplicar después de 0046. Idempotente.
--
-- POR QUÉ UNA TABLA APARTE Y NO `cfdi_documents`
--
-- La metadata de descarga masiva trae: UUID, emisor/receptor, fechas, monto, efecto y estatus.
-- NO trae subtotal, impuestos, uso de CFDI, régimen fiscal, forma de pago, sellos ni XML.
-- `cfdi_documents` exige `subtotal_amount` y otras columnas fiscales NOT NULL; rellenarlas con el
-- total o con ceros sería inventar datos fiscales. Por eso la metadata vive aquí como universo de
-- comprobantes, y se promueve a `cfdi_documents` cuando llega el XML (join por `uuid`).
--
-- Esta tabla es la fuente de verdad para detectar faltantes: si un UUID está aquí y no en
-- `cfdi_documents`, falta su XML.
-- ============================================================================

create table if not exists public.sat_metadata_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  uuid text not null,
  rfc_emisor text not null,
  nombre_emisor text,
  rfc_receptor text not null,
  nombre_receptor text,
  pac text,
  fecha_emision timestamptz,
  fecha_certificacion timestamptz,
  monto numeric(18, 2),
  efecto text,
  estatus text,
  fecha_cancelacion timestamptz,
  fuente text not null default 'metadata_descarga_masiva',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint sat_metadata_documents_org_uuid_key unique (organization_id, uuid)
);

create index if not exists sat_metadata_documents_uuid_idx
  on public.sat_metadata_documents (uuid);
create index if not exists sat_metadata_documents_entity_idx
  on public.sat_metadata_documents (legal_entity_id);

alter table public.sat_metadata_documents enable row level security;

drop policy if exists sat_metadata_documents_select_member on public.sat_metadata_documents;
create policy sat_metadata_documents_select_member on public.sat_metadata_documents
  for select using (public.is_org_member(organization_id));

drop policy if exists sat_metadata_documents_insert_writer on public.sat_metadata_documents;
create policy sat_metadata_documents_insert_writer on public.sat_metadata_documents
  for insert with check (
    public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury'])
  );

drop policy if exists sat_metadata_documents_update_writer on public.sat_metadata_documents;
create policy sat_metadata_documents_update_writer on public.sat_metadata_documents
  for update using (
    public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury'])
  );

drop trigger if exists sat_metadata_documents_touch on public.sat_metadata_documents;
create trigger sat_metadata_documents_touch
  before update on public.sat_metadata_documents
  for each row execute function public.touch_updated_at();


-- ==== 0048_inventarios_gastos.sql ====
-- ============================================================================
-- KONTIA — Migración 0048: Inventarios y Gastos/Viáticos
-- ----------------------------------------------------------------------------
-- Aplicar después de 0047. Idempotente.
--
-- INVENTARIOS
--   `inventory_products`  — catálogo de artículos con costo promedio y mínimos.
--   `inventory_movements` — entradas, salidas y ajustes. La EXISTENCIA se deriva de los
--                           movimientos (no se guarda un contador que pueda desincronizarse).
--                           El costo promedio se recalcula al registrar cada entrada.
--
-- GASTOS Y VIÁTICOS
--   `expenses`        — gasto con desglose IVA y flujo borrador → aprobado → reembolsado,
--                       o rechazado con motivo.
--   `travel_expenses` — viático ligado a un gasto (destino, fechas, transporte, hospedaje,
--                       alimentos, otros, kilometraje). Los topes se validan en el servicio.
--
-- Todas las tablas son multi-empresa con RLS: lectura para miembros, escritura para roles
-- financieros. El filtro por organización es OBLIGATORIO en la aplicación (RLS no distingue
-- entre dos empresas de un mismo usuario).
-- ============================================================================

-- ---------------------------------------------------------------- Inventarios
create table if not exists public.inventory_products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  sku text not null,
  name text not null,
  unit text not null default 'PZA',
  cost numeric(14, 4) not null default 0,
  price numeric(14, 2) not null default 0,
  iva_rate numeric(5, 4) not null default 0.1600,
  min_stock numeric(14, 3) not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint inventory_products_entity_sku_key unique (legal_entity_id, sku),
  constraint inventory_products_cost_check check (cost >= 0),
  constraint inventory_products_price_check check (price >= 0),
  constraint inventory_products_iva_check check (iva_rate >= 0 and iva_rate <= 1),
  constraint inventory_products_min_check check (min_stock >= 0)
);

create index if not exists inventory_products_org_idx on public.inventory_products (organization_id);
create index if not exists inventory_products_entity_idx on public.inventory_products (legal_entity_id);

create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  product_id uuid not null references public.inventory_products (id) on delete cascade,
  fecha date not null default current_date,
  tipo text not null check (tipo in ('entrada', 'salida', 'ajuste')),
  cantidad numeric(14, 3) not null check (cantidad > 0),
  costo_unitario numeric(14, 4) not null default 0 check (costo_unitario >= 0),
  referencia text,
  motivo text,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now()
);

create index if not exists inventory_movements_product_idx on public.inventory_movements (product_id, fecha);

-- ---------------------------------------------------------------- Gastos
create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  fecha date not null default current_date,
  categoria text not null check (
    categoria in ('operativo', 'administrativo', 'ventas', 'viaticos', 'otros')
  ),
  proveedor_rfc text,
  proveedor_nombre text,
  descripcion text not null,
  subtotal numeric(14, 2) not null check (subtotal >= 0),
  iva numeric(14, 2) not null default 0 check (iva >= 0),
  total numeric(14, 2) not null check (total >= 0),
  forma_pago text,
  cfdi_uuid uuid,
  estado text not null default 'borrador' check (
    estado in ('borrador', 'aprobado', 'rechazado', 'reembolsado')
  ),
  aprobado_por uuid references auth.users (id),
  aprobado_at timestamptz,
  motivo_rechazo text,
  comprobante_path text,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists expenses_org_fecha_idx on public.expenses (organization_id, fecha desc);
create index if not exists expenses_entity_idx on public.expenses (legal_entity_id);

create table if not exists public.travel_expenses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  expense_id uuid not null references public.expenses (id) on delete cascade,
  destino text not null,
  fecha_inicio date not null,
  fecha_fin date not null,
  transporte numeric(14, 2) not null default 0 check (transporte >= 0),
  hospedaje numeric(14, 2) not null default 0 check (hospedaje >= 0),
  alimentos numeric(14, 2) not null default 0 check (alimentos >= 0),
  otros numeric(14, 2) not null default 0 check (otros >= 0),
  km numeric(10, 2) check (km is null or km >= 0),
  tarifa_km numeric(8, 4) not null default 0 check (tarifa_km >= 0),
  created_at timestamptz not null default now(),
  constraint travel_expenses_fechas_check check (fecha_fin >= fecha_inicio)
);

create index if not exists travel_expenses_expense_idx on public.travel_expenses (expense_id);

-- ---------------------------------------------------------------- RLS
alter table public.inventory_products enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.expenses enable row level security;
alter table public.travel_expenses enable row level security;

drop policy if exists inventory_products_select_member on public.inventory_products;
create policy inventory_products_select_member on public.inventory_products
  for select using (public.is_org_member(organization_id));
drop policy if exists inventory_products_write_writer on public.inventory_products;
create policy inventory_products_write_writer on public.inventory_products
  for all using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

drop policy if exists inventory_movements_select_member on public.inventory_movements;
create policy inventory_movements_select_member on public.inventory_movements
  for select using (public.is_org_member(organization_id));
drop policy if exists inventory_movements_write_writer on public.inventory_movements;
create policy inventory_movements_write_writer on public.inventory_movements
  for all using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

drop policy if exists expenses_select_member on public.expenses;
create policy expenses_select_member on public.expenses
  for select using (public.is_org_member(organization_id));
drop policy if exists expenses_write_writer on public.expenses;
create policy expenses_write_writer on public.expenses
  for all using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

drop policy if exists travel_expenses_select_member on public.travel_expenses;
create policy travel_expenses_select_member on public.travel_expenses
  for select using (public.is_org_member(organization_id));
drop policy if exists travel_expenses_write_writer on public.travel_expenses;
create policy travel_expenses_write_writer on public.travel_expenses
  for all using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

-- ---------------------------------------------------------------- updated_at
drop trigger if exists inventory_products_touch on public.inventory_products;
create trigger inventory_products_touch
  before update on public.inventory_products
  for each row execute function public.touch_updated_at();

drop trigger if exists expenses_touch on public.expenses;
create trigger expenses_touch
  before update on public.expenses
  for each row execute function public.touch_updated_at();


-- ==== 0049_gastos_comprobaciones_anticipos.sql ====
-- ============================================================================
-- KONTIA — Migración 0049: Gastos y Viáticos nivel operación
-- ----------------------------------------------------------------------------
-- Aplicar después de 0048. Idempotente.
--
-- CONTEXTO
--
-- 0048 dejó un CRUD de gastos y viáticos con flujo de un solo gasto
-- (borrador → aprobado → reembolsado). Eso no es un módulo de gastos de empresa:
-- en la operación real (referencia: Focaltec Control de Gastos / Gastos de Viaje)
-- el dinero se mueve por tres piezas distintas que deben cuadrar entre sí:
--
--   1. ANTICIPO     la empresa entrega efectivo/dinero al colaborador ANTES del gasto.
--                   Tiene su propio flujo: solicitado → autorizado → pagado → aplicado.
--   2. COMPROBACIÓN el colaborador entrega comprobantes agrupados en un REPORTE
--                   (comisión o viáticos). El reporte se envía a autorizar; el
--                   autorizador aprueba o rechaza con motivo. Sólo un reporte
--                   aprobado se contabiliza y se reembolsa.
--   3. SALDO        comprobado − anticipo. Positivo = la empresa debe reembolsar al
--                   colaborador. Negativo = el colaborador debe devolver. Sin este
--                   cálculo nadie sabe quién le debe a quién.
--
-- QUÉ AGREGA ESTA MIGRACIÓN
--
--   `expense_advances`  anticipos con folio, autorización y pago.
--   `expense_reports`   reportes de gastos (comprobaciones) con folio, autorización,
--                        saldo, póliza contable y vínculo al anticipo.
--   `expense_policies`  política por categoría: límite por evento, IVA acreditable,
--                        % ISR deducible, comprobante obligatorio.
--   `expenses`          + colaborador, cuenta contable, centro de costo, comprobante,
--                        deducibilidad, moneda, propina, retenciones, reporte y póliza.
--
-- REGLA DE DEDUCIBILIDAD (conservadora y declarada, no asesoría legal)
--
--   Sólo un comprobante CFDI se marca deducible automáticamente. Un ticket, un
--   comprobante extranjero o un gasto sin comprobante queda como NO deducible y con
--   IVA no acreditable hasta que Contabilidad lo revise. Preferimos un falso negativo
--   (que el contador revise) a un falso positivo (acreditar IVA sin sustento).
--   Los porcentajes de ISR son PARÁMETROS configurables por política, no una
--   afirmación de la ley.
-- ============================================================================

-- ============================================================================
-- 1. Anticipos a colaboradores
-- ============================================================================
create table if not exists public.expense_advances (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  folio text not null,
  colaborador_id uuid references auth.users (id),
  colaborador_nombre text not null,
  motivo text not null,
  monto numeric(14, 2) not null check (monto > 0),
  moneda text not null default 'MXN' check (char_length(moneda) = 3),
  tipo_cambio numeric(12, 6) not null default 1 check (tipo_cambio > 0),
  monto_mxn numeric(14, 2) not null check (monto_mxn > 0),
  estado text not null default 'solicitado' check (
    estado in ('solicitado', 'autorizado', 'pagado', 'aplicado', 'cancelado')
  ),
  solicitado_por uuid references auth.users (id),
  autorizado_por uuid references auth.users (id),
  autorizado_at timestamptz,
  pagado_por uuid references auth.users (id),
  pagado_at timestamptz,
  cancelado_motivo text,
  reporte_id uuid,
  monto_aplicado numeric(14, 2) not null default 0 check (monto_aplicado >= 0),
  notas text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint expense_advances_folio_key unique (legal_entity_id, folio)
);

create index if not exists expense_advances_org_idx
  on public.expense_advances (organization_id, estado, created_at desc);
create index if not exists expense_advances_colaborador_idx
  on public.expense_advances (legal_entity_id, colaborador_nombre);

-- ============================================================================
-- 2. Reportes de gastos (comprobaciones)
-- ============================================================================
create table if not exists public.expense_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  folio text not null,
  titulo text not null,
  colaborador_id uuid references auth.users (id),
  colaborador_nombre text not null,
  proposito text not null default 'operativo' check (
    proposito in ('operativo', 'viaje', 'representacion', 'otros')
  ),
  centro_costo_id uuid references public.accounting_dimensions (id) on delete set null,
  fecha_inicio date not null,
  fecha_fin date not null,
  moneda text not null default 'MXN' check (char_length(moneda) = 3),
  tipo_cambio numeric(12, 6) not null default 1 check (tipo_cambio > 0),
  anticipo_id uuid references public.expense_advances (id) on delete set null,
  comprobado_mxn numeric(14, 2) not null default 0 check (comprobado_mxn >= 0),
  anticipo_aplicado_mxn numeric(14, 2) not null default 0 check (anticipo_aplicado_mxn >= 0),
  -- comprobado − anticipo. Positivo: la empresa reembolsa. Negativo: el colaborador devuelve.
  saldo_mxn numeric(14, 2) not null default 0,
  estado text not null default 'borrador' check (
    estado in ('borrador', 'enviado', 'aprobado', 'rechazado', 'contabilizado', 'reembolsado')
  ),
  enviado_at timestamptz,
  aprobado_por uuid references auth.users (id),
  aprobado_at timestamptz,
  rechazado_motivo text,
  poliza_id uuid references public.journal_entries (id) on delete set null,
  reembolsado_at timestamptz,
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint expense_reports_folio_key unique (legal_entity_id, folio),
  constraint expense_reports_fechas_check check (fecha_fin >= fecha_inicio)
);

create index if not exists expense_reports_org_idx
  on public.expense_reports (organization_id, estado, fecha_fin desc);
create index if not exists expense_reports_colaborador_idx
  on public.expense_reports (legal_entity_id, colaborador_nombre);
-- Un anticipo se aplica a UN reporte: dos reportes contra el mismo anticipo
-- descuadrarían el saldo del colaborador.
create unique index if not exists uq_expense_reports_anticipo
  on public.expense_reports (anticipo_id)
  where anticipo_id is not null;

-- ============================================================================
-- 3. Extensión de `expenses`
-- ============================================================================
alter table public.expenses
  add column if not exists report_id uuid,
  add column if not exists colaborador_id uuid references auth.users (id),
  add column if not exists colaborador_nombre text,
  add column if not exists cuenta_id uuid references public.chart_of_accounts (id),
  add column if not exists centro_costo_id uuid references public.accounting_dimensions (id),
  add column if not exists comprobante_tipo text not null default 'cfdi',
  add column if not exists deducible boolean not null default true,
  add column if not exists iva_acreditable numeric(14, 2) not null default 0,
  add column if not exists isr_deducible_pct numeric(5, 4) not null default 1,
  add column if not exists moneda text not null default 'MXN',
  add column if not exists tipo_cambio numeric(12, 6) not null default 1,
  add column if not exists total_mxn numeric(14, 2),
  add column if not exists propina numeric(14, 2) not null default 0,
  add column if not exists retencion_isr numeric(14, 2) not null default 0,
  add column if not exists retencion_iva numeric(14, 2) not null default 0,
  add column if not exists poliza_id uuid references public.journal_entries (id) on delete set null;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'expenses_report_id_fkey'
  ) then
    alter table public.expenses
      add constraint expenses_report_id_fkey
      foreign key (report_id) references public.expense_reports (id) on delete set null;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'expenses_comprobante_tipo_check'
  ) then
    alter table public.expenses
      add constraint expenses_comprobante_tipo_check
      check (comprobante_tipo in ('cfdi', 'ticket', 'extranjero', 'sin_comprobante'));
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'expenses_montos_no_negativos_check'
  ) then
    alter table public.expenses
      add constraint expenses_montos_no_negativos_check
      check (
        iva_acreditable >= 0 and propina >= 0 and retencion_isr >= 0
        and retencion_iva >= 0 and tipo_cambio > 0
        and isr_deducible_pct >= 0 and isr_deducible_pct <= 1
      );
  end if;
end $$;

-- Backfill: todo gasto existente conserva su total en pesos.
update public.expenses set total_mxn = total where total_mxn is null;

create index if not exists expenses_report_idx on public.expenses (report_id);
create index if not exists expenses_colaborador_idx
  on public.expenses (legal_entity_id, colaborador_nombre, fecha desc);

-- Un gasto con reporte y con póliza es un gasto ya contabilizado.
comment on column public.expenses.total_mxn is
  'Total en pesos (total × tipo_cambio). Es el importe que entra a la póliza y al saldo.';
comment on column public.expenses.iva_acreditable is
  'IVA acreditable calculado. Sólo un CFDI se marca deducible automáticamente; '
  'ticket/extranjero/sin comprobante quedan en 0 hasta revisión de Contabilidad.';

-- ============================================================================
-- 4. Política de gastos por categoría
-- ============================================================================
create table if not exists public.expense_policies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities (id) on delete cascade,
  categoria text not null check (
    categoria in ('operativo', 'administrativo', 'ventas', 'viaticos', 'otros')
  ),
  cuenta_id uuid references public.chart_of_accounts (id),
  -- 0 = sin límite. El límite es por evento de gasto, no mensual.
  limite_por_evento numeric(14, 2) not null default 0 check (limite_por_evento >= 0),
  limite_diario numeric(14, 2) not null default 0 check (limite_diario >= 0),
  iva_acreditable boolean not null default true,
  isr_deducible_pct numeric(5, 4) not null default 1
    check (isr_deducible_pct >= 0 and isr_deducible_pct <= 1),
  requiere_comprobante boolean not null default true,
  activa boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint expense_policies_entity_categoria_key unique (legal_entity_id, categoria)
);

create index if not exists expense_policies_entity_idx
  on public.expense_policies (legal_entity_id, categoria);

-- ============================================================================
-- 5. GRANTs, RLS, triggers de updated_at
-- ============================================================================
alter table public.expense_advances enable row level security;
alter table public.expense_reports enable row level security;
alter table public.expense_policies enable row level security;

grant select, insert, update, delete on public.expense_advances to authenticated;
grant select, insert, update, delete on public.expense_reports to authenticated;
grant select, insert, update, delete on public.expense_policies to authenticated;
grant select, insert, update, delete on public.expenses to authenticated;
grant select, insert, update, delete on public.travel_expenses to authenticated;

-- Lectura: cualquier miembro ve la operación de su empresa.
drop policy if exists expense_advances_select_member on public.expense_advances;
create policy expense_advances_select_member on public.expense_advances
  for select using (public.is_org_member(organization_id));
drop policy if exists expense_reports_select_member on public.expense_reports;
create policy expense_reports_select_member on public.expense_reports
  for select using (public.is_org_member(organization_id));
drop policy if exists expense_policies_select_member on public.expense_policies;
create policy expense_policies_select_member on public.expense_policies
  for select using (public.is_org_member(organization_id));

-- Escritura: roles financieros. La autorización y el pago además se validan en el
-- servicio (un 'viewer' no aprueba, aunque pudiera escribir por otra vía).
drop policy if exists expense_advances_write_writer on public.expense_advances;
create policy expense_advances_write_writer on public.expense_advances
  for all using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));
drop policy if exists expense_reports_write_writer on public.expense_reports;
create policy expense_reports_write_writer on public.expense_reports
  for all using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));
drop policy if exists expense_policies_write_writer on public.expense_policies;
create policy expense_policies_write_writer on public.expense_policies
  for all using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));

drop trigger if exists expense_advances_touch on public.expense_advances;
create trigger expense_advances_touch
  before update on public.expense_advances
  for each row execute function public.touch_updated_at();

drop trigger if exists expense_reports_touch on public.expense_reports;
create trigger expense_reports_touch
  before update on public.expense_reports
  for each row execute function public.touch_updated_at();

drop trigger if exists expense_policies_touch on public.expense_policies;
create trigger expense_policies_touch
  before update on public.expense_policies
  for each row execute function public.touch_updated_at();

-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Tablas y columnas:
--   select table_name from information_schema.tables
--    where table_schema='public'
--      and table_name in ('expense_advances','expense_reports','expense_policies');
--   select column_name from information_schema.columns
--    where table_name='expenses' and column_name in
--      ('report_id','cuenta_id','iva_acreditable','deducible','total_mxn','poliza_id');
--
-- 2. RLS activo y políticas:
--   select tablename, policyname from pg_policies
--    where tablename in ('expense_advances','expense_reports','expense_policies');
--
-- 3. Los gastos existentes conservan su total:
--   select count(*) from public.expenses where total_mxn is null;  -- esperado 0


-- ==== 0050_obligaciones_fiscales.sql ====
-- 0050 — Obligaciones fiscales por período (calendario de cumplimiento SAT)
-- ---------------------------------------------------------------------------
-- Una fila por obligación × entidad × período. El estado es explícito y la evidencia
-- (acuse / comprobante) es obligatoria para marcar presentada / pagada: el sistema no
-- puede declarar cumplido algo que no tiene respaldo.

create table if not exists public.tax_obligations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  period_year integer not null check (period_year between 2000 and 2200),
  period_month integer not null check (period_month between 1 and 12),
  obligation_key text not null,
  obligation_name text not null,
  fundamento text,
  due_date date not null,
  status text not null default 'pendiente'
    check (status in ('pendiente', 'calculada', 'revisada', 'presentada', 'pagada', 'no_aplica')),
  calculated_amount numeric(18, 2),
  presented_amount numeric(18, 2),
  paid_amount numeric(18, 2),
  acuse_ref text,
  comprobante_ref text,
  no_aplica_motivo text,
  presented_at timestamptz,
  paid_at timestamptz,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tax_obligations_unique unique (legal_entity_id, period_year, period_month, obligation_key),
  constraint tax_obligations_presentada_evidencia
    check (status <> 'presentada' or (acuse_ref is not null and length(btrim(acuse_ref)) > 0)),
  constraint tax_obligations_pagada_evidencia
    check (status <> 'pagada' or (comprobante_ref is not null and length(btrim(comprobante_ref)) > 0)),
  constraint tax_obligations_no_aplica_motivo
    check (status <> 'no_aplica' or (no_aplica_motivo is not null and length(btrim(no_aplica_motivo)) > 0))
);

create index if not exists tax_obligations_periodo_idx
  on public.tax_obligations (organization_id, period_year, period_month);
create index if not exists tax_obligations_entidad_idx
  on public.tax_obligations (legal_entity_id, due_date);

alter table public.tax_obligations enable row level security;

drop policy if exists "obligaciones lectura miembros" on public.tax_obligations;
create policy "obligaciones lectura miembros"
  on public.tax_obligations for select
  using (public.is_org_member(organization_id));

drop policy if exists "obligaciones alta contadores" on public.tax_obligations;
create policy "obligaciones alta contadores"
  on public.tax_obligations for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

drop policy if exists "obligaciones cambios contadores" on public.tax_obligations;
create policy "obligaciones cambios contadores"
  on public.tax_obligations for update
  using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

create or replace function public.tax_obligations_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists tax_obligations_touch on public.tax_obligations;
create trigger tax_obligations_touch
  before update on public.tax_obligations
  for each row execute function public.tax_obligations_touch_updated_at();

comment on table public.tax_obligations is
  'Calendario de obligaciones fiscales por entidad y período. Presentada requiere acuse; pagada requiere comprobante; no_aplica requiere motivo.';


-- ==== 0051_calculo_impuestos.sql ====
-- 0051 — Clasificación fiscal explícita + evidencia del cálculo ISR/IVA
-- ---------------------------------------------------------------------------
-- `chart_of_accounts.tax_role` permite declarar el papel fiscal de una cuenta sin depender
-- del código agrupador. Se siembra desde el código agrupador SAT (106.01 IVA acreditable,
-- 203.01 IVA trasladado, 401/402 ingresos, 501/601/602/603 deducciones) y puede corregirse
-- cuenta por cuenta.
--
-- `tax_obligations` guarda:
--   calculation_hash    huella de los saldos/movimientos usados; si la balanza cambia, deja de
--                       coincidir y la obligación se marca como "recalcular"
--   calculation_inputs  componentes del cálculo (desglose auditable)
--   calculated_at       momento del cálculo
--   calculation_stale   bandera de cálculo viejo
--
-- Los importes pasan a NUMERIC(19,4): precisión de cálculo, no FLOAT.

alter table public.chart_of_accounts
  add column if not exists tax_role text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'chart_of_accounts_tax_role_check'
  ) then
    alter table public.chart_of_accounts
      add constraint chart_of_accounts_tax_role_check
      check (
        tax_role is null or tax_role in (
          'iva_trasladado',
          'iva_acreditable',
          'iva_retenido',
          'ingreso_acumulable',
          'deduccion_autorizada'
        )
      );
  end if;
end $$;

-- Sembrado desde código agrupador SAT, sólo donde no hay clasificación explícita.
update public.chart_of_accounts
set tax_role = case
  when sat_grouping_code like '106%' then 'iva_acreditable'
  when sat_grouping_code like '203%' then 'iva_trasladado'
  when sat_grouping_code like '401%' or sat_grouping_code like '402%' then 'ingreso_acumulable'
  when sat_grouping_code like '501%' or sat_grouping_code like '601%'
    or sat_grouping_code like '602%' or sat_grouping_code like '603%'
    then 'deduccion_autorizada'
  else null
end
where tax_role is null;

alter table public.tax_obligations
  add column if not exists calculation_hash text,
  add column if not exists calculation_inputs jsonb,
  add column if not exists calculated_at timestamptz,
  add column if not exists calculation_stale boolean not null default false;

alter table public.tax_obligations
  alter column calculated_amount type numeric(19, 4) using calculated_amount::numeric(19, 4),
  alter column presented_amount type numeric(19, 4) using presented_amount::numeric(19, 4),
  alter column paid_amount type numeric(19, 4) using paid_amount::numeric(19, 4);

comment on column public.chart_of_accounts.tax_role is
  'Papel fiscal de la cuenta para el cálculo sugerido: IVA trasladado/acreditable/retenido, ingreso acumulable o deducción autorizada.';
comment on column public.tax_obligations.calculation_hash is
  'Huella de los movimientos y parámetros usados en el cálculo; si no coincide con la balanza actual, el cálculo está viejo.';
comment on column public.tax_obligations.calculation_inputs is
  'Desglose de componentes del cálculo sugerido (auditoría).';


-- ==== 0052_recalculo_automatico.sql ====
-- 0052 — Recálculo automático de impuestos al contabilizar pólizas
-- ---------------------------------------------------------------------------
-- Si una póliza se contabiliza (o se revierte) en un período con un cálculo guardado, ese
-- cálculo deja de ser vigente. Un trigger marca `calculation_stale = true` para que la pantalla
-- muestre «Recalcular» sin que el contador tenga que recordar cuándo cambió la balanza.
--
-- No toca importes ni estados: sólo enciende la bandera. Recalcular exige confirmar de nuevo
-- (y deja nueva evidencia en auditoría).

create or replace function public.marcar_calculos_viejos_por_poliza()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status in ('posted', 'reversed')
     and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    update public.tax_obligations
       set calculation_stale = true,
           updated_at = now()
     where organization_id = new.organization_id
       and legal_entity_id = new.legal_entity_id
       and period_year = extract(year from new.entry_date)::int
       and period_month = extract(month from new.entry_date)::int
       and calculation_hash is not null
       and status in ('calculada', 'revisada');
  end if;
  return new;
end;
$$;

drop trigger if exists journal_entries_marcar_calculos on public.journal_entries;
create trigger journal_entries_marcar_calculos
  after insert or update of status, entry_date on public.journal_entries
  for each row execute function public.marcar_calculos_viejos_por_poliza();

comment on function public.marcar_calculos_viejos_por_poliza() is
  'Marca como viejo el cálculo de impuestos del período cuando se contabiliza o revierte una póliza.';


-- ==== 0053_cfdi_relaciones_diot.sql ====
-- 0053 — Relaciones entre CFDI (N:M) + tipo de operación DIOT por proveedor
-- ---------------------------------------------------------------------------
-- `cfdi_relations` guarda `CfdiRelacionados` del CFDI 4.0: una nota de crédito puede
-- relacionarse con varias facturas y una factura con varias notas. Se preserva `TipoRelacion`
-- (01 nota de crédito, 02 nota de débito, 03 devolución, 04 sustitución, 05 traslado, 06 factura
-- por traslados, 07 anticipos) porque el efecto fiscal no es el mismo.
--
-- Es infraestructura más allá de la DIOT: sin relación, una nota de crédito es un documento
-- huérfano para conciliación, devoluciones y expediente fiscal.
--
-- `providers.diot_operation_type`: tipo de operación de la DIOT por proveedor. Default 85
-- (Otros); el contador lo ajusta manualmente. No hay base de RFCs conocidos en esta fase.

create table if not exists public.cfdi_relations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  source_cfdi_id uuid not null references public.cfdi_documents(id) on delete cascade,
  related_cfdi_uuid text not null,
  relation_type text not null check (relation_type in ('01', '02', '03', '04', '05', '06', '07')),
  created_at timestamptz not null default now(),
  constraint cfdi_relations_unique unique (organization_id, source_cfdi_id, related_cfdi_uuid, relation_type)
);

create index if not exists cfdi_relations_source_idx on public.cfdi_relations (source_cfdi_id);
create index if not exists cfdi_relations_related_idx on public.cfdi_relations (related_cfdi_uuid);
create index if not exists cfdi_relations_tipo_idx on public.cfdi_relations (organization_id, relation_type);

alter table public.cfdi_relations enable row level security;

drop policy if exists "relaciones cfdi lectura miembros" on public.cfdi_relations;
create policy "relaciones cfdi lectura miembros"
  on public.cfdi_relations for select
  using (public.is_org_member(organization_id));

drop policy if exists "relaciones cfdi alta contadores" on public.cfdi_relations;
create policy "relaciones cfdi alta contadores"
  on public.cfdi_relations for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

drop policy if exists "relaciones cfdi borrado contadores" on public.cfdi_relations;
create policy "relaciones cfdi borrado contadores"
  on public.cfdi_relations for delete
  using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

alter table public.providers
  add column if not exists diot_operation_type text not null default '85';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'providers_diot_operation_type_check'
  ) then
    alter table public.providers
      add constraint providers_diot_operation_type_check
      check (diot_operation_type in ('02', '03', '06', '08', '85'));
  end if;
end $$;

comment on table public.cfdi_relations is
  'CfdiRelacionados del CFDI 4.0 (N:M). Preserva TipoRelacion 01–07. Base para neteo de notas de crédito, conciliación y expediente fiscal.';
comment on column public.providers.diot_operation_type is
  'Tipo de operación DIOT (proveedor nacional) por defecto para este proveedor: 02, 03, 06, 08 u 85.';


-- ==== 0054_cfdi_relations_fk_compuesto.sql ====
-- 0054 — Cerrar el gap de integridad de `cfdi_relations` (Opción A)
-- ---------------------------------------------------------------------------
-- La 0053 usó FKs individuales porque `legal_entities` no tenía unique `(organization_id, id)`.
-- Eso garantiza que la organización y la entidad existan, pero NO que la entidad pertenezca a la
-- organización: el caso cruzado (entidad de otra empresa) quedaba permitido a nivel de base.
--
-- Esta migración:
--   1. Agrega el unique que faltaba en `legal_entities`.
--   2. Reemplaza los FKs individuales por un FK compuesto
--      (organization_id, legal_entity_id) → legal_entities(organization_id, id).
--
-- El patrón queda como referencia para tablas nuevas; evaluar si el resto lo adopta.

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'legal_entities_org_id_unique'
  ) then
    alter table public.legal_entities
      add constraint legal_entities_org_id_unique unique (organization_id, id);
  end if;
end $$;

alter table public.cfdi_relations drop constraint if exists cfdi_relations_organization_id_fkey;
alter table public.cfdi_relations drop constraint if exists cfdi_relations_legal_entity_id_fkey;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'cfdi_relations_entity_fk'
  ) then
    alter table public.cfdi_relations
      add constraint cfdi_relations_entity_fk
      foreign key (organization_id, legal_entity_id)
      references public.legal_entities (organization_id, id)
      on delete cascade;
  end if;
end $$;

comment on constraint cfdi_relations_entity_fk on public.cfdi_relations is
  'FK compuesto: la entidad legal debe pertenecer a la organización. Cierra el gap de los FKs individuales de 0053.';


-- ==== 0055_dashboard_pulse.sql ====
-- 0055 — Pulso de negocio para el Inicio (una sola llamada)
--
-- Devuelve jsonb con: saldos de bancos, CxC/CxP, resultado del mes, alertas priorizadas y los
-- últimos 5 eventos de auditoría. Sustituye las ~6 consultas separadas del dashboard.
--
-- Definiciones (explícitas para no maquillar datos):
--  · CxC: CFDI PPD emitidos por la entidad sin pago conciliado (match_cfdi_links).
--  · CxP: CFDI PPD recibidos por la entidad sin pago conciliado.
--  · Vencida: sin pago y con más de 30 días desde la emisión (no hay fecha de vencimiento en el CFDI).
--  · Resultado del mes: CFDI del último mes con actividad: ventas emitidas − compras recibidas.
--    Es una aproximación de devengo con CFDI; la contabilidad formal está en balanza/ER.
--  · REP pendiente: PPD pagado sin complemento relacionado en payment_complement_documents.
--  · Eventos: últimos 5 audit_events de la organización (el frontend los traduce a lenguaje humano).

create or replace function public.dashboard_pulse(
  p_organization_id uuid,
  p_legal_entity_id uuid
) returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_rfc text;
  v_saldo_bancos numeric := 0;
  v_cuentas integer := 0;
  v_movs_pendientes integer := 0;
  v_movs_total integer := 0;
  v_cxc_count integer := 0;
  v_cxc_total numeric := 0;
  v_cxc_vencidas integer := 0;
  v_cxc_vencido_total numeric := 0;
  v_cxp_count integer := 0;
  v_cxp_total numeric := 0;
  v_rep_pendientes integer := 0;
  v_periodo text;
  v_ventas numeric := 0;
  v_compras numeric := 0;
  v_resultado numeric := 0;
  v_alertas jsonb := '[]'::jsonb;
  v_eventos jsonb := '[]'::jsonb;
  v_obligacion record;
begin
  select le.rfc into v_rfc
  from public.legal_entities le
  where le.id = p_legal_entity_id
    and le.organization_id = p_organization_id;

  select coalesce(sum(ba.current_balance), 0), count(*)
    into v_saldo_bancos, v_cuentas
  from public.bank_accounts ba
  where ba.organization_id = p_organization_id
    and ba.legal_entity_id = p_legal_entity_id
    and ba.is_active = true;

  select count(*) filter (where bt.status = 'pending'), count(*)
    into v_movs_pendientes, v_movs_total
  from public.bank_transactions bt
  where bt.organization_id = p_organization_id
    and bt.legal_entity_id = p_legal_entity_id;

  -- CxC / CxP: PPD sin pago conciliado.
  with ppd_sin_pago as (
    select d.id, d.issuer_rfc, d.receiver_rfc, d.total_amount, d.issue_date
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and d.payment_method = 'PPD'
      and d.sat_status = 'vigente'
      and not exists (
        select 1 from public.match_cfdi_links l where l.cfdi_document_id = d.id
      )
  )
  select
    count(*) filter (where issuer_rfc = v_rfc),
    coalesce(sum(total_amount) filter (where issuer_rfc = v_rfc), 0),
    count(*) filter (where issuer_rfc = v_rfc and issue_date < now() - interval '30 days'),
    coalesce(sum(total_amount) filter (where issuer_rfc = v_rfc and issue_date < now() - interval '30 days'), 0),
    count(*) filter (where receiver_rfc = v_rfc),
    coalesce(sum(total_amount) filter (where receiver_rfc = v_rfc), 0)
  into v_cxc_count, v_cxc_total, v_cxc_vencidas, v_cxc_vencido_total, v_cxp_count, v_cxp_total
  from ppd_sin_pago;

  -- REP: PPD pagado sin complemento persistido.
  select count(*) into v_rep_pendientes
  from public.cfdi_documents d
  where d.organization_id = p_organization_id
    and d.legal_entity_id = p_legal_entity_id
    and d.cfdi_type = 'I'
    and d.payment_method = 'PPD'
    and exists (select 1 from public.match_cfdi_links l where l.cfdi_document_id = d.id)
    and not exists (
      select 1 from public.payment_complement_documents pcd
      where pcd.related_cfdi_uuid = d.uuid
    );

  -- Resultado del mes: último mes con CFDI de la entidad.
  select to_char(max(d.issue_date), 'YYYY-MM') into v_periodo
  from public.cfdi_documents d
  where d.organization_id = p_organization_id
    and d.legal_entity_id = p_legal_entity_id
    and d.cfdi_type = 'I';

  if v_periodo is not null then
    select
      coalesce(sum(case when d.issuer_rfc = v_rfc then d.total_amount else 0 end), 0),
      coalesce(sum(case when d.receiver_rfc = v_rfc then d.total_amount else 0 end), 0)
    into v_ventas, v_compras
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and d.sat_status = 'vigente'
      and to_char(d.issue_date, 'YYYY-MM') = v_periodo;
    v_resultado := v_ventas - v_compras;
  end if;

  if v_cxc_vencidas > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'error',
      'titulo', 'Cobranza vencida',
      'mensaje', format('Tienes %s factura(s) vencida(s) por %s.', v_cxc_vencidas, to_char(v_cxc_vencido_total, 'FM999,999,999.00')),
      'ruta', '/cobranza',
      'accion', 'Ir a Cobranza'
    );
  end if;

  if v_rep_pendientes > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'warning',
      'titulo', 'REP pendientes',
      'mensaje', format('%s factura(s) PPD pagadas sin REP vinculado. Revisa si falta o se emitió fuera.', v_rep_pendientes),
      'ruta', '/rep',
      'accion', 'Revisar REP'
    );
  end if;

  if v_movs_pendientes > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'info',
      'titulo', 'Conciliación',
      'mensaje', format('%s de %s movimientos bancarios sin conciliar.', v_movs_pendientes, v_movs_total),
      'ruta', '/conciliacion',
      'accion', 'Conciliar ahora'
    );
  end if;

  select o.* into v_obligacion
  from public.tax_obligations o
  where o.organization_id = p_organization_id
    and o.legal_entity_id = p_legal_entity_id
    and o.status in ('calculada', 'revisada')
  order by o.due_date asc
  limit 1;

  if v_obligacion.id is not null then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'warning',
      'titulo', 'Fiscal',
      'mensaje', format('%s de %s está lista para revisión (vence %s).',
        v_obligacion.obligation_name, to_char(make_date(v_obligacion.period_year, v_obligacion.period_month, 1), 'MM/YYYY'),
        to_char(v_obligacion.due_date, 'DD/MM/YYYY')),
      'ruta', '/obligaciones',
      'accion', 'Ver Obligaciones'
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'event_type', e.event_type,
    'created_at', e.created_at,
    'entity_type', e.entity_type
  ) order by e.created_at desc), '[]'::jsonb)
  into v_eventos
  from (
    select event_type, created_at, entity_type
    from public.audit_events
    where organization_id = p_organization_id
    order by created_at desc
    limit 5
  ) e;

  return jsonb_build_object(
    'bancos', jsonb_build_object('saldo', v_saldo_bancos, 'cuentas', v_cuentas),
    'cxc', jsonb_build_object(
      'total', v_cxc_total, 'facturas', v_cxc_count,
      'vencidas', v_cxc_vencidas, 'monto_vencido', v_cxc_vencido_total
    ),
    'cxp', jsonb_build_object('total', v_cxp_total, 'facturas', v_cxp_count),
    'resultado', jsonb_build_object(
      'periodo', v_periodo, 'ventas', v_ventas, 'compras', v_compras,
      'resultado', v_resultado, 'fuente', 'cfdi'
    ),
    'alertas', v_alertas,
    'eventos', v_eventos,
    'generado_at', now()
  );
end;
$$;

comment on function public.dashboard_pulse(uuid, uuid) is
  'Pulso de negocio del Inicio en una sola llamada: bancos, CxC/CxP, resultado, alertas y actividad.';


-- ==== 0056_dashboard_pulse_serie.sql ====
-- 0056 — Pulso de negocio: agrega serie mensual para el gráfico del Inicio
--
-- Devuelve jsonb con: saldos de bancos, CxC/CxP, resultado del mes, alertas priorizadas y los
-- últimos 5 eventos de auditoría. Sustituye las ~6 consultas separadas del dashboard.
--
-- Definiciones (explícitas para no maquillar datos):
--  · CxC: CFDI PPD emitidos por la entidad sin pago conciliado (match_cfdi_links).
--  · CxP: CFDI PPD recibidos por la entidad sin pago conciliado.
--  · Vencida: sin pago y con más de 30 días desde la emisión (no hay fecha de vencimiento en el CFDI).
--  · Resultado del mes: CFDI del último mes con actividad: ventas emitidas − compras recibidas.
--    Es una aproximación de devengo con CFDI; la contabilidad formal está en balanza/ER.
--  · REP pendiente: PPD pagado sin complemento relacionado en payment_complement_documents.
--  · Eventos: últimos 5 audit_events de la organización (el frontend los traduce a lenguaje humano).

create or replace function public.dashboard_pulse(
  p_organization_id uuid,
  p_legal_entity_id uuid
) returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_rfc text;
  v_saldo_bancos numeric := 0;
  v_cuentas integer := 0;
  v_movs_pendientes integer := 0;
  v_movs_total integer := 0;
  v_cxc_count integer := 0;
  v_cxc_total numeric := 0;
  v_cxc_vencidas integer := 0;
  v_cxc_vencido_total numeric := 0;
  v_cxp_count integer := 0;
  v_cxp_total numeric := 0;
  v_rep_pendientes integer := 0;
  v_periodo text;
  v_ventas numeric := 0;
  v_compras numeric := 0;
  v_resultado numeric := 0;
  v_alertas jsonb := '[]'::jsonb;
  v_eventos jsonb := '[]'::jsonb;
  v_serie jsonb := '[]'::jsonb;
  v_obligacion record;
begin
  select le.rfc into v_rfc
  from public.legal_entities le
  where le.id = p_legal_entity_id
    and le.organization_id = p_organization_id;

  select coalesce(sum(ba.current_balance), 0), count(*)
    into v_saldo_bancos, v_cuentas
  from public.bank_accounts ba
  where ba.organization_id = p_organization_id
    and ba.legal_entity_id = p_legal_entity_id
    and ba.is_active = true;

  select count(*) filter (where bt.status = 'pending'), count(*)
    into v_movs_pendientes, v_movs_total
  from public.bank_transactions bt
  where bt.organization_id = p_organization_id
    and bt.legal_entity_id = p_legal_entity_id;

  -- CxC / CxP: PPD sin pago conciliado.
  with ppd_sin_pago as (
    select d.id, d.issuer_rfc, d.receiver_rfc, d.total_amount, d.issue_date
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and d.payment_method = 'PPD'
      and d.sat_status = 'vigente'
      and not exists (
        select 1 from public.match_cfdi_links l where l.cfdi_document_id = d.id
      )
  )
  select
    count(*) filter (where issuer_rfc = v_rfc),
    coalesce(sum(total_amount) filter (where issuer_rfc = v_rfc), 0),
    count(*) filter (where issuer_rfc = v_rfc and issue_date < now() - interval '30 days'),
    coalesce(sum(total_amount) filter (where issuer_rfc = v_rfc and issue_date < now() - interval '30 days'), 0),
    count(*) filter (where receiver_rfc = v_rfc),
    coalesce(sum(total_amount) filter (where receiver_rfc = v_rfc), 0)
  into v_cxc_count, v_cxc_total, v_cxc_vencidas, v_cxc_vencido_total, v_cxp_count, v_cxp_total
  from ppd_sin_pago;

  -- REP: PPD pagado sin complemento persistido.
  select count(*) into v_rep_pendientes
  from public.cfdi_documents d
  where d.organization_id = p_organization_id
    and d.legal_entity_id = p_legal_entity_id
    and d.cfdi_type = 'I'
    and d.payment_method = 'PPD'
    and exists (select 1 from public.match_cfdi_links l where l.cfdi_document_id = d.id)
    and not exists (
      select 1 from public.payment_complement_documents pcd
      where pcd.related_cfdi_uuid = d.uuid
    );

  -- Resultado del mes: último mes con CFDI de la entidad.
  select to_char(max(d.issue_date), 'YYYY-MM') into v_periodo
  from public.cfdi_documents d
  where d.organization_id = p_organization_id
    and d.legal_entity_id = p_legal_entity_id
    and d.cfdi_type = 'I';

  if v_periodo is not null then
    select
      coalesce(sum(case when d.issuer_rfc = v_rfc then d.total_amount else 0 end), 0),
      coalesce(sum(case when d.receiver_rfc = v_rfc then d.total_amount else 0 end), 0)
    into v_ventas, v_compras
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and d.sat_status = 'vigente'
      and to_char(d.issue_date, 'YYYY-MM') = v_periodo;
    v_resultado := v_ventas - v_compras;
  end if;

  if v_cxc_vencidas > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'error',
      'titulo', 'Cobranza vencida',
      'mensaje', format('Tienes %s factura(s) vencida(s) por %s.', v_cxc_vencidas, to_char(v_cxc_vencido_total, 'FM999,999,999.00')),
      'ruta', '/cobranza',
      'accion', 'Ir a Cobranza'
    );
  end if;

  if v_rep_pendientes > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'warning',
      'titulo', 'REP pendientes',
      'mensaje', format('%s factura(s) PPD pagadas sin REP vinculado. Revisa si falta o se emitió fuera.', v_rep_pendientes),
      'ruta', '/rep',
      'accion', 'Revisar REP'
    );
  end if;

  if v_movs_pendientes > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'info',
      'titulo', 'Conciliación',
      'mensaje', format('%s de %s movimientos bancarios sin conciliar.', v_movs_pendientes, v_movs_total),
      'ruta', '/conciliacion',
      'accion', 'Conciliar ahora'
    );
  end if;

  select o.* into v_obligacion
  from public.tax_obligations o
  where o.organization_id = p_organization_id
    and o.legal_entity_id = p_legal_entity_id
    and o.status in ('calculada', 'revisada')
  order by o.due_date asc
  limit 1;

  if v_obligacion.id is not null then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'warning',
      'titulo', 'Fiscal',
      'mensaje', format('%s de %s está lista para revisión (vence %s).',
        v_obligacion.obligation_name, to_char(make_date(v_obligacion.period_year, v_obligacion.period_month, 1), 'MM/YYYY'),
        to_char(v_obligacion.due_date, 'DD/MM/YYYY')),
      'ruta', '/obligaciones',
      'accion', 'Ver Obligaciones'
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'event_type', e.event_type,
    'created_at', e.created_at,
    'entity_type', e.entity_type
  ) order by e.created_at desc), '[]'::jsonb)
  into v_eventos
  from (
    select event_type, created_at, entity_type
    from public.audit_events
    where organization_id = p_organization_id
    order by created_at desc
    limit 5
  ) e;


  -- Serie mensual para el gráfico: últimos 6 meses con movimientos bancarios.
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'mes', s.mes,
        'entradas', s.entradas,
        'salidas', s.salidas,
        'neto', s.neto
      ) order by s.mes
    ),
    '[]'::jsonb
  )
  into v_serie
  from (
    select
      to_char(date_trunc('month', bt.transaction_date), 'YYYY-MM') as mes,
      sum(case when bt.transaction_type = 'credit' then bt.amount else 0 end) as entradas,
      sum(case when bt.transaction_type = 'debit' then bt.amount else 0 end) as salidas,
      sum(case when bt.transaction_type = 'credit' then bt.amount else -bt.amount end) as neto
    from public.bank_transactions bt
    where bt.organization_id = p_organization_id
      and bt.legal_entity_id = p_legal_entity_id
      and bt.transaction_date >= date_trunc(
        'month',
        (select max(bt2.transaction_date) from public.bank_transactions bt2
         where bt2.organization_id = p_organization_id
           and bt2.legal_entity_id = p_legal_entity_id)
      ) - interval '5 months'
    group by 1
  ) s;

  return jsonb_build_object(
    'bancos', jsonb_build_object('saldo', v_saldo_bancos, 'cuentas', v_cuentas),
    'cxc', jsonb_build_object(
      'total', v_cxc_total, 'facturas', v_cxc_count,
      'vencidas', v_cxc_vencidas, 'monto_vencido', v_cxc_vencido_total
    ),
    'cxp', jsonb_build_object('total', v_cxp_total, 'facturas', v_cxp_count),
    'resultado', jsonb_build_object(
      'periodo', v_periodo, 'ventas', v_ventas, 'compras', v_compras,
      'resultado', v_resultado, 'fuente', 'cfdi'
    ),
    'alertas', v_alertas,
    'eventos', v_eventos,
    'serie', v_serie,
    'generado_at', now()
  );
end;
$$;

comment on function public.dashboard_pulse(uuid, uuid) is
  'Pulso de negocio del Inicio en una sola llamada: bancos, CxC/CxP, resultado, alertas y actividad.';


-- ==== 0057_dashboard_pulse_conciliacion.sql ====
-- 0057 — Pulso de negocio: agrega conciliación numérica para el bloque visual del Inicio
--
-- Devuelve jsonb con: saldos de bancos, CxC/CxP, resultado del mes, alertas priorizadas y los
-- últimos 5 eventos de auditoría. Sustituye las ~6 consultas separadas del dashboard.
--
-- Definiciones (explícitas para no maquillar datos):
--  · CxC: CFDI PPD emitidos por la entidad sin pago conciliado (match_cfdi_links).
--  · CxP: CFDI PPD recibidos por la entidad sin pago conciliado.
--  · Vencida: sin pago y con más de 30 días desde la emisión (no hay fecha de vencimiento en el CFDI).
--  · Resultado del mes: CFDI del último mes con actividad: ventas emitidas − compras recibidas.
--    Es una aproximación de devengo con CFDI; la contabilidad formal está en balanza/ER.
--  · REP pendiente: PPD pagado sin complemento relacionado en payment_complement_documents.
--  · Eventos: últimos 5 audit_events de la organización (el frontend los traduce a lenguaje humano).

create or replace function public.dashboard_pulse(
  p_organization_id uuid,
  p_legal_entity_id uuid
) returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_rfc text;
  v_saldo_bancos numeric := 0;
  v_cuentas integer := 0;
  v_movs_pendientes integer := 0;
  v_movs_total integer := 0;
  v_cxc_count integer := 0;
  v_cxc_total numeric := 0;
  v_cxc_vencidas integer := 0;
  v_cxc_vencido_total numeric := 0;
  v_cxp_count integer := 0;
  v_cxp_total numeric := 0;
  v_rep_pendientes integer := 0;
  v_periodo text;
  v_ventas numeric := 0;
  v_compras numeric := 0;
  v_resultado numeric := 0;
  v_alertas jsonb := '[]'::jsonb;
  v_eventos jsonb := '[]'::jsonb;
  v_serie jsonb := '[]'::jsonb;
  v_obligacion record;
begin
  select le.rfc into v_rfc
  from public.legal_entities le
  where le.id = p_legal_entity_id
    and le.organization_id = p_organization_id;

  select coalesce(sum(ba.current_balance), 0), count(*)
    into v_saldo_bancos, v_cuentas
  from public.bank_accounts ba
  where ba.organization_id = p_organization_id
    and ba.legal_entity_id = p_legal_entity_id
    and ba.is_active = true;

  select count(*) filter (where bt.status = 'pending'), count(*)
    into v_movs_pendientes, v_movs_total
  from public.bank_transactions bt
  where bt.organization_id = p_organization_id
    and bt.legal_entity_id = p_legal_entity_id;

  -- CxC / CxP: PPD sin pago conciliado.
  with ppd_sin_pago as (
    select d.id, d.issuer_rfc, d.receiver_rfc, d.total_amount, d.issue_date
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and d.payment_method = 'PPD'
      and d.sat_status = 'vigente'
      and not exists (
        select 1 from public.match_cfdi_links l where l.cfdi_document_id = d.id
      )
  )
  select
    count(*) filter (where issuer_rfc = v_rfc),
    coalesce(sum(total_amount) filter (where issuer_rfc = v_rfc), 0),
    count(*) filter (where issuer_rfc = v_rfc and issue_date < now() - interval '30 days'),
    coalesce(sum(total_amount) filter (where issuer_rfc = v_rfc and issue_date < now() - interval '30 days'), 0),
    count(*) filter (where receiver_rfc = v_rfc),
    coalesce(sum(total_amount) filter (where receiver_rfc = v_rfc), 0)
  into v_cxc_count, v_cxc_total, v_cxc_vencidas, v_cxc_vencido_total, v_cxp_count, v_cxp_total
  from ppd_sin_pago;

  -- REP: PPD pagado sin complemento persistido.
  select count(*) into v_rep_pendientes
  from public.cfdi_documents d
  where d.organization_id = p_organization_id
    and d.legal_entity_id = p_legal_entity_id
    and d.cfdi_type = 'I'
    and d.payment_method = 'PPD'
    and exists (select 1 from public.match_cfdi_links l where l.cfdi_document_id = d.id)
    and not exists (
      select 1 from public.payment_complement_documents pcd
      where pcd.related_cfdi_uuid = d.uuid
    );

  -- Resultado del mes: último mes con CFDI de la entidad.
  select to_char(max(d.issue_date), 'YYYY-MM') into v_periodo
  from public.cfdi_documents d
  where d.organization_id = p_organization_id
    and d.legal_entity_id = p_legal_entity_id
    and d.cfdi_type = 'I';

  if v_periodo is not null then
    select
      coalesce(sum(case when d.issuer_rfc = v_rfc then d.total_amount else 0 end), 0),
      coalesce(sum(case when d.receiver_rfc = v_rfc then d.total_amount else 0 end), 0)
    into v_ventas, v_compras
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and d.sat_status = 'vigente'
      and to_char(d.issue_date, 'YYYY-MM') = v_periodo;
    v_resultado := v_ventas - v_compras;
  end if;

  if v_cxc_vencidas > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'error',
      'titulo', 'Cobranza vencida',
      'mensaje', format('Tienes %s factura(s) vencida(s) por %s.', v_cxc_vencidas, to_char(v_cxc_vencido_total, 'FM999,999,999.00')),
      'ruta', '/cobranza',
      'accion', 'Ir a Cobranza'
    );
  end if;

  if v_rep_pendientes > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'warning',
      'titulo', 'REP pendientes',
      'mensaje', format('%s factura(s) PPD pagadas sin REP vinculado. Revisa si falta o se emitió fuera.', v_rep_pendientes),
      'ruta', '/rep',
      'accion', 'Revisar REP'
    );
  end if;

  if v_movs_pendientes > 0 then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'info',
      'titulo', 'Conciliación',
      'mensaje', format('%s de %s movimientos bancarios sin conciliar.', v_movs_pendientes, v_movs_total),
      'ruta', '/conciliacion',
      'accion', 'Conciliar ahora'
    );
  end if;

  select o.* into v_obligacion
  from public.tax_obligations o
  where o.organization_id = p_organization_id
    and o.legal_entity_id = p_legal_entity_id
    and o.status in ('calculada', 'revisada')
  order by o.due_date asc
  limit 1;

  if v_obligacion.id is not null then
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', 'warning',
      'titulo', 'Fiscal',
      'mensaje', format('%s de %s está lista para revisión (vence %s).',
        v_obligacion.obligation_name, to_char(make_date(v_obligacion.period_year, v_obligacion.period_month, 1), 'MM/YYYY'),
        to_char(v_obligacion.due_date, 'DD/MM/YYYY')),
      'ruta', '/obligaciones',
      'accion', 'Ver Obligaciones'
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'event_type', e.event_type,
    'created_at', e.created_at,
    'entity_type', e.entity_type
  ) order by e.created_at desc), '[]'::jsonb)
  into v_eventos
  from (
    select event_type, created_at, entity_type
    from public.audit_events
    where organization_id = p_organization_id
    order by created_at desc
    limit 5
  ) e;


  -- Serie mensual para el gráfico: últimos 6 meses con movimientos bancarios.
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'mes', s.mes,
        'entradas', s.entradas,
        'salidas', s.salidas,
        'neto', s.neto
      ) order by s.mes
    ),
    '[]'::jsonb
  )
  into v_serie
  from (
    select
      to_char(date_trunc('month', bt.transaction_date), 'YYYY-MM') as mes,
      sum(case when bt.transaction_type = 'credit' then bt.amount else 0 end) as entradas,
      sum(case when bt.transaction_type = 'debit' then bt.amount else 0 end) as salidas,
      sum(case when bt.transaction_type = 'credit' then bt.amount else -bt.amount end) as neto
    from public.bank_transactions bt
    where bt.organization_id = p_organization_id
      and bt.legal_entity_id = p_legal_entity_id
      and bt.transaction_date >= date_trunc(
        'month',
        (select max(bt2.transaction_date) from public.bank_transactions bt2
         where bt2.organization_id = p_organization_id
           and bt2.legal_entity_id = p_legal_entity_id)
      ) - interval '5 months'
    group by 1
  ) s;

  return jsonb_build_object(
    'bancos', jsonb_build_object('saldo', v_saldo_bancos, 'cuentas', v_cuentas),
    'cxc', jsonb_build_object(
      'total', v_cxc_total, 'facturas', v_cxc_count,
      'vencidas', v_cxc_vencidas, 'monto_vencido', v_cxc_vencido_total
    ),
    'cxp', jsonb_build_object('total', v_cxp_total, 'facturas', v_cxp_count),
    'conciliacion', jsonb_build_object(
      'pendientes', v_movs_pendientes,
      'total', v_movs_total,
      'conciliados', greatest(v_movs_total - v_movs_pendientes, 0)
    ),
    'resultado', jsonb_build_object(
      'periodo', v_periodo, 'ventas', v_ventas, 'compras', v_compras,
      'resultado', v_resultado, 'fuente', 'cfdi'
    ),
    'alertas', v_alertas,
    'eventos', v_eventos,
    'serie', v_serie,
    'generado_at', now()
  );
end;
$$;

comment on function public.dashboard_pulse(uuid, uuid) is
  'Pulso de negocio del Inicio en una sola llamada: bancos, CxC/CxP, resultado, alertas y actividad.';


-- ==== 0058_fiscal_model_multiactividad.sql ====
-- 0058 — Modelo fiscal multi-actividad y multi-régimen (aditivo)
-- ---------------------------------------------------------------------------
-- Principios:
--  · `legal_entities` sigue siendo la IDENTIDAD del contribuyente; no se renombra.
--  · `tax_regime` queda DEPRECATED como referencia textual; la fuente de verdad son
--    `tax_registrations` (régimen con vigencia) y `economic_activities` (actividad con vigencia).
--  · Solo las partidas de RESULTADO (ingreso/gasto/costo) se asignan a actividad y suman al
--    consolidado; las de balance (banco, cliente, proveedor, IVA, capital) son contrapartida.
--  · Los cálculos guardan snapshot inmutable con versión de reglas; nunca se reinterpreta historia.
--  · Todo es aditivo: no se elimina ni renombra ninguna tabla/columna existente.

-- ---------------------------------------------------------------------------
-- 1. Registros fiscales (régimen con vigencia)
-- ---------------------------------------------------------------------------
create table if not exists public.tax_registrations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  regime_code text not null check (
    regime_code in ('601','603','605','606','607','608','609','610','611','612',
                    '614','615','616','620','621','622','623','624','625','626')
  ),
  valid_from date not null default current_date,
  valid_to date,
  source text not null default 'manual' check (source in ('backfill','manual','sat')),
  review_status text not null default 'pendiente' check (review_status in ('pendiente','confirmada','rechazada')),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  supersedes_id uuid references public.tax_registrations(id) on delete set null,
  notes text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tax_registrations_vigencia_check check (valid_to is null or valid_to >= valid_from),
  constraint tax_registrations_unique unique (legal_entity_id, regime_code, valid_from)
);

create index if not exists tax_registrations_org_idx
  on public.tax_registrations (organization_id, legal_entity_id);
create index if not exists tax_registrations_entity_idx
  on public.tax_registrations (legal_entity_id, regime_code);

comment on table public.tax_registrations is
  'Registros fiscales (régimen) por contribuyente con vigencia y revisión. Sustituye tax_regime como fuente de verdad.';
comment on column public.legal_entities.tax_regime is
  'DEPRECATED: referencia textual histórica. La fuente de verdad es public.tax_registrations.';

-- ---------------------------------------------------------------------------
-- 2. Actividades económicas (puede haber varias por registro fiscal)
-- ---------------------------------------------------------------------------
create table if not exists public.economic_activities (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  registration_id uuid not null references public.tax_registrations(id) on delete cascade,
  activity_code text,
  name text not null,
  description text,
  valid_from date not null default current_date,
  valid_to date,
  source text not null default 'manual' check (source in ('backfill','manual','sat')),
  review_status text not null default 'pendiente' check (review_status in ('pendiente','confirmada','rechazada')),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  supersedes_id uuid references public.economic_activities(id) on delete set null,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint economic_activities_vigencia_check check (valid_to is null or valid_to >= valid_from),
  constraint economic_activities_unique unique (registration_id, name, valid_from)
);

create index if not exists economic_activities_registration_idx
  on public.economic_activities (registration_id);
create index if not exists economic_activities_entity_idx
  on public.economic_activities (organization_id, legal_entity_id);

comment on table public.economic_activities is
  'Actividades económicas del contribuyente, ligadas a un registro fiscal y con vigencia.';

-- ---------------------------------------------------------------------------
-- 3. Atribución de CFDI y partidas a actividad (regla: solo resultado suma)
-- ---------------------------------------------------------------------------
alter table public.cfdi_documents
  add column if not exists activity_id uuid references public.economic_activities(id) on delete set null;
create index if not exists cfdi_documents_activity_idx on public.cfdi_documents (activity_id);

alter table public.journal_lines
  add column if not exists activity_id uuid references public.economic_activities(id) on delete set null;
create index if not exists journal_lines_activity_idx on public.journal_lines (activity_id);

alter table public.tax_obligations
  add column if not exists registration_id uuid references public.tax_registrations(id) on delete set null;
alter table public.tax_obligations
  add column if not exists activity_id uuid references public.economic_activities(id) on delete set null;
create index if not exists tax_obligations_registration_idx on public.tax_obligations (registration_id);

-- ---------------------------------------------------------------------------
-- 4. Corridas de cálculo y snapshots inmutables
-- ---------------------------------------------------------------------------
create table if not exists public.tax_calculation_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  registration_id uuid references public.tax_registrations(id) on delete set null,
  activity_id uuid references public.economic_activities(id) on delete set null,
  period_year integer not null check (period_year between 2000 and 2200),
  period_month integer check (period_month between 1 and 12),
  tax_code text not null check (tax_code in ('ISR','IVA','WITHHOLDING','DIOT','ANNUAL')),
  run_kind text not null default 'activity' check (run_kind in ('activity','consolidated')),
  status text not null default 'incompleto' check (
    status in ('incompleto','calculado','stale','unsupported','listo_para_declarar')
  ),
  rule_set_version text not null,
  coverage jsonb not null default '{}'::jsonb,
  totals jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint tax_calculation_runs_unique unique nulls not distinct (legal_entity_id, period_year, period_month, tax_code, run_kind, activity_id)
);

create index if not exists tax_calculation_runs_period_idx
  on public.tax_calculation_runs (organization_id, legal_entity_id, period_year, period_month);

create table if not exists public.tax_calculation_snapshots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  run_id uuid not null references public.tax_calculation_runs(id) on delete cascade,
  rule_set_version text not null,
  inputs jsonb not null,
  outputs jsonb not null,
  input_hash text not null,
  snapshot_hash text not null,
  created_at timestamptz not null default now(),
  unique (run_id)
);

comment on table public.tax_calculation_snapshots is
  'Snapshot inmutable de un cálculo: inputs, outputs, versión de reglas y hashes. Reproduce historia.';

-- ---------------------------------------------------------------------------
-- 5. Declaraciones (datos preparados; no presentación)
-- ---------------------------------------------------------------------------
create table if not exists public.tax_returns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  registration_id uuid references public.tax_registrations(id) on delete set null,
  period_year integer not null check (period_year between 2000 and 2200),
  period_month integer check (period_month between 1 and 12),
  return_kind text not null check (return_kind in ('monthly','annual','withholding','diot')),
  tax_code text not null,
  status text not null default 'borrador' check (status in ('borrador','lista','presentada','pagada','rechazada')),
  acuse_ref text,
  payment_ref text,
  presented_at timestamptz,
  payload jsonb not null default '{}'::jsonb,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tax_returns_period_idx
  on public.tax_returns (organization_id, legal_entity_id, period_year, period_month);

-- ---------------------------------------------------------------------------
-- 6. Certificados SAT (global) + staging con aprobación
-- ---------------------------------------------------------------------------
create table if not exists public.sat_certificates (
  no_certificado text primary key,
  pem text not null,
  valid_from timestamptz not null,
  valid_to timestamptz not null,
  source text not null default 'sat',
  downloaded_at timestamptz,
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  status text not null default 'approved' check (status in ('approved','revoked')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint sat_certificates_vigencia_check check (valid_to > valid_from)
);

comment on table public.sat_certificates is
  'Certificados del SAT aprobados, usados para verificar SelloSAT offline. Lista actualizable, no fija.';

create table if not exists public.sat_certificates_staging (
  id uuid primary key default gen_random_uuid(),
  no_certificado text not null,
  pem text not null,
  valid_from timestamptz not null,
  valid_to timestamptz not null,
  source text not null default 'sat',
  downloaded_at timestamptz not null default now(),
  status text not null default 'pendiente' check (status in ('pendiente','aprobado','rechazado')),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  review_reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (no_certificado, downloaded_at)
);

-- ---------------------------------------------------------------------------
-- 7. Clasificaciones fiscales (reglas con aprobación por CFDI)
-- ---------------------------------------------------------------------------
create table if not exists public.tax_classifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  cfdi_document_id uuid not null references public.cfdi_documents(id) on delete cascade,
  rule_code text not null,
  rule_version text not null,
  result text not null check (result in ('ok','no_deducible','iva_no_acreditable','revision')),
  confidence numeric(5,2),
  legal_basis text,
  status text not null default 'provisional' check (status in ('provisional','approved','rejected')),
  override_reason text,
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (cfdi_document_id, rule_code, rule_version)
);

create index if not exists tax_classifications_cfdi_idx on public.tax_classifications (cfdi_document_id);

-- ---------------------------------------------------------------------------
-- 8. Casos de aceptación firmados por el contador
-- ---------------------------------------------------------------------------
create table if not exists public.acceptance_cases (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  scenario_name text not null,
  period_year integer not null check (period_year between 2000 and 2200),
  period_month integer check (period_month between 1 and 12),
  expected_result jsonb not null,
  obtained_result jsonb not null,
  difference numeric(19,4),
  accountant_name text,
  accountant_rfc text,
  signed_at timestamptz,
  evidence_url text,
  evidence_hash text,
  snapshot_id uuid references public.tax_calculation_snapshots(id) on delete set null,
  snapshot_hash text,
  declaration text,
  ip_address inet,
  user_agent text,
  status text not null default 'pending' check (status in ('pending','signed','rejected')),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint acceptance_signed_fields check (
    status <> 'signed' or (
      accountant_name is not null and btrim(accountant_name) <> '' and
      accountant_rfc is not null and btrim(accountant_rfc) <> '' and
      signed_at is not null and evidence_hash is not null and snapshot_hash is not null and
      declaration is not null and btrim(declaration) <> ''
    )
  )
);

-- ---------------------------------------------------------------------------
-- 9. RLS
-- ---------------------------------------------------------------------------
alter table public.tax_registrations enable row level security;
alter table public.economic_activities enable row level security;
alter table public.tax_calculation_runs enable row level security;
alter table public.tax_calculation_snapshots enable row level security;
alter table public.tax_returns enable row level security;
alter table public.sat_certificates enable row level security;
alter table public.sat_certificates_staging enable row level security;
alter table public.tax_classifications enable row level security;
alter table public.acceptance_cases enable row level security;

-- Lectura para miembros; escritura fiscal para owner/admin/accountant.
do $$
declare
  tabla text;
begin
  foreach tabla in array array[
    'tax_registrations','economic_activities','tax_calculation_runs','tax_calculation_snapshots',
    'tax_returns','tax_classifications','acceptance_cases'
  ] loop
    execute format('drop policy if exists "%s lectura miembros" on public.%I', tabla, tabla);
    execute format('create policy "%s lectura miembros" on public.%I for select using (public.is_org_member(organization_id))', tabla, tabla);
    execute format('drop policy if exists "%s escritura contadores" on public.%I', tabla, tabla);
    execute format(
      'create policy "%s escritura contadores" on public.%I for insert with check (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'']))',
      tabla, tabla
    );
    execute format('drop policy if exists "%s actualizacion contadores" on public.%I', tabla, tabla);
    execute format(
      'create policy "%s actualizacion contadores" on public.%I for update using (public.has_org_role(organization_id, array[''owner'',''admin'',''accountant'']))',
      tabla, tabla
    );
  end loop;
end $$;

-- Snapshot inmutable: sin policy de UPDATE/DELETE para usuarios; sólo service role.
drop policy if exists "tax_calculation_snapshots actualizacion contadores" on public.tax_calculation_snapshots;

-- Certificados SAT: lectura para usuarios autenticados; aprobación sólo service role/edge.
drop policy if exists "sat_certificates lectura autenticada" on public.sat_certificates;
create policy "sat_certificates lectura autenticada" on public.sat_certificates
  for select to authenticated using (true);
drop policy if exists "sat_certificates_staging lectura autenticada" on public.sat_certificates_staging;
create policy "sat_certificates_staging lectura autenticada" on public.sat_certificates_staging
  for select to authenticated using (true);


-- ==== 0059_backfill_601.sql ====
-- 0059 — Backfill de registros fiscales 601 y su actividad principal
-- ---------------------------------------------------------------------------
-- Aditivo e idempotente. Cada entidad con `tax_regime` que empiece por 601 recibe:
--   · un `tax_registration` con source='backfill' y review_status='pendiente';
--   · una `economic_activity` "Actividad principal (por confirmar)" también pendiente.
--
-- El contador debe confirmar RFC/régimen/actividad antes de que el cálculo se marque
-- "listo para declarar". `tax_regime` se conserva deprecated como referencia.

insert into public.tax_registrations (
  organization_id, legal_entity_id, regime_code, valid_from, valid_to,
  source, review_status, notes
)
select
  le.organization_id,
  le.id,
  '601',
  date_trunc('year', current_date)::date,
  null,
  'backfill',
  'pendiente',
  'Backfill desde legal_entities.tax_regime = ' || coalesce(le.tax_regime, '(nulo)') || '. Requiere confirmación del contador.'
from public.legal_entities le
where le.tax_regime ~ '^\s*601'
  and not exists (
    select 1
    from public.tax_registrations tr
    where tr.legal_entity_id = le.id
      and tr.regime_code = '601'
      and tr.valid_from = date_trunc('year', current_date)::date
  );

insert into public.economic_activities (
  organization_id, legal_entity_id, registration_id, activity_code, name, description,
  valid_from, valid_to, source, review_status
)
select
  tr.organization_id,
  tr.legal_entity_id,
  tr.id,
  null,
  'Actividad principal (por confirmar)',
  'Creada por backfill. El contador debe confirmar o corregir la actividad económica.',
  tr.valid_from,
  null,
  'backfill',
  'pendiente'
from public.tax_registrations tr
where tr.source = 'backfill'
  and tr.regime_code = '601'
  and not exists (
    select 1
    from public.economic_activities ea
    where ea.registration_id = tr.id
      and ea.name = 'Actividad principal (por confirmar)'
      and ea.valid_from = tr.valid_from
  );


-- ==== 0060_fiscal_model_api.sql ====
-- 0060 — API atómica de revisión del modelo fiscal (Hito 1)
-- ---------------------------------------------------------------------------
-- Dos operaciones con control de rol y sin estado intermedio inconsistente:
--   confirm_tax_registration   → confirma registro + actividad tras revisar RFC/régimen/actividad.
--   supersede_tax_registration → rechaza/corrige el backfill versionando un nuevo registro y
--                                marcando stale SOLO las corridas de cálculo afectadas.
--
-- La auditoría de la cadena se registra desde la app después de la operación (append-only).
-- Las acceptance_cases NO se invalidan en bloque: solo se verán afectadas si su snapshot
-- específico quedó stale, que se evalúa al leerlas.

alter table public.tax_registrations drop constraint if exists tax_registrations_unique;

create or replace function public.confirm_tax_registration(
  p_registration_id uuid,
  p_activity_id uuid,
  p_activity_name text,
  p_activity_code text default null,
  p_note text default null
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_reg public.tax_registrations%rowtype;
  v_actor uuid := auth.uid();
begin
  if v_actor is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  select * into v_reg from public.tax_registrations where id = p_registration_id for update;
  if not found then
    raise exception 'Registro fiscal no encontrado.';
  end if;
  if not public.has_org_role(v_reg.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden confirmar el modelo fiscal.';
  end if;
  if p_activity_name is null or btrim(p_activity_name) = '' then
    raise exception 'La actividad económica no puede quedar vacía.';
  end if;
  if not exists (
    select 1 from public.economic_activities
    where id = p_activity_id and registration_id = p_registration_id
  ) then
    raise exception 'La actividad no pertenece a este registro fiscal.';
  end if;

  update public.tax_registrations
  set review_status = 'confirmada',
      reviewed_by = v_actor,
      reviewed_at = now(),
      notes = coalesce(notes, '') ||
        case when p_note is null or btrim(p_note) = '' then '' else ' | Confirmación: ' || p_note end,
      updated_at = now()
  where id = p_registration_id;

  update public.economic_activities
  set name = btrim(p_activity_name),
      activity_code = nullif(btrim(coalesce(p_activity_code, '')), ''),
      review_status = 'confirmada',
      reviewed_by = v_actor,
      reviewed_at = now(),
      updated_at = now()
  where id = p_activity_id;

  return jsonb_build_object(
    'registration_id', p_registration_id,
    'activity_id', p_activity_id,
    'status', 'confirmada',
    'confirmed_at', now()
  );
end;
$$;

create or replace function public.supersede_tax_registration(
  p_registration_id uuid,
  p_new_regime_code text,
  p_activity_name text,
  p_activity_code text,
  p_reason text
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_reg public.tax_registrations%rowtype;
  v_actor uuid := auth.uid();
  v_new_reg public.tax_registrations%rowtype;
  v_new_activity_id uuid;
  v_stale integer := 0;
begin
  if v_actor is null then
    raise exception 'Se requiere sesión autenticada.';
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'La corrección exige un motivo.';
  end if;
  if p_activity_name is null or btrim(p_activity_name) = '' then
    raise exception 'La actividad económica no puede quedar vacía.';
  end if;
  select * into v_reg from public.tax_registrations where id = p_registration_id for update;
  if not found then
    raise exception 'Registro fiscal no encontrado.';
  end if;
  if not public.has_org_role(v_reg.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden corregir el modelo fiscal.';
  end if;

  -- Cierra el registro anterior (sin borrar historia) y crea el sucesor.
  update public.tax_registrations
  set review_status = 'rechazada',
      reviewed_by = v_actor,
      reviewed_at = now(),
      valid_to = coalesce(valid_to, current_date - 1),
      notes = coalesce(notes, '') || ' | Rechazado: ' || btrim(p_reason),
      updated_at = now()
  where id = p_registration_id
    and valid_to is null;

  update public.economic_activities
  set review_status = 'rechazada',
      reviewed_by = v_actor,
      reviewed_at = now(),
      valid_to = coalesce(valid_to, current_date - 1),
      updated_at = now()
  where registration_id = p_registration_id
    and valid_to is null;

  insert into public.tax_registrations (
    organization_id, legal_entity_id, regime_code, valid_from, source,
    review_status, reviewed_by, reviewed_at, supersedes_id, notes
  ) values (
    v_reg.organization_id, v_reg.legal_entity_id, p_new_regime_code, current_date, 'manual',
    'confirmada', v_actor, now(), p_registration_id,
    'Corrección de backfill: ' || btrim(p_reason)
  )
  returning * into v_new_reg;

  insert into public.economic_activities (
    organization_id, legal_entity_id, registration_id, activity_code, name,
    valid_from, source, review_status, reviewed_by, reviewed_at
  ) values (
    v_new_reg.organization_id, v_new_reg.legal_entity_id, v_new_reg.id,
    nullif(btrim(coalesce(p_activity_code, '')), ''),
    btrim(p_activity_name), current_date, 'manual', 'confirmada', v_actor, now()
  )
  returning id into v_new_activity_id;

  -- Invalidación por corrida afectada, nunca en bloque por entidad.
  update public.tax_calculation_runs
  set status = 'stale'
  where organization_id = v_reg.organization_id
    and legal_entity_id = v_reg.legal_entity_id
    and (registration_id = p_registration_id or activity_id in (
      select id from public.economic_activities where registration_id = p_registration_id
    ))
    and status <> 'stale';
  get diagnostics v_stale = row_count;

  return jsonb_build_object(
    'new_registration_id', v_new_reg.id,
    'new_activity_id', v_new_activity_id,
    'old_registration_id', p_registration_id,
    'stale_runs', v_stale
  );
end;
$$;

comment on function public.confirm_tax_registration(uuid, uuid, text, text, text) is
  'Confirma registro fiscal + actividad tras revisión. Requiere owner/admin/accountant.';
comment on function public.supersede_tax_registration(uuid, text, text, text, text) is
  'Corrige un backfill versionando el registro y marcando stale solo las corridas afectadas.';

