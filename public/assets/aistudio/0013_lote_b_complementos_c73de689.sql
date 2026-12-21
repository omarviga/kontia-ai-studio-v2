-- ============================================================================
-- KONTIA — Migración 0013: Lote B — moneda y tipo de cambio de complementos
-- ----------------------------------------------------------------------------
-- Aplicar después de 0012. Idempotente.
--
-- ESTADO VERIFICADO ANTES DE TOCAR
--
--   payment_complements            filas = 0   constraints CHECK = ninguno
--   payment_complement_documents   filas = 0   constraints CHECK = ninguno
--
-- No existe código que pueble estas tablas (verificado con búsqueda en `src`).
-- Por tanto el cambio no puede romper datos ni procesos: se aplica sobre tablas
-- vacías y sin consumidores.
--
-- POR QUÉ ESTOS DEFAULTS SÍ SON PELIGROSOS
--
-- A diferencia del lote A (donde un CHECK hacía el default inalcanzable y el
-- problema era sólo de higiene), aquí NO hay protección alguna: ni CHECK, ni
-- trigger. El default es alcanzable y guarda un valor con éxito.
--
--   payment_complements.currency                 DEFAULT 'MXN'
--   payment_complement_documents.moneda_dr       DEFAULT 'MXN'
--       El atributo `Moneda` de un complemento de pago es dato del CFDI. Si el
--       parser deja de capturarlo, un complemento en USD se guarda como MXN
--       SIN ERROR. Es exactamente el bug de `cfdi_documents.currency`, que ya
--       se corrigió en la migración 0010.
--
--   payment_complements.tipo_cambio              DEFAULT 1.0
--   payment_complement_documents.tipo_cambio_dr  DEFAULT 1.0
--       El tipo de cambio multiplica el importe. Un `1.0` heredado guarda el
--       importe en pesos mal calculado — y `exchange_rate` de `cfdi_documents`
--       ya se endureció por el mismo motivo.
--
-- POR QUÉ EL TIPO DE CAMBIO NO PUEDE SER NULLABLE
--
-- `tipo_cambio` era NULL-able con default 1.0: el peor de los dos mundos.
-- Permite dos caminos para dejar el dato sin valor (NULL o default) y ninguno es
-- visible. El caso legítimo —un complemento en MXN, donde el tipo de cambio es
-- 1 por definición— lo resuelve el CÓDIGO escribiendo 1 explícitamente, igual
-- que hace `src/services/importService.ts`:
--
--     exchange_rate: num(comprobante, 'TipoCambio') || 1,
--
-- Esa es la corrección: la decisión "vale 1" pertenece al parser, que conoce el
-- contexto del CFDI, no al schema, que no lo conoce.
alter table public.payment_complements alter column currency drop default;
alter table public.payment_complements alter column tipo_cambio drop default;
alter table public.payment_complements alter column tipo_cambio set not null;

alter table public.payment_complement_documents alter column moneda_dr drop default;
alter table public.payment_complement_documents alter column tipo_cambio_dr drop default;
alter table public.payment_complement_documents alter column tipo_cambio_dr set not null;

comment on column public.payment_complements.currency is
    'Moneda del complemento (atributo Moneda del CFDI). Sin default: el parser '
    'debe capturarla. DEFAULT ''MXN'' ocultaba un fallo de captura en pagos en USD.';
comment on column public.payment_complements.tipo_cambio is
    'Tipo de cambio del complemento. NOT NULL sin default: si la moneda es MXN el '
    'parser escribe 1 explícitamente; el schema no decide por él.';
comment on column public.payment_complement_documents.moneda_dr is
    'Moneda del documento relacionado (MonedaDR). Sin default: el parser debe '
    'capturarla. DEFAULT ''MXN'' ocultaba un fallo de captura en pagos en USD.';
comment on column public.payment_complement_documents.tipo_cambio_dr is
    'Tipo de cambio del documento relacionado (TipoCambioDR). NOT NULL sin '
    'default: si la moneda es MXN el parser escribe 1 explícitamente.';


-- ============================================================================
-- Candado del lote
-- ============================================================================
-- Estas cuatro columnas quedan FUERA de `_schema_default_allowlist` a propósito.
-- `schema_audit_defaults()` ya no las reporta porque ya no tienen default; si
-- alguien lo vuelve a añadir, aparecerán como pendiente INESPERADO y
-- `npm run verify:defaults` fallará.
--
-- Regla: en las tablas de complementos de pago, las columnas de moneda y tipo de
-- cambio se escriben SIEMPRE de forma explícita desde el parser.


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Sin defaults y NOT NULL donde corresponde:
--   select table_name, column_name, is_nullable, column_default
--     from information_schema.columns
--    where table_schema='public'
--      and (table_name, column_name) in (
--            ('payment_complements','currency'),
--            ('payment_complements','tipo_cambio'),
--            ('payment_complement_documents','moneda_dr'),
--            ('payment_complement_documents','tipo_cambio_dr'));
--   -- Esperado: column_default = null en las cuatro; is_nullable = 'NO' en las cuatro.
--
-- 2. El candado ya no las reporta:
--   select * from public.schema_audit_defaults();
--   -- Esperado: 3 filas (journal_lines salió en 0012, estas cuatro en 0013).
