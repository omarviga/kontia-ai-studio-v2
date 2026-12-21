# Plan: procesamiento de XML en 3 fases

## Fase 0 – Preparar y verificar el esquema real

### Estado comprobado
- La base de Lovable Cloud no tiene tablas en `public`; el respaldo `pg_dump --schema-only --schema=public` se completó antes de cualquier cambio.
- Los ocho lotes `db/kontia/batch_01.sql` … `batch_08.sql` sí definen el esquema trasladado, pero todavía no se han aplicado.
- No hay datos productivos en esta instancia que requieran backfill. Si después se importan datos del proyecto anterior, las comprobaciones de duplicados vuelven a ser obligatorias antes de crear unicidades.
- Los lotes no son completamente idempotentes de forma aislada: contienen `CREATE POLICY`/`CREATE TRIGGER` sin `IF NOT EXISTS` y algunas semillas sin `ON CONFLICT`. Cada lote se aplicará una sola vez mediante el historial de migraciones y dentro de una transacción; un error revierte el lote completo. No se reejecutará manualmente un lote ya aplicado.
- El primer intento no cambió la base: se revirtió porque el paquete no contiene la creación de `sat_credentials`. La migración 0003 da por existentes `sat_credentials`, `sat_extraction_jobs`, `sat_consultas` y `risk_scores`, y ninguno de los ocho lotes las crea.

### 0.1 Completar el paquete inicial — bloqueo actual
- Conseguir la migración 0001 o un respaldo del esquema original que defina las cuatro tablas SAT anteriores, con columnas, índices, FK y RLS.
- No inventar esas definiciones: contienen credenciales CIEC/FIEL y afectan la seguridad.
- Incorporar ese esquema inicial antes de `batch_01` y conservar el orden original de las 215 migraciones.

### 0.2 Aplicar el esquema trasladado
- Aplicar el esquema inicial recuperado y después los ocho lotes en orden.
- Sustituir cambios internos de tipo que puedan resolverse desde la creación inicial. Ya se preparó esa equivalencia para `sat_reglas_retencion.tasa`: crearla directamente como `numeric(12,10)` en vez de crearla como `numeric(8,6)` y modificarla después. El intento quedó revertido y no hay cambios aplicados.
- Extraer las sentencias sobre `storage.buckets`: esos buckets se crearán con las herramientas de almacenamiento, no dentro de migraciones. Las políticas de `storage.objects` permanecen en las migraciones.
- Si un lote falla, registrar el error, corregir la causa y volver a intentarlo; la transacción evita estados parciales.

### 1.0 Auditoría posterior a los lotes, previa a Fase 1
Ejecutar los cinco bloques de auditoría contra la base real:
1. Inventario de tablas CFDI/DFN, organizaciones, membresías, clasificación y trabajos de ingesta.
2. Columnas de `cfdi_documents`, `fiscal_documents`, `cfdi_conceptos` y `cfdi_ingestion_jobs`.
3. PK, unicidades, FK e índices, incluidos los UUID globales y los índices por organización/empresa.
4. RLS, políticas, cantidad de filas y duplicados por organización y empresa.
5. Veredicto automático de las 13 decisiones de Fase 1.

Decisiones adicionales que cierra esta auditoría:
- Confirmar si `cfdi_status_checks` sería redundante con `cfdi_documents.sat_status`, `sat_validation`, `sat_status_checked_at` e `is_69b_risk`.
- Verificar y, si falta, crear un índice de membresías que empiece por `user_id` y continúe con `organization_id` y `status`; el índice actual conocido empieza por `organization_id` y no basta para todas las comprobaciones RLS.
- Confirmar nombres reales: `cfdi_documents` usa `organization_id` y `fiscal_documents` usa `tenant_id`; ambos representan la organización.

## Regla cerrada: emisor y receptor de la misma organización
Un CFDI entre dos empresas de la misma organización se guarda como **una fila por empresa** en `cfdi_documents` y una proyección DFN por empresa en `fiscal_documents`.
- Unicidad de `cfdi_documents`: `(organization_id, legal_entity_id, uuid)`.
- Unicidad de `fiscal_documents`: `(tenant_id, legal_entity_id, uuid_cfdi)`.
- Cada fila conserva su propio estado, clasificación SAT y tratamiento contable: ingreso para la emisora y gasto para la receptora.
- La relación DFN es 1:1 por fila de empresa, no por UUID global: índice único sobre `fiscal_documents.cfdi_document_id`.
- Regla propuesta para el borrado: `ON DELETE RESTRICT` mientras exista la proyección; la cancelación se registra por empresa y no borra automáticamente el registro de la contraparte. Pendiente de confirmación antes de escribir la migración.

## Fase 1 – Unificar
Objetivo: una fuente canónica por empresa y un Buzón alimentado por importaciones reales.

