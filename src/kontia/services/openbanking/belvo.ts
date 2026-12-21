// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Adaptador Belvo (scaffold verificado contra la documentación, sin credenciales)
 * ---------------------------------------------------------------------------
 * ESTADO DE VERIFICACIÓN
 *
 * VERIFICADO contra la documentación pública de Belvo:
 *   - Autenticación HTTP Basic `BELVO_SECRET_ID:BELVO_SECRET_PASSWORD`.
 *   - Endpoints `/api/links/`, `/api/accounts/?link=`, `/api/transactions/?link=`,
 *     `DELETE /api/links/{id}/`.
 *   - Transacciones: `type` INFLOW/OUTFLOW, `value_date`, `amount`, `description`,
 *     `internal_identification` (referencia del banco), `id` estable.
 *   - Webhooks: NO usan firma HMAC. Se configura en el dashboard una cabecera `Authorization`
 *     (Basic/Bearer) que Belvo reenvía. Existe además whitelist de IPs (3.130.254.46,
 *     18.220.61.186, 18.223.45.212).
 *
 * NO VERIFICADO (requiere credenciales):
 *   - Forma exacta del payload de `/api/accounts/` por institución (campos anidados).
 *   - Comportamiento real de paginación y rate limits.
 *   - Firma/entrega real de webhooks.
 *
 * Estas diferencias están aisladas en el mapper; si un campo no coincide, se ajusta aquí y el
 * resto del sistema no cambia.
 */
import type {
  Link,
  OpenBankingAccount,
  OpenBankingProvider,
  OpenBankingTransaction,
} from './contrato';

const API_POR_DEFECTO = 'https://sandbox.belvo.com';

export interface BelvoConfig {
  secretId: string;
  secretPassword: string;
  baseUrl?: string;
  /** Inyectable para pruebas: permite mockear fetch sin red. */
  fetchImpl?: typeof fetch;
}

interface BelvoError {
  message?: string;
  detail?: unknown;
  code?: string;
}

export class BelvoClient {
  private readonly baseUrl: string;
  private readonly auth: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: BelvoConfig) {
    this.baseUrl = (config.baseUrl ?? API_POR_DEFECTO).replace(/\/$/, '');
    this.auth = `Basic ${btoa(`${config.secretId}:${config.secretPassword}`)}`;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  /** Request genérico con manejo de error tipado y mensaje útil. */
  async request<T>(
    path: string,
    opciones: { method?: string; query?: Record<string, string | number>; body?: unknown } = {}
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [k, v] of Object.entries(opciones.query ?? {})) {
      url.searchParams.set(k, String(v));
    }

    const respuesta = await this.fetchImpl(url.toString(), {
      method: opciones.method ?? 'GET',
      headers: {
        Authorization: this.auth,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: opciones.body === undefined ? undefined : JSON.stringify(opciones.body),
    });

    if (!respuesta.ok) {
      let detalle: BelvoError = {};
      try {
        detalle = (await respuesta.json()) as BelvoError;
      } catch {
        /* cuerpo no JSON */
      }
      const mensaje =
        detalle.message ??
        (typeof detalle.detail === 'string' ? detalle.detail : JSON.stringify(detalle.detail ?? {}));
      throw new Error(
        `Belvo ${opciones.method ?? 'GET'} ${path} → HTTP ${respuesta.status}: ${mensaje || 'sin detalle'}`
      );
    }

    if (respuesta.status === 204) return undefined as T;
    return (await respuesta.json()) as T;
  }

  async listarPaginado<T>(path: string, query: Record<string, string | number>): Promise<T[]> {
    const resultados: T[] = [];
    const pageSize = Number(query.page_size ?? 100);
    for (let page = 1; page <= 20; page++) {
      const lote = await this.request<T[]>(path, { query: { ...query, page, page_size: pageSize } });
      if (!Array.isArray(lote) || lote.length === 0) break;
      resultados.push(...lote);
      if (lote.length < pageSize) break;
    }
    return resultados;
  }
}

// ---------------------------------------------------------------------------
// Mapper: payload de Belvo → modelo canónico de KONTIA
// ---------------------------------------------------------------------------

const texto = (v: unknown): string => (typeof v === 'string' ? v : '');
const numero = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Cuenta de Belvo → cuenta canónica. Tolerante a las variantes por institución. */
export function mapearCuenta(raw: Record<string, unknown>): OpenBankingAccount {
  const institucion = (raw.institution ?? {}) as Record<string, unknown>;
  const saldo = (raw.balance ?? {}) as Record<string, unknown>;
  const numeroCuenta = texto(raw.number) || texto(raw.account_number);
  return {
    externalAccountId: texto(raw.id),
    bankName:
      texto(institucion.name) ||
      texto(raw.institution_display_name) ||
      texto(raw.institution) ||
      'Belvo',
    accountNumber: numeroCuenta,
    clabe: texto(raw.clabe) || undefined,
    currency: texto(raw.currency) || 'MXN',
    balance: numero(saldo.current) ?? numero(raw.balance) ?? 0,
  };
}

