import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link2, X } from 'lucide-react';
import {
  correspondenciaActiva,
  vincularCuentaBancaria,
  type VinculoBancario,
} from '@/kontia/services/contabilidad/correspondenciaBancaria';
import {
  listarCuentasCatalogo,
  type CuentaCatalogo,
} from '@/kontia/services/contabilidad/clasificacionAsistidaService';
import { notificarActualizacionBancos } from '@/kontia/hooks/useBankRealtimeSync';

interface VinculoContableModalProps {
  isOpen: boolean;
  onClose: () => void;
  organizationId: string;
  legalEntityId: string;
  bankAccountId: string;
  bankAccountLabel: string;
  onLinked: () => void | Promise<void>;
}

export function VinculoContableModal({
  isOpen,
  onClose,
  organizationId,
  legalEntityId,
  bankAccountId,
  bankAccountLabel,
  onLinked,
}: VinculoContableModalProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cuentasActivo, setCuentasActivo] = useState<CuentaCatalogo[]>([]);
  const [vinculoActual, setVinculoActual] = useState<VinculoBancario | null>(null);
  const [accountId, setAccountId] = useState('');

  const cargar = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [vinculos, catalogo] = await Promise.all([
        correspondenciaActiva(legalEntityId),
        listarCuentasCatalogo(organizationId, legalEntityId),
      ]);
      const actual = vinculos.find((v) => v.bankAccountId === bankAccountId) ?? null;
      const activos = catalogo.filter((c) => c.type === 'asset');
      setVinculoActual(actual);
      setCuentasActivo(activos);
      setAccountId(actual?.accountId ?? '');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [organizationId, legalEntityId, bankAccountId]);

  useEffect(() => {
    if (!isOpen) return;
    void cargar();
  }, [isOpen, cargar]);

  if (!isOpen) return null;

  const guardar = async () => {
    if (!accountId) return;
    setSaving(true);
    setError(null);
    try {
      await vincularCuentaBancaria({
        organizationId,
        legalEntityId,
        bankAccountId,
        accountId,
        motivo: vinculoActual
          ? 'Cambio de correspondencia desde conciliación'
          : 'Vinculación inicial desde conciliación',
        ...(vinculoActual?.id ? { expectedLinkId: vinculoActual.id } : {}),
      });
      notificarActualizacionBancos({
        organizationId,
        legalEntityId,
        bankAccountId,
        motivo: 'vinculo_contable_actualizado',
      });
      await onLinked();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-sm lg:pl-[264px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="vinculo-modal-title"
        className="w-full max-w-lg rounded-2xl bg-surface-container-lowest p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="vinculo-modal-title" className="text-lg font-semibold text-on-surface">
              Vincular cuenta contable
            </h2>
            <p className="mt-1 text-sm text-on-surface-variant">{bankAccountLabel}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-surface-container"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <p className="mt-3 text-sm text-on-surface-variant">
          Selecciona la cuenta de Bancos (activo) que corresponde a esta cuenta bancaria para
          habilitar la conciliación y la generación de pólizas.
        </p>

        {vinculoActual && (
          <p className="mt-3 rounded-lg border border-outline-variant bg-surface-container-low px-3 py-2 text-xs text-on-surface-variant">
            Vínculo vigente: <strong className="text-on-surface">{vinculoActual.accountCode} · {vinculoActual.accountName}</strong> desde {vinculoActual.validFrom}.
          </p>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {error}
          </p>
        )}

        {loading ? (
          <p className="mt-4 text-sm text-on-surface-variant">Cargando cuentas del catálogo…</p>
        ) : (
          <div className="mt-4 space-y-2">
            <label htmlFor="select-cuenta-contable-vinculo" className="block text-xs font-medium text-on-surface-variant">
              Cuenta contable de activo
            </label>
            <select
              id="select-cuenta-contable-vinculo"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              disabled={saving}
              className="h-10 w-full rounded-lg border border-outline-variant bg-surface px-3 text-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="">— Selecciona una cuenta —</option>
              {cuentasActivo.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </select>
            {cuentasActivo.length === 0 && (
              <p className="text-xs text-amber-800">
                No hay cuentas de activo en el catálogo de esta empresa.
              </p>
            )}
          </div>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg border border-outline-variant px-4 py-2 text-sm font-medium text-on-surface hover:bg-surface-container-low"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void guardar()}
            disabled={loading || saving || !accountId}
            className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary disabled:opacity-50"
          >
            <Link2 size={15} aria-hidden="true" />
            {saving ? 'Guardando…' : 'Guardar vínculo'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
