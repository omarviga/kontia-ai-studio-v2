/**
 * KONTIA — Cuentas bancarias
 * ---------------------------------------------------------------------------
 * Sección que el legacy servía en `/cuentas`. Muestra las cuentas de la entidad y desde
 * aquí se importa el estado de cuenta. Usa el mismo shell que conciliación para no
 * duplicar la carga de datos ni el manejo de errores.
 */
import { BankOverview } from '@/kontia/components/BankOverview';
import { CorrespondenciaBancariaPanel } from '@/kontia/components/CorrespondenciaBancariaPanel';
import { CuentaBancariaForm } from '@/kontia/components/CuentaBancariaForm';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { AuditChainModal } from '@/kontia/components/AuditChainModal';
import { FileImporterModal } from '@/kontia/components/importer/FileImporterModal';
import { ShellToast } from '@/kontia/components/ShellToast';
import { useConciliacionShell } from '@/kontia/hooks/useConciliacionShell';
import { useBankRealtimeSync } from '@/kontia/hooks/useBankRealtimeSync';
import { Page, PageHeader } from '@/kontia/components/ui/page';
import { Alert } from '@/kontia/components/ui/alert';
import { Button } from '@/kontia/components/ui/button';
import { LoadingState } from '@/kontia/components/ui/loading';
import { History, Upload } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

export function CuentasPage() {
  const s = useConciliacionShell();
  const navigate = useNavigate();
  useBankRealtimeSync({
    organizationId: s.legalEntity?.organization_id,
    legalEntityId: s.legalEntity?.id,
    bankAccountId: s.cuentaActiva?.id,
    onUpdate: () => s.datos.reload(),
  });
  // Ver/Conciliar deben llevar a la conciliacion de esa cuenta; antes solo
  // cambiaban la seleccion local y el clic no producia ningun cambio visible.
  const irAConciliacion = (acc: Parameters<typeof s.setSelectedAccount>[0]) => {
    s.setSelectedAccount(acc);
    navigate('/conciliacion');
  };
  const { activeOrganization } = useAuth();

  if (s.datos.loading) return <LoadingState label="Cargando cuentas…" />;

  return (
    <Page>
      {s.datos.error && (
        <Alert tone="danger" title="No se pudieron cargar los datos">
          {s.datos.error}
        </Alert>
      )}

      {!s.datos.error && s.legalEntity && (
        <>
          <PageHeader
            eyebrow="Tesorería"
            title="Cuentas bancarias"
            description={`${s.legalEntity.legal_name} · ${s.cuentas.length} cuenta(s) · ${s.transactions.length} movimiento(s) importado(s)`}
            actions={
              <>
                {activeOrganization && (
                  <CuentaBancariaForm
                    organizationId={activeOrganization.id}
                    legalEntityId={s.legalEntity!.id}
                    onDone={() => void s.datos.reload()}
                  />
                )}
                {s.cuentaActiva && (
                  <Button variant="primary" size="sm" onClick={() => s.setIsImporterModalOpen(true)}>
                    <Upload size={14} aria-hidden="true" />
                    Importar estado de cuenta
                  </Button>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => s.setIsAuditModalOpen(true)}
                >
                  <History size={14} aria-hidden="true" />
                  Cadena de auditoría
                </Button>
              </>
            }
          />

          <BankOverview
            accounts={s.cuentas}
            transactions={s.transactions}
            selectedAccountId={s.cuentaActiva?.id ?? ''}
            onSelectAccount={irAConciliacion}
            onStartReconciliation={irAConciliacion}
          />

          {activeOrganization && (
            <CorrespondenciaBancariaPanel
              organizationId={activeOrganization.id}
              legalEntityId={s.legalEntity.id}
              bankAccounts={s.cuentas}
            />
          )}

          <p className="font-label-xs text-on-surface-variant">
            La ingesta es por archivo (estado de cuenta normalizado o el reporte del banco). La
            conexión automática con el banco (Open Banking) requiere un agregador con contrato; no
            está construida.
          </p>
        </>
      )}

      {!s.datos.error && !s.datos.loading && !s.legalEntity && (
        <Alert tone="info" title="Sin entidad legal">
          La organización no tiene entidad legal todavía.
        </Alert>
      )}

      {s.legalEntity && s.cuentaActiva && (
        <FileImporterModal
          isOpen={s.isImporterModalOpen}
          onClose={() => s.setIsImporterModalOpen(false)}
          legalEntityId={s.legalEntity.id}
          bankAccountId={s.cuentaActiva.id}
          onImported={({ months }) => {
            s.enfocarMesImportado(months);
            void s.datos.reload();
          }}
        />
      )}

      <AuditChainModal
        isOpen={s.isAuditModalOpen}
        onClose={() => s.setIsAuditModalOpen(false)}
        auditChain={s.auditEvents}
        organizationId={activeOrganization?.id ?? s.legalEntity?.organization_id ?? null}
      />
      <ShellToast toast={s.toast} />
    </Page>
  );
}
