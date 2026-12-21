
-- ==== 0091_personnel_attendance.sql ====
-- Personal y asistencia: primera etapa. Sin calculo monetario ni certificacion.

create table if not exists public.hr_access_grants (
 organization_id uuid not null references public.organizations(id),
 legal_entity_id uuid not null,
 user_id uuid not null,
 capabilities text[] not null default '{}',
 granted_by uuid not null, updated_at timestamptz not null default now(),
 primary key(legal_entity_id,user_id),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id),
 foreign key(organization_id,user_id) references public.memberships(organization_id,user_id),
 check(capabilities <@ array['view','manage','clock']::text[])
);
create or replace function public.hr_can(p_entity uuid,p_cap text)
returns boolean language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from legal_entities e join memberships m on m.organization_id=e.organization_id
 where e.id=p_entity and m.user_id=auth.uid() and m.status='active'
 and (m.role in ('owner','admin') or exists(select 1 from hr_access_grants g
 where g.legal_entity_id=e.id and g.user_id=m.user_id
 and (p_cap=any(g.capabilities) or 'manage'=any(g.capabilities)))))
$$;
create table if not exists public.hr_employees (
 id uuid primary key default gen_random_uuid(), organization_id uuid not null,
 legal_entity_id uuid not null, employee_code text not null, full_name text not null,
 hired_on date not null, left_on date, created_by uuid not null,
 created_at timestamptz not null default now(),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id),
 unique(legal_entity_id,employee_code),unique(organization_id,legal_entity_id,id),
 check(length(btrim(employee_code)) between 1 and 40),
 check(length(btrim(full_name)) between 3 and 200),check(left_on is null or left_on>=hired_on)
);
create table if not exists public.hr_attendance_events (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,
 legal_entity_id uuid not null,employee_id uuid not null,event_type text not null,
 occurred_at timestamptz not null, recorded_by uuid not null,
 idempotency_key uuid not null,sequence bigint not null,previous_hash text,event_hash text not null,
 foreign key(organization_id,legal_entity_id,employee_id) references public.hr_employees(organization_id,legal_entity_id,id),
 unique(legal_entity_id,idempotency_key),unique(employee_id,sequence),
 check(event_type in ('IN','OUT','BREAK_START','BREAK_END'))
);
create table if not exists public.hr_audit_events (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,
 legal_entity_id uuid not null,actor uuid not null,action text not null,
 record_id uuid not null,detail jsonb not null default '{}',created_at timestamptz not null default now(),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create index if not exists hr_events_entity_time on public.hr_attendance_events(legal_entity_id,occurred_at,id);
create or replace function public.hr_immutable() returns trigger language plpgsql as $$
begin raise exception 'El historial de personal es inmutable'; end $$;
do $$ declare t text; begin
 foreach t in array array['hr_employees','hr_attendance_events','hr_audit_events'] loop
 execute format('drop trigger if exists hr_immutable on public.%I',t);
 execute format('create trigger hr_immutable before update or delete on public.%I for each row execute function public.hr_immutable()',t);
 end loop;
 foreach t in array array['hr_access_grants','hr_employees','hr_attendance_events','hr_audit_events'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from anon,authenticated',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('drop policy if exists hr_read on public.%I',t);
 if t='hr_access_grants' then
 execute format('create policy hr_read on public.%I for select to authenticated using (user_id=auth.uid() or public.has_org_role(organization_id,array[''owner'',''admin'']))',t);
 else
 execute format('create policy hr_read on public.%I for select to authenticated using(public.hr_can(legal_entity_id,''view''))',t);
 end if;
 end loop;
end $$;
create or replace function public.hr_grant_access(p_entity uuid,p_user uuid,p_caps text[])
returns void language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid;
begin
 select organization_id into org from legal_entities where id=p_entity;
 if not coalesce(has_org_role(org,array['owner','admin']),false) then raise exception 'Solo owner/admin puede asignar permisos'; end if;
 if not exists(select 1 from memberships where organization_id=org and user_id=p_user and status='active') then raise exception 'Membresia activa requerida'; end if;
 if p_caps is null or not(p_caps <@ array['view','manage','clock']::text[]) then raise exception 'Permisos invalidos'; end if;
 insert into hr_access_grants(organization_id,legal_entity_id,user_id,capabilities,granted_by)
 values(org,p_entity,p_user,p_caps,auth.uid()) on conflict(legal_entity_id,user_id)
 do update set capabilities=excluded.capabilities,granted_by=excluded.granted_by,updated_at=now();
 insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id,detail)
 values(org,p_entity,auth.uid(),'grant',p_user,jsonb_build_object('capabilities',p_caps));
end $$;
create or replace function public.hr_create_employee(p_entity uuid,p_code text,p_name text,p_hired date)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid; result uuid; existing hr_employees;
begin
 if not coalesce(hr_can(p_entity,'manage'),false) then raise exception 'Sin permiso para administrar personal'; end if;
 if p_hired is null or p_hired>(clock_timestamp() at time zone 'UTC')::date then raise exception 'Fecha de ingreso invalida'; end if;
 perform pg_advisory_xact_lock(hashtextextended('hr:'||p_entity::text,0));
 select organization_id into org from legal_entities where id=p_entity;
 select * into existing from hr_employees where legal_entity_id=p_entity and employee_code=upper(btrim(p_code));
 if found then
 if existing.full_name=btrim(p_name) and existing.hired_on=p_hired then return existing.id; end if;
 raise exception 'Codigo de trabajador ya registrado con otros datos';
 end if;
 insert into hr_employees(organization_id,legal_entity_id,employee_code,full_name,hired_on,created_by)
 values(org,p_entity,upper(btrim(p_code)),btrim(p_name),p_hired,auth.uid()) returning id into result;
 insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id) values(org,p_entity,auth.uid(),'employee_created',result);
 return result;
end $$;
create or replace function public.hr_clock_directory(p_entity uuid)
returns table(id uuid,employee_code text,full_name text,last_event text,last_at timestamptz)
language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if not (coalesce(hr_can(p_entity,'clock'),false) or coalesce(hr_can(p_entity,'view'),false)) then raise exception 'Sin acceso a asistencia'; end if;
 return query select e.id,e.employee_code,e.full_name,a.event_type,a.occurred_at
 from hr_employees e left join lateral(select v.event_type,v.occurred_at from hr_attendance_events v
 where v.employee_id=e.id order by v.sequence desc limit 1) a on true
 where e.legal_entity_id=p_entity and e.hired_on<=(clock_timestamp() at time zone 'UTC')::date and (e.left_on is null or e.left_on>=(clock_timestamp() at time zone 'UTC')::date)
 order by e.employee_code;
end $$;
create or replace function public.hr_record_clock(p_entity uuid,p_employee uuid,p_type text,p_key uuid)
returns public.hr_attendance_events language plpgsql security definer set search_path=public,pg_catalog as $$
declare employee hr_employees; previous hr_attendance_events; result hr_attendance_events; stamp timestamptz; seq bigint; digest text;
begin
 if not coalesce(hr_can(p_entity,'clock'),false) then raise exception 'Sin permiso para registrar asistencia'; end if;
 if p_key is null or p_type is null or p_type not in ('IN','OUT','BREAK_START','BREAK_END') then raise exception 'Marcaje invalido'; end if;
 perform pg_advisory_xact_lock(hashtextextended('hr:'||p_entity::text,0));
 select * into result from hr_attendance_events where legal_entity_id=p_entity and idempotency_key=p_key;
 if found then
 if result.employee_id<>p_employee or result.event_type<>p_type or result.recorded_by<>auth.uid() then raise exception 'Clave de reintento reutilizada para otra operacion'; end if;
 return result;
 end if;
 select * into employee from hr_employees where id=p_employee and legal_entity_id=p_entity;
 if not found then raise exception 'Trabajador fuera de la entidad'; end if;
 if employee.hired_on>(clock_timestamp() at time zone 'UTC')::date or (employee.left_on is not null and employee.left_on<(clock_timestamp() at time zone 'UTC')::date) then raise exception 'Trabajador fuera de vigencia'; end if;
 select * into previous from hr_attendance_events where employee_id=p_employee order by sequence desc limit 1;
 if not coalesce(((previous.id is null or previous.event_type='OUT') and p_type='IN')
 or (previous.event_type in ('IN','BREAK_END') and p_type in ('OUT','BREAK_START'))
 or (previous.event_type='BREAK_START' and p_type='BREAK_END'),false) then raise exception 'Secuencia invalida; revise el ultimo marcaje'; end if;
 stamp:=clock_timestamp(); seq:=coalesce(previous.sequence,0)+1;
 digest:=encode(sha256(convert_to(jsonb_build_object('entity',p_entity,'employee',p_employee,'type',p_type,'at',stamp,'actor',auth.uid(),'sequence',seq,'previous',previous.event_hash)::text,'UTF8')),'hex');
 insert into hr_attendance_events(organization_id,legal_entity_id,employee_id,event_type,occurred_at,recorded_by,idempotency_key,sequence,previous_hash,event_hash)
 values(employee.organization_id,p_entity,p_employee,p_type,stamp,auth.uid(),p_key,seq,previous.event_hash,digest) returning * into result;
 insert into hr_audit_events(organization_id,legal_entity_id,actor,action,record_id) values(employee.organization_id,p_entity,auth.uid(),'clock',result.id);
 return result;
end $$;
revoke all on function public.hr_can(uuid,text),public.hr_immutable(),public.hr_grant_access(uuid,uuid,text[]),public.hr_create_employee(uuid,text,text,date),public.hr_clock_directory(uuid),public.hr_record_clock(uuid,uuid,text,uuid) from public,anon;
grant execute on function public.hr_can(uuid,text),public.hr_grant_access(uuid,uuid,text[]),public.hr_create_employee(uuid,text,text,date),public.hr_clock_directory(uuid),public.hr_record_clock(uuid,uuid,text,uuid) to authenticated;


-- ==== 0092_monthly_close_diagnostic.sql ====
-- Diagnostico de solo lectura; no modifica ni autoriza el cierre.

create or replace function public.monthly_close_diagnostic(p_entity uuid,p_period date)
returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare org uuid; result jsonb;
begin
 select organization_id into org from legal_entities where id=p_entity;
 if auth.uid() is null or not coalesce(has_org_role(org,array['owner','admin','accountant']),false) then raise exception 'Sin permiso para consultar el diagnostico contable'; end if;
 if p_period is null or extract(day from p_period)<>1 then raise exception 'Seleccione el primer dia del mes'; end if;
 -- Una sentencia: todos los conteos y muestras comparten snapshot MVCC.
 with bounds as (select p_period lo,(p_period+interval '1 month')::date hi),
 entries as (select j.* from journal_entries j,bounds b where j.organization_id=org and j.legal_entity_id=p_entity and j.entry_date>=b.lo and j.entry_date<b.hi),
 balances as (select j.id,count(l.id) n,coalesce(sum(l.debit),0) debit,coalesce(sum(l.credit),0) credit from entries j left join journal_lines l on l.journal_entry_id=j.id and l.organization_id=org and l.legal_entity_id=p_entity where j.status='posted' group by j.id),
 findings as (
 select 'draft_entries' code,'blocking' severity,j.id from entries j where j.status='draft'
 union all select 'draft_proposals','blocking',a.id from accounting_proposals a,bounds b where a.organization_id=org and a.legal_entity_id=p_entity and a.entry_date>=b.lo and a.entry_date<b.hi and a.status='draft'
 union all select 'unbalanced_entries','blocking',a.id from balances a where a.n<2 or a.debit<>a.credit or a.debit<=0
 union all select 'invalid_accounts','blocking',j.id from entries j where j.status='posted' and exists(select 1 from journal_lines l left join chart_of_accounts a on a.id=l.account_id and a.organization_id=org and a.legal_entity_id=p_entity where l.journal_entry_id=j.id and l.organization_id=org and l.legal_entity_id=p_entity and a.id is null)
 union all select 'bank_pending','review',t.id from bank_transactions t,bounds b where t.organization_id=org and t.legal_entity_id=p_entity and t.transaction_date>=b.lo and t.transaction_date<b.hi and t.status<>'reconciled'
 union all select 'xml_metadata_missing','review',d.id from cfdi_documents d,bounds b where d.organization_id=org and d.legal_entity_id=p_entity and d.issue_date>=(b.lo::timestamp at time zone 'UTC') and d.issue_date<(b.hi::timestamp at time zone 'UTC') and (coalesce(btrim(d.xml_storage_path),'')='' or coalesce(btrim(d.xml_hash),'')='')
 union all select 'rep_marked_pending','review',d.id from cfdi_documents d,bounds b where d.organization_id=org and d.legal_entity_id=p_entity and d.issue_date>=(b.lo::timestamp at time zone 'UTC') and d.issue_date<(b.hi::timestamp at time zone 'UTC') and d.rep_status='pending'
 ), definitions(code,severity) as (values ('draft_entries','blocking'),('draft_proposals','blocking'),('unbalanced_entries','blocking'),('invalid_accounts','blocking'),('bank_pending','review'),('xml_metadata_missing','review'),('rep_marked_pending','review')),
 checks as (select d.code,d.severity,(select count(*) from findings f where f.code=d.code) count,
 coalesce((select jsonb_agg(s.id order by s.id) from (select f.id from findings f where f.code=d.code order by f.id limit 20) s),'[]'::jsonb) sample_ids from definitions d)
 select jsonb_build_object('version','monthly-close.1','entity_id',p_entity,'period',p_period,'checked_at',statement_timestamp(),
 'period_status',(select f.status from fiscal_periods f where f.organization_id=org and f.legal_entity_id=p_entity and f.fiscal_year=extract(year from p_period) and f.month=extract(month from p_period)),
 'entry_count',(select count(*) from entries),'posted_count',(select count(*) from entries where status='posted'),
 'checks',(select jsonb_agg(to_jsonb(c) order by c.code) from checks c)) into result;
 return result;
end $$;
revoke all on function public.monthly_close_diagnostic(uuid,date) from public,anon;
grant execute on function public.monthly_close_diagnostic(uuid,date) to authenticated;


-- ==== 0093_travel_fiscal_screening.sql ====
-- Revision preliminar de viaticos. No determina deducibilidad ni cambia contabilidad.

alter table public.cfdi_documents add column if not exists lugar_expedicion text;
create table if not exists public.travel_work_bases (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,employee_id uuid not null,
 effective_from date not null,label text not null,latitude double precision not null,longitude double precision not null,evidence text not null,
 created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,legal_entity_id,employee_id) references public.hr_employees(organization_id,legal_entity_id,id),
 unique(employee_id,effective_from),check(latitude between -90 and 90),check(longitude between -180 and 180),check(length(btrim(label)) between 3 and 200),check(length(btrim(evidence)) between 10 and 1000)
);
create table if not exists public.travel_review_revisions (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,expense_id uuid not null references public.expenses(id),
 employee_id uuid not null,source_hash text not null,lines jsonb not null,created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,legal_entity_id,employee_id) references public.hr_employees(organization_id,legal_entity_id,id)
);
create index if not exists travel_review_latest on public.travel_review_revisions(expense_id,created_at desc,id desc);
alter table public.travel_work_bases enable row level security;
alter table public.travel_review_revisions enable row level security;
revoke all on public.travel_work_bases,public.travel_review_revisions from authenticated,anon;
grant select on public.travel_work_bases,public.travel_review_revisions to authenticated;
drop policy if exists travel_base_read on public.travel_work_bases;
create policy travel_base_read on public.travel_work_bases for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant','treasury']) and public.hr_can(legal_entity_id,'view'));
drop policy if exists travel_review_read on public.travel_review_revisions;
create policy travel_review_read on public.travel_review_revisions for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant','treasury']) and public.hr_can(legal_entity_id,'view'));
drop trigger if exists travel_base_immutable on public.travel_work_bases;
create trigger travel_base_immutable before update or delete on public.travel_work_bases for each row execute function public.hr_immutable();
drop trigger if exists travel_review_immutable on public.travel_review_revisions;
create trigger travel_review_immutable before update or delete on public.travel_review_revisions for each row execute function public.hr_immutable();
create or replace function public.travel_distance_km(a double precision,b double precision,c double precision,d double precision)
returns double precision language sql immutable strict set search_path=pg_catalog as $$
 select 6371.0088*2*asin(sqrt(least(1.0,greatest(0.0,power(sin(radians(c-a)/2),2)+cos(radians(a))*cos(radians(c))*power(sin(radians(d-b)/2),2)))))
