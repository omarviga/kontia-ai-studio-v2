-- ============================================================================
-- KONTIA — Migración 0010: completar el endurecimiento de cfdi_documents
-- ----------------------------------------------------------------------------
-- Aplicar después de 0009. Idempotente.
--
-- La migración 0009 quitó el DEFAULT de las columnas cuyo valor sólo puede venir
-- del CFDI, pero la prueba de verificación detectó dos que faltaban. Se corrigen
-- aquí, aplicando la misma regla:
--
--   exchange_rate — el parser SIEMPRE lo produce (`TipoCambio`, y 1 cuando el
--                   CFDI no lo trae). Con un DEFAULT de 1.0, un defecto de
--                   mapeo guardaría 1 en lugar del tipo de cambio real, que es
--                   exactamente el tipo de pérdida silenciosa que se corrigió.
--
--   rep_status    — el parser NO lo produce: es un estado del flujo de
--                   conciliación (si el CFDI es PPD y ya se recibió su
--                   complemento de pago). Dejarlo en DEFAULT haría que el
--                   estado inicial fuera una decisión invisible del schema.
--                   Igual que `sat_status`, se escribe EXPLÍCITAMENTE en el
--                   importador, y por eso se le quita el default aquí.
--
--   raw_data      — el importador siempre escribe este JSONB (aunque sea con
--                   claves nulas). Un DEFAULT '{}' sólo serviría para ocultar
--                   que el importador dejó de escribirlo.
--
--   is_69b_risk   — el importador escribe `false` explícitamente (el cruce con
--   reconciled_amount  los listados y la conciliación lo actualizan después).
--                   Con DEFAULT, un cambio accidental del schema alteraría el
--                   estado sin pasar por código revisable.
--
-- PRINCIPIO QUE QUEDA ESTABLECIDO
--
--   En `cfdi_documents`, ninguna columna tiene DEFAULT salvo las que genera la
--   propia base (`id`, `created_at`, `updated_at`). Todo lo demás lo escribe el
--   importador de forma explícita, de modo que un campo que se deje de enviar
--   produce `23502 not_null_violation` en lugar de un valor falso.
alter table public.cfdi_documents alter column exchange_rate drop default;
alter table public.cfdi_documents alter column rep_status drop default;
alter table public.cfdi_documents alter column raw_data drop default;
alter table public.cfdi_documents alter column is_69b_risk drop default;
alter table public.cfdi_documents alter column reconciled_amount drop default;

-- Y se cierra la inconsistencia de nulabilidad: `exchange_rate`, `exportacion` y
-- `rep_status` quedaron NULL-ables aunque el importador SIEMPRE los escribe y su
-- valor existe siempre en un CFDI 4.0 válido. Un esquema donde una columna es a
-- la vez nullable y tiene default permite dos caminos para dejar el dato sin
-- valor (NULL o default), y ninguno es visible. Se vuelven NOT NULL.
--
-- Las demás columnas nullable se dejan como están A PROPÓSITO, porque en el CFDI
-- son genuinamente opcionales: `Serie` y `Folio` pueden no existir, `RegimenFiscal`
-- del emisor puede faltar en comprobantes antiguos, y `MetodoPago` no aplica a
-- notas de crédito ni a complementos de pago.
alter table public.cfdi_documents alter column exchange_rate set not null;
alter table public.cfdi_documents alter column exportacion set not null;
alter table public.cfdi_documents alter column rep_status set not null;


-- ============================================================================
-- Verificación
-- ============================================================================
-- 1. Sólo las columnas generadas por la base conservan default:
--   select column_name, column_default from information_schema.columns
--    where table_schema='public' and table_name='cfdi_documents'
--      and column_default is not null
--    order by column_name;
--   -- Esperado: id, created_at, updated_at.
--
-- 2. Todo lo que el importador debe escribir:
--   select * from public.cfdi_verify_required_columns() where exigida;