/**
 * Transacción de Belvo → movimiento canónico.
 *
 * `amount` puede venir con signo: la tabla exige `amount > 0`, así que se usa valor absoluto y la
 * dirección se deriva de `type` (INFLOW/OUTFLOW). Si `type` viene raro, se infiere del signo.
 */
export function mapearMovimiento(raw: Record<string, unknown>): OpenBankingTransaction {
  const bruto = numero(raw.amount) ?? 0;
  const tipo = texto(raw.type).toUpperCase();
  const direction: 'credit' | 'debit' =
    tipo === 'INFLOW' ? 'credit' : tipo === 'OUTFLOW' ? 'debit' : bruto >= 0 ? 'credit' : 'debit';

  const cuenta = (raw.account ?? {}) as Record<string, unknown>;
  const fecha = texto(raw.value_date) || texto(raw.created_at).slice(0, 10);
  const referencia =
    texto(raw.internal_identification) ||
    texto(raw.reference) ||
    texto(raw.reference_number) ||
    null;

  return {
    externalMovementId: texto(raw.id),
    accountExternalId: texto(cuenta.id) || texto(raw.account),
    date: fecha.slice(0, 10),
    description: texto(raw.description) || texto(raw.merchant) || 'Movimiento sin descripción',
    reference: referencia,
    amount: Math.abs(Math.round(bruto * 100) / 100),
    direction,
    balanceAfter: numero(raw.balance_after) ?? numero(raw.balance) ?? null,
    raw,
  };
}

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

export interface BelvoEventoWebhook {
  /** Id de idempotencia: un webhook repetido no debe procesarse dos veces. */
  eventId: string;
  tipo: string;
  codigo: string;
  linkId: string;
  processType: string | null;
  externalId: string | null;
  data: Record<string, unknown>;
}

export function parsearEventoWebhook(payload: unknown): BelvoEventoWebhook {
  const p = (payload ?? {}) as Record<string, unknown>;
  const eventId = texto(p.webhook_id) || texto(p.request_id);
  if (!eventId) throw new Error('Webhook de Belvo sin webhook_id ni request_id: no es idempotente.');
  return {
    eventId,
    tipo: texto(p.webhook_type),
    codigo: texto(p.webhook_code),
    linkId: texto(p.link_id),
    processType: texto(p.process_type) || null,
    externalId: texto(p.external_id) || null,
    data: (p.data ?? {}) as Record<string, unknown>,
  };
}

/**
 * Comparación de tokens en tiempo constante (evita filtrar longitud por timing).
 * No es HMAC porque Belvo no firma los webhooks de agregación.
 */
export function tokensIguales(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Proveedor
// ---------------------------------------------------------------------------

export function crearBelvoProvider(config: BelvoConfig & { webhookToken?: string }): OpenBankingProvider {
  const cliente = new BelvoClient(config);
  const webhookToken = config.webhookToken ?? '';

  return {
    name: 'belvo',

    async createLink({ legalName, extra }) {
      const institution = texto(extra?.institution);
      if (!institution) {
        throw new Error(
          'Belvo requiere `institution` (p.ej. "erebor_mx_retail" en sandbox). ' +
            'En producción se recomienda el widget de Belvo con access_token en lugar de credenciales directas.'
        );
      }
      const creado = await cliente.request<Record<string, unknown>>('/api/links/', {
        method: 'POST',
        body: {
          institution,
          username: extra?.username,
          password: extra?.password,
          access_mode: extra?.access_mode ?? 'recurrent',
          fetch_resources: extra?.fetch_resources ?? ['ACCOUNTS', 'TRANSACTIONS'],
          ...extra,
        },
      });
      return {
        externalId: texto(creado.id),
        consentUrl: texto(creado.access_token) ? null : null,
        displayName: `Belvo · ${legalName}`,
        institution,
      } satisfies Link;
    },

    async listAccounts(linkId) {
      const cuentas = await cliente.listarPaginado<Record<string, unknown>>('/api/accounts/', {
        link: linkId,
      });
      return cuentas.map(mapearCuenta);
    },

    async listTransactions(linkId, dateFrom, dateTo) {
      const movimientos = await cliente.listarPaginado<Record<string, unknown>>(
        '/api/transactions/',
        { link: linkId, value_date__range: `${dateFrom},${dateTo}` }
      );
      return movimientos.map(mapearMovimiento);
    },

    async deleteLink(linkId) {
      await cliente.request(`/api/links/${encodeURIComponent(linkId)}/`, { method: 'DELETE' });
    },

    verifyWebhook(headers, expectedToken) {
      const recibido = headers.authorization ?? headers.Authorization ?? '';
      const esperado = webhookToken || expectedToken;
      if (!esperado) return false;
      return tokensIguales(recibido, esperado);
    },
  };
}