$$;
create or replace function public.travel_register_base(p_employee uuid,p_from date,p_label text,p_lat double precision,p_lon double precision,p_evidence text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare e hr_employees; result uuid;
begin
 select * into e from hr_employees where id=p_employee;
 if not found or not coalesce(has_org_role(e.organization_id,array['owner','admin']),false) then raise exception 'Solo owner/admin puede registrar el establecimiento laboral'; end if;
 if p_from is null or p_from<e.hired_on then raise exception 'Fecha de vigencia anterior al ingreso';end if;
 perform pg_advisory_xact_lock(hashtextextended('travel:'||e.legal_entity_id::text,0));
 insert into travel_work_bases(organization_id,legal_entity_id,employee_id,effective_from,label,latitude,longitude,evidence,created_by)
 values(e.organization_id,e.legal_entity_id,e.id,p_from,btrim(p_label),p_lat,p_lon,btrim(p_evidence),auth.uid()) returning id into result;
 return result;
end $$;
create or replace function public.travel_source_hash(p_expense uuid)
returns text language sql stable security definer set search_path=public,pg_catalog as $$
 select encode(sha256(convert_to(jsonb_build_object('expense',to_jsonb(e),'trips',coalesce((select jsonb_agg(to_jsonb(t) order by t.id) from travel_expenses t where t.expense_id=e.id and t.organization_id=e.organization_id and t.legal_entity_id=e.legal_entity_id),'[]'::jsonb))::text,'UTF8')),'hex') from expenses e where e.id=p_expense
$$;
create or replace function public.travel_save_review(p_expense uuid,p_employee uuid,p_lines jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare e expenses; person hr_employees; line jsonb; base travel_work_bases; result uuid; dt date; category text; amount numeric; total numeric:=0; normalized jsonb:='[]'; lat double precision; lon double precision; first_day date; last_day date; document cfdi_documents;
begin
 select * into e from expenses where id=p_expense;
 if not found or not coalesce(has_org_role(e.organization_id,array['owner','admin','accountant','treasury']),false) or not coalesce(hr_can(e.legal_entity_id,'view'),false) then raise exception 'Sin permiso para revisar viaticos y personal de esta entidad'; end if;
 perform pg_advisory_xact_lock(hashtextextended('travel:'||e.legal_entity_id::text,0));
 select * into e from expenses where id=p_expense for update;
 if e.categoria<>'viaticos' or e.moneda<>'MXN' then raise exception 'Se requiere gasto de viaticos en MXN; moneda extranjera requiere conversion documentada'; end if;
 select * into person from hr_employees where id=p_employee and organization_id=e.organization_id and legal_entity_id=e.legal_entity_id;
 if not found then raise exception 'Colaborador fuera de la entidad'; end if;
 if (select count(*) from travel_expenses where expense_id=e.id and organization_id=e.organization_id and legal_entity_id=e.legal_entity_id)<>1 then raise exception 'Se requiere un detalle de viaje unico';end if;
 perform 1 from travel_expenses where expense_id=e.id and organization_id=e.organization_id and legal_entity_id=e.legal_entity_id for update;
 select fecha_inicio,fecha_fin into first_day,last_day from travel_expenses where expense_id=e.id and organization_id=e.organization_id and legal_entity_id=e.legal_entity_id;
 if p_lines is null or jsonb_typeof(p_lines)<>'array' then raise exception 'Desglose diario requerido';end if;
 if jsonb_array_length(p_lines) not between 1 and 366 then raise exception 'Desglose diario: entre 1 y 366 partidas';end if;
 for line in select value from jsonb_array_elements(p_lines) loop
 if coalesce(line->>'date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Fecha diaria invalida';end if;
 dt:=(line->>'date')::date;category:=line->>'category';
 if dt<first_day or dt>last_day or dt<person.hired_on or (person.left_on is not null and dt>person.left_on) or dt>(clock_timestamp() at time zone 'UTC')::date then raise exception 'Fecha fuera del viaje, empleo o futura';end if;
 if category is null or category not in ('food','lodging','car_rental','transport','mileage','other') then raise exception 'Concepto no soportado';end if;
 if coalesce(line->>'amount','')!~'^[0-9]+([.][0-9]{1,2})?$' then raise exception 'Importe MXN con centavos exactos requerido';end if;
 amount:=(line->>'amount')::numeric;if amount<=0 or amount>999999999999.99 then raise exception 'Importe fuera de rango';end if;total:=total+amount;
 if coalesce(line->>'country','')!~'^[A-Z]{2}$' or length(btrim(coalesce(line->>'evidence','')))<10 or length(line->>'evidence')>1000 then raise exception 'Pais y referencia de evidencia requeridos';end if;
 if coalesce(line->>'lat','')!~'^-?[0-9]+([.][0-9]+)?$' or coalesce(line->>'lon','')!~'^-?[0-9]+([.][0-9]+)?$' then raise exception 'Coordenadas del lugar real del gasto requeridas';end if;
 lat:=(line->>'lat')::double precision;lon:=(line->>'lon')::double precision;
 if lat not between -90 and 90 or lon not between -180 and 180 then raise exception 'Coordenadas fuera de rango';end if;
 select * into base from travel_work_bases where employee_id=person.id and organization_id=e.organization_id and legal_entity_id=e.legal_entity_id and effective_from<=dt order by effective_from desc limit 1;
 if not found then raise exception 'Falta establecimiento laboral vigente para %',dt;end if;
 document:=null;
 if coalesce(btrim(line->>'cfdi_uuid'),'')<>'' then
 select * into document from cfdi_documents d where d.organization_id=e.organization_id and d.legal_entity_id=e.legal_entity_id and upper(d.uuid::text)=upper(btrim(line->>'cfdi_uuid'));
 if not found then raise exception 'CFDI no localizado en la entidad; importe primero su XML';end if;
 if document.cfdi_type<>'I' then raise exception 'El documento de gasto debe ser CFDI de ingreso';end if;
 if coalesce(document.lugar_expedicion,'')!~'^[0-9]{5}$' then raise exception 'El CFDI no tiene LugarExpedicion utilizable; revise la importacion del XML';end if;
 if line->>'country'<>'MX' then raise exception 'El CP de expedicion del CFDI mexicano no determina ubicacion extranjera';end if;
 end if;
 normalized:=normalized||jsonb_build_array(jsonb_build_object('date',dt,'category',category,'amount',amount::text,'country',line->>'country','lat',lat,'lon',lon,'evidence',btrim(line->>'evidence'),'cfdi_uuid',document.uuid,'postal_code',document.lugar_expedicion,'document_hash',document.xml_hash,'location_source','declared_coordinates','base_id',base.id,'base_lat',base.latitude,'base_lon',base.longitude,'base_label',base.label,'distance_km',travel_distance_km(base.latitude,base.longitude,lat,lon)));
 end loop;
 if total<>e.subtotal then raise exception 'El desglose diario debe sumar la base del gasto: % MXN, no %',e.subtotal,total;end if;
 -- Idempotencia de contenido bajo el mismo bloqueo por entidad.
 select id into result from travel_review_revisions where expense_id=e.id and employee_id=person.id and source_hash=travel_source_hash(e.id) and lines=normalized order by created_at desc,id desc limit 1;
 if result is not null and result=(select id from travel_review_revisions where expense_id=e.id order by created_at desc,id desc limit 1) then return result;end if;
 insert into travel_review_revisions(organization_id,legal_entity_id,expense_id,employee_id,source_hash,lines,created_by)
 values(e.organization_id,e.legal_entity_id,e.id,person.id,travel_source_hash(e.id),normalized,auth.uid()) returning id into result;
 return result;
end $$;
create or replace function public.travel_review_diagnostic(p_expense uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare e expenses; result jsonb;
begin
 select * into e from expenses where id=p_expense;
 if not found or not coalesce(has_org_role(e.organization_id,array['owner','admin','accountant','treasury']),false) or not coalesce(hr_can(e.legal_entity_id,'view'),false) then raise exception 'Sin permiso para revisar viaticos y personal de esta entidad';end if;
 with latest as (select distinct on(r.expense_id) r.* from travel_review_revisions r where r.organization_id=e.organization_id and r.legal_entity_id=e.legal_entity_id order by r.expense_id,r.created_at desc,r.id desc),
 chosen as (select * from latest where expense_id=p_expense),
 all_lines as (select r.expense_id,r.employee_id,x.line from latest r join expenses z on z.id=r.expense_id and z.organization_id=e.organization_id and z.legal_entity_id=e.legal_entity_id cross join lateral jsonb_array_elements(r.lines) x(line) where z.estado<>'rechazado'),
 daily as (select a.employee_id,a.line->>'date' AS expense_day,a.line->>'category' category,sum((a.line->>'amount')::numeric) amount,
 bool_or(a.line->>'country'='MX') national,bool_or(a.line->>'country'<>'MX') abroad,count(*) items
 from all_lines a where a.employee_id=(select employee_id from chosen) group by a.employee_id,a.line->>'date',a.line->>'category'),
 evaluated as (select d.*,case when d.category='food' then case when d.national then 750::numeric else 1500::numeric end when d.category='lodging' and not d.national then 3850::numeric when d.category='car_rental' then 850::numeric else null::numeric end daily_limit from daily d
 where exists(select 1 from chosen c cross join lateral jsonb_array_elements(c.lines) l where l->>'date'=d.expense_day and l->>'category'=d.category))
 select jsonb_build_object('version','travel.screening.2026.1','expense_id',e.id,'checked_at',statement_timestamp(),
 'assessment',(select jsonb_build_object('id',c.id,'employee_id',c.employee_id,'created_at',c.created_at,'source_changed',(c.source_hash is distinct from travel_source_hash(e.id) or exists(select 1 from jsonb_array_elements(c.lines) q where (coalesce(q->>'cfdi_uuid','')<>'' and not exists(select 1 from cfdi_documents doc where doc.organization_id=c.organization_id and doc.legal_entity_id=c.legal_entity_id and doc.uuid::text=q->>'cfdi_uuid' and doc.xml_hash=q->>'document_hash' and doc.lugar_expedicion=q->>'postal_code')) or q->>'base_id' is distinct from (select b.id::text from travel_work_bases b where b.employee_id=c.employee_id and b.organization_id=c.organization_id and b.legal_entity_id=c.legal_entity_id and b.effective_from<=(q->>'date')::date order by b.effective_from desc limit 1))),'lines',c.lines) from chosen c),
 'daily',coalesce((select jsonb_agg(jsonb_build_object('date',v.expense_day,'category',v.category,'amount_mxn',v.amount::text,'limit_mxn',v.daily_limit::text,'excess_mxn',case when v.daily_limit is null then null else greatest(0,v.amount-v.daily_limit)::text end,'mixed_country_scope',v.national and v.abroad,'items',v.items) order by v.expense_day,v.category) from evaluated v),'[]'::jsonb),
 'status','requires_accountant_review','deductibility_approved',false) into result;
 return result;
end $$;
revoke all on function public.travel_distance_km(double precision,double precision,double precision,double precision),public.travel_source_hash(uuid),public.travel_register_base(uuid,date,text,double precision,double precision,text),public.travel_save_review(uuid,uuid,jsonb),public.travel_review_diagnostic(uuid) from public,anon,authenticated;
grant execute on function public.travel_register_base(uuid,date,text,double precision,double precision,text),public.travel_save_review(uuid,uuid,jsonb),public.travel_review_diagnostic(uuid) to authenticated;


-- ==== 0094_expenses_from_cfdi.sql ====
-- CFDI recibido -> distribucion exacta -> gastos en borrador. Sin posteo automatico.

create table if not exists public.expense_cfdi_sources (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,
 cfdi_document_id uuid not null references public.cfdi_documents(id),source_hash text not null,
 source_snapshot jsonb not null,request_payload jsonb not null,created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 pdf_path text,pdf_hash text,
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id),
 unique(legal_entity_id,cfdi_document_id)
);
alter table public.expenses add column if not exists source_cfdi_group_id uuid references public.expense_cfdi_sources(id);
alter table public.expenses add column if not exists source_line integer;
alter table public.expenses add column if not exists personnel_employee_id uuid references public.hr_employees(id);
alter table public.expenses drop constraint if exists expense_source_pair_check;
alter table public.expenses add constraint expense_source_pair_check check((source_cfdi_group_id is null and source_line is null) or (source_cfdi_group_id is not null and source_line is not null and source_line between 1 and 100));
create unique index if not exists expense_source_line_unique on public.expenses(source_cfdi_group_id,source_line);
alter table public.expense_cfdi_sources enable row level security;
revoke all on public.expense_cfdi_sources from authenticated,anon;
grant select on public.expense_cfdi_sources to authenticated;
drop policy if exists expense_source_read on public.expense_cfdi_sources;
create policy expense_source_read on public.expense_cfdi_sources for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant','treasury']));
drop trigger if exists expense_source_immutable on public.expense_cfdi_sources;
create trigger expense_source_immutable before update or delete on public.expense_cfdi_sources for each row execute function public.hr_immutable();
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('expense-documents','expense-documents',false,10485760,array['application/xml','text/xml','application/pdf']) on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
-- Sin UPDATE/DELETE: archivos por hash y rutas separadas por organizacion/entidad.
drop policy if exists expense_files_read on storage.objects;
create policy expense_files_read on storage.objects for select to authenticated using(bucket_id='expense-documents' and exists(select 1 from public.legal_entities e where e.organization_id::text=(storage.foldername(name))[1] and e.id::text=(storage.foldername(name))[2] and public.has_org_role(e.organization_id,array['owner','admin','accountant','treasury'])));
drop policy if exists expense_files_insert on storage.objects;
create policy expense_files_insert on storage.objects for insert to authenticated with check(bucket_id='expense-documents' and exists(select 1 from public.legal_entities e where e.organization_id::text=(storage.foldername(name))[1] and e.id::text=(storage.foldername(name))[2] and public.has_org_role(e.organization_id,array['owner','admin','accountant','treasury'])));
create or replace function public.create_expenses_from_cfdi(p_document uuid,p_hash text,p_rows jsonb,p_employee uuid default null,p_trip jsonb default null,p_pdf_path text default null,p_pdf_hash text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare d cfdi_documents; person hr_employees; existing expense_cfdi_sources; group_id uuid; expense_id uuid; item jsonb; normalized jsonb:='[]'; request jsonb;
 base numeric; tax numeric; sum_base numeric:=0; sum_tax numeric:=0; net_base numeric; seq integer:=0; category text; concept text; travel_concept text; from_date date; to_date date; result_ids jsonb:='[]';
begin
 select * into d from cfdi_documents where id=p_document;
 if not found or not coalesce(has_org_role(d.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'Sin permiso para registrar gastos de esta factura';end if;
 select * into d from cfdi_documents where id=p_document for update;
 if not coalesce(has_org_role(d.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'Permiso de la factura cambiado';end if;
 perform pg_advisory_xact_lock(hashtextextended(d.legal_entity_id::text,0));
 if p_hash is null or d.xml_hash is distinct from p_hash then raise exception 'La factura cambio; vuelva a cargarla y revisar';end if;
 if d.cfdi_type<>'I' or d.currency<>'MXN' then raise exception 'Esta captura admite CFDI de ingreso recibido en MXN';end if;
 if not exists(select 1 from legal_entities e where e.id=d.legal_entity_id and e.organization_id=d.organization_id and upper(btrim(e.rfc))=upper(btrim(d.receiver_rfc))) then raise exception 'El receptor del CFDI no corresponde a la entidad';end if;
 if lower(coalesce(d.sat_status,''))<>'vigente' then raise exception 'El estado SAT registrado no es vigente; revise el documento';end if;
 -- No reducir retenciones/IEPS a un IVA del 16%. Su tratamiento necesita otro contrato contable.
 if coalesce(d.ieps_amount,0)<>0 or coalesce(d.ret_isr,0)<>0 or coalesce(d.ret_iva,0)<>0 then raise exception 'IEPS o retenciones requieren captura contable especializada; no se modificaron importes';end if;
 net_base:=d.subtotal_amount-coalesce(d.discount_amount,0);
 if net_base<0 or d.iva_amount<0 or d.total_amount<=0 or net_base+d.iva_amount<>d.total_amount or round(net_base,2)<>net_base or round(d.iva_amount,2)<>d.iva_amount then raise exception 'Los totales requieren revision: base neta mas IVA debe coincidir exactamente con el total en centavos';end if;
 if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'Distribucion requerida';end if;
 if jsonb_array_length(p_rows) not between 1 and 100 then raise exception 'Se requieren entre 1 y 100 partidas';end if;
 if p_employee is not null then
 if not coalesce(hr_can(d.legal_entity_id,'view'),false) then raise exception 'Se requiere consulta de Personal para relacionar al colaborador';end if;
 select * into person from hr_employees where id=p_employee and legal_entity_id=d.legal_entity_id and organization_id=d.organization_id;
 if not found then raise exception 'Colaborador fuera de la entidad';end if;
 end if;
 for item in select value from jsonb_array_elements(p_rows) loop
 if coalesce(item->>'base','')!~'^[0-9]+([.][0-9]{1,2})?$' or coalesce(item->>'iva','')!~'^[0-9]+([.][0-9]{1,2})?$' then raise exception 'Use importes positivos con centavos exactos';end if;
 base:=(item->>'base')::numeric;tax:=(item->>'iva')::numeric;
 if base<0 or tax<0 or base+tax<=0 then raise exception 'Partida vacia o negativa';end if;
 if coalesce(item->>'account_id','')!~'^[0-9a-fA-F-]{36}$' or not exists(select 1 from chart_of_accounts a where a.id=(item->>'account_id')::uuid and a.organization_id=d.organization_id and a.legal_entity_id=d.legal_entity_id and a.is_active and a.account_type in ('expense','cost')) then raise exception 'Seleccione una cuenta activa de gasto/costo de la entidad';end if;
 category:=item->>'category';concept:=btrim(item->>'description');travel_concept:=item->>'travel_concept';
 if category is null or category not in ('operativo','administrativo','ventas','viaticos','otros') or coalesce(length(concept),0) not between 3 and 400 then raise exception 'Categoria y descripcion de cada partida requeridas';end if;
 if category='viaticos' then
 if person.id is null or p_trip is null or jsonb_typeof(p_trip)<>'object' then raise exception 'Los viaticos requieren colaborador y datos del viaje';end if;
 if coalesce(length(btrim(p_trip->>'destination')),0) not between 3 and 200 or coalesce(p_trip->>'from','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or coalesce(p_trip->>'to','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Destino y fechas de viaje requeridos';end if;
 from_date:=(p_trip->>'from')::date;to_date:=(p_trip->>'to')::date;
 if to_date<from_date or from_date<person.hired_on or (person.left_on is not null and to_date>person.left_on) then raise exception 'Fechas del viaje fuera de vigencia laboral o invertidas';end if;
 if travel_concept is null or travel_concept not in ('food','lodging','transport','other') then raise exception 'Concepto de viatico requerido';end if;
 else travel_concept:=null;end if;
 sum_base:=sum_base+base;sum_tax:=sum_tax+tax;
 normalized:=normalized||jsonb_build_array(jsonb_build_object('account_id',(item->>'account_id')::uuid,'category',category,'description',concept,'base',round(base,2)::text,'iva',round(tax,2)::text,'travel_concept',travel_concept));
 end loop;
 if sum_base<>net_base or sum_tax<>d.iva_amount then raise exception 'La distribucion no coincide con base neta e IVA del CFDI';end if;
 if p_pdf_path is not null then
 if coalesce(p_pdf_hash,'')!~'^[0-9a-f]{64}$' or p_pdf_path<>d.organization_id::text||'/'||d.legal_entity_id::text||'/'||p_pdf_hash||'.pdf' or not exists(select 1 from storage.objects o where o.bucket_id='expense-documents' and o.name=p_pdf_path) then raise exception 'PDF privado no disponible en la entidad';end if;
 elsif p_pdf_hash is not null then raise exception 'PDF incompleto';end if;
 request:=jsonb_build_object('rows',normalized,'employee',p_employee,'trip',p_trip,'pdf_path',p_pdf_path,'pdf_hash',p_pdf_hash);
 select * into existing from expense_cfdi_sources where legal_entity_id=d.legal_entity_id and cfdi_document_id=d.id;
 if found then
 if existing.source_hash<>d.xml_hash or existing.request_payload<>request then raise exception 'Esta factura ya tiene una distribucion registrada; revise sus gastos existentes';end if;
 return jsonb_build_object('group_id',existing.id,'expense_ids',(select jsonb_agg(id order by source_line) from expenses where source_cfdi_group_id=existing.id),'status','persisted','reused',true);
 end if;
 if exists(select 1 from expenses e where e.organization_id=d.organization_id and e.legal_entity_id=d.legal_entity_id and upper(e.cfdi_uuid::text)=upper(d.uuid::text)) then raise exception 'Existe un gasto ligado a este UUID; no se duplico';end if;
 if exists(select 1 from journal_lines l join journal_entries j on j.id=l.journal_entry_id and j.organization_id=l.organization_id and j.legal_entity_id=l.legal_entity_id where j.organization_id=d.organization_id and j.legal_entity_id=d.legal_entity_id and j.status='posted' and upper(l.uuid_cfdi::text)=upper(d.uuid::text)) or exists(select 1 from accounting_proposals a where a.legal_entity_id=d.legal_entity_id and a.source_key='cfdi:'||d.id::text and a.status='posted') then raise exception 'El CFDI ya tiene registro contable; revise su vinculacion antes de generar otro gasto';end if;
 insert into expense_cfdi_sources(organization_id,legal_entity_id,cfdi_document_id,source_hash,source_snapshot,request_payload,created_by,pdf_path,pdf_hash)
 values(d.organization_id,d.legal_entity_id,d.id,d.xml_hash,to_jsonb(d),request,auth.uid(),p_pdf_path,p_pdf_hash) returning id into group_id;
 for item in select value from jsonb_array_elements(normalized) loop
 seq:=seq+1;base:=(item->>'base')::numeric;tax:=(item->>'iva')::numeric;
 insert into expenses(organization_id,legal_entity_id,fecha,categoria,proveedor_rfc,proveedor_nombre,descripcion,subtotal,iva,total,total_mxn,forma_pago,cfdi_uuid,estado,created_by,colaborador_nombre,personnel_employee_id,cuenta_id,comprobante_tipo,deducible,iva_acreditable,isr_deducible_pct,moneda,tipo_cambio,source_cfdi_group_id,source_line)
 values(d.organization_id,d.legal_entity_id,(d.issue_date at time zone 'UTC')::date,item->>'category',d.issuer_rfc,d.issuer_name,item->>'description',base,tax,base+tax,base+tax,d.payment_form,d.uuid::uuid,'borrador',auth.uid(),person.full_name,person.id,(item->>'account_id')::uuid,'cfdi',false,0,0,'MXN',1,group_id,seq) returning id into expense_id;
 result_ids:=result_ids||jsonb_build_array(expense_id);
 if item->>'category'='viaticos' then
 insert into travel_expenses(organization_id,legal_entity_id,expense_id,destino,fecha_inicio,fecha_fin,transporte,hospedaje,alimentos,otros,tarifa_km)
 values(d.organization_id,d.legal_entity_id,expense_id,btrim(p_trip->>'destination'),from_date,to_date,case when item->>'travel_concept'='transport' then base else 0 end,case when item->>'travel_concept'='lodging' then base else 0 end,case when item->>'travel_concept'='food' then base else 0 end,case when item->>'travel_concept'='other' then base else 0 end,0);
 end if;
 end loop;
 return jsonb_build_object('group_id',group_id,'expense_ids',result_ids,'status','persisted','reused',false);
end $$;
revoke all on function public.create_expenses_from_cfdi(uuid,text,jsonb,uuid,jsonb,text,text) from public,anon;
grant execute on function public.create_expenses_from_cfdi(uuid,text,jsonb,uuid,jsonb,text,text) to authenticated;
create or replace function public.guard_expense_cfdi_source()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_source expense_cfdi_sources; row_data jsonb;
begin
 if TG_OP='DELETE' then
 if OLD.source_cfdi_group_id is not null then raise exception 'Gasto con evidencia CFDI: conserve historial; no se permite borrado fisico';end if;return OLD;
 end if;
 if NEW.cfdi_uuid is not null then perform pg_advisory_xact_lock(hashtextextended(NEW.legal_entity_id::text,0));end if;
 if TG_OP='UPDATE' and OLD.source_cfdi_group_id is not null then
 if (to_jsonb(NEW)-array['estado','aprobado_por','aprobado_at','motivo_rechazo','updated_at','report_id','poliza_id','deducible','iva_acreditable','isr_deducible_pct','centro_costo_id']) is distinct from (to_jsonb(OLD)-array['estado','aprobado_por','aprobado_at','motivo_rechazo','updated_at','report_id','poliza_id','deducible','iva_acreditable','isr_deducible_pct','centro_costo_id']) then raise exception 'Los datos de la distribucion CFDI son inmutables; conserve la evidencia original';end if;
 end if;
 if NEW.source_cfdi_group_id is not null then
 select * into v_source from expense_cfdi_sources where id=NEW.source_cfdi_group_id;
 if NEW.source_line is null or NEW.source_line<1 or NEW.source_line>coalesce(jsonb_array_length(v_source.request_payload->'rows'),0) then raise exception 'Indice de partida CFDI invalido';end if;
 row_data:=v_source.request_payload->'rows'->(NEW.source_line-1);
 if v_source.id is null or row_data is null or NEW.organization_id<>v_source.organization_id or NEW.legal_entity_id<>v_source.legal_entity_id
 or upper(NEW.cfdi_uuid::text) is distinct from upper(v_source.source_snapshot->>'uuid') or NEW.cuenta_id::text is distinct from row_data->>'account_id'
 or NEW.subtotal is distinct from (row_data->>'base')::numeric or NEW.iva is distinct from (row_data->>'iva')::numeric
 or NEW.total is distinct from ((row_data->>'base')::numeric+(row_data->>'iva')::numeric) or NEW.total_mxn is distinct from NEW.total
 or NEW.categoria is distinct from row_data->>'category' or NEW.moneda<>'MXN' or NEW.tipo_cambio<>1 then raise exception 'Distribucion ajena o importes distintos del CFDI';end if;
 elsif NEW.cfdi_uuid is not null and exists(select 1 from expense_cfdi_sources s join cfdi_documents d on d.id=s.cfdi_document_id where s.organization_id=NEW.organization_id and s.legal_entity_id=NEW.legal_entity_id and upper(d.uuid::text)=upper(NEW.cfdi_uuid::text)) then raise exception 'Este UUID ya esta distribuido en gastos; no lo registre de nuevo';end if;
 return NEW;
end $$;
drop trigger if exists guard_expense_cfdi_source on public.expenses;
create trigger guard_expense_cfdi_source before insert or update or delete on public.expenses for each row execute function public.guard_expense_cfdi_source();
create or replace function public.guard_cfdi_proposal_expensed()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if NEW.status='posted' and NEW.source_key like 'cfdi:%' and exists(select 1 from expense_cfdi_sources s where s.organization_id=NEW.organization_id and s.legal_entity_id=NEW.legal_entity_id and 'cfdi:'||s.cfdi_document_id::text=NEW.source_key) then raise exception 'CFDI distribuido en gastos; contabilice mediante su comprobacion para evitar duplicar';end if;
 return NEW;
end $$;
drop trigger if exists guard_cfdi_proposal_expensed on public.accounting_proposals;
create trigger guard_cfdi_proposal_expensed before insert or update on public.accounting_proposals for each row execute function public.guard_cfdi_proposal_expensed();
revoke all on function public.guard_expense_cfdi_source(),public.guard_cfdi_proposal_expensed() from public,anon,authenticated;


-- ==== 0095_rep_followup.sql ====
-- Seguimiento REP por cobro. No modifica aplicaciones, saldos ni conciliacion.

create table if not exists public.rep_import_attempts (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,collection_id uuid not null,
 actor_id uuid not null,xml_hash text,status text not null check(status in ('validated','idempotent','exception_required','rejected')),
 errors jsonb not null default '[]',created_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,legal_entity_id,collection_id) references public.payment_collections(organization_id,legal_entity_id,id),
 check(xml_hash is null or xml_hash~'^[0-9a-f]{64}$'),check(jsonb_typeof(errors)='array')
);
create index if not exists rep_attempt_collection_time on public.rep_import_attempts(collection_id,created_at desc,id desc);
alter table public.rep_import_attempts enable row level security;
revoke all on public.rep_import_attempts from authenticated,anon;
grant select on public.rep_import_attempts to authenticated;
drop policy if exists rep_attempt_read on public.rep_import_attempts;
create policy rep_attempt_read on public.rep_import_attempts for select to authenticated using(public.is_org_member(organization_id));
drop trigger if exists rep_attempt_immutable on public.rep_import_attempts;
create trigger rep_attempt_immutable before update or delete on public.rep_import_attempts for each row execute function public.hr_immutable();
create or replace function public.record_rep_import_attempt(p_collection uuid,p_actor uuid,p_hash text,p_status text,p_errors jsonb)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare c payment_collections; result uuid; cleaned jsonb;
begin
 select * into c from payment_collections where id=p_collection;
 if not found or not exists(select 1 from memberships m where m.organization_id=c.organization_id and m.user_id=p_actor and m.status='active' and m.role in ('owner','admin','accountant')) then raise exception 'Actor sin permiso REP';end if;
 if p_status is null or p_status not in ('validated','idempotent','exception_required','rejected') or p_errors is null or jsonb_typeof(p_errors)<>'array' then raise exception 'Resultado de intento invalido';end if;
 select coalesce(jsonb_agg(jsonb_build_object('code',left(coalesce(x.value->>'code','REP_IMPORT_ERROR'),100),'message',left(coalesce(x.value->>'message','Revisar evidencia y detalle del cobro'),1000)) order by x.ordinality),'[]'::jsonb) into cleaned from jsonb_array_elements(p_errors) with ordinality x(value,ordinality) where x.ordinality<=30;
 insert into rep_import_attempts(organization_id,legal_entity_id,collection_id,actor_id,xml_hash,status,errors)
 values(c.organization_id,c.legal_entity_id,c.id,p_actor,p_hash,p_status,cleaned) returning id into result;
 return result;
end $$;
revoke all on function public.record_rep_import_attempt(uuid,uuid,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_rep_import_attempt(uuid,uuid,text,text,jsonb) to service_role;
create or replace function public.rep_followup(p_entity uuid,p_from date default null,p_to date default null,p_state text default 'attention',p_search text default '',p_offset integer default 0,p_limit integer default 40)
returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare org uuid; result jsonb;
begin
 select organization_id into org from legal_entities where id=p_entity;
 if org is null or not coalesce(is_org_member(org),false) then raise exception 'Sin acceso al seguimiento REP';end if;
 if p_limit is null or p_limit not between 1 and 100 or p_offset is null or p_offset<0 or (p_from is not null and p_to is not null and p_from>p_to) then raise exception 'Filtros o paginacion invalidos';end if;
 if p_state is null or p_state not in ('all','attention','missing','provisional','discrepancy','validated','draft','cancelled') or length(coalesce(p_search,''))>100 then raise exception 'Filtro de estado o busqueda invalido';end if;
 with source_rows as (
 select c.id,c.collection_number,c.customer_rfc,c.customer_name,c.collection_date,c.amount_cents::text AS amount_cents,c.currency,c.application_status,c.fiscal_status,c.conciliation_status,
 (select count(*) from payment_applications a where a.collection_id=c.id and a.organization_id=org and a.legal_entity_id=p_entity and a.status='confirmed') AS application_count,
 coalesce(v.valid_count,0) AS valid_count,v.uuid AS validated_uuid,r.uuid AS reference_uuid,r.status AS reference_status,
 coalesce(ex.open_count,0) AS open_exceptions,ex.reason AS exception_reason,
 attempt.status AS attempt_status,attempt.created_at AS attempted_at,coalesce(attempt.errors,'[]'::jsonb) AS attempt_errors,
 case when c.application_status='cancelled' then 'cancelled' when c.application_status<>'confirmed' then 'draft'
 when coalesce(ex.open_count,0)>0 or attempt.status in ('rejected','exception_required') or coalesce(v.valid_count,0)>1 then 'discrepancy'
 when coalesce(v.valid_count,0)=1 and c.fiscal_status='validated' and r.status='validated' and upper(r.uuid)=upper(v.uuid) and r.payment_complement_id=v.id then 'validated'
 when c.fiscal_status in ('validated','rejected') or r.status='validated' or coalesce(v.valid_count,0)>0 or exists(select 1 from payment_complements rejected where rejected.payment_collection_id=c.id and rejected.organization_id=org and rejected.legal_entity_id=p_entity and rejected.is_current and rejected.status='rejected') then 'discrepancy'
 when r.status='provisional' then 'provisional' else 'missing' end AS queue_state
 from payment_collections c
 left join lateral(select p.id,p.uuid,count(*) over() AS valid_count from payment_complements p where p.organization_id=org and p.legal_entity_id=p_entity and p.payment_collection_id=c.id and p.is_current and p.status='validated' order by p.imported_at desc nulls last,p.id desc limit 1) v on true
 left join lateral(select f.uuid,f.status,f.payment_complement_id from payment_complement_references f where f.organization_id=org and f.legal_entity_id=p_entity and f.collection_id=c.id and f.status in ('provisional','validated') order by f.created_at desc,f.id desc limit 1) r on true
 left join lateral(select e.reason,count(*) over() AS open_count from payment_exceptions e where e.organization_id=org and e.legal_entity_id=p_entity and e.collection_id=c.id and e.exception_type='fiscal_mismatch' and e.status in ('requested','approved') order by e.created_at desc,e.id desc limit 1) ex on true
 left join lateral(select t.status,t.errors,t.created_at from rep_import_attempts t where t.organization_id=org and t.legal_entity_id=p_entity and t.collection_id=c.id order by t.created_at desc,t.id desc limit 1) attempt on true
 where c.organization_id=org and c.legal_entity_id=p_entity and (p_from is null or c.collection_date>=p_from) and (p_to is null or c.collection_date<=p_to)
 and (coalesce(btrim(p_search),'')='' or strpos(lower(c.customer_rfc||' '||c.customer_name||' '||coalesce(c.collection_number,'')||' '||coalesce(c.reference,'')),lower(btrim(p_search)))>0)
 ), filtered as(select * from source_rows s where p_state='all' or s.queue_state=p_state or (p_state='attention' and s.queue_state in ('missing','provisional','discrepancy'))),
 page_rows as(select * from filtered order by case queue_state when 'discrepancy' then 0 when 'missing' then 1 when 'provisional' then 2 else 3 end,collection_date,id offset p_offset limit p_limit)
 select jsonb_build_object('version','rep-followup.1','entity_id',p_entity,'checked_at',statement_timestamp(),'total',(select count(*) from filtered),'offset',p_offset,'limit',p_limit,
 'summary',jsonb_build_object('missing',(select count(*) from source_rows where queue_state='missing'),'provisional',(select count(*) from source_rows where queue_state='provisional'),'discrepancy',(select count(*) from source_rows where queue_state='discrepancy'),'validated',(select count(*) from source_rows where queue_state='validated')),
 'rows',coalesce((select jsonb_agg(to_jsonb(p) order by case p.queue_state when 'discrepancy' then 0 when 'missing' then 1 when 'provisional' then 2 else 3 end,p.collection_date,p.id) from page_rows p),'[]'::jsonb)) into result;
 return result;
end $$;
revoke all on function public.rep_followup(uuid,date,date,text,text,integer,integer) from public,anon;
grant execute on function public.rep_followup(uuid,date,date,text,text,integer,integer) to authenticated;
create or replace function public.resolve_rep_fiscal_exception(p_exception uuid,p_reason text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare x payment_exceptions; c payment_collections;
begin
 select * into x from payment_exceptions where id=p_exception;
 if not found or not coalesce(has_org_role(x.organization_id,array['owner','admin']),false) then raise exception 'Solo owner/admin puede cerrar esta incidencia';end if;
 select * into c from payment_collections where id=x.collection_id and organization_id=x.organization_id and legal_entity_id=x.legal_entity_id for update;
 select * into x from payment_exceptions where id=p_exception for update;
 if x.exception_type<>'fiscal_mismatch' then raise exception 'Esta operacion solo atiende incidencias fiscales REP';end if;
 if x.status='resolved' then return x.id;end if;
 if x.status not in ('requested','approved') or coalesce(length(btrim(p_reason)),0) not between 10 and 1000 then raise exception 'Incidencia no abierta o motivo insuficiente';end if;
 if (select count(*) from payment_complements p where p.payment_collection_id=c.id and p.organization_id=c.organization_id and p.legal_entity_id=c.legal_entity_id and p.is_current and p.status='validated')<>1 then raise exception 'Se requiere un solo REP vigente validado para este cobro';end if;
 if c.application_status<>'confirmed' or c.fiscal_status<>'validated' or not exists(select 1 from payment_complements p join payment_complement_references r on r.payment_complement_id=p.id and r.collection_id=c.id and r.organization_id=c.organization_id and r.legal_entity_id=c.legal_entity_id and r.status='validated' and upper(r.uuid)=upper(p.uuid) where p.payment_collection_id=c.id and p.organization_id=c.organization_id and p.legal_entity_id=c.legal_entity_id and p.is_current and p.status='validated') then raise exception 'Importe primero evidencia REP validada para este cobro; no se autorizan diferencias mediante esta accion';end if;
 update payment_exceptions set status='resolved',resolution=btrim(p_reason) where id=x.id;
 insert into payment_collection_events(organization_id,legal_entity_id,collection_id,event_type,actor_id,reason,payload)
 values(c.organization_id,c.legal_entity_id,c.id,'rep_exception_resolved',auth.uid(),btrim(p_reason),jsonb_build_object('exception_id',x.id,'previous_status',x.status));
 return x.id;
end $$;
revoke all on function public.resolve_rep_fiscal_exception(uuid,text) from public,anon;
grant execute on function public.resolve_rep_fiscal_exception(uuid,text) to authenticated;
-- Evita saltarse la autorizacion mediante UPDATE directo del navegador.
-- El RPC existente ya comprueba actor y rol; mantiene firma y search_path fijo.
create or replace function public.authorize_payment_exception(
  p_exception_id uuid,
  p_approve boolean,
  p_resolution text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_exc public.payment_exceptions%rowtype;
  v_uid uuid := auth.uid();
  v_col public.payment_collections%rowtype;
begin
  if v_uid is null then raise exception 'Se requiere sesión autenticada.'; end if;
  select * into v_exc from public.payment_exceptions where id = p_exception_id for update;
  if not found then raise exception 'Excepción no encontrada.'; end if;
  select * into v_col from public.payment_collections where id = v_exc.collection_id;
  if not coalesce(public.has_org_role(v_col.organization_id, array['owner','admin','accountant']),false) then
    raise exception 'Solo owner, admin o accountant pueden autorizar excepciones.';
  end if;
  if v_exc.status <> 'requested' then raise exception 'La excepción no está pendiente.'; end if;
  if not p_approve and (p_resolution is null or btrim(p_resolution) = '') then
    raise exception 'Rechazar una excepción exige motivo.';
  end if;

  update public.payment_exceptions
  set status = case when p_approve then 'approved' else 'rejected' end,
      authorized_by = v_uid,
      authorized_at = now(),
      resolution = nullif(btrim(coalesce(p_resolution, '')), '')
  where id = p_exception_id;

  insert into public.payment_collection_events(
    organization_id, legal_entity_id, collection_id, event_type,
    from_status, to_status, actor_id, reason, payload
  ) values (
    v_exc.organization_id, v_exc.legal_entity_id, v_exc.collection_id,
    case when p_approve then 'exception_approved' else 'exception_rejected' end,
    'requested', case when p_approve then 'approved' else 'rejected' end,
    v_uid, p_resolution, jsonb_build_object('exception_id', p_exception_id)
  );

  return jsonb_build_object('exception_id', p_exception_id, 'approved', p_approve);
end $$;
revoke all on function public.authorize_payment_exception(uuid,boolean,text) from public,anon;
grant execute on function public.authorize_payment_exception(uuid,boolean,text) to authenticated;
revoke update,delete on public.payment_exceptions from authenticated,anon;
drop policy if exists payment_exception_request_only on public.payment_exceptions;
create policy payment_exception_request_only on public.payment_exceptions as restrictive for insert to authenticated with check(status='requested' and requested_by=auth.uid());


-- ==== 0096_equity_changes.sql ====
-- Estado de cambios en capital: clasificaciones explicitas y snapshots reproducibles.

create table if not exists public.equity_account_classifications (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,account_id uuid not null references public.chart_of_accounts(id),
 component text not null check(component in ('contributed','reserves','retained','oci','other','pending')),reason text not null check(length(btrim(reason)) between 10 and 1000),
 created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create table if not exists public.equity_movement_classifications (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,line_id uuid not null references public.journal_lines(id),
 movement text not null check(movement in ('contribution','withdrawal','dividend','transfer','closing_transfer','prior_adjustment','oci','other','pending')),
 reason text not null check(length(btrim(reason)) between 10 and 1000),created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create index if not exists equity_account_latest on public.equity_account_classifications(account_id,created_at desc,id desc);
create index if not exists equity_movement_latest on public.equity_movement_classifications(line_id,created_at desc,id desc);
create table if not exists public.equity_statement_snapshots (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,date_from date not null,date_to date not null,
 fingerprint text not null,payload jsonb not null,created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 unique(legal_entity_id,fingerprint),foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
do $$ declare t text;begin
 foreach t in array array['equity_account_classifications','equity_movement_classifications','equity_statement_snapshots'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from authenticated,anon',t);
 execute format('grant select on public.%I to authenticated',t);
 execute format('drop policy if exists equity_read on public.%I',t);
 execute format('create policy equity_read on public.%I for select to authenticated using(public.has_org_role(organization_id,array[''owner'',''admin'',''accountant'']))',t);
 execute format('drop trigger if exists equity_immutable on public.%I',t);
 execute format('create trigger equity_immutable before update or delete on public.%I for each row execute function public.hr_immutable()',t);
 end loop;
end $$;
create or replace function public.classify_equity_account(p_entity uuid,p_account uuid,p_component text,p_reason text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid; current_rule equity_account_classifications; result uuid;
begin
 select organization_id into org from legal_entities where id=p_entity;
 if not coalesce(has_org_role(org,array['owner','admin']),false) then raise exception 'Solo owner/admin configura componentes del capital';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text,0));
 if not exists(select 1 from chart_of_accounts where id=p_account and organization_id=org and legal_entity_id=p_entity and account_type='equity') then raise exception 'Seleccione una cuenta de capital de esta entidad';end if;
 select * into current_rule from equity_account_classifications where account_id=p_account and organization_id=org and legal_entity_id=p_entity order by created_at desc,id desc limit 1;
 if current_rule.component=p_component and current_rule.reason=btrim(p_reason) then return current_rule.id;end if;
 insert into equity_account_classifications(organization_id,legal_entity_id,account_id,component,reason,created_by) values(org,p_entity,p_account,p_component,btrim(p_reason),auth.uid()) returning id into result;return result;
end $$;
create or replace function public.classify_equity_movement(p_entity uuid,p_line uuid,p_movement text,p_reason text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid; kind text; current_rule equity_movement_classifications; result uuid;
begin
 select organization_id into org from legal_entities where id=p_entity;
 if not coalesce(has_org_role(org,array['owner','admin','accountant']),false) then raise exception 'Sin permiso para revisar movimientos del capital';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text,0));
 select j.sat_poliza_type into kind from journal_lines l join journal_entries j on j.id=l.journal_entry_id and j.organization_id=org and j.legal_entity_id=p_entity join chart_of_accounts a on a.id=l.account_id and a.organization_id=org and a.legal_entity_id=p_entity and a.account_type='equity' where l.id=p_line and l.organization_id=org and l.legal_entity_id=p_entity and j.status='posted';
 if not found then raise exception 'Se requiere una partida contabilizada de capital de la entidad';end if;
 if kind='C' and p_movement not in ('closing_transfer','pending') then raise exception 'Partida de cierre: seleccione transferencia de cierre o pendiente';end if;
 if p_movement='closing_transfer' and coalesce(kind,'')<>'C' then raise exception 'Transferencia de cierre requiere poliza de cierre explicita';end if;
 select * into current_rule from equity_movement_classifications where line_id=p_line and organization_id=org and legal_entity_id=p_entity order by created_at desc,id desc limit 1;
 if current_rule.movement=p_movement and current_rule.reason=btrim(p_reason) then return current_rule.id;end if;
 insert into equity_movement_classifications(organization_id,legal_entity_id,line_id,movement,reason,created_by) values(org,p_entity,p_line,p_movement,btrim(p_reason),auth.uid()) returning id into result;return result;
end $$;
create or replace function public.create_equity_statement_snapshot(p_entity uuid,p_from date,p_to date)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid; body jsonb; digest text; result equity_statement_snapshots;
begin
 select organization_id into org from legal_entities where id=p_entity;
 if not coalesce(has_org_role(org,array['owner','admin','accountant']),false) then raise exception 'Sin permiso para generar estado de cambios en capital';end if;
 if p_from is null or p_to is null or p_from>p_to then raise exception 'Rango de fechas invalido';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text,0));
 -- Fuentes y reglas en una sola sentencia / snapshot MVCC; sin limite PostgREST de filas.
 select jsonb_build_object('version','equity.1','from',p_from,'to',p_to,
 'entity',(select jsonb_build_object('id',e.id,'organization_id',e.organization_id,'rfc',e.rfc,'name',e.legal_name) from legal_entities e where e.id=p_entity and e.organization_id=org),
 'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'code',a.account_code,'name',a.account_name,'type',a.account_type) order by a.account_code,a.id) from chart_of_accounts a where a.organization_id=org and a.legal_entity_id=p_entity),'[]'::jsonb),
 'entries',coalesce((select jsonb_agg(jsonb_build_object('id',j.id,'date',j.entry_date,'kind',j.sat_poliza_type,'number',j.entry_number,'concept',j.concept) order by j.entry_date,j.id) from journal_entries j where j.organization_id=org and j.legal_entity_id=p_entity and j.status='posted' and j.entry_date<=p_to),'[]'::jsonb),
 'lines',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'entry_id',l.journal_entry_id,'account_id',l.account_id,'debit',l.debit::text,'credit',l.credit::text,'concept',l.concept,'uuid_cfdi',l.uuid_cfdi) order by l.journal_entry_id,l.line_number,l.id) from journal_lines l join journal_entries j on j.id=l.journal_entry_id and j.organization_id=org and j.legal_entity_id=p_entity and j.status='posted' and j.entry_date<=p_to where l.organization_id=org and l.legal_entity_id=p_entity),'[]'::jsonb),
 'account_rules',coalesce((select jsonb_agg(to_jsonb(r) order by r.account_id) from (select distinct on(account_id) * from equity_account_classifications where organization_id=org and legal_entity_id=p_entity order by account_id,created_at desc,id desc) r),'[]'::jsonb),
 'movement_rules',coalesce((select jsonb_agg(to_jsonb(r) order by r.line_id) from (select distinct on(line_id) * from equity_movement_classifications where organization_id=org and legal_entity_id=p_entity order by line_id,created_at desc,id desc) r),'[]'::jsonb)) into body;
 digest:=encode(sha256(convert_to(body::text,'UTF8')),'hex');
 insert into equity_statement_snapshots(organization_id,legal_entity_id,date_from,date_to,fingerprint,payload,created_by) values(org,p_entity,p_from,p_to,digest,body,auth.uid()) on conflict(legal_entity_id,fingerprint) do nothing;
 select * into result from equity_statement_snapshots where legal_entity_id=p_entity and organization_id=org and fingerprint=digest;
 return jsonb_build_object('id',result.id,'fingerprint',result.fingerprint,'created_at',result.created_at,'payload',result.payload);
end $$;
revoke all on function public.classify_equity_account(uuid,uuid,text,text),public.classify_equity_movement(uuid,uuid,text,text),public.create_equity_statement_snapshot(uuid,date,date) from public,anon;
grant execute on function public.classify_equity_account(uuid,uuid,text,text),public.classify_equity_movement(uuid,uuid,text,text),public.create_equity_statement_snapshot(uuid,date,date) to authenticated;


-- ==== 0097_sat_customer_onboarding.sql ====
-- Alta inicial SAT y límites comerciales. No elimina datos ni ejecuta descargas.

create table public.sat_subscription_plans (
 code text primary key,display_name text not null,base_rfcs int not null,bank_limit int,bank_scope text not null check(bank_scope in ('entity','organization')),
 history_rule text not null check(history_rule in ('current_year','previous_year_plus_current','rolling_months')),history_months int,
 monthly_price_mxn int not null,extra_rfc_price_mxn int
);
insert into public.sat_subscription_plans values
 ('starter','Básico · Contador',3,3,'entity','current_year',null,299,null),
 ('pyme','PyME',5,3,'organization','previous_year_plus_current',12,1499,null),
 ('despacho','Despacho',10,5,'entity','rolling_months',36,2999,99),
 ('enterprise','Enterprise',30,null,'organization','rolling_months',60,4999,null);
alter table public.sat_subscription_plans enable row level security;
revoke all on public.sat_subscription_plans from public,anon,authenticated;
grant all on public.sat_subscription_plans to service_role;
create table public.sat_download_entitlements (
 organization_id uuid primary key references public.organizations(id),plan_code text not null references public.sat_subscription_plans(code),
 extra_rfcs int not null default 0 check(extra_rfcs>=0),check(plan_code in ('despacho','enterprise') or extra_rfcs=0),enabled boolean not null default true,updated_at timestamptz not null default now()
);
alter table public.sat_download_entitlements enable row level security;
revoke all on public.sat_download_entitlements from public,anon,authenticated;
grant all on public.sat_download_entitlements to service_role;
-- Correspondencia explícita con los identificadores actuales. Pilot requiere asignación comercial.
insert into public.sat_download_entitlements(organization_id,plan_code)
 select id,case plan_tier when 'professional' then 'pyme' else plan_tier end from public.organizations where plan_tier in ('starter','professional','enterprise');
create function public.seed_sat_entitlement() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$ begin
 if (auth.role()='service_role' or session_user in ('postgres','supabase_admin')) and new.plan_tier in ('starter','professional','enterprise') then insert into sat_download_entitlements(organization_id,plan_code) values(new.id,case new.plan_tier when 'professional' then 'pyme' else new.plan_tier end) on conflict do nothing;end if;return new;end $$;
create trigger seed_sat_entitlement after insert on public.organizations for each row execute function public.seed_sat_entitlement();
revoke all on function public.seed_sat_entitlement() from public,anon,authenticated;
create table public.sat_initial_download_requests (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,credential_id uuid not null references public.sat_credentials(id) on delete restrict,
 direction text not null check(direction in ('issued','received')),date_from date not null,date_to date not null,plan_code text not null,
 status text not null check(status in ('awaiting_worker','awaiting_captcha','running','completed','failed')),created_by uuid not null,created_at timestamptz not null default now(),
 check(date_from<=date_to),unique(legal_entity_id,credential_id,direction,date_from,date_to),foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create table public.sat_customer_setup (
 organization_id uuid primary key references public.organizations(id),legal_entity_id uuid not null,credential_id uuid not null references public.sat_credentials(id) on delete restrict,
 configured_by uuid not null,configured_at timestamptz not null default now(),foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
alter table public.sat_initial_download_requests enable row level security;
alter table public.sat_customer_setup enable row level security;
revoke all on public.sat_initial_download_requests,public.sat_customer_setup from public,anon,authenticated;
grant select on public.sat_initial_download_requests to authenticated;
grant all on public.sat_initial_download_requests,public.sat_customer_setup to service_role;
create policy sat_initial_download_read on public.sat_initial_download_requests for select to authenticated using(public.is_org_member(organization_id));
create function public.sat_download_window(p_org uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare entitlement sat_download_entitlements;plan sat_subscription_plans;today date:=(now() at time zone 'America/Mexico_City')::date;start_date date;
begin
 if not coalesce(is_org_member(p_org),false) then raise exception 'Sin acceso a la organización';end if;
 select * into entitlement from sat_download_entitlements where organization_id=p_org and enabled;
 if not found then return jsonb_build_object('configured',false,'reason','El contrato aún no tiene un plan de descarga asignado');end if;
 select * into strict plan from sat_subscription_plans where code=entitlement.plan_code;
 if plan.history_rule='current_year' then start_date:=make_date(extract(year from today)::int,1,1);
 elsif plan.history_rule='previous_year_plus_current' then start_date:=make_date(extract(year from today)::int-1,1,1);
 else start_date:=(today-make_interval(months=>plan.history_months))::date;end if;
 return jsonb_build_object('configured',true,'plan_code',entitlement.plan_code,'plan_name',plan.display_name,'date_from',start_date,'date_to',today,'rfc_limit',plan.base_rfcs+entitlement.extra_rfcs,'bank_limit',plan.bank_limit,'bank_scope',plan.bank_scope);
end $$;
create function public.sat_onboarding_status(p_org uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare body jsonb;
begin
 if not coalesce(is_org_member(p_org),false) then raise exception 'Sin acceso a la organización';end if;
 select jsonb_build_object('window',sat_download_window(p_org),'needs_setup',not exists(select 1 from sat_customer_setup s join sat_credentials c on c.id=s.credential_id and c.organization_id=s.organization_id and c.legal_entity_id=s.legal_entity_id and c.status='active' where s.organization_id=p_org),
 'entities',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'rfc',e.rfc,'name',e.legal_name,'credentials',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'type',c.credential_type,'stored',true) order by c.created_at,c.id) from sat_credentials c where has_org_role(p_org,array['owner','admin','accountant','treasury']) and c.organization_id=p_org and c.legal_entity_id=e.id and c.rfc=e.rfc and c.status='active' and c.consent_given_at is not null and (c.credential_type='ciec' and c.ciec_encrypted is not null or c.credential_type='fiel' and c.fiel_cer_encrypted is not null and c.fiel_key_encrypted is not null and c.fiel_password_encrypted is not null)),'[]'::jsonb)) order by e.created_at,e.id) from legal_entities e where e.organization_id=p_org),'[]'::jsonb)) into body;
 return body;
end $$;
create function public.prepare_initial_sat_download(p_org uuid,p_entity uuid,p_credential uuid) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare c sat_credentials;allowed_window jsonb;result jsonb;
begin
 if not coalesce(has_org_role(p_org,array['owner','admin','accountant','treasury']),false) then raise exception 'Se requiere un rol autorizado para configurar SAT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,0));
 allowed_window:=sat_download_window(p_org);if not coalesce((allowed_window->>'configured')::boolean,false) then raise exception 'El contrato no tiene historial de descarga configurado';end if;
 select x.* into c from sat_credentials x join legal_entities e on e.id=x.legal_entity_id and e.organization_id=p_org and e.rfc=x.rfc where x.id=p_credential and x.organization_id=p_org and x.legal_entity_id=p_entity and x.status='active' and x.consent_given_at is not null for share of x;
 if not found then raise exception 'No existe una credencial activa de esta entidad';end if;
 if c.credential_type='ciec' and c.ciec_encrypted is null or c.credential_type='fiel' and (c.fiel_cer_encrypted is null or c.fiel_key_encrypted is null or c.fiel_password_encrypted is null) then raise exception 'Credencial incompleta';end if;
 if c.credential_type='fiel' and c.fiel_expires_at is not null and c.fiel_expires_at<(now() at time zone 'America/Mexico_City')::date then raise exception 'La e.firma registrada está vencida';end if;
 insert into sat_initial_download_requests(organization_id,legal_entity_id,credential_id,direction,date_from,date_to,plan_code,status,created_by)
 select p_org,p_entity,p_credential,dirs.direction,(allowed_window->>'date_from')::date,(allowed_window->>'date_to')::date,allowed_window->>'plan_code',case when c.credential_type='ciec' then 'awaiting_captcha' else 'awaiting_worker' end,auth.uid() from unnest(array['issued','received']) as dirs(direction) on conflict do nothing;
 insert into sat_customer_setup(organization_id,legal_entity_id,credential_id,configured_by) values(p_org,p_entity,p_credential,auth.uid()) on conflict(organization_id) do update set legal_entity_id=excluded.legal_entity_id,credential_id=excluded.credential_id,configured_by=excluded.configured_by,configured_at=now();
 select jsonb_build_object('configured',true,'downloaded',false,'window',allowed_window,'requests',jsonb_agg(jsonb_build_object('id',r.id,'direction',r.direction,'status',r.status))) into result from sat_initial_download_requests r where r.organization_id=p_org and r.legal_entity_id=p_entity and r.credential_id=p_credential and r.date_from=(allowed_window->>'date_from')::date and r.date_to=(allowed_window->>'date_to')::date;
 return result;
end $$;
-- La ventana la decide el servidor, sin fechas ni plan en los argumentos del cliente.
revoke all on function public.sat_download_window(uuid),public.sat_onboarding_status(uuid),public.prepare_initial_sat_download(uuid,uuid,uuid) from public,anon;
grant execute on function public.sat_download_window(uuid),public.sat_onboarding_status(uuid),public.prepare_initial_sat_download(uuid,uuid,uuid) to authenticated;
-- Cupos del contrato, no modificables desde organizaciones.plan_tier por el cliente.
create function public.enforce_subscription_capacity() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare entitlement sat_download_entitlements;plan sat_subscription_plans;used int;
begin
 perform pg_advisory_xact_lock(hashtextextended(new.organization_id::text,0));
 select * into entitlement from sat_download_entitlements where organization_id=new.organization_id and enabled;
 if not found then raise exception 'Asigne el plan contratado antes de dar de alta RFC o bancos';end if;
 select * into strict plan from sat_subscription_plans where code=entitlement.plan_code;
 if tg_table_name='legal_entities' then
 select count(*) into used from legal_entities where organization_id=new.organization_id and id<>new.id;
 if used>=plan.base_rfcs+entitlement.extra_rfcs then raise exception 'Se alcanzó el límite de RFC del contrato';end if;
 elsif plan.bank_limit is not null then
 select count(*) into used from bank_accounts where organization_id=new.organization_id and id<>new.id and (plan.bank_scope='organization' or legal_entity_id=new.legal_entity_id);
 if used>=plan.bank_limit then raise exception 'Se alcanzó el límite de cuentas bancarias del contrato';end if;
 end if;
 return new;
end $$;
create trigger subscription_rfc_limit before insert or update of organization_id on public.legal_entities for each row execute function public.enforce_subscription_capacity();
create trigger subscription_bank_limit before insert or update of organization_id,legal_entity_id on public.bank_accounts for each row execute function public.enforce_subscription_capacity();
revoke all on function public.enforce_subscription_capacity() from public,anon,authenticated;
create function public.create_onboarding_entity(p_org uuid,p_rfc text,p_name text,p_regime text) returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare result uuid;
begin
 if not coalesce(has_org_role(p_org,array['owner','admin']),false) then raise exception 'Sólo owner/admin da de alta la entidad';end if;
 if upper(btrim(p_rfc)) !~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$' or coalesce(length(btrim(p_name)),0)<3 or p_regime not in ('601','603','605','606','608','610','611','612','614','615','616','620','621','622','623','624','625','626') then raise exception 'RFC, razón social y régimen requeridos';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,0));
 select id into result from legal_entities where organization_id=p_org and rfc=upper(btrim(p_rfc));if found then return result;end if;
 insert into legal_entities(organization_id,rfc,legal_name,tax_regime,fiscal_year) values(p_org,upper(btrim(p_rfc)),btrim(p_name),p_regime,extract(year from (now() at time zone 'America/Mexico_City'))::int) returning id into result;return result;
end $$;
revoke all on function public.create_onboarding_entity(uuid,text,text,text) from public,anon;
grant execute on function public.create_onboarding_entity(uuid,text,text,text) to authenticated;
notify pgrst, 'reload schema';


-- ==== 0098_repse_internal_control.sql ====
-- REPSE interno: evidencia documental, no certificación ni presentación automática.

create function public.repse_actor_access(p_entity uuid,p_actor uuid,p_mode text) returns boolean language sql stable security definer set search_path=public,pg_catalog as $$
 select exists(select 1 from legal_entities e join memberships m on m.organization_id=e.organization_id and m.user_id=p_actor and m.status='active'
 where e.id=p_entity and case p_mode
 when 'read' then m.role in ('owner','admin','accountant','treasury','auditor','viewer')
 when 'manage' then m.role in ('owner','admin')
 when 'write' then m.role in ('owner','admin','accountant','treasury')
 when 'review' then m.role in ('owner','admin','accountant') and (m.role in ('owner','admin') or exists(select 1 from hr_access_grants g where g.legal_entity_id=e.id and g.user_id=p_actor and g.capabilities && array['view','manage']))
 when 'documents' then m.role in ('owner','admin','accountant','treasury','auditor','viewer') and (m.role in ('owner','admin') or exists(select 1 from hr_access_grants g where g.legal_entity_id=e.id and g.user_id=p_actor and g.capabilities && array['view','manage']))
 when 'people_write' then m.role in ('owner','admin','accountant','treasury') and (m.role in ('owner','admin') or exists(select 1 from hr_access_grants g where g.legal_entity_id=e.id and g.user_id=p_actor and 'manage'=any(g.capabilities))) else false end)
$$;
revoke all on function public.repse_actor_access(uuid,uuid,text) from public,anon,authenticated;
create function public.repse_access(p_entity uuid,p_mode text) returns boolean language sql stable security definer set search_path=public,pg_catalog as $$ select public.repse_actor_access(p_entity,auth.uid(),p_mode) $$;
revoke all on function public.repse_access(uuid,text) from public,anon;
grant execute on function public.repse_access(uuid,text) to authenticated;
create table public.repse_registrations (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,
 subject_type text not null check(subject_type in ('self','provider')),provider_id uuid references public.providers(id),rfc text not null,subject_name text not null,
 registration_number text not null check(length(btrim(registration_number)) between 1 and 100),activities text not null check(length(btrim(activities)) between 5 and 4000),
 valid_from date not null,valid_to date not null check(valid_to>=valid_from),declared_status text not null check(declared_status in ('active','suspended','cancelled')),
 supersedes_id uuid references public.repse_registrations(id),reason text not null check(length(btrim(reason)) between 10 and 1000),created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 check((subject_type='provider' and provider_id is not null) or (subject_type='self' and provider_id is null)),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create unique index repse_registration_successor on public.repse_registrations(supersedes_id) where supersedes_id is not null;
create table public.repse_contracts (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,registration_id uuid not null references public.repse_registrations(id),
 reference text not null check(length(btrim(reference)) between 1 and 100),description text not null check(length(btrim(description)) between 5 and 4000),
 counterparty_rfc text not null check(counterparty_rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),counterparty_name text not null check(length(btrim(counterparty_name)) between 3 and 300),
 date_from date not null,date_to date not null check(date_to>=date_from),amount_cents bigint not null check(amount_cents>=0),currency text not null default 'MXN' check(currency='MXN'),
 created_by uuid not null,created_at timestamptz not null default clock_timestamp(),unique(legal_entity_id,reference),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create table public.repse_worker_assignments (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,contract_id uuid not null references public.repse_contracts(id),
 employee_id uuid references public.hr_employees(id),worker_reference text not null check(length(btrim(worker_reference)) between 1 and 100),full_name text not null check(length(btrim(full_name)) between 3 and 200),
 date_from date not null,date_to date not null check(date_to>=date_from),supersedes_id uuid references public.repse_worker_assignments(id),reason text not null check(length(btrim(reason)) between 10 and 1000),
 created_by uuid not null,created_at timestamptz not null default clock_timestamp(),foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create unique index repse_worker_successor on public.repse_worker_assignments(supersedes_id) where supersedes_id is not null;
create table public.repse_requirements (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,contract_id uuid not null references public.repse_contracts(id),
 category text not null check(category in ('repse_registration','contract','csf','sat_opinion','imss_opinion','infonavit_opinion','payroll_cfdi','imss_payment','infonavit_payment','tax_payment','workers_list','icsoe_ack','sisub_ack','service_delivery','other')),
 label text not null check(length(btrim(label)) between 3 and 200),period_from date not null,period_to date not null check(period_to>=period_from),due_on date not null,
 supersedes_id uuid references public.repse_requirements(id),reason text not null check(length(btrim(reason)) between 10 and 1000),created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create unique index repse_requirement_successor on public.repse_requirements(supersedes_id) where supersedes_id is not null;
create table public.repse_evidence (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,requirement_id uuid not null references public.repse_requirements(id),
 storage_path text not null unique,file_name text not null check(length(file_name) between 1 and 200),mime_type text not null check(mime_type in ('application/pdf','application/xml','image/png','image/jpeg')),
 size_bytes int not null check(size_bytes between 1 and 10485760),sha256 text not null check(sha256 ~ '^[a-f0-9]{64}$'),coverage_from date not null,coverage_to date not null check(coverage_to>=coverage_from),valid_until date,
 supersedes_id uuid references public.repse_evidence(id),fingerprint text not null,idempotency_key uuid not null,created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 unique(legal_entity_id,idempotency_key),foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create unique index repse_evidence_successor on public.repse_evidence(supersedes_id) where supersedes_id is not null;
create table public.repse_reviews (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,evidence_id uuid not null references public.repse_evidence(id),
 decision text not null check(decision in ('observed','approved_documentary')),reason text not null check(length(btrim(reason)) between 10 and 2000),created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create table public.repse_commands (
 organization_id uuid not null,legal_entity_id uuid not null,idempotency_key uuid not null,kind text not null,fingerprint text not null,record_id uuid not null,created_by uuid not null,created_at timestamptz not null default clock_timestamp(),
 primary key(legal_entity_id,idempotency_key),foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
create function public.repse_immutable() returns trigger language plpgsql as $$ begin raise exception 'El historial REPSE es inmutable; registre una sustitución o nueva revisión';end $$;
revoke all on function public.repse_immutable() from public,anon,authenticated;
do $$ declare t text;mode text;begin
 foreach t in array array['repse_registrations','repse_contracts','repse_worker_assignments','repse_requirements','repse_evidence','repse_reviews','repse_commands'] loop
 execute format('alter table public.%I enable row level security',t);execute format('revoke all on public.%I from public,anon,authenticated',t);execute format('grant select on public.%I to authenticated',t);execute format('grant all on public.%I to service_role',t);
 mode:=case when t in ('repse_worker_assignments','repse_evidence','repse_reviews') then 'documents' else 'read' end;
 execute format('create policy repse_read on public.%I for select to authenticated using(public.repse_access(legal_entity_id,%L))',t,mode);
 execute format('create trigger repse_immutable before update or delete on public.%I for each row execute function public.repse_immutable()',t);
 end loop;
end $$;
create index repse_contracts_entity on public.repse_contracts(legal_entity_id,created_at,id);
create index repse_requirements_contract on public.repse_requirements(contract_id,created_at,id);
create index repse_evidence_requirement on public.repse_evidence(requirement_id,created_at,id);
create index repse_reviews_evidence on public.repse_reviews(evidence_id,created_at desc,id desc);
create index repse_workers_contract on public.repse_worker_assignments(contract_id,created_at,id);
create function public.repse_command(p_entity uuid,p_kind text,p_key uuid,p_data jsonb) returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid;record_id uuid;fingerprint text;existing repse_commands;reg repse_registrations;contract repse_contracts;requirement repse_requirements;evidence repse_evidence;worker repse_worker_assignments;person hr_employees;
 subject_rfc text;subject_name text;provider uuid;previous uuid;
begin
 if not coalesce(repse_access(p_entity,'read'),false) then raise exception 'Sin acceso REPSE a esta entidad';end if;
 if p_key is null or p_data is null or jsonb_typeof(p_data)<>'object' or octet_length(p_data::text)>20000 then raise exception 'Solicitud REPSE inválida';end if;
 if p_kind in ('provider','registration','contract','requirement') and not repse_access(p_entity,'manage') or p_kind='worker' and not repse_access(p_entity,'people_write') or p_kind='review' and not repse_access(p_entity,'review') then raise exception 'Sin permiso para esta operación REPSE';end if;
 if p_kind is null or p_kind not in ('provider','registration','contract','worker','requirement','review') then raise exception 'Operación REPSE no soportada';end if;
 select organization_id into org from legal_entities where id=p_entity;
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text,0));
 fingerprint:=encode(sha256(convert_to(p_kind||p_data::text,'UTF8')),'hex');
 select * into existing from repse_commands where legal_entity_id=p_entity and idempotency_key=p_key;
 if found then if existing.fingerprint<>fingerprint then raise exception 'La referencia de reintento ya se utilizó con otros datos';end if;return existing.record_id;end if;
 previous:=nullif(p_data->>'supersedes_id','')::uuid;
 if p_kind='provider' then
  subject_rfc:=upper(btrim(p_data->>'rfc'));subject_name:=btrim(p_data->>'name');
  if subject_rfc is null or subject_rfc !~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$' or coalesce(length(subject_name),0) not between 3 and 300 then raise exception 'RFC y razón social requeridos';end if;
  if subject_rfc=(select rfc from legal_entities where id=p_entity) then raise exception 'El proveedor debe ser distinto de la entidad';end if;
  if exists(select 1 from providers where legal_entity_id=p_entity and rfc=subject_rfc) then raise exception 'El proveedor ya existe: selecciónelo en el registro';end if;
  insert into providers(organization_id,legal_entity_id,rfc,legal_name,sat_status,opinion_32d,notes) values(org,p_entity,subject_rfc,subject_name,'unknown','unknown','Alta manual REPSE; sin validación fiscal automática') returning id into record_id;
 elsif p_kind='registration' then
  if p_data->>'subject_type'='self' then select rfc,legal_name into subject_rfc,subject_name from legal_entities where id=p_entity;
  elsif p_data->>'subject_type'='provider' then provider:=(p_data->>'provider_id')::uuid;select rfc,legal_name into subject_rfc,subject_name from providers where id=provider and organization_id=org and legal_entity_id=p_entity;
  else raise exception 'Seleccione registro propio o de proveedor';end if;
  if subject_rfc is null then raise exception 'Proveedor ajeno o inexistente';end if;
  if previous is not null then select * into reg from repse_registrations where id=previous and legal_entity_id=p_entity and organization_id=org and rfc=subject_rfc and subject_type=p_data->>'subject_type';
   if not found or exists(select 1 from repse_registrations where supersedes_id=previous) then raise exception 'Sólo se sustituye la versión actual del mismo titular';end if;end if;
  if previous is null and exists(select 1 from repse_registrations r where r.legal_entity_id=p_entity and r.rfc=subject_rfc and r.registration_number=btrim(p_data->>'registration_number') and r.valid_from=(p_data->>'valid_from')::date) then raise exception 'El registro ya existe; sustituya su versión actual para corregirlo';end if;
  insert into repse_registrations(organization_id,legal_entity_id,subject_type,provider_id,rfc,subject_name,registration_number,activities,valid_from,valid_to,declared_status,supersedes_id,reason,created_by)
  values(org,p_entity,p_data->>'subject_type',provider,subject_rfc,subject_name,btrim(p_data->>'registration_number'),btrim(p_data->>'activities'),(p_data->>'valid_from')::date,(p_data->>'valid_to')::date,p_data->>'declared_status',previous,btrim(p_data->>'reason'),auth.uid()) returning id into record_id;
 elsif p_kind='contract' then
  select * into reg from repse_registrations where id=(p_data->>'registration_id')::uuid and legal_entity_id=p_entity and organization_id=org;
  if not found then raise exception 'Registro REPSE ajeno o inexistente';end if;
  if reg.subject_type='provider' then subject_rfc:=reg.rfc;subject_name:=reg.subject_name;else subject_rfc:=upper(btrim(p_data->>'counterparty_rfc'));subject_name:=btrim(p_data->>'counterparty_name');end if;
  if subject_rfc=(select rfc from legal_entities where id=p_entity) then raise exception 'El contratante y el prestador deben ser distintos';end if;
  insert into repse_contracts(organization_id,legal_entity_id,registration_id,reference,description,counterparty_rfc,counterparty_name,date_from,date_to,amount_cents,created_by)
  values(org,p_entity,reg.id,btrim(p_data->>'reference'),btrim(p_data->>'description'),subject_rfc,subject_name,(p_data->>'date_from')::date,(p_data->>'date_to')::date,(p_data->>'amount_cents')::bigint,auth.uid()) returning id into record_id;
 elsif p_kind in ('worker','requirement') then
  select * into contract from repse_contracts where id=(p_data->>'contract_id')::uuid and legal_entity_id=p_entity and organization_id=org;
  if not found then raise exception 'Contrato ajeno o inexistente';end if;
  if p_kind='worker' then
   if (p_data->>'date_from')::date<contract.date_from or (p_data->>'date_to')::date>contract.date_to then raise exception 'La asignación debe estar dentro del contrato';end if;
   subject_name:=btrim(p_data->>'full_name');subject_rfc:=btrim(p_data->>'worker_reference');
   if nullif(p_data->>'employee_id','') is not null then
    if (select subject_type from repse_registrations where id=contract.registration_id)<>'self' then raise exception 'El personal propio sólo se vincula a servicios prestados por esta entidad';end if;
    select * into person from hr_employees where id=(p_data->>'employee_id')::uuid and organization_id=org and legal_entity_id=p_entity;
    if not found then raise exception 'Trabajador de otra entidad';end if;
    if (p_data->>'date_from')::date<person.hired_on or person.left_on is not null and (p_data->>'date_to')::date>person.left_on then raise exception 'Asignación fuera de la relación laboral registrada';end if;
    subject_name:=person.full_name;subject_rfc:=person.employee_code;
   end if;
   if previous is not null then select * into worker from repse_worker_assignments where id=previous and contract_id=contract.id;
    if not found or exists(select 1 from repse_worker_assignments where supersedes_id=previous) then raise exception 'Asignación anterior incompatible';end if;end if;
   if exists(select 1 from repse_worker_assignments a where a.contract_id=contract.id and a.worker_reference=subject_rfc and a.id is distinct from previous and not exists(select 1 from repse_worker_assignments n where n.supersedes_id=a.id) and a.date_from<=(p_data->>'date_to')::date and a.date_to>=(p_data->>'date_from')::date) then raise exception 'Ya existe una asignación vigente de esta referencia en esas fechas';end if;
   insert into repse_worker_assignments(organization_id,legal_entity_id,contract_id,employee_id,worker_reference,full_name,date_from,date_to,supersedes_id,reason,created_by)
   values(org,p_entity,contract.id,nullif(p_data->>'employee_id','')::uuid,subject_rfc,subject_name,(p_data->>'date_from')::date,(p_data->>'date_to')::date,previous,btrim(p_data->>'reason'),auth.uid()) returning id into record_id;
  else
   if (p_data->>'period_from')::date<contract.date_from or (p_data->>'period_to')::date>contract.date_to then raise exception 'El periodo documental debe estar dentro del contrato';end if;
   if previous is not null then select * into requirement from repse_requirements where id=previous and contract_id=contract.id;
    if not found or exists(select 1 from repse_requirements where supersedes_id=previous) then raise exception 'Requisito anterior incompatible';end if;end if;
   if exists(select 1 from repse_requirements a where a.contract_id=contract.id and a.category=p_data->>'category' and lower(a.label)=lower(btrim(p_data->>'label')) and a.period_from=(p_data->>'period_from')::date and a.period_to=(p_data->>'period_to')::date and a.id is distinct from previous and not exists(select 1 from repse_requirements n where n.supersedes_id=a.id)) then raise exception 'El requisito ya existe para ese periodo';end if;
   insert into repse_requirements(organization_id,legal_entity_id,contract_id,category,label,period_from,period_to,due_on,supersedes_id,reason,created_by)
   values(org,p_entity,contract.id,p_data->>'category',btrim(p_data->>'label'),(p_data->>'period_from')::date,(p_data->>'period_to')::date,(p_data->>'due_on')::date,previous,btrim(p_data->>'reason'),auth.uid()) returning id into record_id;
  end if;
 else
  select * into evidence from repse_evidence where id=(p_data->>'evidence_id')::uuid and organization_id=org and legal_entity_id=p_entity;
  if not found or exists(select 1 from repse_evidence where supersedes_id=evidence.id) then raise exception 'Revise la última versión del documento';end if;
  select * into requirement from repse_requirements where id=evidence.requirement_id;
  if exists(select 1 from repse_requirements where supersedes_id=requirement.id) then raise exception 'Este requisito fue sustituido';end if;
  if p_data->>'decision'='approved_documentary' and (evidence.coverage_from>requirement.period_from or evidence.coverage_to<requirement.period_to or evidence.valid_until is not null and evidence.valid_until<requirement.period_to) then raise exception 'La cobertura declarada no satisface el periodo requerido';end if;
  insert into repse_reviews(organization_id,legal_entity_id,evidence_id,decision,reason,created_by) values(org,p_entity,evidence.id,p_data->>'decision',btrim(p_data->>'reason'),auth.uid()) returning id into record_id;
 end if;
 insert into repse_commands(organization_id,legal_entity_id,idempotency_key,kind,fingerprint,record_id,created_by) values(org,p_entity,p_key,p_kind,fingerprint,record_id,auth.uid());return record_id;
end $$;
revoke all on function public.repse_command(uuid,text,uuid,jsonb) from public,anon;
grant execute on function public.repse_command(uuid,text,uuid,jsonb) to authenticated;

create function public.repse_upload_context(p_requirement uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare r repse_requirements;
begin
 select * into r from repse_requirements where id=p_requirement;
 if not found or not repse_access(r.legal_entity_id,'write') or not repse_access(r.legal_entity_id,'documents') then raise exception 'Sin permiso para documentos de esta entidad';end if;
 if exists(select 1 from repse_requirements where supersedes_id=r.id) then raise exception 'El requisito fue sustituido';end if;
 return jsonb_build_object('organization_id',r.organization_id,'legal_entity_id',r.legal_entity_id,'requirement_id',r.id,'period_from',r.period_from,'period_to',r.period_to);
end $$;
create function public.repse_evidence_context(p_evidence uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare d repse_evidence;
begin
 select * into d from repse_evidence where id=p_evidence;
 if not found or not repse_access(d.legal_entity_id,'documents') then raise exception 'Sin permiso para consultar este documento';end if;
 return jsonb_build_object('storage_path',d.storage_path,'file_name',d.file_name,'sha256',d.sha256);
end $$;
revoke all on function public.repse_upload_context(uuid),public.repse_evidence_context(uuid) from public,anon;
grant execute on function public.repse_upload_context(uuid),public.repse_evidence_context(uuid) to authenticated;
-- Sólo Edge con service_role confirma el hash calculado sobre los bytes recibidos.
create function public.repse_commit_evidence(p_actor uuid,p_requirement uuid,p_key uuid,p_data jsonb) returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare r repse_requirements;existing repse_evidence;prior uuid;result uuid;path text;extension text;digest text;
begin
 select * into r from repse_requirements where id=p_requirement;
 if not found or not repse_actor_access(r.legal_entity_id,p_actor,'write') or not repse_actor_access(r.legal_entity_id,p_actor,'documents') then raise exception 'Actor sin permiso documental';end if;
 if p_key is null or p_data is null or jsonb_typeof(p_data)<>'object' then raise exception 'Metadatos requeridos';end if;
 perform pg_advisory_xact_lock(hashtextextended(r.legal_entity_id::text,0));
 if exists(select 1 from repse_requirements where supersedes_id=r.id) then raise exception 'El requisito fue sustituido durante la carga';end if;
 extension:=case p_data->>'mime_type' when 'application/pdf' then 'pdf' when 'application/xml' then 'xml' when 'image/png' then 'png' when 'image/jpeg' then 'jpg' else null end;
 if extension is null then raise exception 'Formato no soportado';end if;
 path:=r.organization_id::text||'/'||r.legal_entity_id::text||'/'||r.id::text||'/'||p_key::text||'.'||extension;
 digest:=encode(sha256(convert_to(p_requirement::text||p_data::text,'UTF8')),'hex');
 select * into existing from repse_evidence where legal_entity_id=r.legal_entity_id and idempotency_key=p_key;
 if found then if existing.fingerprint<>digest then raise exception 'La referencia de carga contiene otros datos';end if;return existing.id;end if;
 if not exists(select 1 from storage.objects where bucket_id='repse-evidence' and name=path and (metadata->>'size')::bigint=(p_data->>'size_bytes')::bigint) then raise exception 'Objeto privado no encontrado o tamaño incompatible';end if;
 if (p_data->>'valid_until') is not null and (p_data->>'valid_until')::date<(p_data->>'coverage_from')::date then raise exception 'Vigencia anterior al inicio declarado';end if;
 select id into prior from repse_evidence d where d.requirement_id=r.id and not exists(select 1 from repse_evidence n where n.supersedes_id=d.id) order by created_at desc,id desc limit 1;
 insert into repse_evidence(organization_id,legal_entity_id,requirement_id,storage_path,file_name,mime_type,size_bytes,sha256,coverage_from,coverage_to,valid_until,supersedes_id,fingerprint,idempotency_key,created_by)
 values(r.organization_id,r.legal_entity_id,r.id,path,p_data->>'file_name',p_data->>'mime_type',(p_data->>'size_bytes')::int,p_data->>'sha256',(p_data->>'coverage_from')::date,(p_data->>'coverage_to')::date,(p_data->>'valid_until')::date,prior,digest,p_key,p_actor) returning id into result;
 return result;
end $$;
revoke all on function public.repse_commit_evidence(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.repse_commit_evidence(uuid,uuid,uuid,jsonb) to service_role;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('repse-evidence','repse-evidence',false,10485760,array['application/pdf','application/xml','image/png','image/jpeg']) on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
-- Restricción adicional incluso si existieran políticas permisivas generales de otros buckets.
create policy repse_private_gate on storage.objects as restrictive for all to anon,authenticated using(bucket_id<>'repse-evidence') with check(bucket_id<>'repse-evidence');
-- Sólo Edge autoriza antes de subir/firmar.
create function public.repse_workspace(p_entity uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare org uuid;body jsonb;can_docs boolean;
begin
 if not coalesce(repse_access(p_entity,'read'),false) then raise exception 'Sin acceso a esta entidad';end if;
 select organization_id into org from legal_entities where id=p_entity;can_docs:=repse_access(p_entity,'documents');
 select jsonb_build_object('version','repse.1','entity_id',p_entity,'organization_id',org,'today',(now() at time zone 'America/Mexico_City')::date,
 'permissions',jsonb_build_object('manage',repse_access(p_entity,'manage'),'write',repse_access(p_entity,'write'),'review',repse_access(p_entity,'review'),'documents',can_docs,'people_write',repse_access(p_entity,'people_write')),
 'providers',coalesce((select jsonb_agg(jsonb_build_object('id',id,'rfc',rfc,'name',legal_name) order by legal_name,id) from providers where organization_id=org and legal_entity_id=p_entity),'[]'::jsonb),
 'registrations',coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at,r.id) from repse_registrations r where r.organization_id=org and r.legal_entity_id=p_entity),'[]'::jsonb),
 'contracts',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('amount_cents',c.amount_cents::text) order by c.created_at desc,c.id) from repse_contracts c where c.organization_id=org and c.legal_entity_id=p_entity),'[]'::jsonb),
 'requirements',coalesce((select jsonb_agg(to_jsonb(r)||jsonb_build_object('evidence_count',(select count(*) from repse_evidence d where d.requirement_id=r.id),'latest_decision',(select v.decision from repse_evidence d left join lateral(select decision from repse_reviews where evidence_id=d.id order by created_at desc,id desc limit 1) v on true where d.requirement_id=r.id and not exists(select 1 from repse_evidence n where n.supersedes_id=d.id) limit 1)) order by r.period_from,r.id) from repse_requirements r where r.organization_id=org and r.legal_entity_id=p_entity),'[]'::jsonb),
 'workers',case when can_docs then coalesce((select jsonb_agg(to_jsonb(w) order by w.created_at,w.id) from repse_worker_assignments w where w.organization_id=org and w.legal_entity_id=p_entity),'[]'::jsonb) else '[]'::jsonb end,
 'employees',case when repse_access(p_entity,'people_write') then coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',full_name,'code',employee_code) order by employee_code,id) from hr_employees where organization_id=org and legal_entity_id=p_entity),'[]'::jsonb) else '[]'::jsonb end,
 'evidence',case when can_docs then coalesce((select jsonb_agg(to_jsonb(d) order by d.created_at,d.id) from repse_evidence d where d.organization_id=org and d.legal_entity_id=p_entity),'[]'::jsonb) else '[]'::jsonb end,
 'reviews',case when can_docs then coalesce((select jsonb_agg(to_jsonb(v) order by v.created_at,v.id) from repse_reviews v where v.organization_id=org and v.legal_entity_id=p_entity),'[]'::jsonb) else '[]'::jsonb end) into body;
 return body;
end $$;
revoke all on function public.repse_workspace(uuid) from public,anon;
grant execute on function public.repse_workspace(uuid) to authenticated;
notify pgrst,'reload schema';


-- ==== 0099_supplier_cash_and_expense_controls.sql ====
-- Auditoría de saldos, descubrimiento de CFDI y liquidación interna en efectivo.
-- No infiere pagos desde PUE/01, no crea pólizas ni altera pagos históricos.

create table public.supplier_cash_boxes (
 id uuid primary key default gen_random_uuid(),organization_id uuid not null,legal_entity_id uuid not null,
 name text not null check(length(btrim(name)) between 3 and 100),account_id uuid not null references public.chart_of_accounts(id),
 currency text not null default 'MXN' check(currency='MXN'),created_by uuid not null,created_at timestamptz not null default now(),
 unique(legal_entity_id,account_id),unique(legal_entity_id,name),foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id)
);
alter table public.supplier_cash_boxes enable row level security;
revoke all on public.supplier_cash_boxes from public,anon,authenticated;
grant select on public.supplier_cash_boxes to authenticated;
grant all on public.supplier_cash_boxes to service_role;
create policy supplier_cash_read on public.supplier_cash_boxes for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant','treasury','auditor','viewer']));
alter table public.supplier_payments add column settlement_method text check(settlement_method in ('bank','cash')),
 add column cash_box_id uuid references public.supplier_cash_boxes(id),add column payment_date date,
 add column cash_reference text,add column payment_note text;
alter table public.supplier_payments add constraint supplier_cash_evidence check(settlement_method is distinct from 'cash' or (
 status='paid' and bank_transaction_id is null and cash_box_id is not null and payment_date is not null and cash_reference is not null and payment_note is not null and length(btrim(cash_reference)) between 3 and 100 and length(btrim(payment_note)) between 10 and 1000));
create unique index supplier_cash_reference_once on public.supplier_payments(cash_box_id,lower(btrim(cash_reference))) where settlement_method='cash';
create function public.save_supplier_cash_box(p_entity uuid,p_account uuid,p_name text) returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid;result uuid;begin
 select organization_id into org from legal_entities where id=p_entity;
 if not coalesce(has_org_role(org,array['owner','admin']),false) then raise exception 'Sólo owner/admin configura cajas';end if;
 if coalesce(length(btrim(p_name)),0) not between 3 and 100 or not exists(select 1 from chart_of_accounts where id=p_account and organization_id=org and legal_entity_id=p_entity and is_active and account_type='asset') then raise exception 'Seleccione una cuenta activa de activo de esta entidad y nombre de caja';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text,99));
 select id into result from supplier_cash_boxes where legal_entity_id=p_entity and account_id=p_account and name=btrim(p_name);if found then return result;end if;
 insert into supplier_cash_boxes(organization_id,legal_entity_id,name,account_id,created_by) values(org,p_entity,btrim(p_name),p_account,auth.uid()) returning id into result;return result;
end $$;
-- La reserva de pagos y la vía de comprobación son excluyentes. Ambos lados bloquean el CFDI.
create function public.supplier_payment_expense_guard(p_invoice uuid) returns void language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if exists(select 1 from expenses e join cfdi_documents f on f.id=p_invoice and e.organization_id=f.organization_id and e.legal_entity_id=f.legal_entity_id and upper(e.cfdi_uuid::text)=upper(f.uuid::text) where e.estado<>'rechazado' and (e.report_id is not null or e.poliza_id is not null or e.estado in ('contabilizado','reembolsado'))) then raise exception 'La factura está en una comprobación o ya tiene gasto contabilizado; revise esa vía antes de pagar al proveedor';end if;
end $$;
create function public.supplier_payment_available(p_invoice uuid,p_exclude uuid) returns numeric language sql stable security definer set search_path=public,pg_catalog as $$
 select f.total_amount*100-coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=f.id),0)-coalesce((select sum(amount_cents) from payment_applications where cfdi_document_id=f.id and status='confirmed'),0)-coalesce((select sum(amount_cents) from supplier_payments where cfdi_document_id=f.id and id is distinct from p_exclude and status in ('approved','paid')),0) from cfdi_documents f where f.id=p_invoice
$$;
create function public.supplier_payment_validate_invoice(p_invoice uuid) returns void language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if not exists(select 1 from cfdi_documents f join legal_entities e on e.id=f.legal_entity_id and e.organization_id=f.organization_id where f.id=p_invoice and f.cfdi_type='I' and f.currency='MXN' and upper(btrim(f.receiver_rfc))=upper(btrim(e.rfc)) and coalesce(f.sat_status,'') not ilike '%cancel%' and f.total_amount>0 and f.total_amount*100=round(f.total_amount*100) and f.total_amount*100<=9007199254740991) then raise exception 'Factura recibida MXN incompatible, cancelada o fuera de precisión';end if;
end $$;
create or replace function public.manage_supplier_payment(p_entity uuid,p_invoice uuid,p_cents bigint,p_date date,p_key text)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare f cfdi_documents%rowtype;v_rfc text;v_id uuid;
begin
 select * into f from cfdi_documents where id=p_invoice and legal_entity_id=p_entity for update;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(f.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.';end if;
 select rfc into v_rfc from legal_entities where id=p_entity and organization_id=f.organization_id;
 if f.cfdi_type<>'I' or f.receiver_rfc<>v_rfc or f.currency<>'MXN' or coalesce(f.sat_status,'') ilike '%cancel%' or coalesce(btrim(p_key),'')='' then raise exception 'Factura o referencia inválida.';end if;
 if p_cents is null or p_cents<=0 or p_cents>9007199254740991 or p_date is null or f.total_amount*100<>round(f.total_amount*100) then raise exception 'Importe o fecha inválidos';end if;
 perform supplier_payment_validate_invoice(f.id);
 perform supplier_payment_expense_guard(f.id);
 insert into supplier_payments(organization_id,legal_entity_id,cfdi_document_id,amount_cents,scheduled_date,created_by,idempotency_key) values(f.organization_id,p_entity,p_invoice,p_cents,p_date,auth.uid(),p_key) on conflict(legal_entity_id,idempotency_key) do nothing returning id into v_id;
 if v_id is null then select id into v_id from supplier_payments where legal_entity_id=p_entity and idempotency_key=p_key and cfdi_document_id=p_invoice and amount_cents=p_cents and scheduled_date=p_date;if v_id is null then raise exception 'Referencia utilizada con otros datos.';end if;end if;return v_id;
end $$;
create or replace function public.transition_supplier_payment(p_id uuid,p_action text,p_bank uuid default null,p_reason text default null)
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare p supplier_payments%rowtype;f cfdi_documents%rowtype;b bank_transactions%rowtype;v_available bigint;v_risk boolean;v_currency text;
begin
 select * into p from supplier_payments where id=p_id;
 if not found or auth.uid() is null or not coalesce(public.has_org_role(p.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado.';end if;
 select * into f from cfdi_documents where id=p.cfdi_document_id for update;
 select * into p from supplier_payments where id=p_id for update;
 if p_action='cancel' and p.status='cancelled' then return p_id;end if;
 if p_action='cancel' and p.status in ('planned','approved') then update supplier_payments set status='cancelled' where id=p_id;return p_id;end if;
 if p_action='approve' then
  if not public.has_org_role(p.organization_id,array['owner','admin','accountant']) then raise exception 'Tesorería no autoriza pagos.';end if;
  if p.status='approved' then return p_id;end if;if p.status<>'planned' then raise exception 'Estado incompatible.';end if;
  perform supplier_payment_validate_invoice(f.id);
 perform supplier_payment_expense_guard(f.id);
  if coalesce(f.sat_status,'') ilike '%cancel%' or f.total_amount*100<>round(f.total_amount*100) then raise exception 'Factura cancelada o importe fuera de precisión.';end if;
  select exists(select 1 from providers where organization_id=p.organization_id and legal_entity_id=p.legal_entity_id and rfc=f.issuer_rfc and (status='blocked' or is_69b or is_69b_definitive)) into v_risk;
  if v_risk and (not public.has_org_role(p.organization_id,array['owner','admin']) or coalesce(length(btrim(p_reason)),0)<20) then raise exception 'Riesgo de proveedor: requiere resolución documentada de owner/admin.';end if;
  select f.total_amount*100-coalesce((select sum(amount_cents) from payment_applications where cfdi_document_id=f.id and status='confirmed'),0)-coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=f.id),0)-coalesce((select sum(amount_cents) from supplier_payments where cfdi_document_id=f.id and id<>p_id and status in ('approved','paid')),0) into v_available;
  if p.amount_cents>v_available then raise exception 'Pago mayor al saldo disponible.';end if;
  update supplier_payments set status='approved',approved_by=auth.uid(),approved_at=now(),risk_resolution=p_reason where id=p_id;return p_id;
 elsif p_action='paid' then
  if p.status='paid' and p.bank_transaction_id=p_bank and p.settlement_method is distinct from 'cash' then return p_id;end if;
  if p.status<>'approved' then raise exception 'El pago requiere aprobación previa.';end if;
  perform supplier_payment_validate_invoice(f.id);
 perform supplier_payment_expense_guard(f.id);
  if p.amount_cents>supplier_payment_available(f.id,p.id) then raise exception 'Pago mayor al saldo disponible';end if;
  if coalesce(f.sat_status,'') ilike '%cancel%' then raise exception 'La factura fue cancelada; revise la programación.';end if;
  if exists(select 1 from providers where organization_id=p.organization_id and legal_entity_id=p.legal_entity_id and rfc=f.issuer_rfc and (status='blocked' or is_69b or is_69b_definitive)) and coalesce(length(btrim(p.risk_resolution)),0)<20 then raise exception 'El riesgo del proveedor requiere una nueva aprobación documentada.';end if;
  select * into b from bank_transactions where id=p_bank and organization_id=p.organization_id and legal_entity_id=p.legal_entity_id for update;
  select currency into v_currency from bank_accounts where id=b.bank_account_id and organization_id=p.organization_id and legal_entity_id=p.legal_entity_id;
  if b.id is null or b.transaction_type<>'debit' or v_currency is distinct from 'MXN' or abs(b.amount)*100<>p.amount_cents then raise exception 'Seleccione un egreso MXN por el importe exacto del pago.';end if;
  if exists(select 1 from supplier_payments where bank_transaction_id=p_bank and status='paid') then raise exception 'Egreso bancario ya utilizado.';end if;
  update supplier_payments set status='paid',settlement_method='bank',payment_date=b.transaction_date,bank_transaction_id=p_bank,paid_by=auth.uid(),paid_at=now() where id=p_id;return p_id;
 end if;
 raise exception 'Transición no permitida.';
end $$;
create function public.settle_supplier_cash(p_id uuid,p_box uuid,p_date date,p_reference text,p_note text) returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare p supplier_payments;f cfdi_documents;box supplier_cash_boxes;begin
 select * into p from supplier_payments where id=p_id;
 if not found or not coalesce(has_org_role(p.organization_id,array['owner','admin','accountant','treasury']),false) then raise exception 'No autorizado';end if;
 select * into f from cfdi_documents where id=p.cfdi_document_id for update;
 select * into p from supplier_payments where id=p_id for update;
 if p.status='paid' then
 if p.settlement_method='cash' and p.cash_box_id=p_box and p.payment_date=p_date and p.cash_reference=btrim(p_reference) and p.payment_note=btrim(p_note) then return p_id;end if;
 raise exception 'Pago liquidado con otra evidencia; no se modificó';end if;
 if p.status<>'approved' then raise exception 'El pago requiere aprobación previa';end if;
 if p_date is null or p_date>(now() at time zone 'America/Mexico_City')::date or coalesce(length(btrim(p_reference)),0) not between 3 and 100 or coalesce(length(btrim(p_note)),0) not between 10 and 1000 then raise exception 'Fecha real no futura, referencia y descripción del comprobante requeridas';end if;
 perform supplier_payment_validate_invoice(f.id);
 perform supplier_payment_expense_guard(f.id);
 if f.currency<>'MXN' or coalesce(f.sat_status,'') ilike '%cancel%' or f.total_amount*100<>round(f.total_amount*100) or p.amount_cents>supplier_payment_available(f.id,p.id) then raise exception 'Factura incompatible, cancelada o saldo insuficiente';end if;
 if exists(select 1 from providers where organization_id=p.organization_id and legal_entity_id=p.legal_entity_id and rfc=f.issuer_rfc and (status='blocked' or is_69b or is_69b_definitive)) and coalesce(length(btrim(p.risk_resolution)),0)<20 then raise exception 'Riesgo del proveedor: requiere nueva aprobación documentada';end if;
 select * into box from supplier_cash_boxes where id=p_box and organization_id=p.organization_id and legal_entity_id=p.legal_entity_id for update;
 if not found or not exists(select 1 from chart_of_accounts where id=box.account_id and organization_id=p.organization_id and legal_entity_id=p.legal_entity_id and is_active and account_type='asset') then raise exception 'Caja o cuenta de activo ajena o inactiva';end if;
 if exists(select 1 from supplier_payments where cash_box_id=p_box and lower(btrim(cash_reference))=lower(btrim(p_reference)) and settlement_method='cash') then raise exception 'El comprobante de caja ya fue utilizado';end if;
 update supplier_payments set status='paid',settlement_method='cash',cash_box_id=p_box,payment_date=p_date,cash_reference=btrim(p_reference),payment_note=btrim(p_note),paid_by=auth.uid(),paid_at=now() where id=p_id;
 return p_id;
end $$;
create function public.guard_supplier_paid_immutable() returns trigger language plpgsql as $$ begin
 if OLD.status='paid' then if TG_OP='DELETE' or to_jsonb(NEW) is distinct from to_jsonb(OLD) then raise exception 'Pago realizado inmutable; conserve la evidencia y gestione una corrección contable separada';end if;end if;
 if TG_OP='DELETE' then return OLD;end if;return NEW;end $$;
create trigger guard_supplier_paid_immutable before update or delete on public.supplier_payments for each row execute function public.guard_supplier_paid_immutable();
create function public.guard_expense_supplier_settlement() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare doc uuid;begin
 if NEW.cfdi_uuid is null or NEW.estado='rechazado' or (NEW.report_id is null and NEW.poliza_id is null and NEW.estado not in ('contabilizado','reembolsado')) then return NEW;end if;
 select id into doc from cfdi_documents where organization_id=NEW.organization_id and legal_entity_id=NEW.legal_entity_id and upper(uuid::text)=upper(NEW.cfdi_uuid::text) for update;
 if doc is not null and (exists(select 1 from accounting_proposals where legal_entity_id=NEW.legal_entity_id and source_key='cfdi:'||doc::text and status='posted') or exists(select 1 from journal_lines l join journal_entries j on j.id=l.journal_entry_id where j.organization_id=NEW.organization_id and j.legal_entity_id=NEW.legal_entity_id and j.status='posted' and upper(l.uuid_cfdi::text)=upper(NEW.cfdi_uuid::text))) then raise exception 'El CFDI ya tiene registro contable; no lo contabilice otra vez mediante comprobación';end if;
 if doc is not null and exists(select 1 from supplier_payments where cfdi_document_id=doc and status in ('planned','approved','paid')) then raise exception 'Factura con pago programado o realizado en cuentas por pagar; no duplique su comprobación o reembolso';end if;
 return NEW;
end $$;
-- Se ejecuta antes del guard de 0094 para conservar orden CFDI -> entidad.
create trigger a_guard_expense_supplier_settlement before insert or update on public.expenses for each row execute function public.guard_expense_supplier_settlement();
revoke all on function public.supplier_payment_validate_invoice(uuid) from public,anon,authenticated;
revoke all on function public.supplier_payment_expense_guard(uuid),public.supplier_payment_available(uuid,uuid),public.guard_expense_supplier_settlement(),public.guard_supplier_paid_immutable() from public,anon,authenticated;
revoke all on function public.save_supplier_cash_box(uuid,uuid,text),public.settle_supplier_cash(uuid,uuid,date,text,text) from public,anon;
grant execute on function public.save_supplier_cash_box(uuid,uuid,text),public.settle_supplier_cash(uuid,uuid,date,text,text) to authenticated;
create trigger supplier_cash_box_audit after insert on public.supplier_cash_boxes for each row execute function public.audit_accounting_change();
create or replace function public.portfolio_invoices(p_entity uuid,p_direction text)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid;v_rfc text;v_data jsonb;
begin
 select organization_id,rfc into v_org,v_rfc from legal_entities where id=p_entity;
 if auth.uid() is null or not coalesce(public.has_org_role(v_org,array['owner','admin','accountant','treasury','auditor','viewer']),false) then raise exception 'No autorizado.';end if;
 if p_direction is null or p_direction not in ('issued','received') then raise exception 'Dirección inválida.';end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'uuid',f.uuid,'rfc',case when p_direction='issued' then f.receiver_rfc else f.issuer_rfc end,'name',case when p_direction='issued' then f.receiver_name else f.issuer_name end,'date',f.issue_date,'payment_form',f.payment_form,'payment_method',f.payment_method,'total_cents',round(f.total_amount*100),'currency',f.currency,'precision_supported',(f.total_amount*100=round(f.total_amount*100) and abs(f.total_amount*100)<=9007199254740991),
 'due_date',f.issue_date::date+coalesce(case when p_direction='issued' then c.payment_terms_days else pv.payment_terms_days end,30),
 'applied_cents',coalesce((select sum(amount_cents) from payment_applications where cfdi_document_id=f.id and status='confirmed'),0)+coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=f.id),0)+coalesce((select sum(amount_cents) from supplier_payments where cfdi_document_id=f.id and status='paid'),0)) order by f.issue_date,f.id),'[]') into v_data
 from cfdi_documents f left join customers c on c.legal_entity_id=p_entity and c.rfc=f.receiver_rfc left join providers pv on pv.legal_entity_id=p_entity and pv.rfc=f.issuer_rfc
 where f.organization_id=v_org and f.legal_entity_id=p_entity and f.cfdi_type='I' and coalesce(f.sat_status,'') not ilike '%cancel%' and (case when p_direction='issued' then f.issuer_rfc=v_rfc else f.receiver_rfc=v_rfc end);
 return v_data;
