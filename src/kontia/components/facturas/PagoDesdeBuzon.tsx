/**
 * KONTIA — Cobro de una factura emitida desde el buzón
 * ---------------------------------------------------------------------------
 * Encargo 2026-12-10: el contador registra el pago sin salir de /facturas.
 *
 * No duplica la lógica de Cartera/Cobranza: usa la MISMA RPC
 * `record_pue_receipt` (que valida saldo, período abierto y evidencia bancaria
 * en el servidor) y las mismas tablas. Un pago registrado aquí aparece en
 * Cartera porque ambas leen `payment_collections` / `portfolio_invoices`.
 *
 * Solo aplica a facturas emitidas PUE en MXN, que es lo que la RPC acepta.
 */
import { useEffect, useRef, useState } from 'react';
import { Loader2, Wallet, AlertTriangle, Check } from 'lucide-react';
import { Button } from '@/kontia/components/ui/button';
import { getSupabase } from '@/kontia/lib/supabase';
import { generarUuid } from '@/kontia/lib/uuid';
import { requestDeadline } from '@/kontia/services/requestDeadline';
import { useAuth } from '@/kontia/contexts/AuthContext';

interface Banco { id: string; transaction_date: string; description: string; amount: number }
interface Cuenta { id: string; code: string; name: string; account_type: string }
interface EstadoCobro {
  applied_cents: number | string;
  total_cents?: number | string;
  precision_supported: boolean;
}

const money = (n: number) => new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n);
const field = 'h-9 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-sm';