### Esquema — migración `fiscal_documents_link_cfdi`
- `fiscal_documents`: añadir `cfdi_document_id uuid null references cfdi_documents(id) on delete restrict` y completar la FK de `legal_entity_id` a `legal_entities(id)`.
- Quitar la unicidad global de `fiscal_documents.uuid_cfdi` y la de `cfdi_documents.uuid`; crear las unicidades por organización, empresa y UUID definidas arriba.
- Crear índice único de `fiscal_documents(cfdi_document_id)` e índice `(tenant_id, legal_entity_id, issue_date desc)`.
- Mantener RLS y grants; reforzar los índices usados por las políticas de membresía.

### Código
- `invoiceImport.ts`: guardar en `cfdi_documents` y proyectar el DFN con el identificador creado.
- Nuevo `services/xml/proyectarDfn.ts`: derivar la fila de `fiscal_documents` sin volver a parsear.
- Si emisor y receptor pertenecen a empresas distintas de la misma organización, crear dos registros canónicos y dos proyecciones, con dirección/submódulo ingreso y gasto respectivamente.
- `BandejaInteligentePage`: usar el importador real con organización y empresa activas; eliminar `XML_DEMO` y `tenantId: 'demo'`; listar mediante `bandejaDfnService`.
- Compartir un solo resultado de parseo en Facturas.

### Pruebas
- Importar en Facturas crea una fila canónica y una DFN enlazada para la empresa activa.
- Reimportar el mismo UUID en la misma empresa no duplica.
- El mismo UUID puede existir en dos organizaciones y en dos empresas de una misma organización.
- **Un CFDI entre dos empresas de la misma organización crea dos DFN, una por `legal_entity_id`, con submódulos distintos.**
- La eliminación restringida no borra la proyección de la contraparte.
- Navegador: subir XML en Facturas y comprobar que aparece en el Buzón con la sesión y organización reales.

## Fase 2 – Robustez

### Persistencia transaccional
- Función `public.guardar_dfn(p_tenant uuid, p_entity uuid, p_payload jsonb) returns uuid`, `security invoker`.
- En una sola transacción: upsert del documento y reemplazo en bloque de sus seis tablas hijas mediante `jsonb_to_recordset`.
- Si cualquier hijo falla, no queda documento ni estado parcial; `grant execute` solo a `authenticated` y RLS vigente.

### Parser canónico — requisito de entrada
- **No iniciar el refactor sin fixtures reales anonimizados de varios PAC.** Incluir CFDI 3.3/4.0, tipos I/E/P/N/T y complementos Pagos 2.0, Nómina 1.2 y Carta Porte.
- `services/xml/cfdiCanonico.ts`: basado en `cfdiXml.parsearCfdiXml`, devuelve el modelo canónico con timbre y complementos.
- Los otros seis parsers conservan sus firmas públicas como adaptadores del modelo canónico.
- Pruebas de paridad antes/después por adaptador y fixture.

### Enrutamiento por `TipoDeComprobante`
- I/E → `cfdi_documents` + DFN; P → REP; N → Nómina; T → Carta Porte.
- Si I/E tiene emisor y receptor internos, aplicar la doble proyección por empresa definida en Fase 0.
- Facturas deja de rechazar P/N/T y muestra el resumen por destino.

### Pruebas
- Un hijo inválido en `guardar_dfn` no deja ninguna fila.
- Un fixture por tipo llega al destino correcto.
- Paridad de todos los adaptadores con XML reales de PAC.

## Fase 3 – Volumen

### Esquema
- `cfdi_ingestion_jobs`: `status` (`queued/processing/done/failed`), `total`, `processed`, `failed`, `storage_path`, `error_log`, `attempts`, `max_retries`, `updated_at`.
- Reintentos acotados: al superar `max_retries`, el trabajo queda en `failed` terminal; no hay ciclos infinitos.
- `cfdi_ingestion_items`: detalle por archivo, UUID, estado y error.
- Índices por organización y fecha; bucket privado `cfdi-uploads` y realtime para avance.
- Crear `cfdi_status_checks` solo si la auditoría 1.0 demuestra que el historial no es redundante con los campos existentes de `cfdi_documents`.

### Servidor y UI
- Subida del ZIP a almacenamiento, procesamiento por lotes y reanudación idempotente.
- Descargas SAT por el mismo pipeline cuando se trasladen sus funciones y credenciales.
- Validación SAT/69-B en segundo plano por evento, sin encuestas frecuentes.
- Pantalla con avance en vivo, errores por archivo y reintento controlado.

### Pruebas
- ZIP de 1 000 XML: completa sin duplicados y `processed = total`.
- Interrupción y reanudación sin repetir documentos.
- Un error persistente termina en `failed` al agotar `max_retries`.
- Cancelado/69-B se refleja en la ficha.

## Orden y dependencias
```text
Recuperar esquema SAT inicial → aplicar lotes → auditoría 1.0 → Fase 1
→ fixtures reales + Fase 2 → Fase 3
```
- Bloqueo actual: falta la creación original de cuatro tablas SAT.
- Dependencia de Fase 2: XML reales anonimizados de varios PAC.
- Dependencias de Fase 3: credenciales/servicio SAT para descargas y validación.