end $$;

-- Un gasto clasificado sin comprobación puede liquidarse por proveedores y postearse
-- desde el CFDI, conservando exclusividad frente al reembolso de colaboradores.
create or replace function public.guard_cfdi_proposal_expensed() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare doc uuid;begin
 if NEW.status='posted' and NEW.source_key like 'cfdi:%' then
 select id into doc from cfdi_documents where organization_id=NEW.organization_id and legal_entity_id=NEW.legal_entity_id and 'cfdi:'||id::text=NEW.source_key for update;
 if exists(select 1 from expense_cfdi_sources where legal_entity_id=NEW.legal_entity_id and cfdi_document_id=doc) then
 if not exists(select 1 from supplier_payments where cfdi_document_id=doc and status in ('planned','approved','paid')) or exists(select 1 from expenses e join cfdi_documents f on f.id=doc and upper(e.cfdi_uuid::text)=upper(f.uuid::text) where e.legal_entity_id=NEW.legal_entity_id and e.estado<>'rechazado' and (e.report_id is not null or e.poliza_id is not null or e.estado in ('contabilizado','reembolsado'))) then raise exception 'CFDI distribuido en gastos: use su comprobación o reserve exclusivamente el pago a proveedor antes de contabilizar el CFDI';end if;
 end if;end if;return NEW;
