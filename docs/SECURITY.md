# Modelo de seguridad — KONTIA AI Studio v2

## 1. Confianza y control de acceso

- **Autenticación**: Supabase Auth (JWT), con soporte de MFA en el flujo de
  login (`MfaChallengePage`).
- **Autorización**: membresías por organización (`memberships` con roles
  owner/admin/accountant/treasury/…) + Row Level Security en Postgres.
- **Backend**: los handlers SAT reciben el Bearer token del usuario, crean un
  cliente Supabase con él y verifican membresía activa antes de operar. La
  service_role se usa exclusivamente para bitácora, alertas y evidencia
  inmutable, nunca con datos de usuarios sin filtro.
- **Fail-closed central** (`src/server.ts`): sin configuración de
  autenticación, `/api/sat/*` responde 503. Ningún handler "sigue sin
  autenticar". Los 7 handlers legacy aún contienen su guard interno heredado
  (defensa en profundidad pendiente de unificar en `envConfig.ts`).

## 2. Cifrado

- Credenciales SAT (CIEC): master key de 32 bytes (`KONTIA_MASTER_KEY`) →
  HKDF-SHA256 con info por entidad → AES-256-GCM. La implementación coincide
  con la de Deno (`supabase/functions/_shared/crypto.ts`) y Python.
- Rotación soportada por versión (`KONTIA_MASTER_KEY_VERSION`) con la
  anterior viva durante la transición.
- La contraseña CIEC vive sólo en memoria del servidor durante el login y se
  descarta al autenticar; nunca se registra ni persiste.

## 3. Superficie HTTP

- Rate limiting: 60 req/min por IP sobre `/api/sat/*` (ventana fija, en
  memoria — ver limitaciones en OPERATIONS.md §3).
- Cron: autenticación por secreto compartido con comparación
  tiempo-constante y soporte de rotación (`LOVABLE_CRON_SECRET(_PREVIOUS)`).
- Cache-Control: no-store en todas las respuestas de API.

## 4. Concesiones documentadas (riesgos aceptados)

| Riesgo | Motivo | Mitigación |
| --- | --- | --- |
| `rejectUnauthorized: false` hacia el SAT (`satCiec.ts`) | El SAT no envía certificados intermedios (incumple RFC 5280) | Módulo aislado, sólo hosts `*.sat.gob.mx`; riesgo MITM limitado a la sesión CIEC del propio contribuyente |
| Ciphers `DEFAULT@SECLEVEL=1` hacia el SAT | DH de 1024 bits del SAT | Idem |
| Límite en memoria (una instancia) | Sencillez del piloto | Migrar a Redis antes de escalar (OPERATIONS.md §3) |
| Sin WAF / cabeceras CSP estrictas | Pendiente del plan de endurecimiento | Añadir en el proveedor de hosting |

## 5. Divulgación responsable

Reportar vulnerabilidades al canal privado del propietario del repositorio
(actualizar con un correo de seguridad antes de vender a clientes). No abrir
issues públicos para detalles explotables. Compromiso de respuesta: 5 días
hábiles.

## 6. Reglas para contribuidores

1. Ningún secreto en el repo: usar `.env.local` y el panel de secretos
   (`.env.example` es la lista canónica).
2. Todo endpoint nuevo bajo `/api/*` debe: usar `envConfig.ts` para leer
   entorno, validar sesión y membresía, aplicar rate limit si dispara
   llamadas externas, y responder `Cache-Control: no-store`.
3. Nunca loguear tokens, contraseñas CIEC, cookies del SAT ni valores de
   secretos.
4. Los cambios de esquema pasan por Lovable (`AGENTS.md`): no editar a mano
   `supabase/migrations/` ni `drizzle/`.