export function PagoDesdeBuzon({
  cfdiId,
  uuid,
  total,
  moneda,
  paymentMethod,
  onRegistrado,
}: {
  cfdiId: string;
  uuid: string;
  total: number;
  moneda: string;
  paymentMethod: string | null;
  onRegistrado?: () => void;
}) {
  const { activeOrganization, activeLegalEntity } = useAuth();
  const organizationId = activeOrganization?.id ?? '';
  const legalEntityId = activeLegalEntity?.id ?? '';
  const [bancos, setBancos] = useState<Banco[]>([]);
  const [cuentas, setCuentas] = useState<Cuenta[]>([]);
  const [estado, setEstado] = useState<EstadoCobro | null>(null);
  const [banco, setBanco] = useState('');
  const [cuentaBancos, setCuentaBancos] = useState('');
  const [cuentaClientes, setCuentaClientes] = useState('');
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const key = useRef(generarUuid());

  const pue = (paymentMethod ?? '').toUpperCase() === 'PUE';
  const mxn = (moneda || 'MXN').toUpperCase() === 'MXN';

  useEffect(() => {
    let vivo = true;
    setCargando(true);
    setError('');
    void (async () => {
      try {
        const sb = getSupabase();
        const [bancosRes, cuentasRes, carteraRes] = await requestDeadline(
          () => Promise.all([
            sb.from('bank_transactions')
              .select('id,transaction_date,description,amount,bank_accounts!inner(currency)')
              .eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId)
              .eq('transaction_type', 'credit').eq('status', 'pending')
              .eq('bank_accounts.currency', 'MXN')
              .order('transaction_date', { ascending: false }).limit(200),
            sb.from('chart_of_accounts')
              .select('id,code:account_code,name:account_name,account_type')
              .eq('organization_id', organizationId).eq('legal_entity_id', legalEntityId)
              .eq('is_active', true).in('account_type', ['asset', 'liability'])
              .order('account_code').limit(500),
            sb.rpc('portfolio_invoices', { p_entity: legalEntityId, p_direction: 'issued' }),
          ]),
          { timeoutMs: 20000, timeoutMessage: 'No respondió el cobro a tiempo. Reintenta.' },
        );
        for (const r of [bancosRes, cuentasRes, carteraRes]) if (r.error) throw new Error(r.error.message);
        if (!vivo) return;
        setBancos((bancosRes.data ?? []) as Banco[]);
        setCuentas((cuentasRes.data ?? []) as Cuenta[]);
        const fila = ((carteraRes.data ?? []) as Array<{ id: string } & EstadoCobro>).find((f) => f.id === cfdiId);
        setEstado(fila ?? null);
      } catch (e) {
        if (vivo) setError(e instanceof Error ? e.message : 'No se pudo cargar el cobro.');
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => { vivo = false; };
  }, [organizationId, legalEntityId, cfdiId]);

  const cobrado = Number(estado?.applied_cents ?? 0);
  const saldo = Math.max(0, total - cobrado);

  async function confirmar() {
    setGuardando(true); setError(''); setOk('');
    try {
      const { error: err } = await requestDeadline(
        () => Promise.resolve(getSupabase().rpc('record_pue_receipt', {
          p_invoice: cfdiId, p_bank: banco, p_key: key.current,
          p_bank_account: cuentaBancos, p_customer_account: cuentaClientes,
        })),
        { timeoutMs: 30000, timeoutMessage: 'La operación sigue sin respuesta. Reintenta sin cambiar los datos; no se duplica.' },
      );
      if (err) throw new Error(err.message);
      key.current = generarUuid();
      setOk('Pago confirmado: cartera actualizada una sola vez. La propuesta contable queda pendiente de aprobación.');
      onRegistrado?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo registrar el pago.');
    } finally {
      setGuardando(false);
    }
  }

  if (cargando) {
    return <p className="flex items-center gap-2 font-body-sm text-on-surface-variant"><Loader2 className="h-4 w-4 animate-spin" /> Cargando cobro…</p>;
  }

  if (!pue || !mxn) {
    return (
      <p className="font-body-sm text-on-surface-variant">
        {!mxn
          ? `La factura está en ${moneda}. El registro de pago directo solo aplica a MXN.`
          : 'El registro directo solo aplica a facturas PUE. Para PPD usa el flujo de cobranza (cuenta de anticipos).'}
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 font-body-sm">
        <Wallet className="h-4 w-4 text-on-surface-variant" />
        <span>Total <strong>{money(total)}</strong></span>
        <span className="text-on-surface-variant">·</span>
        <span>Cobrado <strong>{money(cobrado)}</strong></span>
        <span className="text-on-surface-variant">·</span>
        <span>Saldo <strong className={saldo > 0 ? 'text-warning' : 'text-success'}>{money(saldo)}</strong></span>
      </div>

      {saldo === 0 ? (
        <p className="flex items-center gap-2 font-body-sm text-success"><Check className="h-4 w-4" /> Esta factura ya está liquidada.</p>
      ) : (
        <>
          <label className="block font-label-xs">Entrada bancaria por el total
            <select className={field} value={banco} onChange={(e) => setBanco(e.target.value)}>
              <option value="">Selecciona evidencia bancaria</option>
              {bancos.filter((b) => Math.abs(Number(b.amount) - saldo) < 0.01).map((b) => (
                <option key={b.id} value={b.id}>{b.transaction_date} · {b.description} · {money(Number(b.amount))}</option>
              ))}
            </select>
          </label>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block font-label-xs">Cuenta contable de bancos
              <select className={field} value={cuentaBancos} onChange={(e) => setCuentaBancos(e.target.value)}>
                <option value="">Selecciona la cuenta</option>
                {cuentas.filter((c) => c.account_type === 'asset').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </select>
            </label>
            <label className="block font-label-xs">Cuenta contable de clientes
              <select className={field} value={cuentaClientes} onChange={(e) => setCuentaClientes(e.target.value)}>
                <option value="">Selecciona la cuenta</option>
                {cuentas.filter((c) => c.account_type === 'asset').map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
              </select>
            </label>
          </div>
          {bancos.filter((b) => Math.abs(Number(b.amount) - saldo) < 0.01).length === 0 && (
            <p className="flex items-start gap-2 font-body-sm text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              No hay entradas bancarias por {money(saldo)} pendientes en MXN. Importa el extracto desde Conciliación; no se crean movimientos ficticios.
            </p>
          )}
          <Button
            variant="primary"
            disabled={guardando || !banco || !cuentaBancos || !cuentaClientes || cuentaBancos === cuentaClientes}
            onClick={confirmar}
          >
            {guardando ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : null}
            Confirmar pago y preparar póliza
          </Button>
          <p className="font-body-xs text-on-surface-variant">
            La RPC valida saldo, período abierto y evidencia bancaria. Reintentar con la misma clave no duplica el pago.
          </p>
        </>
      )}

      {error && <p role="alert" className="flex items-start gap-2 font-body-sm text-error"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}</p>}
      {ok && <p role="status" className="rounded-lg bg-success-container/40 p-2 font-body-sm text-success">{ok}</p>}
    </div>
  );
}