end $$;
create index supplier_payments_invoice_state on public.supplier_payments(cfdi_document_id,status);
create index expenses_cfdi_lookup on public.expenses(legal_entity_id,upper(cfdi_uuid::text)) where cfdi_uuid is not null;
notify pgrst,'reload schema';


-- ==== 0100_cfdi_external_validation.sql ====
-- Separate external evidence. Never changes fiscal status, balances or posting.

create table public.cfdi_external_validations (
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null,
 legal_entity_id uuid not null,
 cfdi_document_id uuid not null,
 requested_by uuid not null,
 request_key uuid not null,
 provider text not null default 'sw' check(provider='sw'),
 environment text not null check(environment in ('test','production')),
 xml_hash text not null check(xml_hash ~ '^[a-f0-9]{64}$'),
 state text not null default 'pending' check(state in ('pending','completed','error')),
 result jsonb,
 error_message text,
 requested_at timestamptz not null default clock_timestamp(),
 completed_at timestamptz,
 unique(organization_id,request_key),
 foreign key(organization_id,legal_entity_id) references public.legal_entities(organization_id,id),
 foreign key(organization_id,legal_entity_id,cfdi_document_id) references public.cfdi_documents(organization_id,legal_entity_id,id),
 check((state='pending' and result is null and error_message is null and completed_at is null)
    or (state='completed' and result is not null and error_message is null and completed_at is not null)
    or (state='error' and result is null and error_message is not null and completed_at is not null))
);
create unique index cfdi_external_one_pending on public.cfdi_external_validations(cfdi_document_id) where state='pending';
create index cfdi_external_history on public.cfdi_external_validations(organization_id,legal_entity_id,cfdi_document_id,requested_at desc);
alter table public.cfdi_external_validations enable row level security;
revoke all on public.cfdi_external_validations from public,anon,authenticated;
grant select on public.cfdi_external_validations to authenticated;
grant select,insert,update on public.cfdi_external_validations to service_role;
create policy cfdi_external_read on public.cfdi_external_validations for select to authenticated using (
 coalesce(public.has_org_role(organization_id,array['owner','admin','accountant','treasury','viewer']),false)
 and exists(select 1 from public.cfdi_documents d where d.id=cfdi_document_id and d.organization_id=cfdi_external_validations.organization_id and d.legal_entity_id=cfdi_external_validations.legal_entity_id)
);
create function public.guard_cfdi_external_evidence() returns trigger language plpgsql set search_path=public,pg_catalog as $$
begin
 if old.state<>'pending' or new.id is distinct from old.id or new.organization_id is distinct from old.organization_id
 or new.legal_entity_id is distinct from old.legal_entity_id or new.cfdi_document_id is distinct from old.cfdi_document_id
 or new.requested_by is distinct from old.requested_by or new.request_key is distinct from old.request_key
 or new.provider is distinct from old.provider or new.environment is distinct from old.environment
 or new.xml_hash is distinct from old.xml_hash or new.requested_at is distinct from old.requested_at then
 raise exception 'La evidencia de validación es inmutable';end if;
 return new;
end;$$;
create trigger guard_cfdi_external_evidence before update on public.cfdi_external_validations for each row execute function public.guard_cfdi_external_evidence();
notify pgrst,'reload schema';


-- ==== 0101_explicit_demo_onboarding.sql ====
-- Explicit administrator-managed demo scope. No credential/key changes.

