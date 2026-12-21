# Pendientes

- [x] Revisar idempotencia y operaciones destructivas de los ocho lotes.
- [x] Crear respaldo previo del esquema `public`.
- [x] Incorporar al plan la regla de una fila por empresa y la doble proyección DFN.
- [ ] Recuperar la migración inicial que crea `sat_credentials`, `sat_extraction_jobs`, `sat_consultas` y `risk_scores` (esperando archivo del usuario).
- [ ] Confirmar borrado restringido frente a cascada para las proyecciones DFN (pregunta abierta).
- [ ] Aplicar el esquema inicial y los ocho lotes en orden.
- [ ] Ejecutar la auditoría 1.0 y ajustar la migración de Fase 1 con resultados reales.
- [ ] Fase 1: unificar importación y DFN, con pruebas.
- [ ] Conseguir XML reales anonimizados de varios PAC (requisito para Fase 2).
- [ ] Fase 2: parser canónico, enrutador y persistencia transaccional.
- [ ] Fase 3: trabajos por lotes, reintentos acotados y validación SAT/69-B.
