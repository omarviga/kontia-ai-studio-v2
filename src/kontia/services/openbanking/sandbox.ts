// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Adaptador sandbox (implementa el contrato de Open Banking)
 * ---------------------------------------------------------------------------
 * DETERMINISTA: misma entidad + mismo día → mismos movimientos e identificadores. Sin eso no se
 * puede probar la idempotencia de la sincronización y el candado sería decorativo.
 *
 * Este adaptador es el que hace que el pipeline sea verificable hoy, sin credenciales de Belvo.
 */
import type {
  Link,
  OpenBankingAccount,
  OpenBankingProvider,
  OpenBankingTransaction,
} from './contrato';

/** Fecha ISO desplazada N días respecto de hoy. */
function haceDias(dias: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - dias);
  return d.toISOString().slice(0, 10);
}

export const sandboxProvider: OpenBankingProvider = {
  name: 'sandbox',

  async createLink({ rfc, legalName }) {
    return {
      externalId: `sbx-${rfc.toLowerCase()}`,
      consentUrl: null,
      displayName: `Sandbox · ${legalName}`,
      institution: 'sandbox_demo_bank',
    } satisfies Link;
  },

  async listAccounts(linkId) {
    const sufijo = linkId.replace(/^sbx-/, '').slice(0, 6).toUpperCase();
    return [
      {
        externalAccountId: `sbx-acc-${sufijo}-01`,
        bankName: 'Sandbox Demo Bank',
        accountNumber: `SBX-${sufijo}-0001`,
        clabe: `0121800${sufijo.padEnd(11, '0').slice(0, 11)}`,
        currency: 'MXN',
        balance: 184_500.75,
      },
      {
        externalAccountId: `sbx-acc-${sufijo}-02`,
        bankName: 'Sandbox Demo Bank',
        accountNumber: `SBX-${sufijo}-0002`,
        currency: 'MXN',
        balance: 42_310.4,
      },
    ] satisfies OpenBankingAccount[];
  },

  async listTransactions(linkId, desde, hasta) {
    const sufijo = linkId.replace(/^sbx-/, '').slice(0, 6).toUpperCase();
    const movimientos: OpenBankingTransaction[] = [
      {
        externalMovementId: `sbx-mov-${sufijo}-01`,
        accountExternalId: `sbx-acc-${sufijo}-01`,
        date: haceDias(2),
        description: 'TRANSFERENCIA RECIBIDA SPEI',
        reference: 'SBX-REF-1001',
        amount: 116_000,
        direction: 'credit',
        balanceAfter: 184_500.75,
        raw: { sandbox: true, concepto: 'Cobranza de factura' },
      },
      {
        externalMovementId: `sbx-mov-${sufijo}-02`,
        accountExternalId: `sbx-acc-${sufijo}-01`,
        date: haceDias(3),
        description: 'PAGO PROVEEDOR PMO1512118A2',
        reference: 'SBX-REF-1002',
        amount: 58_000,
        direction: 'debit',
        balanceAfter: 68_500.75,
        raw: { sandbox: true, concepto: 'Pago a proveedor' },
      },
      {
        externalMovementId: `sbx-mov-${sufijo}-03`,
        accountExternalId: `sbx-acc-${sufijo}-01`,
        date: haceDias(5),
        description: 'COMISION POR TRANSFERENCIA',
        reference: 'SBX-CM-03',
        amount: 125.5,
        direction: 'debit',
        raw: { sandbox: true, concepto: 'Comisión bancaria' },
      },
      {
        externalMovementId: `sbx-mov-${sufijo}-04`,
        accountExternalId: `sbx-acc-${sufijo}-01`,
        date: haceDias(8),
        description: 'DEPOSITO EFECTIVO SUCURSAL',
        reference: 'SBX-DEP-04',
        amount: 9_800,
        direction: 'credit',
        raw: { sandbox: true, concepto: 'Depósito' },
      },
      {
        externalMovementId: `sbx-mov-${sufijo}-05`,
        accountExternalId: `sbx-acc-${sufijo}-02`,
        date: haceDias(2),
        description: 'TRANSFERENCIA ENTRE CUENTAS PROPIAS',
        reference: 'SBX-REF-1003',
        amount: 15_000,
        direction: 'debit',
        balanceAfter: 42_310.4,
        raw: { sandbox: true, concepto: 'Traspaso interno' },
      },
      {
        externalMovementId: `sbx-mov-${sufijo}-06`,
        accountExternalId: `sbx-acc-${sufijo}-02`,
        date: haceDias(6),
        description: 'IVA ACREDITABLE PAGO CFE',
        reference: 'SBX-REF-1004',
        amount: 3_200,
        direction: 'debit',
        raw: { sandbox: true, concepto: 'Servicios' },
      },
    ];
    return movimientos.filter((m) => m.date >= desde && m.date <= hasta);
  },

  async deleteLink() {
    // En sandbox no hay recurso remoto: el estado local es la autoridad.
  },

  verifyWebhook(headers, expectedToken) {
    if (!expectedToken) return false;
    return (headers.authorization ?? '') === `Bearer ${expectedToken}`;
  },
};