create table public.demo_organizations(
 organization_id uuid primary key references public.organizations(id),
 created_at timestamptz not null default clock_timestamp(),
 purpose text not null default 'Demostración sin conexión SAT'
);
alter table public.demo_organizations enable row level security;
revoke all on public.demo_organizations from public,anon,authenticated;
grant select,insert on public.demo_organizations to service_role;
create function public.register_demo_organization(p_org uuid) returns void language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if coalesce(auth.role(),'')<>'service_role' and session_user not in ('postgres','supabase_admin') then raise exception 'Sólo administración registra demos';end if;
 perform 1 from public.organizations where id=p_org and name='EMPRESA DEMO — Pruebas SAT' for update;
 if not found then raise exception 'Organización distinta de la demo autorizada';end if;
 if exists(select 1 from public.legal_entities where organization_id=p_org and upper(rfc)<>'EKU9003173C9') then raise exception 'La organización contiene entidades ajenas a la demo';end if;
 insert into public.demo_organizations(organization_id) values(p_org) on conflict do nothing;
 -- Internal capacity for the existing RFC/bank triggers, not a paid subscription.
 insert into public.sat_download_entitlements(organization_id,plan_code) values(p_org,'starter') on conflict do nothing;
end;$$;
revoke all on function public.register_demo_organization(uuid) from public,anon,authenticated;
grant execute on function public.register_demo_organization(uuid) to service_role;
create or replace function public.sat_onboarding_status(p_org uuid) returns jsonb language plpgsql stable security definer set search_path=public,pg_catalog as $$
declare body jsonb;
begin
 if not coalesce(is_org_member(p_org),false) then raise exception 'Sin acceso a la organización';end if;
 select jsonb_build_object('window',sat_download_window(p_org),'needs_setup',not exists(select 1 from sat_customer_setup s join sat_credentials c on c.id=s.credential_id and c.organization_id=s.organization_id and c.legal_entity_id=s.legal_entity_id and c.status='active' where s.organization_id=p_org),
 'entities',coalesce((select jsonb_agg(jsonb_build_object('id',e.id,'rfc',e.rfc,'name',e.legal_name,'credentials',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'type',c.credential_type,'stored',true) order by c.created_at,c.id) from sat_credentials c where has_org_role(p_org,array['owner','admin','accountant','treasury']) and c.organization_id=p_org and c.legal_entity_id=e.id and c.rfc=e.rfc and c.status='active' and c.consent_given_at is not null and (c.credential_type='ciec' and c.ciec_encrypted is not null or c.credential_type='fiel' and c.fiel_cer_encrypted is not null and c.fiel_key_encrypted is not null and c.fiel_password_encrypted is not null)),'[]'::jsonb)) order by e.created_at,e.id) from legal_entities e where e.organization_id=p_org),'[]'::jsonb)) into body;
 if exists(select 1 from public.demo_organizations d where d.organization_id=p_org) then body:=body||jsonb_build_object('demo_mode',true,'needs_setup',false);else body:=body||jsonb_build_object('demo_mode',false);end if;
 return body;
end $$;

create function public.guard_demo_entity() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
begin
 if exists(select 1 from public.demo_organizations where organization_id=new.organization_id) and upper(new.rfc)<>'EKU9003173C9' then raise exception 'La organización demo sólo admite su RFC de pruebas';end if;
 if TG_OP='UPDATE' and old.organization_id<>new.organization_id and exists(select 1 from public.demo_organizations where organization_id=old.organization_id) then raise exception 'No se pueden trasladar entidades de demostración';end if;
 return new;
end;$$;
revoke all on function public.guard_demo_entity() from public,anon,authenticated;
create trigger guard_demo_entity before insert or update of rfc,organization_id on public.legal_entities for each row execute function public.guard_demo_entity();
revoke all on function public.sat_onboarding_status(uuid) from public,anon;
grant execute on function public.sat_onboarding_status(uuid) to authenticated;
-- Seed with migration privileges, not through the runtime RPC: the CLI may
-- connect with a temporary login role. Runtime grants/auth checks stay unchanged.
-- Register only the dedicated existing demo. Operational organizations are untouched.
do $$ declare v uuid;begin
 for v in select o.id from public.organizations o where o.name='EMPRESA DEMO — Pruebas SAT' and exists(select 1 from public.legal_entities e where e.organization_id=o.id and upper(e.rfc)='EKU9003173C9') for update of o loop
 if exists(select 1 from public.legal_entities e where e.organization_id=v and upper(e.rfc)<>'EKU9003173C9') then
  raise exception 'La organización contiene entidades ajenas a la demo';
 end if;
 insert into public.demo_organizations(organization_id) values(v) on conflict do nothing;
 insert into public.sat_download_entitlements(organization_id,plan_code) values(v,'starter') on conflict do nothing;
 end loop;
end;$$;
create or replace function public.prepare_initial_sat_download(p_org uuid,p_entity uuid,p_credential uuid) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare c sat_credentials;allowed_window jsonb;result jsonb;
begin
 if not coalesce(has_org_role(p_org,array['owner','admin','accountant','treasury']),false) then raise exception 'Se requiere un rol autorizado para configurar SAT';end if;
 if exists(select 1 from public.demo_organizations where organization_id=p_org) then raise exception 'La organización de demostración no prepara descargas SAT';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text,0));
 allowed_window:=sat_download_window(p_org);if not coalesce((allowed_window->>'configured')::boolean,false) then raise exception 'El contrato no tiene historial de descarga configurado';end if;
 select x.* into c from sat_credentials x join legal_entities e on e.id=x.legal_entity_id and e.organization_id=p_org and e.rfc=x.rfc where x.id=p_credential and x.organization_id=p_org and x.legal_entity_id=p_entity and x.status='active' and x.consent_given_at is not null for share of x;
 if not found then raise exception 'No existe una credencial activa de esta entidad';end if;
 if c.credential_type='ciec' and c.ciec_encrypted is null or c.credential_type='fiel' and (c.fiel_cer_encrypted is null or c.fiel_key_encrypted is null or c.fiel_password_encrypted is null) then raise exception 'Credencial incompleta';end if;
 if c.credential_type='fiel' and c.fiel_expires_at is not null and c.fiel_expires_at<(now() at time zone 'America/Mexico_City')::date then raise exception 'La e.firma registrada está vencida';end if;
 insert into sat_initial_download_requests(organization_id,legal_entity_id,credential_id,direction,date_from,date_to,plan_code,status,created_by)
 select p_org,p_entity,p_credential,dirs.direction,(allowed_window->>'date_from')::date,(allowed_window->>'date_to')::date,allowed_window->>'plan_code',case when c.credential_type='ciec' then 'awaiting_captcha' else 'awaiting_worker' end,auth.uid() from unnest(array['issued','received']) as dirs(direction) on conflict do nothing;
 insert into sat_customer_setup(organization_id,legal_entity_id,credential_id,configured_by) values(p_org,p_entity,p_credential,auth.uid()) on conflict(organization_id) do update set legal_entity_id=excluded.legal_entity_id,credential_id=excluded.credential_id,configured_by=excluded.configured_by,configured_at=now();
 select jsonb_build_object('configured',true,'downloaded',false,'window',allowed_window,'requests',jsonb_agg(jsonb_build_object('id',r.id,'direction',r.direction,'status',r.status))) into result from sat_initial_download_requests r where r.organization_id=p_org and r.legal_entity_id=p_entity and r.credential_id=p_credential and r.date_from=(allowed_window->>'date_from')::date and r.date_to=(allowed_window->>'date_to')::date;
 return result;
end $$;
notify pgrst,'reload schema';


-- ==== 0102_pue_receipts.sql ====

