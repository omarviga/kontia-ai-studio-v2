/**
 * KONTIA — Alta de cuenta bancaria con saldo inicial
 * ---------------------------------------------------------------------------
 * La configuración de saldos es el primer paso de una entidad nueva: sin cuenta
 * bancaria y su saldo no hay conciliación posible. Este formulario crea la cuenta
 * (`bank_accounts`) con su saldo inicial (`current_balance`).
 */
import { useState } from 'react';
import { getSupabase } from '../lib/supabase';
import { Button } from './ui/button';
import { Alert } from './ui/alert';

export function CuentaBancariaForm({ organizationId, legalEntityId, onDone }: { organizationId: string; legalEntityId: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const banco = String(form.get('banco') ?? '').trim();
    const cuenta = String(form.get('cuenta') ?? '').trim();
    const clabe = String(form.get('clabe') ?? '').trim();
    const moneda = String(form.get('moneda') ?? 'MXN');
    const saldoTexto = String(form.get('saldo') ?? '0').trim();
    if (!banco || !cuenta) { setError('Banco y número de cuenta son obligatorios.'); return; }
    if (!/^\d+(\.\d{1,2})?$/.test(saldoTexto)) { setError('El saldo inicial debe ser un importe con hasta dos decimales.'); return; }
    setBusy(true); setError('');
    try {
      const { error: insertError } = await getSupabase().from('bank_accounts').insert({
        organization_id: organizationId,
        legal_entity_id: legalEntityId,
        bank_name: banco,
        account_number: cuenta,
        clabe: clabe || null,
        currency: moneda,
        current_balance: Number(saldoTexto),
        is_active: true,
      });
      if (insertError) throw insertError;
      setOpen(false);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear la cuenta.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return <Button variant="primary" size="sm" onClick={() => setOpen(true)}>+ Nueva cuenta bancaria</Button>;
  }

  const field = 'w-full rounded-lg border border-outline-variant bg-white p-2 text-sm';
  return (
    <form className="space-y-3 rounded-xl border border-outline-variant bg-surface-container-lowest p-4" onSubmit={save}>
      <h3 className="font-semibold">Nueva cuenta bancaria</h3>
      <p className="text-xs text-on-surface-variant">El saldo inicial es el del estado de cuenta a la fecha de corte. Sin él la conciliación arranca descuadrada.</p>
      {error && <Alert tone="danger" title="No se pudo crear">{error}</Alert>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Banco<input required name="banco" className={field} placeholder="BBVA / Banorte / Santander" /></label>
        <label className="text-sm">Número de cuenta<input required name="cuenta" className={field} placeholder="0123456789" /></label>
        <label className="text-sm">CLABE (opcional)<input name="clabe" className={field} placeholder="18 dígitos" maxLength={18} /></label>
        <label className="text-sm">Moneda<select name="moneda" className={field} defaultValue="MXN"><option value="MXN">MXN</option><option value="USD">USD</option></select></label>
        <label className="text-sm">Saldo inicial<input required name="saldo" className={field} inputMode="decimal" placeholder="0.00" defaultValue="0.00" /></label>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" size="sm" disabled={busy}>{busy ? 'Guardando…' : 'Crear cuenta'}</Button>
        <Button variant="secondary" size="sm" type="button" onClick={() => setOpen(false)} disabled={busy}>Cancelar</Button>
      </div>
    </form>
  );
}
