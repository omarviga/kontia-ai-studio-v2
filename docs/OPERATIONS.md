# Runbook de operación — KONTIA AI Studio v2

Guía para operar la aplicación en producción. Público: la persona/equipo que
hace despliegues y atiende incidentes. Última revisión: derivada de la
auditoría de producción de diciembre de 2026.

## 1. Arquitectura en una página

- **Frontend/SSR**: TanStack Start (React 19, Vite 8, nitro). Entry point del
  servidor: `src/server.ts`, que despacha manualmente las APIs bajo
  `/api/sat/*` y delega el resto al SSR.
- **Autenticación y datos**: Supabase (Auth con MFA, Postgres con RLS por
  `organizations`/`memberships`, Storage para evidencia).
- **Lógica de negocio**: `src/kontia/services/*` (170+ servicios contables y
  fiscales: CFDI, 69-B, nómina, IMSS, DIOT, Anexo 24, conciliación bancaria).
- **Cifrado de credenciales SAT**: `KONTIA_MASTER_KEY` (32 bytes) → HKDF por
  entidad → AES-256-GCM (`src/kontia/server/cryptoCredenciales.ts`).
- **Tareas programadas**: verificadores 69-B/CFDI/REP/pre-cierre con tres
  modos: temporizador interno, cron externo (`/api/sat/*/cron`, secreto
  `LOVABLE_CRON_SECRET`) y disparo manual.

## 2. Variables de entorno

Ver `.env.example` (documentado). Reglas:

1. **Fail-closed desde `src/server.ts`**: sin `SUPABASE_URL` + clave pública,
   TODA la API `/api/sat/*` responde 503. Es intencional: antes varios
   handlers seguían operando sin autenticar.
2. La service_role key y la master key viven SOLO en el servidor.
3. Antes de cada despliegue se puede ejecutar la auditoría de entorno con
   `auditarEntornoProduccion()` (`src/kontia/server/envConfig.ts`): devuelve
   errores/advertencias sin exponer valores.

## 3. Despliegue

### Opción A — Hosting de Lovable (recomendado hoy)

El repo está conectado a Lovable (ver `AGENTS.md`). Ventaja: el gateway de IA
(`/api/agent`) y los secretos ya operan. Límite: los flujos que hoy viven en
middlewares de desarrollo (`/api/contabilidad`, CIEC) no corren ahí como
producción; revisar §6.

### Opción B — Despliegue propio (Node dedicado)

```sh
npm install && npm run build && node .output/server/index.mjs
```

Requisitos:

- Node 22+.
- Una sola instancia o sticky-sessions: los schedulers y el limitador de
  peticiones viven en memoria (`Map`). Si se escala horizontal, mover ambos a
  Redis/Upstash ANTES de añadir réplicas.
- Secretos inyectados por el proveedor, nunca en el repo.

### No soportado sin cambios

- **Serverless/edge (Cloudflare Workers puro)**: `setInterval`, `Map` en
  memoria y `node:https` con ciphers del SAT no operan igual. El build nitro
  apunta a cloudflare, pero el runtime elegido debe validarse antes de
  venderlo a clientes.

## 4. Tareas programadas (cron)

Programar desde el proveedor (Lovable cron, GitHub Actions, cron-job.org…):

```
POST https://<dominio>/api/sat/69b-scheduler/cron
POST https://<dominio>/api/sat/cfdi-monitor/cron
POST https://<dominio>/api/sat/rep-monitor/cron
POST https://<dominio>/api/sat/pre-cierre/cron
POST https://<dominio>/api/sat/certificados-monitor/cron
Authorization: Bearer <LOVABLE_CRON_SECRET>
```

- Rotación del secreto: poner el nuevo en `LOVABLE_CRON_SECRET` y el anterior
  en `LOVABLE_CRON_SECRET_PREVIOUS`; retirarlo cuando ya no lleguen llamadas.
- Los endpoints `/run` y `/config` exigen sesión de usuario con rol de
  gestión (owner/admin/accountant/treasury).

## 5. Copias de seguridad y recuperación

- **Postgres**: activar Point-in-Time Recovery en Supabase (retención ≥ 7
  días para piloto comercial, 30 recomendado).
- **Storage** (evidencia contable, acuses): export programado a otro bucket o
  región.
- Probar la restauración una vez por trimestre en un proyecto staging.

## 6. Limitaciones conocidas (2026-12)

| Limitación | Detalle | Mitigación |
| --- | --- | --- |
| APIs contables dev-only | `accountingApi.ts` se monta como middleware de `vite dev` y no está registrado; la página de Contabilidad Electrónica llama a `/api/contabilidad` que no existe en producción | Migrar a rutas de servidor de TanStack Start (ver plan) |
| CIEC igual | `satCiecPlugin` no está conectado en `vite.config.ts` | Migrar a endpoint de servidor con límites y auditoría |
| Asistente IA externo | `/api/agent` lo provee el gateway de Lovable; en despliegue propio no existe | Implementarlo o mantener hosting Lovable |
| `express` fantasma | `accountingApi.ts` importa `express` sin declararlo en `package.json` | Al migrar a rutas nativas desaparece |
| TLS del SAT | `rejectUnauthorized: false` en `satCiec.ts` (el SAT no publica intermedios); riesgo MITM acotado a ese módulo | Documentado en SECURITY.md; no cambiar sin probar contra el SAT |

## 7. Monitoreo y señales de alerta

- Tabla `monitoring_job_runs` (bitácora de jobs) y `record_monitoring_alert`
  (alertas 69-B). Revisar a diario en operación.
- Log del servidor: buscar `[server] Petición a /api/sat rechazada` (indica
  configuración de entorno rota, crítica).
- HTTP 429 crecientes: revisar abuso o clientes con bucles.

## 8. Respuesta a incidentes

1. **Fuga de service_role o master key**: rotar en Supabase/Lovable YA;
   recifrar credenciales con la nueva master key
   (`src/kontia/server/rotacionMasterKey.ts`); revisar `monitoring_job_runs`.
2. **Credenciales CIEC comprometidas**: avisar al cliente para cambiar
   contraseña en el SAT; las sesiones en memoria expiran solas (TTL 10 min).
3. **Costos de IA**: si el gateway lo permite, fijar límites mensuales por
   organización; revisar factura semanalmente.

## 9. Checklist previo a aceptar un cliente de pago

- [ ] CI verde (lint + pruebas + build).
- [ ] Auditoría de entorno sin errores.
- [ ] PITR activo y restauración probada.
- [ ] Cron externos programados y con secreto rotado del valor por defecto.
- [ ] Aviso de privacidad publicado y datos del responsable actualizados.