alter table public.payment_collections add column if not exists collection_kind text not null default 'PPD' check(collection_kind in ('PPD','PUE'));
-- One primary receipt per bank movement, including the legacy PPD workflow.
-- Existing duplicates must be resolved explicitly before applying this migration.
create unique index if not exists uq_collection_bank_active on public.payment_collection_bank_links(bank_transaction_id) where status='active' and link_type='primary';
create or replace function public.record_pue_receipt(p_invoice uuid,p_bank uuid,p_key text,p_bank_account uuid,p_customer_account uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare d cfdi_documents%rowtype;b bank_transactions%rowtype;c payment_collections%rowtype;v_org uuid;v_rfc text;v_amount bigint;v_used bigint;v_id uuid;v_proposal uuid;v_lines jsonb;v_period uuid;
begin
 select * into d from cfdi_documents where id=p_invoice;
 if not found or auth.uid() is null or not coalesce(has_org_role(d.organization_id,array['owner','admin','accountant']),false) then raise exception 'Sólo administración o contabilidad puede confirmar este cobro.';end if;
 if p_key is null or length(btrim(p_key))<8 or length(p_key)>200 then raise exception 'Clave de reintento inválida.';end if;
 perform pg_advisory_xact_lock(hashtextextended(d.legal_entity_id::text||':pue:'||p_key,0));
 select * into c from payment_collections where organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and idempotency_key=p_key;
 if found then
  if c.collection_kind<>'PUE' or not exists(select 1 from payment_applications where collection_id=c.id and cfdi_document_id=p_invoice) or c.content_hash<>jsonb_build_array(p_invoice,p_bank,p_bank_account,p_customer_account)::text then raise exception 'La clave ya corresponde a otra operación.';end if;
  select id into v_proposal from accounting_proposals where legal_entity_id=d.legal_entity_id and source_key='collection:'||c.id;
  return jsonb_build_object('collection_id',c.id,'proposal_id',v_proposal,'status',c.application_status,'idempotent',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended(d.legal_entity_id::text,0));
 select * into d from cfdi_documents where id=p_invoice for update;
 select rfc into v_rfc from legal_entities where id=d.legal_entity_id and organization_id=d.organization_id;
 if d.cfdi_type<>'I' or d.payment_method is distinct from 'PUE' or d.currency is distinct from 'MXN' or upper(d.issuer_rfc) is distinct from upper(v_rfc) or coalesce(d.sat_status,'') ilike '%cancel%' then raise exception 'Seleccione una factura emitida PUE vigente registrada, en MXN.';end if;
 if d.total_amount<=0 or d.total_amount*100<>round(d.total_amount*100) then raise exception 'Importe fuera del alcance en centavos MXN.';end if;
 select * into b from bank_transactions where id=p_bank and organization_id=d.organization_id and legal_entity_id=d.legal_entity_id for update;
 if not found then raise exception 'Movimiento bancario de otra entidad o no disponible.';end if;
 v_amount:=(d.total_amount*100)::bigint;
 if b.status is distinct from 'pending' or b.transaction_type is distinct from 'credit' or abs(b.amount)*100<>v_amount or b.transaction_date<d.issue_date::date or not exists(select 1 from bank_accounts where id=b.bank_account_id and organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and currency='MXN') then raise exception 'Se requiere una entrada MXN por el total exacto, con fecha igual o posterior a la factura.';end if;
 if exists(select 1 from payment_collection_bank_links where bank_transaction_id=b.id and status='active') or exists(select 1 from accounting_event_links where legal_entity_id=d.legal_entity_id and event_key='bank:'||b.id) then raise exception 'El movimiento ya está aplicado o contabilizado; revise su evidencia.';end if;
 select id into v_period from fiscal_periods where organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and fiscal_year=extract(year from b.transaction_date) and month=extract(month from b.transaction_date) and status in ('open','reopened') for update;
 if v_period is null then raise exception 'Abra el período del movimiento antes de registrar el cobro.';end if;
 select coalesce(sum(amount_cents),0) into v_used from payment_applications where cfdi_document_id=d.id and status='confirmed';
 select v_used+coalesce(sum(amount_cents),0) into v_used from credit_applications where invoice_id=d.id;
 if v_used<>0 then raise exception 'La factura tiene aplicaciones previas. Este flujo admite liquidación completa sin parciales ni notas aplicadas.';end if;
 if p_bank_account=p_customer_account or not exists(select 1 from chart_of_accounts where id=p_bank_account and organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and is_active and account_type='asset') or not exists(select 1 from chart_of_accounts where id=p_customer_account and organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and is_active and account_type='asset') then raise exception 'Seleccione cuentas activas distintas de activo para bancos y clientes.';end if;
 if not exists(select 1 from accounting_proposals p join journal_entries j on j.id=p.journal_entry_id join journal_lines l on l.journal_entry_id=j.id where p.legal_entity_id=d.legal_entity_id and p.source_key='cfdi:'||d.id and p.status='posted' and j.status='posted' and l.account_id=p_customer_account and l.debit=d.total_amount) then raise exception 'Primero contabilice la factura contra la cuenta de clientes seleccionada. No se volverá a registrar el ingreso.';end if;
 insert into payment_collections(organization_id,legal_entity_id,customer_rfc,customer_name,collection_date,amount_cents,currency,payment_form,reference,idempotency_key,content_hash,created_by,collection_kind)
 values(d.organization_id,d.legal_entity_id,d.receiver_rfc,coalesce(d.receiver_name,d.receiver_rfc),b.transaction_date,v_amount,'MXN',d.payment_form,b.description,p_key,jsonb_build_array(p_invoice,p_bank,p_bank_account,p_customer_account)::text,auth.uid(),'PUE') returning id into v_id;
 insert into payment_applications(organization_id,legal_entity_id,collection_id,cfdi_document_id,amount_cents,previous_balance_cents,resulting_balance_cents,partiality_number,created_by) values(d.organization_id,d.legal_entity_id,v_id,d.id,v_amount,v_amount,0,1,auth.uid());
 insert into payment_collection_bank_links(organization_id,legal_entity_id,collection_id,bank_transaction_id,linked_by) values(d.organization_id,d.legal_entity_id,v_id,b.id,auth.uid());
 perform confirm_payment_collection(v_id);
 select * into c from payment_collections where id=v_id;
 v_lines:=jsonb_build_array(jsonb_build_object('account_id',p_bank_account,'debit',round(d.total_amount,2)::text,'credit','0.00','concept','Cobro PUE: entrada bancaria'),jsonb_build_object('account_id',p_customer_account,'debit','0.00','credit',round(d.total_amount,2)::text,'concept','Cobro PUE: liquidación de cliente'));
 insert into accounting_proposals(organization_id,legal_entity_id,source_key,entry_date,concept,lines,source_data,rule_version,created_by) values(d.organization_id,d.legal_entity_id,'collection:'||v_id,b.transaction_date,'Cobro PUE · '||coalesce(to_jsonb(d)->>'series','')||' '||coalesce(to_jsonb(d)->>'folio',d.uuid),v_lines,to_jsonb(c),'pue-receipt.1',auth.uid()) returning id into v_proposal;
 return jsonb_build_object('collection_id',v_id,'proposal_id',v_proposal,'status','confirmed','idempotent',false);
end $$;
revoke all on function public.record_pue_receipt(uuid,uuid,text,uuid,uuid) from public,anon;
grant execute on function public.record_pue_receipt(uuid,uuid,text,uuid,uuid) to authenticated;
-- Fiscal evidence for deferred collections cannot be attached to PUE receipts.
create or replace function public.reject_pue_rep_reference()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_collection uuid;
begin
 if tg_table_name='payment_complements' then v_collection:=new.payment_collection_id;
 else v_collection:=new.collection_id;end if;
 if exists(select 1 from payment_collections where id=v_collection and collection_kind='PUE') then raise exception 'Este cobro es PUE. No se admite un REP en este flujo.';end if;
 return new;
end $$;
create trigger reject_pue_rep_reference before insert or update on public.payment_complement_references for each row execute function public.reject_pue_rep_reference();
create trigger reject_pue_rep_document before insert or update on public.payment_complements for each row execute function public.reject_pue_rep_reference();


-- ==== 0103_pue_credit_application_column.sql ====
-- Correct the credit-note column used by the PUE RPC. No data backfill.

create or replace function public.record_pue_receipt(p_invoice uuid,p_bank uuid,p_key text,p_bank_account uuid,p_customer_account uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare d cfdi_documents%rowtype;b bank_transactions%rowtype;c payment_collections%rowtype;v_org uuid;v_rfc text;v_amount bigint;v_used bigint;v_id uuid;v_proposal uuid;v_lines jsonb;v_period uuid;
begin
 select * into d from cfdi_documents where id=p_invoice;
 if not found or auth.uid() is null or not coalesce(has_org_role(d.organization_id,array['owner','admin','accountant']),false) then raise exception 'Sólo administración o contabilidad puede confirmar este cobro.';end if;
 if p_key is null or length(btrim(p_key))<8 or length(p_key)>200 then raise exception 'Clave de reintento inválida.';end if;
 perform pg_advisory_xact_lock(hashtextextended(d.legal_entity_id::text||':pue:'||p_key,0));
 select * into c from payment_collections where organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and idempotency_key=p_key;
 if found then
  if c.collection_kind<>'PUE' or not exists(select 1 from payment_applications where collection_id=c.id and cfdi_document_id=p_invoice) or c.content_hash<>jsonb_build_array(p_invoice,p_bank,p_bank_account,p_customer_account)::text then raise exception 'La clave ya corresponde a otra operación.';end if;
  select id into v_proposal from accounting_proposals where legal_entity_id=d.legal_entity_id and source_key='collection:'||c.id;
  return jsonb_build_object('collection_id',c.id,'proposal_id',v_proposal,'status',c.application_status,'idempotent',true);
 end if;
 perform pg_advisory_xact_lock(hashtextextended(d.legal_entity_id::text,0));
 select * into d from cfdi_documents where id=p_invoice for update;
 select rfc into v_rfc from legal_entities where id=d.legal_entity_id and organization_id=d.organization_id;
 if d.cfdi_type<>'I' or d.payment_method is distinct from 'PUE' or d.currency is distinct from 'MXN' or upper(d.issuer_rfc) is distinct from upper(v_rfc) or coalesce(d.sat_status,'') ilike '%cancel%' then raise exception 'Seleccione una factura emitida PUE vigente registrada, en MXN.';end if;
 if d.total_amount<=0 or d.total_amount*100<>round(d.total_amount*100) then raise exception 'Importe fuera del alcance en centavos MXN.';end if;
 select * into b from bank_transactions where id=p_bank and organization_id=d.organization_id and legal_entity_id=d.legal_entity_id for update;
 if not found then raise exception 'Movimiento bancario de otra entidad o no disponible.';end if;
 v_amount:=(d.total_amount*100)::bigint;
 if b.status is distinct from 'pending' or b.transaction_type is distinct from 'credit' or abs(b.amount)*100<>v_amount or b.transaction_date<d.issue_date::date or not exists(select 1 from bank_accounts where id=b.bank_account_id and organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and currency='MXN') then raise exception 'Se requiere una entrada MXN por el total exacto, con fecha igual o posterior a la factura.';end if;
 if exists(select 1 from payment_collection_bank_links where bank_transaction_id=b.id and status='active') or exists(select 1 from accounting_event_links where legal_entity_id=d.legal_entity_id and event_key='bank:'||b.id) then raise exception 'El movimiento ya está aplicado o contabilizado; revise su evidencia.';end if;
 select id into v_period from fiscal_periods where organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and fiscal_year=extract(year from b.transaction_date) and month=extract(month from b.transaction_date) and status in ('open','reopened') for update;
 if v_period is null then raise exception 'Abra el período del movimiento antes de registrar el cobro.';end if;
 select coalesce(sum(amount_cents),0) into v_used from payment_applications where cfdi_document_id=d.id and status='confirmed';
 select v_used+coalesce(sum(amount_cents),0) into v_used from credit_applications where invoice_cfdi_id=d.id;
 if v_used<>0 then raise exception 'La factura tiene aplicaciones previas. Este flujo admite liquidación completa sin parciales ni notas aplicadas.';end if;
 if p_bank_account=p_customer_account or not exists(select 1 from chart_of_accounts where id=p_bank_account and organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and is_active and account_type='asset') or not exists(select 1 from chart_of_accounts where id=p_customer_account and organization_id=d.organization_id and legal_entity_id=d.legal_entity_id and is_active and account_type='asset') then raise exception 'Seleccione cuentas activas distintas de activo para bancos y clientes.';end if;
 if not exists(select 1 from accounting_proposals p join journal_entries j on j.id=p.journal_entry_id join journal_lines l on l.journal_entry_id=j.id where p.legal_entity_id=d.legal_entity_id and p.source_key='cfdi:'||d.id and p.status='posted' and j.status='posted' and l.account_id=p_customer_account and l.debit=d.total_amount) then raise exception 'Primero contabilice la factura contra la cuenta de clientes seleccionada. No se volverá a registrar el ingreso.';end if;
 insert into payment_collections(organization_id,legal_entity_id,customer_rfc,customer_name,collection_date,amount_cents,currency,payment_form,reference,idempotency_key,content_hash,created_by,collection_kind)
 values(d.organization_id,d.legal_entity_id,d.receiver_rfc,coalesce(d.receiver_name,d.receiver_rfc),b.transaction_date,v_amount,'MXN',d.payment_form,b.description,p_key,jsonb_build_array(p_invoice,p_bank,p_bank_account,p_customer_account)::text,auth.uid(),'PUE') returning id into v_id;
 insert into payment_applications(organization_id,legal_entity_id,collection_id,cfdi_document_id,amount_cents,previous_balance_cents,resulting_balance_cents,partiality_number,created_by) values(d.organization_id,d.legal_entity_id,v_id,d.id,v_amount,v_amount,0,1,auth.uid());
 insert into payment_collection_bank_links(organization_id,legal_entity_id,collection_id,bank_transaction_id,linked_by) values(d.organization_id,d.legal_entity_id,v_id,b.id,auth.uid());
 perform confirm_payment_collection(v_id);
 select * into c from payment_collections where id=v_id;
 v_lines:=jsonb_build_array(jsonb_build_object('account_id',p_bank_account,'debit',round(d.total_amount,2)::text,'credit','0.00','concept','Cobro PUE: entrada bancaria'),jsonb_build_object('account_id',p_customer_account,'debit','0.00','credit',round(d.total_amount,2)::text,'concept','Cobro PUE: liquidación de cliente'));
 insert into accounting_proposals(organization_id,legal_entity_id,source_key,entry_date,concept,lines,source_data,rule_version,created_by) values(d.organization_id,d.legal_entity_id,'collection:'||v_id,b.transaction_date,'Cobro PUE · '||coalesce(to_jsonb(d)->>'series','')||' '||coalesce(to_jsonb(d)->>'folio',d.uuid),v_lines,to_jsonb(c),'pue-receipt.1',auth.uid()) returning id into v_proposal;
 return jsonb_build_object('collection_id',v_id,'proposal_id',v_proposal,'status','confirmed','idempotent',false);
end $$;
revoke all on function public.record_pue_receipt(uuid,uuid,text,uuid,uuid) from public,anon;
grant execute on function public.record_pue_receipt(uuid,uuid,text,uuid,uuid) to authenticated;

-- API roles cannot manufacture or alter PUE receipts through table endpoints.
-- Only the owner of the transactional RPC may write their operational evidence.
create or replace function public.guard_pue_receipt_write()
returns trigger language plpgsql security invoker set search_path=public,pg_catalog as $$
declare v_pue boolean:=false;v_ids uuid[]:='{}';v_method text;v_kind text;v_owner name;
begin
 if tg_table_name='payment_collections' then
  v_pue:=new.collection_kind='PUE';
  if tg_op='UPDATE' then v_pue:=v_pue or old.collection_kind='PUE';end if;
 else
  v_ids:=array[new.collection_id];
  if tg_op='UPDATE' then v_ids:=array_append(v_ids,old.collection_id);end if;
  select exists(select 1 from payment_collections where id=any(v_ids) and collection_kind='PUE') into v_pue;
  if tg_table_name='payment_applications' then
   select collection_kind into v_kind from payment_collections where id=new.collection_id;
   select payment_method into v_method from cfdi_documents where id=new.cfdi_document_id;
   if v_kind is distinct from v_method then raise exception 'El método de la factura no coincide con el tipo de cobro.';end if;
  end if;
 end if;
 select pg_get_userbyid(proowner) into v_owner from pg_proc where oid='public.record_pue_receipt(uuid,uuid,text,uuid,uuid)'::regprocedure;
 if v_pue and current_user<>v_owner then raise exception 'Los cobros PUE sólo se modifican mediante su operación transaccional autorizada.';end if;
 return new;
end $$;
create trigger guard_pue_collection_write before insert or update on public.payment_collections for each row execute function public.guard_pue_receipt_write();
create trigger guard_pue_application_write before insert or update on public.payment_applications for each row execute function public.guard_pue_receipt_write();
create trigger guard_pue_bank_write before insert or update on public.payment_collection_bank_links for each row execute function public.guard_pue_receipt_write();
create trigger guard_pue_event_write before insert or update on public.payment_collection_events for each row execute function public.guard_pue_receipt_write();


-- ==== 0104_pue_vat_reclassification.sql ====

create table public.pue_vat_reclassifications(
 collection_id uuid primary key references public.payment_collections(id),
 organization_id uuid not null references public.organizations(id),legal_entity_id uuid not null references public.legal_entities(id),
 proposal_id uuid not null unique references public.accounting_proposals(id),
 pending_account_id uuid not null references public.chart_of_accounts(id),collected_account_id uuid not null references public.chart_of_accounts(id),
 amount_cents bigint not null check(amount_cents>0),source_basis jsonb not null,created_by uuid not null,created_at timestamptz not null default now(),
 check(pending_account_id<>collected_account_id)
);
alter table public.pue_vat_reclassifications enable row level security;
revoke all on public.pue_vat_reclassifications from public,anon,authenticated;
grant select on public.pue_vat_reclassifications to authenticated;
create policy pue_vat_read on public.pue_vat_reclassifications for select to authenticated using(public.has_org_role(organization_id,array['owner','admin','accountant','treasury','viewer']));

-- Revalidate the persisted collection, invoice, source entries and explicit account mapping.
create or replace function public.pue_vat_basis(p_collection uuid,p_pending uuid,p_collected uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare c payment_collections%rowtype;d cfdi_documents%rowtype;a payment_applications%rowtype;j_invoice uuid;j_collection uuid;v_count int;v_credit numeric;
begin
 select * into c from payment_collections where id=p_collection;
 if not found or auth.uid() is null or not coalesce(has_org_role(c.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado para revisar IVA de este cobro.';end if;
 if c.collection_kind<>'PUE' or c.application_status<>'confirmed' or c.currency<>'MXN' then raise exception 'Se requiere un cobro PUE confirmado en MXN.';end if;
 select count(*) into v_count from payment_applications where collection_id=c.id;
 if v_count<>1 then raise exception 'Esta revisión requiere una factura liquidada completamente.';end if;
 select * into a from payment_applications where collection_id=c.id;
 select * into d from cfdi_documents where id=a.cfdi_document_id and organization_id=c.organization_id and legal_entity_id=c.legal_entity_id;
 if not found or a.status<>'confirmed' or a.resulting_balance_cents<>0 or a.amount_cents<>c.amount_cents or a.amount_cents<>d.total_amount*100 or d.currency<>'MXN' or d.payment_method<>'PUE' or d.cfdi_type<>'I' or coalesce(d.sat_status,'') ilike '%cancel%' then raise exception 'La factura o aplicación no admite reclasificación completa de IVA.';end if;
 if (select coalesce(sum(amount_cents),0) from payment_applications where cfdi_document_id=d.id and status='confirmed')<>d.total_amount*100 then raise exception 'Las aplicaciones acumuladas no coinciden con el total de la factura.';end if;
 if d.iva_amount<=0 or d.iva_amount*100<>round(d.iva_amount*100) or d.ret_iva<>0 or d.ret_isr<>0 then raise exception 'Se requiere IVA positivo en centavos, sin retenciones; otros tratamientos requieren revisión manual.';end if;
 if exists(select 1 from credit_applications where invoice_cfdi_id=d.id) then raise exception 'La factura tiene notas aplicadas; revise su tratamiento de IVA manualmente.';end if;
 if p_pending=p_collected or (select count(*) from chart_of_accounts where id in(p_pending,p_collected) and organization_id=c.organization_id and legal_entity_id=c.legal_entity_id and is_active and account_type='liability')<>2 then raise exception 'Seleccione dos cuentas activas distintas de pasivo, de esta entidad.';end if;
 select j.id into j_invoice from accounting_proposals p join journal_entries j on j.id=p.journal_entry_id where p.legal_entity_id=c.legal_entity_id and p.source_key='cfdi:'||d.id and p.status='posted' and j.status='posted';
 select j.id into j_collection from accounting_proposals p join journal_entries j on j.id=p.journal_entry_id where p.legal_entity_id=c.legal_entity_id and p.source_key='collection:'||c.id and p.status='posted' and j.status='posted';
 if j_invoice is null or j_collection is null then raise exception 'Primero contabilice la factura y la póliza del cobro.';end if;
 if exists(select 1 from accounting_reversals where original_entry_id in(j_invoice,j_collection)) then raise exception 'La factura o el cobro tiene una reversión; requiere revisión manual.';end if;
 select coalesce(sum(credit-debit),0) into v_credit from journal_lines where journal_entry_id=j_invoice and account_id=p_pending;
 if v_credit<>d.iva_amount then raise exception 'La cuenta pendiente seleccionada no contiene el IVA exacto en la póliza original.';end if;
 return jsonb_build_object('invoice',to_jsonb(d),'application',to_jsonb(a),'collection',to_jsonb(c),'invoice_entry',j_invoice,'collection_entry',j_collection,'vat_cents',(d.iva_amount*100)::bigint,'pending_account',p_pending,'collected_account',p_collected);
end $$;
revoke all on function public.pue_vat_basis(uuid,uuid,uuid) from public,anon,authenticated;

create or replace function public.prepare_pue_vat_reclassification(p_collection uuid,p_pending uuid,p_collected uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare c payment_collections%rowtype;r pue_vat_reclassifications%rowtype;b jsonb;v_id uuid;v_amount numeric;v_lines jsonb;
begin
 select * into c from payment_collections where id=p_collection;
 if not found or auth.uid() is null or not coalesce(has_org_role(c.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado para preparar la reclasificación.';end if;
 perform pg_advisory_xact_lock(hashtextextended(c.legal_entity_id::text,0));
 b:=pue_vat_basis(p_collection,p_pending,p_collected);
 select * into r from pue_vat_reclassifications where collection_id=p_collection for update;
 if found then
  if r.pending_account_id<>p_pending or r.collected_account_id<>p_collected then raise exception 'Ya existe una propuesta con otras cuentas. Revise la propuesta original.';end if;
  return jsonb_build_object('proposal_id',r.proposal_id,'amount_cents',r.amount_cents,'status',(select status from accounting_proposals where id=r.proposal_id),'idempotent',true);
 end if;
 if not exists(select 1 from fiscal_periods where legal_entity_id=c.legal_entity_id and organization_id=c.organization_id and fiscal_year=extract(year from c.collection_date) and month=extract(month from c.collection_date) and status in('open','reopened')) then raise exception 'El período del cobro debe estar abierto.';end if;
 v_amount:=round((b->>'vat_cents')::numeric/100,2);
 v_lines:=jsonb_build_array(jsonb_build_object('account_id',p_pending,'debit',v_amount::text,'credit','0.00','concept','Reclasificación IVA pendiente de cobro','uuid_cfdi',b->'invoice'->>'uuid'),jsonb_build_object('account_id',p_collected,'debit','0.00','credit',v_amount::text,'concept','Reclasificación IVA cobrado','uuid_cfdi',b->'invoice'->>'uuid'));
 insert into accounting_proposals(organization_id,legal_entity_id,source_key,entry_date,concept,lines,rule_version,created_by)
 values(c.organization_id,c.legal_entity_id,'pue-vat:'||c.id,c.collection_date,'Reclasificación IVA · '||c.collection_number,v_lines,'pue-vat.1',auth.uid()) returning id into v_id;
 insert into pue_vat_reclassifications(collection_id,organization_id,legal_entity_id,proposal_id,pending_account_id,collected_account_id,amount_cents,source_basis,created_by)
 values(c.id,c.organization_id,c.legal_entity_id,v_id,p_pending,p_collected,(b->>'vat_cents')::bigint,b,auth.uid());
 return jsonb_build_object('proposal_id',v_id,'amount_cents',(b->>'vat_cents')::bigint,'status','draft','idempotent',false);
end $$;
revoke all on function public.prepare_pue_vat_reclassification(uuid,uuid,uuid) from public,anon;
grant execute on function public.prepare_pue_vat_reclassification(uuid,uuid,uuid) to authenticated;

create or replace function public.guard_pue_vat_posting()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare p accounting_proposals%rowtype;r pue_vat_reclassifications%rowtype;b jsonb;l jsonb;v_amount numeric;
begin
 if new.status<>'posted' or (tg_op='UPDATE' and old.status='posted') then return new;end if;
 select * into p from accounting_proposals where journal_entry_id=new.id;
 if not found or p.source_key not like 'pue-vat:%' then return new;end if;
 select * into r from pue_vat_reclassifications where proposal_id=p.id;
 if not found then raise exception 'Falta evidencia de la reclasificación.';end if;
 b:=pue_vat_basis(r.collection_id,r.pending_account_id,r.collected_account_id);
 if b is distinct from r.source_basis or p.entry_date<>(b->'collection'->>'collection_date')::date or p.organization_id<>r.organization_id or p.legal_entity_id<>r.legal_entity_id then raise exception 'La fuente cambió; no se puede contabilizar esta reclasificación.';end if;
 v_amount:=r.amount_cents::numeric/100;
 if jsonb_array_length(p.lines)<>2 then raise exception 'Partidas de reclasificación alteradas.';end if;
 l:=p.lines->0;
 if (l->>'account_id')::uuid<>r.pending_account_id or (l->>'debit')::numeric<>v_amount or (l->>'credit')::numeric<>0 then raise exception 'Cargo de IVA pendiente alterado.';end if;
 l:=p.lines->1;
 if (l->>'account_id')::uuid<>r.collected_account_id or (l->>'credit')::numeric<>v_amount or (l->>'debit')::numeric<>0 then raise exception 'Abono de IVA cobrado alterado.';end if;
 return new;
end $$;
create trigger guard_pue_vat_posting before insert or update of status on public.journal_entries for each row execute function public.guard_pue_vat_posting();


-- ==== 0105_collection_bank_reconciliation.sql ====

create table public.collection_bank_reconciliations(
 bank_transaction_id uuid primary key references public.bank_transactions(id),
 organization_id uuid not null references public.organizations(id),legal_entity_id uuid not null references public.legal_entities(id),
 collection_id uuid not null unique references public.payment_collections(id),journal_entry_id uuid not null references public.journal_entries(id),
 fiscal_period_id uuid not null references public.fiscal_periods(id),reconciled_by uuid not null,reconciled_at timestamptz not null default now()
);
alter table public.collection_bank_reconciliations enable row level security;
revoke all on public.collection_bank_reconciliations from public,anon,authenticated;
grant select on public.collection_bank_reconciliations to authenticated;
create policy collection_bank_reconciliation_read on public.collection_bank_reconciliations for select to authenticated using(public.is_org_member(organization_id));

create or replace function public.collection_bank_evidence(p_org uuid,p_entity uuid,p_bank uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare b bank_transactions%rowtype;c payment_collections%rowtype;j journal_entries%rowtype;v_invoice uuid;v_uuid text;v_folio text;v_reversed boolean;
begin
 if auth.uid() is null or not coalesce(has_org_role(p_org,array['owner','admin','accountant','treasury','viewer','auditor']),false) then raise exception 'No autorizado para consultar la evidencia bancaria.';end if;
 select * into b from bank_transactions where id=p_bank and organization_id=p_org and legal_entity_id=p_entity;
 if not found then raise exception 'Movimiento fuera de la organización o entidad seleccionada.';end if;
 select c1.* into c from payment_collections c1 join payment_collection_bank_links l on l.collection_id=c1.id and l.organization_id=c1.organization_id and l.legal_entity_id=c1.legal_entity_id where l.bank_transaction_id=b.id and l.status='active' and l.link_type='primary' and c1.collection_kind='PUE';
 if not found then return null;end if;
 select j1.* into j from accounting_proposals p join journal_entries j1 on j1.id=p.journal_entry_id where p.legal_entity_id=c.legal_entity_id and p.organization_id=c.organization_id and p.source_key='collection:'||c.id and p.status='posted' and j1.status='posted';
 v_reversed:=exists(select 1 from accounting_reversals where original_entry_id=j.id);
 select d.id,d.uuid,trim(coalesce(to_jsonb(d)->>'series','')||' '||coalesce(to_jsonb(d)->>'folio','')) into v_invoice,v_uuid,v_folio from payment_applications a join cfdi_documents d on d.id=a.cfdi_document_id where a.collection_id=c.id order by a.created_at limit 1;
 return jsonb_build_object('collection_id',c.id,'collection_number',c.collection_number,'customer_name',c.customer_name,'collection_status',c.application_status,'amount_cents',c.amount_cents,'journal_entry_id',j.id,'entry_number',j.entry_number,'entry_date',j.entry_date,'reversed',v_reversed,'invoice_id',v_invoice,'invoice_uuid',v_uuid,'invoice_label',v_folio,'reconciled',exists(select 1 from collection_bank_reconciliations where bank_transaction_id=b.id),'bank_status',b.status);
end $$;
revoke all on function public.collection_bank_evidence(uuid,uuid,uuid) from public,anon;
grant execute on function public.collection_bank_evidence(uuid,uuid,uuid) to authenticated;

create or replace function public.reconcile_collection_bank(p_org uuid,p_entity uuid,p_bank uuid,p_collection uuid,p_entry uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare b bank_transactions%rowtype;c payment_collections%rowtype;r collection_bank_reconciliations%rowtype;j journal_entries%rowtype;v_period uuid;v_evidence jsonb;
begin
 if auth.uid() is null or not coalesce(has_org_role(p_org,array['owner','admin','accountant']),false) then raise exception 'Sólo administración o contabilidad puede conciliar con la póliza existente.';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text,0));
 select * into b from bank_transactions where id=p_bank and organization_id=p_org and legal_entity_id=p_entity for update;
 if not found then raise exception 'Movimiento fuera de la organización o entidad seleccionada.';end if;
 select * into r from collection_bank_reconciliations where bank_transaction_id=b.id;
 if found then
  if r.collection_id<>p_collection or r.journal_entry_id<>p_entry or b.status<>'reconciled' then raise exception 'La conciliación existente no coincide. Requiere revisión.';end if;
  return jsonb_build_object('status','reconciled','journal_entry_id',r.journal_entry_id,'collection_id',r.collection_id,'idempotent',true);
 end if;
 v_evidence:=collection_bank_evidence(p_org,p_entity,p_bank);
 if v_evidence is null or (v_evidence->>'collection_id')::uuid is distinct from p_collection or (v_evidence->>'journal_entry_id')::uuid is distinct from p_entry or (v_evidence->>'reversed')::boolean or v_evidence->>'collection_status'<>'confirmed' then raise exception 'Se requiere el cobro confirmado y su póliza contabilizada, sin reversión.';end if;
 select * into c from payment_collections where id=p_collection for update;
 select * into j from journal_entries where id=p_entry and organization_id=p_org and legal_entity_id=p_entity and status='posted' for update;
 if not found then raise exception 'Póliza no disponible.';end if;
 if b.status not in('pending','matched') or b.transaction_type<>'credit' or b.amount*100<>c.amount_cents or c.currency<>'MXN' or b.transaction_date<>c.collection_date or not exists(select 1 from bank_accounts where id=b.bank_account_id and organization_id=p_org and legal_entity_id=p_entity and currency='MXN') then raise exception 'Fecha, importe, estado o moneda bancaria no coincide con el cobro.';end if;
 if not exists(select 1 from accounting_event_links where legal_entity_id=p_entity and organization_id=p_org and event_key='bank:'||b.id and journal_entry_id=j.id) then raise exception 'La identidad contable del banco no corresponde a esta póliza.';end if;
 if exists(select 1 from reconciliation_matches where bank_transaction_id=b.id and status in('confirmed','manual_override')) then raise exception 'El movimiento tiene otra conciliación confirmada; revise la evidencia.';end if;
 select id into v_period from fiscal_periods where organization_id=p_org and legal_entity_id=p_entity and fiscal_year=extract(year from b.transaction_date) and month=extract(month from b.transaction_date) and status in('open','reopened') for update;
 if v_period is null or j.fiscal_period_id<>v_period then raise exception 'Se requiere el período abierto de la póliza y del movimiento.';end if;
 insert into collection_bank_reconciliations(bank_transaction_id,organization_id,legal_entity_id,collection_id,journal_entry_id,fiscal_period_id,reconciled_by) values(b.id,p_org,p_entity,c.id,j.id,v_period,auth.uid());
 update bank_transactions set status='reconciled' where id=b.id;
 update payment_collections set conciliation_status='reconciled',updated_at=now() where id=c.id;
 insert into payment_collection_events(organization_id,legal_entity_id,collection_id,event_type,from_status,to_status,actor_id,payload) values(p_org,p_entity,c.id,'bank_reconciled_existing_entry',c.conciliation_status,'reconciled',auth.uid(),jsonb_build_object('bank_transaction_id',b.id,'journal_entry_id',j.id,'fiscal_period_id',v_period));
 return jsonb_build_object('status','reconciled','journal_entry_id',j.id,'collection_id',c.id,'idempotent',false);
end $$;
revoke all on function public.reconcile_collection_bank(uuid,uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.reconcile_collection_bank(uuid,uuid,uuid,uuid,uuid) to authenticated;

-- Legacy match approval must not create an alternative reconciliation/posting for this bank.
create or replace function public.guard_collection_reconciliation_path()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_bank uuid;
begin
 if tg_table_name='bank_transactions' then
  if new.status=old.status then return new;end if;
  v_bank:=new.id;
 else v_bank:=new.bank_transaction_id;end if;
 if exists(select 1 from payment_collection_bank_links l join payment_collections c on c.id=l.collection_id where l.bank_transaction_id=v_bank and l.status='active' and l.link_type='primary' and c.collection_kind='PUE') then
  if tg_table_name='reconciliation_matches' or new.status<>'reconciled' or not exists(select 1 from collection_bank_reconciliations where bank_transaction_id=v_bank) then raise exception 'Este movimiento pertenece a un cobro PUE. Use Conciliar con póliza existente.';end if;
 end if;
 return new;
end $$;
create trigger guard_collection_bank_status before update of status on public.bank_transactions for each row execute function public.guard_collection_reconciliation_path();
create trigger guard_collection_match before insert or update on public.reconciliation_matches for each row execute function public.guard_collection_reconciliation_path();
create or replace function public.guard_pue_receipt_write()
returns trigger language plpgsql security invoker set search_path=public,pg_catalog as $$
declare v_pue boolean:=false;v_ids uuid[]:='{}';v_method text;v_kind text;v_owner name;v_reconcile_owner name;
begin
 if tg_table_name='payment_collections' then
  v_pue:=new.collection_kind='PUE';
  if tg_op='UPDATE' then v_pue:=v_pue or old.collection_kind='PUE';end if;
 else
  v_ids:=array[new.collection_id];
  if tg_op='UPDATE' then v_ids:=array_append(v_ids,old.collection_id);end if;
  select exists(select 1 from payment_collections where id=any(v_ids) and collection_kind='PUE') into v_pue;
  if tg_table_name='payment_applications' then
   select collection_kind into v_kind from payment_collections where id=new.collection_id;
   select payment_method into v_method from cfdi_documents where id=new.cfdi_document_id;
   if v_kind is distinct from v_method then raise exception 'El método de la factura no coincide con el tipo de cobro.';end if;
  end if;
 end if;
 select pg_get_userbyid(proowner) into v_owner from pg_proc where oid='public.record_pue_receipt(uuid,uuid,text,uuid,uuid)'::regprocedure;
 select pg_get_userbyid(proowner) into v_reconcile_owner from pg_proc where oid='public.reconcile_collection_bank(uuid,uuid,uuid,uuid,uuid)'::regprocedure;
 if v_pue and current_user<>v_owner and current_user<>v_reconcile_owner then raise exception 'Los cobros PUE sólo se modifican mediante su operación transaccional autorizada.';end if;
 return new;
end $$;
create or replace function public.guard_pue_vat_posting()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare p accounting_proposals%rowtype;r pue_vat_reclassifications%rowtype;b jsonb;l jsonb;v_amount numeric;
begin
 if new.status<>'posted' or (tg_op='UPDATE' and old.status='posted') then return new;end if;
 select * into p from accounting_proposals where journal_entry_id=new.id;
 if not found or p.source_key not like 'pue-vat:%' then return new;end if;
 select * into r from pue_vat_reclassifications where proposal_id=p.id;
 if not found then raise exception 'Falta evidencia de la reclasificación.';end if;
 b:=pue_vat_basis(r.collection_id,r.pending_account_id,r.collected_account_id);
 if (b #- '{collection,conciliation_status}' #- '{collection,updated_at}') is distinct from (r.source_basis #- '{collection,conciliation_status}' #- '{collection,updated_at}') or p.entry_date<>(b->'collection'->>'collection_date')::date or p.organization_id<>r.organization_id or p.legal_entity_id<>r.legal_entity_id then raise exception 'La fuente cambió; no se puede contabilizar esta reclasificación.';end if;
 v_amount:=r.amount_cents::numeric/100;
 if jsonb_array_length(p.lines)<>2 then raise exception 'Partidas de reclasificación alteradas.';end if;
 l:=p.lines->0;
 if (l->>'account_id')::uuid<>r.pending_account_id or (l->>'debit')::numeric<>v_amount or (l->>'credit')::numeric<>0 then raise exception 'Cargo de IVA pendiente alterado.';end if;
 l:=p.lines->1;
 if (l->>'account_id')::uuid<>r.collected_account_id or (l->>'credit')::numeric<>v_amount or (l->>'debit')::numeric<>0 then raise exception 'Abono de IVA cobrado alterado.';end if;
 return new;
end $$;


-- ==== 0106_sales_receipt_workspace.sql ====
-- Shared receipt workspace. CFDI method is preserved, never inferred from payments.

create table public.sales_receipt_details (
 collection_id uuid primary key references public.payment_collections(id),
 organization_id uuid not null, legal_entity_id uuid not null,
 destination_account_id uuid not null references public.chart_of_accounts(id),
 customer_account_id uuid not null references public.chart_of_accounts(id),
 bank_account_id uuid references public.bank_accounts(id),
 cash_box_id uuid references public.supplier_cash_boxes(id),
 fee_cents bigint not null default 0 check(fee_cents>=0),
 fee_account_id uuid references public.chart_of_accounts(id),
 payload jsonb not null, expected_lines jsonb not null,
 foreign key(organization_id,legal_entity_id,collection_id) references public.payment_collections(organization_id,legal_entity_id,id),
 check((bank_account_id is null)<>(cash_box_id is null))
);
create unique index sales_bank_receipt_reference_once on public.sales_receipt_details(bank_account_id,(payload->>'date'),lower(btrim(payload->>'reference'))) where bank_account_id is not null;
create unique index sales_cash_receipt_reference_once on public.sales_receipt_details(cash_box_id,(payload->>'date'),lower(btrim(payload->>'reference'))) where cash_box_id is not null;
alter table public.sales_receipt_details enable row level security;
revoke all on public.sales_receipt_details from public,anon,authenticated;
grant select on public.sales_receipt_details to authenticated;
create policy sales_receipt_read on public.sales_receipt_details for select to authenticated using(public.is_org_member(organization_id));

create function public.save_sales_receipt(p_entity uuid,p_key text,p_payload jsonb,p_confirm boolean default false)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare org uuid; rfc text; d cfdi_documents%rowtype; c payment_collections%rowtype;
 b bank_transactions%rowtype; x jsonb; lines jsonb; apps jsonb; total bigint:=0; used bigint; available bigint; n bigint;
 dest uuid; customer uuid; bank_account uuid; cash_box uuid; bank_id uuid; fee_account uuid; fee bigint; paid_date date;
 kind text; customer_rfc text; customer_name text; result_id uuid; proposal uuid; period_id uuid; v_payload jsonb;
begin
 select organization_id,legal_entities.rfc into org,rfc from legal_entities where id=p_entity;
 if org is null or auth.uid() is null or not coalesce(has_org_role(org,array['owner','admin','accountant']),false) then raise exception 'Sólo administración o contabilidad registra cobros.';end if;
 if p_confirm is null or coalesce(length(btrim(p_key)),0) not between 8 and 200 then raise exception 'Clave de operación inválida.';end if;
 if jsonb_typeof(p_payload->'applications') is distinct from 'array' then raise exception 'Seleccione facturas e importes.';end if;
 apps:=p_payload->'applications';
 if jsonb_array_length(apps) not between 1 and 100 or (select count(distinct value->>'invoice_id') from jsonb_array_elements(apps))<>jsonb_array_length(apps) then raise exception 'Seleccione de 1 a 100 facturas distintas.';end if;
 select jsonb_agg(value order by value->>'invoice_id') into apps from jsonb_array_elements(apps);
 v_payload:=p_payload||jsonb_build_object('applications',apps);
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text,0));
 select * into c from payment_collections where organization_id=org and legal_entity_id=p_entity and idempotency_key=p_key for update;
 if found then
  if not exists(select 1 from sales_receipt_details where collection_id=c.id and sales_receipt_details.payload=v_payload) then raise exception 'La clave corresponde a otro cobro. Recupere el original.';end if;
  if c.application_status='confirmed' or (c.application_status='draft' and not p_confirm) then
   select id into proposal from accounting_proposals where legal_entity_id=p_entity and source_key='collection:'||c.id;
   return jsonb_build_object('collection_id',c.id,'status',c.application_status,'proposal_id',proposal,'idempotent',true);
  end if;
  if c.application_status<>'draft' then raise exception 'El cobro no admite cambios.';end if;
 end if;
 dest:=(v_payload->>'destination_account_id')::uuid;customer:=(v_payload->>'customer_account_id')::uuid;
 bank_account:=nullif(v_payload->>'bank_account_id','')::uuid;cash_box:=nullif(v_payload->>'cash_box_id','')::uuid;
 bank_id:=nullif(v_payload->>'bank_transaction_id','')::uuid;fee_account:=nullif(v_payload->>'fee_account_id','')::uuid;
 if coalesce(v_payload->>'fee_cents','0') !~ '^[0-9]+$' then raise exception 'Comisión inválida.';end if;
 fee:=coalesce((v_payload->>'fee_cents')::bigint,0);paid_date:=(v_payload->>'date')::date;
 if paid_date is null or coalesce(length(btrim(v_payload->>'reference')),0) not between 3 and 100 or length(coalesce(v_payload->>'notes',''))>2000 then raise exception 'Indique fecha y referencia de 3 a 100 caracteres; notas hasta 2000.';end if;
 if v_payload->>'payment_form' is null or v_payload->>'payment_form' not in ('01','02','03','04','05','06','08','12','13','14','15','17','23','24','25','26','27','28','29','30','31') then raise exception 'Seleccione el medio de pago efectivamente recibido.';end if;
 if dest is null or customer is null or dest=customer or (select count(*) from chart_of_accounts where id in(dest,customer) and organization_id=org and legal_entity_id=p_entity and is_active and account_type='asset')<>2 then raise exception 'Seleccione cuentas activas distintas para destino y clientes.';end if;
 if (bank_account is null)=(cash_box is null) then raise exception 'Seleccione una cuenta bancaria o una caja configurada.';end if;
 if bank_account is not null and not exists(select 1 from bank_accounts where id=bank_account and organization_id=org and legal_entity_id=p_entity and currency='MXN') then raise exception 'Cuenta bancaria MXN de otra entidad o no disponible.';end if;
 if cash_box is not null and (v_payload->>'payment_form'<>'01' or bank_id is not null or fee<>0 or not exists(select 1 from supplier_cash_boxes where id=cash_box and organization_id=org and legal_entity_id=p_entity and account_id=dest and currency='MXN')) then raise exception 'Seleccione una caja MXN configurada, su cuenta contable y efectivo.';end if;
 if fee>0 and not exists(select 1 from chart_of_accounts where id=fee_account and organization_id=org and legal_entity_id=p_entity and is_active and account_type='expense') then raise exception 'Seleccione la cuenta de gasto para la comisión documentada.';end if;
 for x in select value from jsonb_array_elements(apps) loop
  if coalesce(x->>'amount_cents','') !~ '^[0-9]+$' then raise exception 'Importe aplicado inválido.';end if;
  n:=(x->>'amount_cents')::bigint;
  select * into d from cfdi_documents where id=(x->>'invoice_id')::uuid and organization_id=org and legal_entity_id=p_entity for update;
  if not found or d.cfdi_type<>'I' or d.currency<>'MXN' or upper(btrim(d.issuer_rfc))<>upper(btrim(rfc)) or coalesce(d.sat_status,'') ilike '%cancel%' or d.payment_method not in('PUE','PPD') or d.total_amount<=0 or d.total_amount*100<>round(d.total_amount*100) then raise exception 'Factura emitida MXN no disponible, cancelada o fuera de precisión.';end if;
  if paid_date<d.issue_date::date then raise exception 'El cobro anterior a la factura requiere el flujo de anticipos.';end if;
  if kind is null then kind:=d.payment_method;customer_rfc:=d.receiver_rfc;customer_name:=coalesce(d.receiver_name,d.receiver_rfc);end if;
  if kind<>d.payment_method or customer_rfc<>d.receiver_rfc then raise exception 'Agrupe facturas del mismo cliente y método declarado; registre PUE y PPD por separado.';end if;
  select coalesce(sum(amount_cents),0) into used from payment_applications where cfdi_document_id=d.id and status='confirmed';
  used:=used+coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=d.id),0);
  available:=(d.total_amount*100)::bigint-used;
  if n<=0 or n>available or n>9007199254740991 then raise exception 'Importe excede el saldo disponible o no es positivo.';end if;
  total:=total+n;
 end loop;
 if c.id is not null and (c.customer_rfc<>customer_rfc or c.collection_kind<>kind) then raise exception 'La factura cambió de cliente o método después del borrador. Revise su origen.';end if;
 if total>9007199254740991 or fee>=total then raise exception 'Total fuera de rango o comisión mayor o igual al cobro.';end if;
 if bank_id is not null then
  select * into b from bank_transactions where id=bank_id and organization_id=org and legal_entity_id=p_entity for update;
  if not found or b.bank_account_id<>bank_account or b.status not in('pending','matched') or b.transaction_type<>'credit' or b.amount*100<>total-fee or b.transaction_date<>paid_date then raise exception 'La entrada bancaria no coincide con cuenta, fecha e importe neto.';end if;
  if exists(select 1 from payment_collection_bank_links where bank_transaction_id=b.id and status='active' and collection_id is distinct from c.id) or exists(select 1 from accounting_event_links where legal_entity_id=p_entity and event_key='bank:'||b.id) or exists(select 1 from reconciliation_matches where bank_transaction_id=b.id and status in('confirmed','manual_override')) then raise exception 'El depósito ya está aplicado o contabilizado. Vincule el cobro existente.';end if;
 end if;
 if p_confirm then
  select id into period_id from fiscal_periods where organization_id=org and legal_entity_id=p_entity and fiscal_year=extract(year from paid_date) and month=extract(month from paid_date) and status in('open','reopened') for update;
  if period_id is null then raise exception 'Abra el período del cobro antes de confirmar.';end if;
 end if;
 lines:=jsonb_build_array(jsonb_build_object('account_id',dest,'debit',round((total-fee)::numeric/100,2)::text,'credit','0.00','concept','Cobro: ingreso neto al destino'),jsonb_build_object('account_id',customer,'debit','0.00','credit',round(total::numeric/100,2)::text,'concept','Cobro: aplicación a clientes'));
 if fee>0 then lines:=lines||jsonb_build_array(jsonb_build_object('account_id',fee_account,'debit',round(fee::numeric/100,2)::text,'credit','0.00','concept','Comisión documentada del cobro, sin inferir IVA'));end if;
 if c.id is null then
  insert into payment_collections(organization_id,legal_entity_id,customer_rfc,customer_name,collection_date,amount_cents,currency,payment_form,reference,idempotency_key,content_hash,created_by,collection_kind)
  values(org,p_entity,customer_rfc,customer_name,paid_date,total,'MXN',v_payload->>'payment_form',btrim(v_payload->>'reference'),p_key,v_payload::text,auth.uid(),kind) returning id into result_id;
  insert into sales_receipt_details values(result_id,org,p_entity,dest,customer,bank_account,cash_box,fee,fee_account,v_payload,lines);
  insert into payment_collection_events(organization_id,legal_entity_id,collection_id,event_type,actor_id,payload) values(org,p_entity,result_id,'sales_receipt_draft_created',auth.uid(),jsonb_build_object('reference',v_payload->>'reference','amount_cents',total));
 else result_id:=c.id;delete from payment_applications where collection_id=result_id and status='draft';end if;
 for x in select value from jsonb_array_elements(apps) loop
  select * into d from cfdi_documents where id=(x->>'invoice_id')::uuid;
  n:=(x->>'amount_cents')::bigint;
  select coalesce(sum(amount_cents),0) into used from payment_applications where cfdi_document_id=d.id and status='confirmed';
  available:=(d.total_amount*100)::bigint-used-coalesce((select sum(amount_cents) from credit_applications where invoice_cfdi_id=d.id),0);
  insert into payment_applications(organization_id,legal_entity_id,collection_id,cfdi_document_id,amount_cents,previous_balance_cents,resulting_balance_cents,partiality_number,created_by)
  values(org,p_entity,result_id,d.id,n,available,available-n,1+coalesce((select max(partiality_number) from payment_applications where cfdi_document_id=d.id and status='confirmed'),0),auth.uid());
 end loop;
 if p_confirm then
  if bank_id is not null then insert into payment_collection_bank_links(organization_id,legal_entity_id,collection_id,bank_transaction_id,linked_by) values(org,p_entity,result_id,bank_id,auth.uid());end if;
  perform confirm_payment_collection(result_id);
  insert into accounting_proposals(organization_id,legal_entity_id,source_key,entry_date,concept,lines,rule_version,created_by)
  values(org,p_entity,'collection:'||result_id,paid_date,'Cobro · '||customer_name||' · '||btrim(v_payload->>'reference'),lines,'sales-receipt.1',auth.uid()) returning id into proposal;
 end if;
 return jsonb_build_object('collection_id',result_id,'status',case when p_confirm then 'confirmed' else 'draft' end,'proposal_id',proposal,'idempotent',false);
end $$;
revoke all on function public.save_sales_receipt(uuid,text,jsonb,boolean) from public,anon;
grant execute on function public.save_sales_receipt(uuid,text,jsonb,boolean) to authenticated;

create or replace function public.confirm_payment_collection(p_collection_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_catalog
as $$
declare
  v_col public.payment_collections%rowtype;
  v_app public.payment_applications%rowtype;
  v_doc_total numeric(19,4);
  v_available bigint;
  v_used bigint;
  v_sum bigint;
  v_count int;
  v_uid uuid := auth.uid();
  v_has_bank boolean;
  v_has_exception boolean;
begin
  if v_uid is null then raise exception 'Se requiere sesión autenticada.'; end if;

  select * into v_col from public.payment_collections where id = p_collection_id for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  if not public.has_org_role(v_col.organization_id, array['owner','admin','accountant']) then
    raise exception 'Solo owner, admin o accountant pueden confirmar cobros.';
  end if;
  if v_col.application_status <> 'draft' then
    raise exception 'El cobro ya no está en borrador (estado: %).', v_col.application_status;
  end if;

  select count(*), coalesce(sum(amount_cents),0) into v_count, v_sum
  from public.payment_applications
  where collection_id = p_collection_id and status = 'draft';
  if v_count = 0 then raise exception 'El cobro no tiene aplicaciones.'; end if;
  if v_sum <> v_col.amount_cents then
    raise exception 'La suma aplicada (%) no coincide con el cobro (%).', v_sum, v_col.amount_cents;
  end if;

  select exists(
    select 1 from public.payment_collection_bank_links
    where collection_id = p_collection_id and status = 'active' and link_type = 'primary'
  ) into v_has_bank;

  select exists(
    select 1 from public.payment_exceptions
    where collection_id = p_collection_id
      and exception_type = 'bank_missing'
      and status = 'approved'
      and (expires_at is null or expires_at > now())
  ) into v_has_exception;

  if not v_has_bank and not v_has_exception and not exists(select 1 from sales_receipt_details where collection_id=p_collection_id) then
    raise exception 'El cobro no tiene banco identificado ni excepción bank_missing aprobada.';
  end if;

  for v_app in
    select * from public.payment_applications
    where collection_id = p_collection_id and status = 'draft'
    order by cfdi_document_id
  loop
    select total_amount into v_doc_total
    from public.cfdi_documents
    where id = v_app.cfdi_document_id
      and organization_id = v_col.organization_id
      and legal_entity_id = v_col.legal_entity_id
    for update;
    if not found then raise exception 'Factura % no encontrada.', v_app.cfdi_document_id; end if;
    if v_doc_total * 100 <> round(v_doc_total * 100) then
      raise exception 'La factura % tiene precisión menor a centavos; requiere revisión.', v_app.cfdi_document_id;
    end if;

    select coalesce(sum(amount_cents),0) into v_used
    from public.payment_applications
    where cfdi_document_id = v_app.cfdi_document_id
      and status = 'confirmed'
      and collection_id <> p_collection_id;

    v_used := v_used + coalesce((select sum(amount_cents) from public.credit_applications where invoice_cfdi_id=v_app.cfdi_document_id),0);
    v_available := (v_doc_total * 100)::bigint - v_used;
    if v_app.previous_balance_cents <> v_available then
      raise exception 'Saldo anterior desactualizado para la factura %: esperado %, recibido %.',
        v_app.cfdi_document_id, v_available, v_app.previous_balance_cents;
    end if;
    if v_app.amount_cents > v_available then
      raise exception 'Sobreaplicación en la factura %: disponible %, aplicado %.',
        v_app.cfdi_document_id, v_available, v_app.amount_cents;
    end if;
    if v_app.resulting_balance_cents <> v_available - v_app.amount_cents then
      raise exception 'Saldo resultante incorrecto para la factura %.', v_app.cfdi_document_id;
    end if;
  end loop;

  update public.payment_applications
  set status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid
  where collection_id = p_collection_id and status = 'draft';

  update public.payment_collections
  set application_status = 'confirmed', confirmed_at = now(), confirmed_by = v_uid, updated_at = now()
  where id = p_collection_id;

  insert into public.payment_collection_events(
    organization_id, legal_entity_id, collection_id, event_type,
    from_status, to_status, actor_id, payload
  ) values (
    v_col.organization_id, v_col.legal_entity_id, p_collection_id, 'collection_confirmed',
    'draft', 'confirmed', v_uid,
    jsonb_build_object('amount_cents', v_col.amount_cents, 'applications', v_count)
  );

  return jsonb_build_object(
    'collection_id', p_collection_id,
    'status', 'confirmed',
    'amount_cents', v_col.amount_cents,
    'applications', v_count
  );
end $$;




-- New workspace evidence is immutable through table endpoints, including PPD.
create function public.guard_sales_receipt_write() returns trigger language plpgsql security invoker set search_path=public,pg_catalog as $$
declare v_id uuid; v_old uuid; v_owner name;
begin
 if tg_table_name='payment_collections' then
  if tg_op<>'DELETE' then v_id:=new.id;end if;if tg_op<>'INSERT' then v_old:=old.id;end if;
 else
  if tg_op<>'DELETE' then v_id:=new.collection_id;end if;if tg_op<>'INSERT' then v_old:=old.collection_id;end if;
 end if;
 select pg_get_userbyid(proowner) into v_owner from pg_proc where oid='public.save_sales_receipt(uuid,text,jsonb,boolean)'::regprocedure;
 if current_user<>v_owner and exists(select 1 from sales_receipt_details where collection_id in(v_id,v_old)) then raise exception 'Use las operaciones del formulario de cobros.';end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger sales_collection_write before update or delete on public.payment_collections for each row execute function public.guard_sales_receipt_write();
create trigger sales_application_write before insert or update or delete on public.payment_applications for each row execute function public.guard_sales_receipt_write();
create trigger sales_bank_write before insert or update or delete on public.payment_collection_bank_links for each row execute function public.guard_sales_receipt_write();

create function public.guard_sales_receipt_posting() returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare p accounting_proposals%rowtype;s sales_receipt_details%rowtype;c payment_collections%rowtype;a record;
begin
 if new.status<>'posted' or (tg_op='UPDATE' and old.status='posted') then return new;end if;
 select * into p from accounting_proposals where journal_entry_id=new.id;
 if not found or p.source_key not like 'collection:%' then return new;end if;
 select * into s from sales_receipt_details where collection_id=split_part(p.source_key,':',2)::uuid;
 if not found then return new;end if;
 select * into c from payment_collections where id=s.collection_id;
 if c.application_status<>'confirmed' or p.organization_id<>s.organization_id or p.legal_entity_id<>s.legal_entity_id or p.lines<>s.expected_lines or p.entry_date<>c.collection_date then raise exception 'La propuesta no corresponde al cobro confirmado.';end if;
 for a in select d.id,d.total_amount,d.sat_status,d.currency,d.payment_method,d.receiver_rfc from payment_applications pa join cfdi_documents d on d.id=pa.cfdi_document_id where pa.collection_id=c.id and pa.status='confirmed' loop
  if coalesce(a.sat_status,'') ilike '%cancel%' or a.currency<>'MXN' or a.payment_method<>c.collection_kind or a.receiver_rfc<>c.customer_rfc then raise exception 'La factura cambió o fue cancelada. Revise el cobro antes de contabilizar.';end if;
  if not exists(select 1 from accounting_proposals ip join journal_entries j on j.id=ip.journal_entry_id where ip.source_key='cfdi:'||a.id and ip.legal_entity_id=c.legal_entity_id and ip.status='posted' and j.status='posted' and not exists(select 1 from accounting_reversals where original_entry_id=j.id) and (select coalesce(sum(debit-credit),0) from journal_lines where journal_entry_id=j.id and account_id=s.customer_account_id)=a.total_amount) then raise exception 'Primero contabilice cada factura contra la cuenta de clientes seleccionada, sin reversión.';end if;
 end loop;
 return new;
end $$;
create trigger sales_receipt_posting before insert or update of status on public.journal_entries for each row execute function public.guard_sales_receipt_posting();

create function public.link_sales_receipt_bank(p_collection uuid,p_bank uuid) returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare c payment_collections%rowtype;s sales_receipt_details%rowtype;b bank_transactions%rowtype;old_bank uuid;
begin
 select * into c from payment_collections where id=p_collection;
 if not found or auth.uid() is null or not coalesce(has_org_role(c.organization_id,array['owner','admin','accountant']),false) then raise exception 'No autorizado para vincular cobros.';end if;
 perform pg_advisory_xact_lock(hashtextextended(c.legal_entity_id::text,0));
 select * into c from payment_collections where id=p_collection for update;
 select * into s from sales_receipt_details where collection_id=c.id;
 if not found or s.bank_account_id is null or c.application_status<>'confirmed' then raise exception 'Se requiere cobro bancario confirmado del nuevo formulario.';end if;
 select bank_transaction_id into old_bank from payment_collection_bank_links where collection_id=c.id and status='active' and link_type='primary';
 if old_bank is not null then
  if old_bank<>p_bank then raise exception 'El cobro ya tiene otro depósito.';end if;
  return jsonb_build_object('status','linked','idempotent',true);
 end if;
 select * into b from bank_transactions where id=p_bank and organization_id=c.organization_id and legal_entity_id=c.legal_entity_id for update;
 if not found or b.bank_account_id<>s.bank_account_id or b.transaction_type<>'credit' or b.status not in('pending','matched') or b.amount*100<>c.amount_cents-s.fee_cents or b.transaction_date<>c.collection_date then raise exception 'Cuenta, fecha e importe neto no coinciden con el cobro.';end if;
 if exists(select 1 from accounting_event_links where legal_entity_id=c.legal_entity_id and event_key='bank:'||b.id) or exists(select 1 from payment_collection_bank_links where bank_transaction_id=b.id and status='active') or exists(select 1 from reconciliation_matches where bank_transaction_id=b.id and status in('confirmed','manual_override')) then raise exception 'El depósito ya está aplicado o contabilizado.';end if;
 if not exists(select 1 from fiscal_periods where legal_entity_id=c.legal_entity_id and fiscal_year=extract(year from b.transaction_date) and month=extract(month from b.transaction_date) and status in('open','reopened')) then raise exception 'Abra el período antes de vincular.';end if;
 insert into payment_collection_bank_links(organization_id,legal_entity_id,collection_id,bank_transaction_id,linked_by) values(c.organization_id,c.legal_entity_id,c.id,b.id,auth.uid());
 insert into payment_collection_events(organization_id,legal_entity_id,collection_id,event_type,actor_id,payload) values(c.organization_id,c.legal_entity_id,c.id,'sales_bank_linked',auth.uid(),jsonb_build_object('bank_transaction_id',b.id));
 return jsonb_build_object('status','linked','idempotent',false);
end $$;
revoke all on function public.link_sales_receipt_bank(uuid,uuid) from public,anon;
grant execute on function public.link_sales_receipt_bank(uuid,uuid) to authenticated;

create or replace function public.collection_bank_evidence(p_org uuid,p_entity uuid,p_bank uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare b bank_transactions%rowtype;c payment_collections%rowtype;j journal_entries%rowtype;v_invoice uuid;v_uuid text;v_folio text;v_reversed boolean;
begin
 if auth.uid() is null or not coalesce(has_org_role(p_org,array['owner','admin','accountant','treasury','viewer','auditor']),false) then raise exception 'No autorizado para consultar la evidencia bancaria.';end if;
 select * into b from bank_transactions where id=p_bank and organization_id=p_org and legal_entity_id=p_entity;
 if not found then raise exception 'Movimiento fuera de la organización o entidad seleccionada.';end if;
 select c1.* into c from payment_collections c1 join payment_collection_bank_links l on l.collection_id=c1.id and l.organization_id=c1.organization_id and l.legal_entity_id=c1.legal_entity_id where l.bank_transaction_id=b.id and l.status='active' and l.link_type='primary' and (c1.collection_kind='PUE' or exists(select 1 from sales_receipt_details where collection_id=c1.id));
 if not found then return null;end if;
 select j1.* into j from accounting_proposals p join journal_entries j1 on j1.id=p.journal_entry_id where p.legal_entity_id=c.legal_entity_id and p.organization_id=c.organization_id and p.source_key='collection:'||c.id and p.status='posted' and j1.status='posted';
 v_reversed:=exists(select 1 from accounting_reversals where original_entry_id=j.id);
 select d.id,d.uuid,trim(coalesce(to_jsonb(d)->>'series','')||' '||coalesce(to_jsonb(d)->>'folio','')) into v_invoice,v_uuid,v_folio from payment_applications a join cfdi_documents d on d.id=a.cfdi_document_id where a.collection_id=c.id order by a.created_at limit 1;
 return jsonb_build_object('collection_id',c.id,'collection_number',c.collection_number,'workspace',exists(select 1 from sales_receipt_details where collection_id=c.id),'customer_name',c.customer_name,'collection_status',c.application_status,'amount_cents',c.amount_cents,'journal_entry_id',j.id,'entry_number',j.entry_number,'entry_date',j.entry_date,'reversed',v_reversed,'invoice_id',v_invoice,'invoice_uuid',v_uuid,'invoice_label',v_folio,'reconciled',exists(select 1 from collection_bank_reconciliations where bank_transaction_id=b.id),'bank_status',b.status);
end $$;
revoke all on function public.collection_bank_evidence(uuid,uuid,uuid) from public,anon;
grant execute on function public.collection_bank_evidence(uuid,uuid,uuid) to authenticated;

create or replace function public.reconcile_collection_bank(p_org uuid,p_entity uuid,p_bank uuid,p_collection uuid,p_entry uuid)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare b bank_transactions%rowtype;c payment_collections%rowtype;r collection_bank_reconciliations%rowtype;j journal_entries%rowtype;v_period uuid;v_evidence jsonb;
begin
 if auth.uid() is null or not coalesce(has_org_role(p_org,array['owner','admin','accountant']),false) then raise exception 'Sólo administración o contabilidad puede conciliar con la póliza existente.';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_entity::text,0));
 select * into b from bank_transactions where id=p_bank and organization_id=p_org and legal_entity_id=p_entity for update;
 if not found then raise exception 'Movimiento fuera de la organización o entidad seleccionada.';end if;
 select * into r from collection_bank_reconciliations where bank_transaction_id=b.id;
 if found then
  if r.collection_id<>p_collection or r.journal_entry_id<>p_entry or b.status<>'reconciled' then raise exception 'La conciliación existente no coincide. Requiere revisión.';end if;
  return jsonb_build_object('status','reconciled','journal_entry_id',r.journal_entry_id,'collection_id',r.collection_id,'idempotent',true);
 end if;
 v_evidence:=collection_bank_evidence(p_org,p_entity,p_bank);
 if v_evidence is null or (v_evidence->>'collection_id')::uuid is distinct from p_collection or (v_evidence->>'journal_entry_id')::uuid is distinct from p_entry or (v_evidence->>'reversed')::boolean or v_evidence->>'collection_status'<>'confirmed' then raise exception 'Se requiere el cobro confirmado y su póliza contabilizada, sin reversión.';end if;
 select * into c from payment_collections where id=p_collection for update;
 select * into j from journal_entries where id=p_entry and organization_id=p_org and legal_entity_id=p_entity and status='posted' for update;
 if not found then raise exception 'Póliza no disponible.';end if;
 if b.status not in('pending','matched') or b.transaction_type<>'credit' or b.amount*100<>c.amount_cents-coalesce((select fee_cents from sales_receipt_details where collection_id=c.id),0) or c.currency<>'MXN' or b.transaction_date<>c.collection_date or not exists(select 1 from bank_accounts where id=b.bank_account_id and organization_id=p_org and legal_entity_id=p_entity and currency='MXN') then raise exception 'Fecha, importe, estado o moneda bancaria no coincide con el cobro.';end if;
 if not exists(select 1 from accounting_event_links where legal_entity_id=p_entity and organization_id=p_org and event_key='bank:'||b.id and journal_entry_id=j.id) then raise exception 'La identidad contable del banco no corresponde a esta póliza.';end if;
 if exists(select 1 from reconciliation_matches where bank_transaction_id=b.id and status in('confirmed','manual_override')) then raise exception 'El movimiento tiene otra conciliación confirmada; revise la evidencia.';end if;
 select id into v_period from fiscal_periods where organization_id=p_org and legal_entity_id=p_entity and fiscal_year=extract(year from b.transaction_date) and month=extract(month from b.transaction_date) and status in('open','reopened') for update;
 if v_period is null or j.fiscal_period_id<>v_period then raise exception 'Se requiere el período abierto de la póliza y del movimiento.';end if;
 insert into collection_bank_reconciliations(bank_transaction_id,organization_id,legal_entity_id,collection_id,journal_entry_id,fiscal_period_id,reconciled_by) values(b.id,p_org,p_entity,c.id,j.id,v_period,auth.uid());
 update bank_transactions set status='reconciled' where id=b.id;
 update payment_collections set conciliation_status='reconciled',updated_at=now() where id=c.id;
 insert into payment_collection_events(organization_id,legal_entity_id,collection_id,event_type,from_status,to_status,actor_id,payload) values(p_org,p_entity,c.id,'bank_reconciled_existing_entry',c.conciliation_status,'reconciled',auth.uid(),jsonb_build_object('bank_transaction_id',b.id,'journal_entry_id',j.id,'fiscal_period_id',v_period));
 return jsonb_build_object('status','reconciled','journal_entry_id',j.id,'collection_id',c.id,'idempotent',false);
end $$;
revoke all on function public.reconcile_collection_bank(uuid,uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.reconcile_collection_bank(uuid,uuid,uuid,uuid,uuid) to authenticated;

-- Legacy match approval must not create an alternative reconciliation/posting for this bank.
create or replace function public.guard_collection_reconciliation_path()
returns trigger language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_bank uuid;
begin
 if tg_table_name='bank_transactions' then
  if new.status=old.status then return new;end if;
  v_bank:=new.id;
 else v_bank:=new.bank_transaction_id;end if;
 if exists(select 1 from payment_collection_bank_links l join payment_collections c on c.id=l.collection_id where l.bank_transaction_id=v_bank and l.status='active' and l.link_type='primary' and (c.collection_kind='PUE' or exists(select 1 from sales_receipt_details where collection_id=c.id))) then
  if tg_table_name='reconciliation_matches' or new.status<>'reconciled' or not exists(select 1 from collection_bank_reconciliations where bank_transaction_id=v_bank) then raise exception 'Este movimiento pertenece a un cobro PUE. Use Conciliar con póliza existente.';end if;
 end if;
 return new;
end $$;
drop trigger guard_collection_bank_status on public.bank_transactions;
create trigger guard_collection_bank_status before update of status on public.bank_transactions for each row execute function public.guard_collection_reconciliation_path();
drop trigger guard_collection_match on public.reconciliation_matches;
create trigger guard_collection_match before insert or update on public.reconciliation_matches for each row execute function public.guard_collection_reconciliation_path();


-- ==== 0107_obligation_evidence.sql ====
-- 0107 — Expediente de evidencia por obligación fiscal
-- ---------------------------------------------------------------------------
-- Una obligación no está cumplida por cambiar un estado: necesita el archivo que lo
-- respalda. `tax_obligations.acuse_ref` / `comprobante_ref` siguen existiendo como
-- referencia rápida y compatibilidad, pero el expediente real vive aquí:
--
--   obligación → evidencias (cálculo, acuse, comprobante de pago, declaración, otro)
--
-- El bucket es privado. La ruta codifica organización / entidad / obligación y la RLS
-- exige membresía en la organización. Se guarda SHA-256 para detectar sustituciones.
--
-- Idempotente: se puede aplicar varias veces.

-- ---------------------------------------------------------------------------
-- 1. Bucket privado
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'tax-evidence',
  'tax-evidence',
  false,
  10485760, -- 10 MB
  array['application/pdf', 'application/xml', 'text/xml', 'image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------
-- 2. Tabla de evidencia
-- ---------------------------------------------------------------------------
create table if not exists public.tax_obligation_evidence (
  id uuid primary key default gen_random_uuid(),
  obligation_id uuid not null references public.tax_obligations(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  kind text not null check (kind in ('calculo', 'acuse', 'comprobante_pago', 'declaracion', 'otro')),
  file_name text not null,
  file_path text not null,
  file_hash text not null check (file_hash ~ '^[0-9a-f]{64}$'),
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  note text,
  uploaded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  constraint tax_obligation_evidence_unique unique (obligation_id, file_hash, kind)
);

create index if not exists tax_obligation_evidence_obligation_idx
  on public.tax_obligation_evidence (obligation_id, created_at desc);
create index if not exists tax_obligation_evidence_org_idx
  on public.tax_obligation_evidence (organization_id, legal_entity_id);

comment on table public.tax_obligation_evidence is
  'Evidencia documental por obligación fiscal: cálculo, acuse SAT, comprobante de pago, declaración u otro. El archivo vive en el bucket privado tax-evidence.';

alter table public.tax_obligation_evidence enable row level security;

drop policy if exists "obligacion evidencia lectura miembros" on public.tax_obligation_evidence;
create policy "obligacion evidencia lectura miembros"
  on public.tax_obligation_evidence for select
  using (public.is_org_member(organization_id));

drop policy if exists "obligacion evidencia alta contadores" on public.tax_obligation_evidence;
create policy "obligacion evidencia alta contadores"
  on public.tax_obligation_evidence for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant', 'treasury']));

drop policy if exists "obligacion evidencia baja contadores" on public.tax_obligation_evidence;
create policy "obligacion evidencia baja contadores"
  on public.tax_obligation_evidence for delete
  using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));

grant select, insert, delete on public.tax_obligation_evidence to authenticated;
revoke all on public.tax_obligation_evidence from anon;
grant all on public.tax_obligation_evidence to service_role;

-- La evidencia debe pertenecer a la obligación y a la misma organización/entidad.
create or replace function public.tax_obligation_evidence_guard()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  o public.tax_obligations%rowtype;
begin
  select * into o from public.tax_obligations where id = new.obligation_id;
  if not found then
    raise exception 'La obligación no existe.';
  end if;
  if o.organization_id <> new.organization_id or o.legal_entity_id <> new.legal_entity_id then
    raise exception 'La evidencia no corresponde a la obligación.';
  end if;
  -- Un usuario autenticado no puede atribuir la carga a otra persona. El service_role
  -- (auth.uid() nulo) sí puede sembrar o migrar evidencia con un autor explícito.
  if auth.uid() is not null and new.uploaded_by <> auth.uid() then
    raise exception 'El autor de la evidencia debe ser el usuario autenticado.';
  end if;
  return new;
end;
$$;

drop trigger if exists tax_obligation_evidence_guard on public.tax_obligation_evidence;
create trigger tax_obligation_evidence_guard
  before insert or update on public.tax_obligation_evidence
  for each row execute function public.tax_obligation_evidence_guard();

-- ---------------------------------------------------------------------------
-- 3. Políticas del bucket
--    Ruta: {organization_id}/{legal_entity_id}/{obligation_id}/{archivo}
-- ---------------------------------------------------------------------------
drop policy if exists tax_evidence_select on storage.objects;
create policy tax_evidence_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'tax-evidence'
    and public.is_org_member(
      case
        when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
          then ((storage.foldername(name))[1])::uuid
        else null
      end
    )
  );

drop policy if exists tax_evidence_insert on storage.objects;
create policy tax_evidence_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'tax-evidence'
    and public.has_org_role(
      case
        when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
          then ((storage.foldername(name))[1])::uuid
        else null
      end,
      array['owner', 'admin', 'accountant', 'treasury']
    )
  );

drop policy if exists tax_evidence_delete on storage.objects;
create policy tax_evidence_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'tax-evidence'
    and public.has_org_role(
      case
        when (storage.foldername(name))[1] ~ '^[0-9a-fA-F-]{36}$'
          then ((storage.foldername(name))[1])::uuid
        else null
      end,
      array['owner', 'admin', 'accountant']
    )
  );


-- ==== 0108_shared_dashboards.sql ====
-- 0108 — Portal compartido del dueño (enlace mágico de solo lectura)
-- ---------------------------------------------------------------------------
-- El contador genera un enlace con token aleatorio (256 bits) y lo comparte. El dueño ve
-- únicamente AGREGADOS del tablero: bancos, CxC/CxP, ventas, compras, serie de 6 meses y
-- antigüedad de cartera. Nunca CFDI, pólizas, proveedores, eventos ni configuración.
--
-- SEGURIDAD
--  · El token NO se guarda: se guarda su SHA-256 (calculado en el cliente). La RPC recibe el hash.
--  · La tabla tiene RLS; anon no tiene privilegios sobre ella.
--  · `get_shared_dashboard` es SECURITY DEFINER, valida expiración y revocación, y sólo devuelve
--    el JSON de agregados. Se otorga a anon porque el portal es público con token.
--  · La función de creación exige sesión y rol owner/admin/accountant de la organización.
--
-- Idempotente: se puede aplicar varias veces.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. Tabla de enlaces
-- ---------------------------------------------------------------------------
create table if not exists public.shared_dashboards (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null references public.legal_entities(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  scope text not null default 'dashboard' check (scope in ('dashboard')),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  last_viewed_at timestamptz,
  constraint shared_dashboards_expira_despues check (expires_at > created_at)
);

create index if not exists shared_dashboards_org_idx
  on public.shared_dashboards (organization_id, legal_entity_id, created_at desc);

comment on table public.shared_dashboards is
  'Enlaces mágicos de solo lectura para el portal del dueño. Se guarda el SHA-256 del token, no el token.';

alter table public.shared_dashboards enable row level security;

drop policy if exists "portal enlaces lectura contadores" on public.shared_dashboards;
create policy "portal enlaces lectura contadores"
  on public.shared_dashboards for select
  using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));

drop policy if exists "portal enlaces alta contadores" on public.shared_dashboards;
create policy "portal enlaces alta contadores"
  on public.shared_dashboards for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));

drop policy if exists "portal enlaces baja contadores" on public.shared_dashboards;
create policy "portal enlaces baja contadores"
  on public.shared_dashboards for update
  using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));

