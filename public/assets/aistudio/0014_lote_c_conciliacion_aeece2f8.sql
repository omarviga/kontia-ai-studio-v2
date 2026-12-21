-- ============================================================================
-- KONTIA — Migración 0014: Lote C — diferencia de conciliación
-- ----------------------------------------------------------------------------
-- Aplicar después de 0013. Idempotente.
--
-- ESTADO VERIFICADO ANTES DE TOCAR
--
--   reconciliation_sessions   filas = 0
--   CHECK existentes          sólo el de `status`
--   No existe código que pueble la tabla (verificado en `src`)
--
-- POR QUÉ ESTE DEFAULT ES PELIGROSO
--
-- `difference` es el importe que revela si una conciliación cuadra:
--
--     difference = bank_statement_balance - ledger_balance
--
-- Con `DEFAULT 0`, un motor de conciliación que **falle al calcularla** guarda 0
-- sin error — y `0` se lee como **"cuadra perfectamente"**. El default convierte
-- el fallo más grave posible de un motor de conciliación (no detectar una
-- descuadre) en una confirmación de que todo está bien.
--
-- Y como `difference` es NOT NULL, el default era el ÚNICO camino por el que
-- podía quedar en 0 sin que nadie lo escribiera: no había forma de distinguir
-- "calculé 0" de "no calculé".
--
-- EL FIX
--
-- Quitar el default. El motor debe escribir la diferencia explícitamente; si la
-- olvida, PostgreSQL rechaza el insert con `23502` en lugar de guardar un 0 que
-- afirma algo falso.
alter table public.reconciliation_sessions alter column difference drop default;

comment on column public.reconciliation_sessions.difference is
    'Diferencia entre el saldo del estado de cuenta y el saldo contable. '
    'NOT NULL sin default: un 0 por defecto se lee como "cuadra perfectamente" y '
    'ocultaría un fallo de cálculo del motor de conciliación.';


-- ============================================================================
-- MEJORA DETECTADA, NO APLICADA AQUÍ (decisión explícita)
-- ============================================================================
-- No existe ninguna restricción que garantice la coherencia aritmética:
--
--     difference = bank_statement_balance - ledger_balance
--
-- Un CHECK así sería la protección más fuerte posible —haría imposible guardar
-- una diferencia incoherente, no sólo improbable—, pero NO se añade en esta
-- migración por dos razones:
--
--   1. Los saldos son `numeric` sin precisión declarada en la consulta. Un CHECK
--      de igualdad exacta puede fallar por redondeo en importes con más de 2
--      decimales. Haría falta fijar primero la precisión de las tres columnas.
--
--   2. Quien implemente el motor necesita decidir si `difference` es
--      `statement - ledger` o el valor absoluto. Un CHECK impone una convención
--      antes de que esa decisión exista.
--
-- Queda registrado como mejora pendiente del lote C para cuando se implemente el
-- motor, que es cuando la convención puede fijarse con conocimiento de causa.
-- Ver `docs/AUDITORIA-DEFAULTS.md`.


-- ============================================================================
-- Candado del lote
-- ============================================================================
-- `reconciliation_sessions.difference` queda fuera de
-- `_schema_default_allowlist`. Si alguien vuelve a añadirle un default,
-- `schema_audit_defaults()` lo reporta como pendiente INESPERADO y
-- `npm run verify:defaults` falla.


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Sin default y sigue NOT NULL:
--   select column_name, is_nullable, column_default
--     from information_schema.columns
--    where table_schema='public' and table_name='reconciliation_sessions'
--      and column_name='difference';
--   -- Esperado: is_nullable='NO', column_default=null.
--
-- 2. Un insert que omita `difference` falla con 23502 en lugar de guardar 0.
--
-- 3. El candado queda en 2 pendientes (sólo los lotes pendientes):
--   select * from public.schema_audit_defaults();
