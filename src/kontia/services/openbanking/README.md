# Open Banking — estado del adaptador Belvo

**Contrato:** `contrato.ts` · **Sandbox:** `sandbox.ts` · **Belvo:** `belvo.ts` ·
**Registry:** `registry.ts` · **Hash:** `hash.ts`

`openBankingService.ts` sólo conoce el contrato. Cambiar de sandbox a Belvo no toca la
conciliación ni la pantalla.

## Cómo activar Belvo

```bash
# .env.local (NUNCA en el repositorio)
KONTIA_OPENBANKING_PROVIDER=belvo
BELVO_SECRET_ID=...
BELVO_SECRET_PASSWORD=...
BELVO_API_URL=https://sandbox.belvo.com      # producción: https://api.belvo.com
BELVO_WEBHOOK_TOKEN=Bearer <token>           # el mismo que configures en el dashboard de Belvo
```

Sin `BELVO_SECRET_ID` / `BELVO_SECRET_PASSWORD`, el registry **falla con un mensaje explícito**
en lugar de intentar una conexión imposible. El sandbox es el valor por omisión: el pipeline
funciona hoy sin credenciales.

## Verificado contra la documentación pública

| Punto | Estado | Fuente |
| --- | --- | --- |
| Autenticación HTTP Basic `secret_id:secret_password` | ✅ verificado | doc de Belvo (curl con `-u`) |
| `POST /api/links/` | ✅ verificado | doc de webhooks (creación de link) |
| `GET /api/accounts/?link=` | ✅ verificado | doc de webhooks, ejemplos curl |
| `GET /api/transactions/?link=&value_date__range=` | ✅ verificado | doc de webhooks, ejemplos curl |
| `DELETE /api/links/{id}/` | ✅ verificado | belvo-python (`Resource.delete`) |
| `type` INFLOW/OUTFLOW | ✅ verificado | doc de webhooks |
| `internal_identification` como referencia bancaria | ✅ verificado | doc de webhooks (campos monitoreados) |
| Webhooks **sin firma HMAC**: se configura `Authorization` Basic/Bearer | ✅ verificado | doc de webhooks de agregación |
| IPs de salida de webhooks (`3.130.254.46`, `18.220.61.186`, `18.223.45.212`) | ✅ verificado | doc de webhooks |

## No verificado (requiere credenciales)

| Punto | Riesgo | Cómo se mitiga |
| --- | --- | --- |
| Forma exacta del payload de `accounts` por institución (campos anidados) | El mapper podría no leer saldo/número | Mapper **tolerante** (`number`/`account_number`, `balance.current`/`balance`, `institution.name`/`institution`). Ajustar en `mapearCuenta` cuando llegue el primer payload real. |
| `balance_after` en transacciones | Belvo no lo garantiza | Se mapea a `null` y la columna ya es nullable. No se inventa. |
| Paginación real y rate limits | Cortes en sincronizaciones grandes | `listarPaginado` pide `page_size=100` y hasta 20 páginas; se ajustará con la respuesta real. |
| Entrega/autenticación real de webhooks | Se podría rechazar un webhook legítimo | `verifyWebhook` compara el token configurado en tiempo constante; además se documenta la whitelist de IPs. |
| MFA / segundo factor del banco | Link incompleto | El flujo de producción recomendado es el **widget** de Belvo (`access_token`), no credenciales directas. `createLink` acepta `extra` para ese flujo. |

## El punto crítico: `content_hash`

El hash que evita duplicados vive en **un solo lugar** (`hash.ts`) y se calcula sobre campos
canónicos:

```
id externo | fecha | dirección | importe (2 decimales) | referencia | descripción normalizada
```

No incluye campos volátiles (timestamps de creación, payload crudo, orden). Probado en
`test:open-banking`:

- mismo movimiento con payload crudo distinto → **mismo hash**;
- cambiar importe, fecha, dirección o referencia → **hash distinto**;
- mayúsculas/acentos/espacios en la descripción → **mismo hash** (normalización).

Sin esta estabilidad, cambiar de proveedor (o una nueva versión de su API) duplicaría movimientos
en la re-sincronización.

## Webhooks: lo que NO hay

No hay firma HMAC. Belvo permite configurar en su dashboard una cabecera `Authorization`
(Basic o Bearer) que reenvía en cada webhook. Por eso `verifyWebhook(headers, expectedToken)`
compara esa cabecera, no un HMAC. Se recomienda además:

1. Configurar el token en el dashboard (no dejarlo vacío).
2. Whitelist de las IPs de Belvo si el endpoint es público.
3. Idempotencia por `webhook_id` (`parsearEventoWebhook().eventId`), porque Belvo reintenta hasta
   5 veces.

## Pruebas

```bash
npm run test:open-banking
```

Incluye:

- contrato del sandbox (determinismo, cuentas, movimientos, revocación);
- **mapper** con fixtures de la documentación (INFLOW/OUTFLOW, referencia, balance ausente);
- **hash canónico** (estabilidad y sensibilidad);
- **webhooks** (idempotencia, token correcto/incorrecto/ausente);
- **cliente HTTP** con `fetch` mockeado (URL, Basic auth, manejo de error 502);
- ciclo real contra Supabase con el sandbox (conectar → sincronizar → revocar), con limpieza.

No se ejecuta ninguna llamada de red a Belvo: el scaffold compila y se prueba sin credenciales.