grant select, insert, update on public.shared_dashboards to authenticated;
revoke all on public.shared_dashboards from anon;
grant all on public.shared_dashboards to service_role;

-- ---------------------------------------------------------------------------
-- 2. Crear enlace (exige sesión y rol; valida entidad de la organización)
-- ---------------------------------------------------------------------------
create or replace function public.create_shared_dashboard(
  p_organization_id uuid,
  p_legal_entity_id uuid,
  p_token_hash text,
  p_dias integer default 7
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_id uuid;
  v_expira timestamptz;
  v_dias integer := least(greatest(coalesce(p_dias, 7), 1), 30);
begin
  if auth.uid() is null then
    raise exception 'Sesión requerida para compartir el tablero.' using errcode = '42501';
  end if;
  if not public.has_org_role(p_organization_id, array['owner', 'admin', 'accountant']) then
    raise exception 'No autorizado para compartir el tablero.' using errcode = '42501';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Token inválido.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.legal_entities le
    where le.id = p_legal_entity_id and le.organization_id = p_organization_id
  ) then
    raise exception 'La entidad no pertenece a la organización.' using errcode = '22023';
  end if;

  v_expira := now() + make_interval(days => v_dias);

  insert into public.shared_dashboards
    (organization_id, legal_entity_id, token_hash, created_by, expires_at)
  values
    (p_organization_id, p_legal_entity_id, lower(p_token_hash), auth.uid(), v_expira)
  returning id into v_id;

  return jsonb_build_object('id', v_id, 'expires_at', v_expira, 'dias', v_dias);
end;
$$;

revoke all on function public.create_shared_dashboard(uuid, uuid, text, integer) from public;
grant execute on function public.create_shared_dashboard(uuid, uuid, text, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Revocar enlace
-- ---------------------------------------------------------------------------
create or replace function public.revoke_shared_dashboard(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_org uuid;
begin
  select organization_id into v_org from public.shared_dashboards where id = p_id;
  if v_org is null then
    raise exception 'Enlace no encontrado.' using errcode = 'P0002';
  end if;
  if not public.has_org_role(v_org, array['owner', 'admin', 'accountant']) then
    raise exception 'No autorizado para revocar el enlace.' using errcode = '42501';
  end if;
  update public.shared_dashboards
    set revoked_at = coalesce(revoked_at, now())
    where id = p_id;
end;
$$;

revoke all on function public.revoke_shared_dashboard(uuid) from public;
grant execute on function public.revoke_shared_dashboard(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Listar enlaces de una organización (sin token; sólo metadatos)
-- ---------------------------------------------------------------------------
create or replace function public.list_shared_dashboards(p_organization_id uuid)
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_catalog
as $$
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'created_at', s.created_at,
        'expires_at', s.expires_at,
        'revoked_at', s.revoked_at,
        'last_viewed_at', s.last_viewed_at
      ) order by s.created_at desc
    ),
    '[]'::jsonb
  )
  from public.shared_dashboards s
  where s.organization_id = p_organization_id;
$$;

revoke all on function public.list_shared_dashboards(uuid) from public;
grant execute on function public.list_shared_dashboards(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- 5. Leer el portal (público con token)
-- ---------------------------------------------------------------------------
create or replace function public.get_shared_dashboard(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v_enlace public.shared_dashboards%rowtype;
  v_pulso jsonb;
  v_rfc text;
  v_nombre text;
  v_aging jsonb;
  v_periodo text;
  v_iva numeric;
  v_isr numeric;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Enlace inválido.' using errcode = 'P0002';
  end if;

  select * into v_enlace
  from public.shared_dashboards s
  where s.token_hash = lower(p_token_hash)
  limit 1;

  if not found then
    raise exception 'Enlace inválido.' using errcode = 'P0002';
  end if;
  if v_enlace.revoked_at is not null then
    raise exception 'Este enlace fue revocado.' using errcode = 'P0002';
  end if;
  if v_enlace.expires_at <= now() then
    raise exception 'Este enlace expiró. Pide uno nuevo a tu contador.' using errcode = 'P0002';
  end if;

  update public.shared_dashboards
    set last_viewed_at = now()
    where id = v_enlace.id;

  select le.rfc, le.legal_name into v_rfc, v_nombre
  from public.legal_entities le
  where le.id = v_enlace.legal_entity_id;

  v_pulso := public.dashboard_pulse(v_enlace.organization_id, v_enlace.legal_entity_id);

  -- Antigüedad de CxC: mismo conjunto que el pulso (PPD emitidos vigentes sin pago conciliado).
  select coalesce(jsonb_build_object(
    '0_30', coalesce(sum(d.total_amount) filter (where (current_date - d.issue_date::date) between 0 and 30), 0),
    '31_60', coalesce(sum(d.total_amount) filter (where (current_date - d.issue_date::date) between 31 and 60), 0),
    '61_90', coalesce(sum(d.total_amount) filter (where (current_date - d.issue_date::date) between 61 and 90), 0),
    '90_plus', coalesce(sum(d.total_amount) filter (where (current_date - d.issue_date::date) > 90), 0)
  ), jsonb_build_object('0_30', 0, '31_60', 0, '61_90', 0, '90_plus', 0))
  into v_aging
  from public.cfdi_documents d
  where d.organization_id = v_enlace.organization_id
    and d.legal_entity_id = v_enlace.legal_entity_id
    and d.cfdi_type = 'I'
    and d.payment_method = 'PPD'
    and d.sat_status = 'vigente'
    and d.issuer_rfc = v_rfc
    and not exists (
      select 1 from public.match_cfdi_links l where l.cfdi_document_id = d.id
    );

  v_periodo := coalesce(v_pulso->'resultado'->>'periodo', to_char(now(), 'YYYY-MM'));

  select max(o.calculated_amount) into v_iva
  from public.tax_obligations o
  where o.organization_id = v_enlace.organization_id
    and o.legal_entity_id = v_enlace.legal_entity_id
    and o.obligation_key = 'iva_mensual'
    and o.period_year = split_part(v_periodo, '-', 1)::int
    and o.period_month = split_part(v_periodo, '-', 2)::int;

  select max(o.calculated_amount) into v_isr
  from public.tax_obligations o
  where o.organization_id = v_enlace.organization_id
    and o.legal_entity_id = v_enlace.legal_entity_id
    and o.obligation_key = 'isr_provisional'
    and o.period_year = split_part(v_periodo, '-', 1)::int
    and o.period_month = split_part(v_periodo, '-', 2)::int;

  return jsonb_build_object(
    'version', 1,
    'empresa', jsonb_build_object('nombre', coalesce(v_nombre, '')),
    'corte', to_char(current_date, 'YYYY-MM-DD'),
    'periodo', v_periodo,
    'bancos', v_pulso->'bancos',
    'cxc', (v_pulso->'cxc') || jsonb_build_object('buckets', v_aging),
    'cxp', v_pulso->'cxp',
    'ventas', (v_pulso->'resultado'->>'ventas')::numeric,
    'compras', (v_pulso->'resultado'->>'compras')::numeric,
    'resultado', (v_pulso->'resultado'->>'resultado')::numeric,
    'serie', coalesce(v_pulso->'serie', '[]'::jsonb),
    'impuestos', jsonb_build_object(
      'iva', v_iva,
      'isr', v_isr,
      'periodo', v_periodo,
      'fuente', 'obligaciones'
    )
  );
end;
$$;

revoke all on function public.get_shared_dashboard(text) from public;
grant execute on function public.get_shared_dashboard(text) to anon, authenticated, service_role;

comment on function public.get_shared_dashboard(text) is
  'Portal del dueño: valida el hash del token, expiración y revocación, y devuelve sólo agregados del tablero.';


-- ==== 0109_customer_advances.sql ====
-- 0109 — Anticipos de cliente para diferencias de cobro PPD
-- ---------------------------------------------------------------------------
-- Cuando el depósito del cliente es mayor que la suma aplicada a facturas, la diferencia NO se
-- mete al REP: se registra como anticipo de cliente, ligado al mismo movimiento bancario.
--
-- Reglas:
--  · `payment_collections.amount_cents` sigue siendo el importe aplicado (REP exacto).
--  · El anticipo vive en su propia tabla, con estado pending → available → applied / cancelled.
--  · Un solo anticipo por movimiento bancario (unique), idempotente por reintento.
--  · No se modifica `confirm_payment_collection` ni `reconcile_collection_bank`: el cobro se
--    confirma igual que hoy. La conciliación del movimiento con diferencia se resuelve como
--    excepción (amount_difference) hasta que exista aplicación automática de anticipos.
--
-- Idempotente.

create table if not exists public.customer_advances (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  legal_entity_id uuid not null,
  customer_rfc text not null,
  customer_name text not null,
  amount_cents bigint not null check (amount_cents > 0),
  applied_cents bigint not null default 0 check (applied_cents >= 0),
  status text not null default 'pending'
    check (status in ('pending', 'available', 'applied', 'cancelled')),
  currency char(3) not null default 'MXN' check (currency = 'MXN'),
  source text not null default 'ppd_collection_difference'
    check (source in ('ppd_collection_difference', 'manual')),
  bank_transaction_id uuid not null,
  collection_id uuid,
  notes text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  constraint customer_advances_applied_tope check (applied_cents <= amount_cents),
  constraint customer_advances_cancel_motivo check (
    status <> 'cancelled' or (cancelled_at is not null and length(btrim(coalesce(cancel_reason, ''))) > 0)
  ),
  unique (organization_id, legal_entity_id, id),
  unique (legal_entity_id, bank_transaction_id),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities (organization_id, id) on delete cascade,
  foreign key (organization_id, legal_entity_id, bank_transaction_id)
    references public.bank_transactions (organization_id, legal_entity_id, id) on delete restrict,
  foreign key (organization_id, legal_entity_id, collection_id)
    references public.payment_collections (organization_id, legal_entity_id, id) on delete set null
);

create index if not exists customer_advances_org_idx
  on public.customer_advances (organization_id, legal_entity_id, status, created_at desc);
create index if not exists customer_advances_cliente_idx
  on public.customer_advances (legal_entity_id, customer_rfc, status);

comment on table public.customer_advances is
  'Anticipos de cliente por diferencias de cobro PPD. No son CFDI ni REP: son saldo a favor operativo.';

alter table public.customer_advances enable row level security;

drop policy if exists "anticipos lectura miembros" on public.customer_advances;
create policy "anticipos lectura miembros"
  on public.customer_advances for select
  using (public.is_org_member(organization_id));

drop policy if exists "anticipos alta contadores" on public.customer_advances;
create policy "anticipos alta contadores"
  on public.customer_advances for insert
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));

