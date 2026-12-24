import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link2, Plus, Sparkles, X } from 'lucide-react';
import {
  correspondenciaActiva,
  inicializarCuentasBancoCatalogo,
  listarCuentasActivoCatalogo,
  vincularCuentaBancaria,
  type CuentaActivoBanco,
  type VinculoBancario,
} from '@/kontia/services/contabilidad/correspondenciaBancaria';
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
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [cuentasActivo, setCuentasActivo] = useState<CuentaActivoBanco[]>([]);
  const [inactivasCount, setInactivasCount] = useState(0);
  const [vinculoActual, setVinculoActual] = useState<VinculoBancario | null>(null);
  const [accountId, setAccountId] = useState('');

  const cargar = useCallback(async () => {
    setLoading(true);
    setError(null);
    setAviso(null);
    try {
      const [vinculos, catalogo] = await Promise.all([
        correspondenciaActiva(legalEntityId),
        listarCuentasActivoCatalogo(organizationId, legalEntityId),
      ]);
      const actual = vinculos.find((v) => v.bankAccountId === bankAccountId) ?? null;
      setVinculoActual(actual);
      setCuentasActivo(catalogo.cuentas);
      setInactivasCount(catalogo.inactivasCount);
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

  const crearCuentasBanco = async (soloNuevaCuentaBanco: boolean) => {
    setSeeding(true);
    setError(null);
    setAviso(null);
    try {
      const res = await inicializarCuentasBancoCatalogo({
        organizationId,
        legalEntityId,
        bankAccountLabel,
        soloNuevaCuentaBanco,
      });
      setCuentasActivo(res.cuentas);
      setInactivasCount(res.inactivasCount);
      if (res.cuentaSugeridaId) {
        setAccountId(res.cuentaSugeridaId);
      }
      setAviso(
        soloNuevaCuentaBanco
          ? 'Se creó la cuenta contable de Bancos (102.01). Haz clic en «Guardar vínculo» para confirmar.'
          : 'Catálogo base y cuenta de Bancos creados. Haz clic en «Guardar vínculo» para confirmar.',
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSeeding(false);
    }
  };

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

  const ocupado = saving || seeding;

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
            Vínculo vigente:{' '}
            <strong className="text-on-surface">
              {vinculoActual.accountCode} · {vinculoActual.accountName}
            </strong>{' '}
            desde {vinculoActual.validFrom}.
          </p>
        )}

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm text-rose-800"
          >
            {error}
          </p>
        )}

        {aviso && (
          <p
            role="status"
            className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900"
          >
            {aviso}
          </p>
        )}

        {loading ? (
          <p className="mt-4 text-sm text-on-surface-variant">Cargando cuentas del catálogo…</p>
        ) : (
          <div className="mt-4 space-y-2.5">
            <label
              htmlFor="select-cuenta-contable-vinculo"
              className="block text-xs font-medium text-on-surface-variant"
            >
              Cuenta contable de activo
            </label>
            <select
              id="select-cuenta-contable-vinculo"
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              disabled={ocupado}
              className="h-10 w-full rounded-lg border border-outline-variant bg-surface px-3 text-sm text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="">— Selecciona una cuenta —</option>
              {cuentasActivo.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} · {c.name}
                </option>
              ))}
            </select>

            {cuentasActivo.length === 0 ? (
              <div className="rounded-xl border border-amber-300 bg-amber-50/80 p-3 text-xs text-amber-950">
                <p className="font-medium">
                  {inactivasCount > 0
                    ? `Esta empresa tiene ${inactivasCount} cuenta(s) de activo inactivas y ninguna activa disponible.`
                    : 'No hay cuentas de activo en el catálogo de esta empresa.'}
                </p>
                <p className="mt-1 text-amber-900">
                  Inicializa el catálogo contable base y la cuenta de Bancos (102.01) para vincular
                  esta cuenta bancaria sin salir de aquí.
                </p>
                <button
                  type="button"
                  onClick={() => void crearCuentasBanco(false)}
                  disabled={ocupado}
                  className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-amber-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-950 disabled:opacity-50"
                >
                  <Sparkles size={14} aria-hidden="true" />
                  {seeding
                    ? 'Creando catálogo y cuenta…'
                    : inactivasCount > 0
                      ? 'Reactivar o crear cuenta de Bancos'
                      : 'Crear catálogo base y cuenta de Bancos'}
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-on-surface-variant">
                  ¿Necesitas una cuenta contable dedicada para {bankAccountLabel}?
                </span>
                <button
                  type="button"
                  onClick={() => void crearCuentasBanco(true)}
                  disabled={ocupado}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-outline-variant px-2.5 py-1 text-xs font-medium text-on-surface hover:bg-surface-container-low disabled:opacity-50"
                >
                  <Plus size={13} aria-hidden="true" />
                  {seeding ? 'Creando…' : 'Crear cuenta 102.01'}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={ocupado}
            className="rounded-lg border border-outline-variant px-4 py-2 text-sm font-medium text-on-surface hover:bg-surface-container-low"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={() => void guardar()}
            disabled={loading || ocupado || !accountId}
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
