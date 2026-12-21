/**
 * KONTIA — Open Banking: contrato de proveedor
 * ---------------------------------------------------------------------------
 * POR QUÉ EXISTE
 *
 * El pipeline (consentimiento → cuentas → movimientos → conciliación) no debe depender de un
 * proveedor. El sandbox cumple este contrato hoy; Belvo lo cumple en `belvo.ts`. El código de
 * negocio (`openBankingService`) sólo conoce este archivo.
 *
 * LO QUE EL CONTRATO GARANTIZA
 *
 *  - `listTransactions` devuelve montos en VALOR ABSOLUTO y la dirección por separado. El signo
 *    es responsabilidad del proveedor, no de la conciliación (la tabla exige `amount > 0`).
 *  - `externalId` de cuenta y de movimiento son estables entre sincronizaciones. Si cambian, la
 *    deduplicación por hash falla y los movimientos se duplican.
 *  - `verifyWebhook` verifica la autenticación del emisor. La forma (HMAC, Basic, Bearer) es
 *    decisión del proveedor.
 */

export type NombreProveedorOpenBanking = 'sandbox' | 'belvo';

export interface Link {
  /** Identificador del consentimiento en el proveedor. */
  externalId: string;
  /** URL del widget/consentimiento cuando el flujo lo requiere (null en sandbox). */
  consentUrl: string | null;
  displayName: string;
  institution?: string | null;
}

export interface OpenBankingAccount {
  externalAccountId: string;
  bankName: string;
  accountNumber: string;
  clabe?: string;
  currency: string;
  balance: number;
}

export interface OpenBankingTransaction {
  /** Identificador estable del movimiento en el proveedor. */
  externalMovementId: string;
  accountExternalId: string;
  /** Fecha contable del movimiento (YYYY-MM-DD). */
  date: string;
  description: string;
  /** Referencia bancaria si el proveedor la expone (Belvo: `internal_identification`). */
  reference?: string | null;
  /** Importe en valor absoluto. */
  amount: number;
  direction: 'credit' | 'debit';
  balanceAfter?: number | null;
  /** Payload original para auditoría y para el hash crudo. */
  raw: Record<string, unknown>;
}

export interface OpenBankingProvider {
  name: NombreProveedorOpenBanking;

  /** Crea el consentimiento (link). En producción suele devolver `consentUrl`. */
  createLink(input: {
    legalEntityId: string;
    rfc: string;
    legalName: string;
    /** Datos específicos del proveedor (institution, credenciales de sandbox, etc.). */
    extra?: Record<string, unknown>;
  }): Promise<Link>;

  listAccounts(linkId: string): Promise<OpenBankingAccount[]>;

  listTransactions(
    linkId: string,
    dateFrom: string,
    dateTo: string
  ): Promise<OpenBankingTransaction[]>;

  /** Revoca el consentimiento. Debe ser idempotente. */
  deleteLink(linkId: string): Promise<void>;

  /**
   * Verifica que el webhook provenga del proveedor.
   *
   * Belvo NO firma con HMAC los webhooks de agregación: permite configurar en su dashboard una
   * cabecera `Authorization` (Basic/Bearer) que él reenvía. Por eso el contrato recibe las
   * cabeceras y el token esperado, en lugar de asumir un algoritmo.
   */
  verifyWebhook(headers: Record<string, string | undefined>, expectedToken: string): boolean;
}