drop policy if exists "anticipos cambios contadores" on public.customer_advances;
create policy "anticipos cambios contadores"
  on public.customer_advances for update
  using (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']))
  with check (public.has_org_role(organization_id, array['owner', 'admin', 'accountant']));

grant select, insert, update on public.customer_advances to authenticated;
revoke all on public.customer_advances from anon;
grant all on public.customer_advances to service_role;


-- ==== 0111_collection_proposal_and_cancel.sql ====
-- 0111 — Póliza del cobro PPD bajo clave collection:<id> y cancelación de propuesta
-- ---------------------------------------------------------------------------
-- 1) Consolida la propuesta contable del cobro PPD bajo la clave canónica
--    'collection:<id>', que es la que entiende `guard_accounting_event`:
--    al aprobarla, la póliza reclama 'bank:<movimiento>' y evita que el mismo
--    depósito se contabilice dos veces.
-- 2) Permite cancelar una propuesta en borrador (la cancelación del anticipo
--    no puede dejar una propuesta vieja esperando aprobación).
--
-- La póliza es UNA por cobro y usa el depósito completo:
--    Debe  Bancos             (aplicado + anticipo)
--    Haber Clientes           (aplicado)
--    Haber Anticipos clientes (anticipo, si existe)
--
-- No postea: la aprobación sigue siendo humana (`approve_accounting_proposal`).
-- Idempotente.

create or replace function public.prepare_collection_proposal(
  p_collection uuid,
  p_bank_account uuid,
  p_customer_account uuid,
  p_advance_account uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  c public.payment_collections%rowtype;
  v_org uuid;
  v_adv bigint := 0;
  v_aplicado bigint;
  v_total bigint;
  v_bank_tx uuid;
  v_lines jsonb;
  v_id uuid;
  v_existing public.accounting_proposals%rowtype;
  v_debe numeric;
  v_haber numeric;
begin
  select * into c from public.payment_collections where id = p_collection for update;
  if not found then raise exception 'Cobro no encontrado.'; end if;
  v_org := c.organization_id;
  if auth.uid() is null or not coalesce(public.has_org_role(v_org, array['owner','admin','accountant']), false) then
    raise exception 'No autorizado para preparar la póliza del cobro.';
  end if;
  if c.application_status <> 'confirmed' then
    raise exception 'El cobro debe estar confirmado para preparar la póliza.';
  end if;
  if c.amount_cents <= 0 then raise exception 'El cobro no tiene importe.'; end if;
  if c.currency <> 'MXN' then raise exception 'La póliza sólo soporta MXN.'; end if;

  select coalesce(sum(amount_cents), 0) into v_adv
  from public.customer_advances
  where collection_id = c.id
    and organization_id = c.organization_id
    and legal_entity_id = c.legal_entity_id
    and status in ('pending', 'available', 'applied');
  if v_adv < 0 then raise exception 'Anticipo inválido.'; end if;

  if not exists (
    select 1 from public.chart_of_accounts a
    where a.id = p_bank_account and a.organization_id = c.organization_id
      and a.legal_entity_id = c.legal_entity_id and a.is_active and a.account_type = 'asset'
  ) then raise exception 'Cuenta de bancos inválida o de otra entidad.'; end if;
  if not exists (
    select 1 from public.chart_of_accounts a
    where a.id = p_customer_account and a.organization_id = c.organization_id
      and a.legal_entity_id = c.legal_entity_id and a.is_active and a.account_type = 'asset'
  ) then raise exception 'Cuenta de clientes inválida o de otra entidad.'; end if;
  if p_bank_account = p_customer_account then
    raise exception 'Las cuentas de la póliza deben ser distintas.';
  end if;
  if v_adv > 0 then
    if p_advance_account is null then
      raise exception 'Se requiere la cuenta de anticipos de clientes.';
    end if;
    if not exists (
      select 1 from public.chart_of_accounts a
      where a.id = p_advance_account and a.organization_id = c.organization_id
        and a.legal_entity_id = c.legal_entity_id and a.is_active and a.account_type = 'liability'
    ) then raise exception 'Cuenta de anticipos inválida o de otra entidad.'; end if;
    if p_advance_account = p_bank_account or p_advance_account = p_customer_account then
      raise exception 'Las cuentas de la póliza deben ser distintas.';
    end if;
  end if;

  select id into v_bank_tx
  from public.payment_collection_bank_links
  where collection_id = c.id and organization_id = c.organization_id
    and legal_entity_id = c.legal_entity_id and status = 'active' and link_type = 'primary'
  limit 1;

  v_aplicado := c.amount_cents;
  v_total := v_aplicado + v_adv;

  v_lines := jsonb_build_array(
    jsonb_build_object(
      'account_id', p_bank_account,
      'concept', 'Cobro ' || c.collection_number || ' · depósito',
      'debit', round(v_total / 100.0, 2)::text,
      'credit', '0.00'
    ),
    jsonb_build_object(
      'account_id', p_customer_account,
      'concept', 'Cobro ' || c.collection_number || ' · aplicación a facturas',
      'debit', '0.00',
      'credit', round(v_aplicado / 100.0, 2)::text
    )
  );
  if v_adv > 0 then
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'account_id', p_advance_account,
      'concept', 'Cobro ' || c.collection_number || ' · anticipo de cliente',
      'debit', '0.00',
      'credit', round(v_adv / 100.0, 2)::text
    ));
  end if;

  select coalesce(sum((l->>'debit')::numeric), 0), coalesce(sum((l->>'credit')::numeric), 0)
    into v_debe, v_haber
  from jsonb_array_elements(v_lines) l;
  if round(v_debe, 2) <> round(v_haber, 2) then raise exception 'La póliza no cuadra.'; end if;

  insert into public.accounting_proposals
    (organization_id, legal_entity_id, source_key, entry_date, concept, lines, created_by)
  values
    (c.organization_id, c.legal_entity_id, 'collection:' || c.id, c.collection_date,
     'Cobro PPD ' || c.collection_number ||
       case when v_adv > 0 then ' · incluye anticipo de cliente' else '' end,
     v_lines, auth.uid())
  on conflict (legal_entity_id, source_key) do nothing
  returning id into v_id;

  if v_id is null then
    select * into v_existing
    from public.accounting_proposals
    where legal_entity_id = c.legal_entity_id and source_key = 'collection:' || c.id
    for update;
    if v_existing.status = 'posted' then
      raise exception 'La póliza del cobro ya está contabilizada.';
    end if;
    if v_existing.lines is distinct from v_lines then
      raise exception 'Ya existe una propuesta del cobro con otras partidas; revísala antes de regenerar.';
    end if;
    v_id := v_existing.id;
  end if;

  return jsonb_build_object(
    'proposal_id', v_id,
    'bank_transaction_id', v_bank_tx,
    'aplicado_cents', v_aplicado,
    'anticipo_cents', v_adv
  );
end $$;

revoke all on function public.prepare_collection_proposal(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.prepare_collection_proposal(uuid, uuid, uuid, uuid) to authenticated;

create or replace function public.cancel_collection_proposal(p_collection uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare
  v public.accounting_proposals%rowtype;
begin
  select * into v from public.accounting_proposals
  where source_key = 'collection:' || p_collection
  for update;
  if not found then return false; end if;
  if auth.uid() is null or not coalesce(public.has_org_role(v.organization_id, array['owner','admin','accountant']), false) then
    raise exception 'No autorizado.';
  end if;
  if v.status = 'posted' then
    raise exception 'La póliza está contabilizada: registra una corrección o reversión, no la borres.';
  end if;
  if length(btrim(coalesce(p_reason, ''))) < 10 then
    raise exception 'El motivo de cancelación debe tener al menos 10 caracteres.';
  end if;
  delete from public.accounting_proposals where id = v.id;
  insert into public.accounting_activity(organization_id, legal_entity_id, entity_type, entity_id, operation, payload, actor_id)
  values (v.organization_id, v.legal_entity_id, 'accounting_proposals', v.id::text, 'cancelled',
          jsonb_build_object('reason', left(p_reason, 500), 'source_key', v.source_key), auth.uid());
  return true;
end $$;

revoke all on function public.cancel_collection_proposal(uuid, text) from public, anon;
grant execute on function public.cancel_collection_proposal(uuid, text) to authenticated;


-- ==== 0112_dashboard_pulse_periodo.sql ====
-- 0112 — Pulso de negocio por período: selector y comparativo contra el mes anterior
--
-- Mantiene `dashboard_pulse(uuid,uuid)` como envoltura compatible (portal del dueño) y agrega
-- `dashboard_pulse_periodo(uuid,uuid,text)` con período YYYY-MM opcional.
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

create or replace function public.dashboard_pulse_periodo(
  p_organization_id uuid,
  p_legal_entity_id uuid,
  p_periodo text default null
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
  v_periodo_anterior text;
  v_ventas numeric := 0;
  v_ventas_anterior numeric := 0;
  v_compras_anterior numeric := 0;
  v_resultado_anterior numeric := 0;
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

  -- Período solicitado (YYYY-MM) o el último mes con CFDI de la entidad.
  v_periodo := nullif(btrim(coalesce(p_periodo, '')), '');
  if v_periodo is not null and v_periodo !~ '^[0-9]{4}-[0-9]{2}$' then
    v_periodo := null;
  end if;
  if v_periodo is null then
    select to_char(max(d.issue_date), 'YYYY-MM') into v_periodo
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I';
  end if;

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

    -- Comparativo contra el mes inmediato anterior.
    v_periodo_anterior := to_char((to_date(v_periodo || '-01', 'YYYY-MM-DD') - interval '1 month'), 'YYYY-MM');
    select
      coalesce(sum(case when d.issuer_rfc = v_rfc then d.total_amount else 0 end), 0),
      coalesce(sum(case when d.receiver_rfc = v_rfc then d.total_amount else 0 end), 0)
    into v_ventas_anterior, v_compras_anterior
    from public.cfdi_documents d
    where d.organization_id = p_organization_id
      and d.legal_entity_id = p_legal_entity_id
      and d.cfdi_type = 'I'
      and d.sat_status = 'vigente'
      and to_char(d.issue_date, 'YYYY-MM') = v_periodo_anterior;
    v_resultado_anterior := v_ventas_anterior - v_compras_anterior;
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


  -- Serie mensual para el gráfico: 6 meses que terminan en el período seleccionado.
  if v_periodo is not null then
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
        and bt.transaction_date >= (to_date(v_periodo || '-01', 'YYYY-MM-DD') - interval '5 months')::date
        and bt.transaction_date < (to_date(v_periodo || '-01', 'YYYY-MM-DD') + interval '1 month')::date
      group by 1
    ) s;
  end if;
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
      'resultado', v_resultado, 'fuente', 'cfdi',
      'anterior', jsonb_build_object(
        'periodo', v_periodo_anterior,
        'ventas', v_ventas_anterior,
        'compras', v_compras_anterior,
        'resultado', v_resultado_anterior
      )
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


-- Envoltura compatible para el portal del dueño y consumidores existentes.
create or replace function public.dashboard_pulse(
  p_organization_id uuid,
  p_legal_entity_id uuid
) returns jsonb
language sql
stable
security invoker
set search_path = public, pg_catalog
as $$
  select public.dashboard_pulse_periodo($1, $2, null::text);
$$;

comment on function public.dashboard_pulse_periodo(uuid, uuid, text) is
  'Pulso de negocio por período YYYY-MM: bancos, CxC/CxP, resultado, comparativo del mes anterior, alertas y serie.';
comment on function public.dashboard_pulse(uuid, uuid) is
  'Envoltura de dashboard_pulse_periodo con el último período con CFDI.';

-- ==== 0113_client_profiles.sql ====
-- 0113 — Alta de clientes del despacho (fase 1)
-- Ficha extendida separada de legal_entities para no cargar la tabla base.

create table if not exists public.client_profiles (
  legal_entity_id uuid primary key references public.legal_entities(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  commercial_name text,
  contact_name text,
  contact_email text,
  contact_phone text,
  postal_code text,
  street text,
  colony text,
  municipality text,
  state text,
  economic_activity text,
  operations_start date,
  accounting_start date,
  payroll boolean not null default false,
  inventory boolean not null default false,
  services jsonb not null default '[]'::jsonb,
  notes text,
  status text not null default 'incomplete' check (status in ('incomplete','active')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.client_profiles enable row level security;
revoke all on public.client_profiles from public, anon, authenticated;
grant select on public.client_profiles to authenticated;
create policy client_profiles_read on public.client_profiles for select to authenticated
  using (public.has_org_role(organization_id, array['owner','admin','accountant','auditor','viewer']));

create or replace function public.save_client_profile(p_entity uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare
  v_org uuid;
  v_services jsonb;
  v_status text;
  v_result public.client_profiles%rowtype;
begin
  select organization_id into v_org from public.legal_entities where id=p_entity;
  if v_org is null then raise exception 'Cliente no encontrado'; end if;
  if not coalesce(public.has_org_role(v_org, array['owner','admin','accountant']), false) then
    raise exception 'Sólo owner, admin o accountant pueden configurar clientes';
  end if;

  v_services := case when jsonb_typeof(p_payload->'services')='array' then p_payload->'services' else '[]'::jsonb end;
  v_status := case when p_payload->>'status'='active' then 'active' else 'incomplete' end;

  insert into public.client_profiles(
    legal_entity_id, organization_id, commercial_name, contact_name, contact_email, contact_phone,
    postal_code, street, colony, municipality, state, economic_activity, operations_start, accounting_start,
    payroll, inventory, services, notes, status, created_by
  ) values (
    p_entity, v_org,
    nullif(btrim(p_payload->>'commercial_name'),''),
    nullif(btrim(p_payload->>'contact_name'),''),
    nullif(btrim(p_payload->>'contact_email'),''),
    nullif(btrim(p_payload->>'contact_phone'),''),
    nullif(btrim(p_payload->>'postal_code'),''),
    nullif(btrim(p_payload->>'street'),''),
    nullif(btrim(p_payload->>'colony'),''),
    nullif(btrim(p_payload->>'municipality'),''),
    nullif(btrim(p_payload->>'state'),''),
    nullif(btrim(p_payload->>'economic_activity'),''),
    nullif(p_payload->>'operations_start','')::date,
    nullif(p_payload->>'accounting_start','')::date,
    coalesce((p_payload->>'payroll')::boolean,false),
    coalesce((p_payload->>'inventory')::boolean,false),
    v_services,
    nullif(btrim(p_payload->>'notes'),''),
    v_status,
    auth.uid()
  )
  on conflict (legal_entity_id) do update set
    commercial_name=excluded.commercial_name,
    contact_name=excluded.contact_name,
    contact_email=excluded.contact_email,
    contact_phone=excluded.contact_phone,
    postal_code=excluded.postal_code,
    street=excluded.street,
    colony=excluded.colony,
    municipality=excluded.municipality,
    state=excluded.state,
    economic_activity=excluded.economic_activity,
    operations_start=excluded.operations_start,
    accounting_start=excluded.accounting_start,
    payroll=excluded.payroll,
    inventory=excluded.inventory,
    services=excluded.services,
    notes=excluded.notes,
    status=excluded.status,
    updated_at=now()
  returning * into v_result;

  return jsonb_build_object(
    'legal_entity_id', v_result.legal_entity_id,
    'status', v_result.status,
    'updated_at', v_result.updated_at
  );
end $$;
revoke all on function public.save_client_profile(uuid, jsonb) from public, anon;
grant execute on function public.save_client_profile(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';


-- ==== 0114_client_config.sql ====
-- 0114 — Configuración posterior del cliente: PAC, SAT y banco

alter table public.client_profiles add column if not exists pac_provider text;
alter table public.client_profiles add column if not exists pac_authorization_ref text;
alter table public.client_profiles add column if not exists sat_notes text;

create or replace function public.save_client_profile(p_entity uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_catalog as $$
declare
  v_org uuid;
  v_services jsonb;
  v_status text;
  v_result public.client_profiles%rowtype;
begin
  select organization_id into v_org from public.legal_entities where id=p_entity;
  if v_org is null then raise exception 'Cliente no encontrado'; end if;
  if not coalesce(public.has_org_role(v_org, array['owner','admin','accountant']), false) then
    raise exception 'Sólo owner, admin o accountant pueden configurar clientes';
  end if;
  v_services := case when jsonb_typeof(p_payload->'services')='array' then p_payload->'services' else '[]'::jsonb end;
  v_status := case when p_payload->>'status'='active' then 'active' else 'incomplete' end;
  insert into public.client_profiles(
    legal_entity_id, organization_id, commercial_name, contact_name, contact_email, contact_phone,
    postal_code, street, colony, municipality, state, economic_activity, operations_start, accounting_start,
    payroll, inventory, services, notes, status, created_by, pac_provider, pac_authorization_ref, sat_notes
  ) values (
    p_entity, v_org,
    nullif(btrim(p_payload->>'commercial_name'),''), nullif(btrim(p_payload->>'contact_name'),''),
    nullif(btrim(p_payload->>'contact_email'),''), nullif(btrim(p_payload->>'contact_phone'),''),
    nullif(btrim(p_payload->>'postal_code'),''), nullif(btrim(p_payload->>'street'),''),
    nullif(btrim(p_payload->>'colony'),''), nullif(btrim(p_payload->>'municipality'),''),
    nullif(btrim(p_payload->>'state'),''), nullif(btrim(p_payload->>'economic_activity'),''),
    nullif(p_payload->>'operations_start','')::date, nullif(p_payload->>'accounting_start','')::date,
    coalesce((p_payload->>'payroll')::boolean,false), coalesce((p_payload->>'inventory')::boolean,false),
    v_services, nullif(btrim(p_payload->>'notes'),''), v_status, auth.uid(),
    nullif(btrim(p_payload->>'pac_provider'),''), nullif(btrim(p_payload->>'pac_authorization_ref'),''),
    nullif(btrim(p_payload->>'sat_notes'),'')
  )
  on conflict (legal_entity_id) do update set
    commercial_name=excluded.commercial_name, contact_name=excluded.contact_name,
    contact_email=excluded.contact_email, contact_phone=excluded.contact_phone,
    postal_code=excluded.postal_code, street=excluded.street, colony=excluded.colony,
    municipality=excluded.municipality, state=excluded.state, economic_activity=excluded.economic_activity,
    operations_start=excluded.operations_start, accounting_start=excluded.accounting_start,
    payroll=excluded.payroll, inventory=excluded.inventory, services=excluded.services,
    notes=excluded.notes, status=excluded.status, pac_provider=excluded.pac_provider,
    pac_authorization_ref=excluded.pac_authorization_ref, sat_notes=excluded.sat_notes, updated_at=now()
  returning * into v_result;
  return jsonb_build_object('legal_entity_id',v_result.legal_entity_id,'status',v_result.status,'updated_at',v_result.updated_at);
end $$;
revoke all on function public.save_client_profile(uuid,jsonb) from public,anon;
grant execute on function public.save_client_profile(uuid,jsonb) to authenticated;

create or replace function public.create_client_bank_account(p_entity uuid,p_bank_name text,p_account_number text,p_clabe text,p_currency text default 'MXN')
returns uuid language plpgsql security definer set search_path=public,pg_catalog as $$
declare v_org uuid; v_id uuid; v_clabe text; v_account text; v_bank text;
begin
  select organization_id into v_org from public.legal_entities where id=p_entity;
  if v_org is null then raise exception 'Cliente no encontrado'; end if;
  if not coalesce(public.has_org_role(v_org,array['owner','admin','accountant','treasury']),false) then
    raise exception 'Sin permiso para agregar cuentas bancarias';
  end if;
  v_bank := btrim(coalesce(p_bank_name,''));
  v_account := btrim(coalesce(p_account_number,''));
  v_clabe := nullif(btrim(coalesce(p_clabe,'')),'');
  if length(v_bank) < 2 then raise exception 'Captura el banco'; end if;
  if length(v_account) < 4 then raise exception 'Captura la cuenta'; end if;
  if v_clabe is not null and v_clabe !~ '^[0-9]{18}$' then raise exception 'La CLABE debe tener 18 dígitos'; end if;
  select id into v_id from public.bank_accounts
    where organization_id=v_org and legal_entity_id=p_entity and is_active=true
      and (clabe is not distinct from v_clabe and v_clabe is not null or account_number=v_account)
    limit 1;
  if found then return v_id; end if;
  insert into public.bank_accounts(organization_id,legal_entity_id,bank_name,account_number,clabe,currency,current_balance,is_active)
  values(v_org,p_entity,v_bank,v_account,v_clabe,coalesce(nullif(p_currency,''),'MXN'),0,true) returning id into v_id;
  return v_id;
end $$;
revoke all on function public.create_client_bank_account(uuid,text,text,text,text) from public,anon;
grant execute on function public.create_client_bank_account(uuid,text,text,text,text) to authenticated;

notify pgrst,'reload schema';


-- ==== 0115_inventory_valuation_method.sql ====
-- 0115 — Método de valuación por producto
-- Permite que cada SKU use promedio ponderado, PEPS o UEPS.

alter table public.inventory_products
  add column if not exists valuation_method text not null default 'promedio'
  check (valuation_method in ('promedio', 'peps', 'ueps'));
notify pgrst, 'reload schema';


-- ==== 0116_fixed_assets.sql ====
-- 0116 — Activos fijos y depreciación

create table if not exists public.fixed_assets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  name text not null,
  description text,
  category text,
  acquisition_date date not null,
  cost numeric(19,2) not null check (cost >= 0),
  residual numeric(19,2) not null default 0 check (residual >= 0),
  useful_life_years int not null check (useful_life_years > 0),
  depreciation_method text not null default 'linea_recta'
    check (depreciation_method in ('linea_recta','suma_anios','saldo_decreciente')),
  expense_account_id uuid references public.chart_of_accounts(id) on delete restrict,
  accumulated_account_id uuid references public.chart_of_accounts(id) on delete restrict,
  asset_account_id uuid references public.chart_of_accounts(id) on delete restrict,
  status text not null default 'activo' check (status in ('activo','baja')),
  disposal_date date,
  disposal_amount numeric(19,2),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (residual <= cost),
  foreign key (organization_id, legal_entity_id)
    references public.legal_entities(organization_id, id) on delete cascade,
  unique (organization_id, legal_entity_id, id)
);
create index if not exists fixed_assets_org_entity_idx on public.fixed_assets(organization_id, legal_entity_id);

create table if not exists public.fixed_asset_depreciations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  asset_id uuid not null references public.fixed_assets(id) on delete cascade,
  periodo date not null,
  depreciation numeric(19,2) not null check (depreciation >= 0),
  accumulated numeric(19,2) not null check (accumulated >= 0),
  book_value numeric(19,2) not null check (book_value >= 0),
  proposal_id uuid references public.accounting_proposals(id) on delete set null,
  created_at timestamptz not null default now(),
  check (extract(day from periodo) = 1),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade,
  unique (asset_id, periodo)
);
create index if not exists fixed_asset_depreciations_period_idx on public.fixed_asset_depreciations(organization_id, legal_entity_id, periodo);

alter table public.fixed_assets enable row level security;
alter table public.fixed_asset_depreciations enable row level security;

drop policy if exists fixed_assets_select_member on public.fixed_assets;
create policy fixed_assets_select_member on public.fixed_assets for select using (public.is_org_member(organization_id));
drop policy if exists fixed_assets_write_role on public.fixed_assets;
create policy fixed_assets_write_role on public.fixed_assets for all using (public.has_org_role(organization_id, array['owner','admin','accountant'])) with check (public.has_org_role(organization_id, array['owner','admin','accountant']));

drop policy if exists fixed_asset_depreciations_select_member on public.fixed_asset_depreciations;
create policy fixed_asset_depreciations_select_member on public.fixed_asset_depreciations for select using (public.is_org_member(organization_id));
drop policy if exists fixed_asset_depreciations_write_role on public.fixed_asset_depreciations;
create policy fixed_asset_depreciations_write_role on public.fixed_asset_depreciations for all using (public.has_org_role(organization_id, array['owner','admin','accountant'])) with check (public.has_org_role(organization_id, array['owner','admin','accountant']));

grant select, insert, update, delete on public.fixed_assets to authenticated;
grant select, insert, update, delete on public.fixed_asset_depreciations to authenticated;

drop trigger if exists fixed_assets_touch_updated on public.fixed_assets;
create trigger fixed_assets_touch_updated before update on public.fixed_assets for each row execute function public.touch_updated_at();

notify pgrst, 'reload schema';


-- ==== 0117_journal_templates.sql ====
-- 0117 — Plantillas de pólizas recurrentes

create table if not exists public.journal_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  name text not null,
  concept text not null,
  frequency text not null default 'monthly' check (frequency in ('monthly','quarterly','annual')),
  day_of_month int not null default 1 check (day_of_month between 1 and 28),
  start_date date not null,
  end_date date,
  status text not null default 'active' check (status in ('active','paused')),
  lines jsonb not null,
  last_generated_period date,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(lines) = 'array'),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade,
  unique (organization_id, legal_entity_id, id)
);
create index if not exists journal_templates_entity_idx on public.journal_templates(organization_id, legal_entity_id, status);

alter table public.journal_templates enable row level security;
drop policy if exists journal_templates_select_member on public.journal_templates;
create policy journal_templates_select_member on public.journal_templates for select using (public.is_org_member(organization_id));
drop policy if exists journal_templates_write_role on public.journal_templates;
create policy journal_templates_write_role on public.journal_templates for all using (public.has_org_role(organization_id, array['owner','admin','accountant'])) with check (public.has_org_role(organization_id, array['owner','admin','accountant']));
grant select, insert, update, delete on public.journal_templates to authenticated;
drop trigger if exists journal_templates_touch_updated on public.journal_templates;
create trigger journal_templates_touch_updated before update on public.journal_templates for each row execute function public.touch_updated_at();
notify pgrst, 'reload schema';


-- ==== 0118_audit_append_only.sql ====
-- 0118 — Auditoría append-only real

create or replace function public.audit_events_immutable()
returns trigger language plpgsql as $$
begin
  raise exception 'audit_events es append-only: no se permite UPDATE ni DELETE';
end $$;

drop trigger if exists audit_events_immutable on public.audit_events;
create trigger audit_events_immutable
before update or delete on public.audit_events
for each row execute function public.audit_events_immutable();

alter table public.audit_events force row level security;

revoke update, delete, truncate, references, trigger on public.audit_events from anon, authenticated, service_role;

notify pgrst, 'reload schema';


-- ==== 0119_foreign_documents.sql ====
-- 0119 — Documentos extranjeros manuales (sin CFDI)

create table if not exists public.foreign_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  legal_entity_id uuid not null,
  kind text not null check (kind in ('payable','receivable')),
  counterparty_name text not null,
  country text,
  tax_id text,
  document_number text,
  issue_date date not null,
  due_date date,
  currency char(3) not null check (currency <> 'MXN'),
  amount_foreign numeric(19,2) not null check (amount_foreign > 0),
  exchange_rate numeric(19,6) not null check (exchange_rate > 0),
  amount_mxn numeric(19,2) not null check (amount_mxn > 0),
  status text not null default 'open' check (status in ('open','paid','cancelled')),
  notes text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, legal_entity_id) references public.legal_entities(organization_id, id) on delete cascade
);
create index if not exists foreign_documents_entity_idx on public.foreign_documents(organization_id, legal_entity_id, kind, status);
alter table public.foreign_documents enable row level security;
drop policy if exists foreign_documents_select_member on public.foreign_documents;
create policy foreign_documents_select_member on public.foreign_documents for select using (public.is_org_member(organization_id));
drop policy if exists foreign_documents_write_role on public.foreign_documents;
create policy foreign_documents_write_role on public.foreign_documents for all using (public.has_org_role(organization_id, array['owner','admin','accountant','treasury'])) with check (public.has_org_role(organization_id, array['owner','admin','accountant','treasury']));
grant select, insert, update, delete on public.foreign_documents to authenticated;
drop trigger if exists foreign_documents_touch_updated on public.foreign_documents;
create trigger foreign_documents_touch_updated before update on public.foreign_documents for each row execute function public.touch_updated_at();
notify pgrst, 'reload schema';


-- ==== 0120_foreign_documents_storage.sql ====
-- 0120 — Archivo original de documentos extranjeros

alter table public.foreign_documents add column if not exists storage_path text;
alter table public.foreign_documents add column if not exists file_name text;
alter table public.foreign_documents add column if not exists mime_type text;
alter table public.foreign_documents add column if not exists file_size bigint;
alter table public.foreign_documents add column if not exists file_hash text;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('foreign-documents','foreign-documents',false,15728640,array['application/pdf','image/png','image/jpeg','image/webp'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;

drop policy if exists foreign_files_read on storage.objects;
create policy foreign_files_read on storage.objects for select to authenticated
using(bucket_id='foreign-documents' and exists(
  select 1 from public.legal_entities e
  where e.organization_id::text=(storage.foldername(name))[1]
    and e.id::text=(storage.foldername(name))[2]
    and public.has_org_role(e.organization_id,array['owner','admin','accountant','treasury','auditor'])
));

drop policy if exists foreign_files_insert on storage.objects;
create policy foreign_files_insert on storage.objects for insert to authenticated
with check(bucket_id='foreign-documents' and exists(
  select 1 from public.legal_entities e
  where e.organization_id::text=(storage.foldername(name))[1]
    and e.id::text=(storage.foldername(name))[2]
    and public.has_org_role(e.organization_id,array['owner','admin','accountant','treasury'])
));

notify pgrst, 'reload schema';


-- ==== 0121_foreign_documents_proposal.sql ====
-- 0121 — Propuesta contable de documentos extranjeros

alter table public.foreign_documents add column if not exists debit_account_id uuid references public.chart_of_accounts(id) on delete restrict;
alter table public.foreign_documents add column if not exists credit_account_id uuid references public.chart_of_accounts(id) on delete restrict;
alter table public.foreign_documents add column if not exists proposal_id uuid references public.accounting_proposals(id) on delete set null;
create index if not exists foreign_documents_proposal_idx on public.foreign_documents(proposal_id);
notify pgrst, 'reload schema';

