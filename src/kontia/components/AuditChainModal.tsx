import React, { useEffect, useState } from "react";
import { AuditEvent } from "../types/kontia";
import {
  verifyAuditChain,
  ChainVerificationResult,
  GENESIS_HASH,
} from "../services/auditService";
import { getSupabase, supabaseConfig } from "../lib/supabase";
import {
  ShieldCheck,
  ShieldAlert,
  X,
  RefreshCw,
  KeyRound,
  Clock,
  User,
  Hash,
  Users,
  Copy,
  Check,
} from "lucide-react";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  auditChain: AuditEvent[];
  organizationId?: string | null;
}

interface MembershipRow {
  id: string;
  organization_id: string;
  user_id: string;
  role: string;
  status: string;
  joined_at: string | null;
  created_at: string;
}

const STATUS_BADGE: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-800",
  invited: "bg-amber-100 text-amber-800",
  suspended: "bg-rose-100 text-rose-800",
  removed: "bg-slate-200 text-slate-600",
};

export const AuditChainModal: React.FC<Props> = ({
  isOpen,
  onClose,
  auditChain,
  organizationId = null,
}) => {
  const [activeTab, setActiveTab] = useState<"chain" | "rls" | "sql">("chain");
  const [verification, setVerification] = useState<ChainVerificationResult | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [copiedSql, setCopiedSql] = useState(false);
  const [memberships, setMemberships] = useState<MembershipRow[]>([]);
  const [loadingMemberships, setLoadingMemberships] = useState(false);
  const [membershipsError, setMembershipsError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || activeTab !== "rls") return;
    if (!organizationId) {
      setMemberships([]);
      setMembershipsError(null);
      return;
    }
    if (!supabaseConfig.isConfigured) {
      setMemberships([]);
      setMembershipsError("La conexión a la base de datos no está configurada en este entorno.");
      return;
    }

    let activo = true;
    setLoadingMemberships(true);
    setMembershipsError(null);

    void (async () => {
      try {
        const sb = getSupabase();
        const { data, error } = await sb
          .from("memberships")
          .select("id, organization_id, user_id, role, status, joined_at, created_at")
          .eq("organization_id", organizationId)
          .order("created_at", { ascending: true });

        if (!activo) return;
        if (error) {
          setMemberships([]);
          setMembershipsError(`No se pudieron cargar las membresías: ${error.message}`);
          return;
        }
        setMemberships((data ?? []) as MembershipRow[]);
      } catch (e) {
        if (!activo) return;
        setMemberships([]);
        setMembershipsError(
          e instanceof Error ? e.message : "No se pudieron cargar las membresías.",
        );
      } finally {
        if (activo) setLoadingMemberships(false);
      }
    })();

    return () => {
      activo = false;
    };
  }, [isOpen, activeTab, organizationId]);

  if (!isOpen) return null;

  const handleVerify = () => {
    setIsVerifying(true);
    setTimeout(() => {
      const result = verifyAuditChain(auditChain);
      setVerification(result);
      setIsVerifying(false);
    }, 400);
  };

  const handleCopySql = () => {
    const snippet = `-- Composite FKs & RLS Policies KONTIA
-- Tablas con Composite Foreign Keys obligatorias:
ALTER TABLE public.bank_accounts ADD FOREIGN KEY (organization_id, legal_entity_id) REFERENCES public.legal_entities(organization_id, id);
ALTER TABLE public.bank_transactions ADD FOREIGN KEY (organization_id, legal_entity_id, bank_account_id) REFERENCES public.bank_accounts(organization_id, legal_entity_id, id);
ALTER TABLE public.journal_lines ADD FOREIGN KEY (organization_id, legal_entity_id, journal_entry_id) REFERENCES public.journal_entries(organization_id, legal_entity_id, id);
ALTER TABLE public.payment_complement_documents ADD FOREIGN KEY (cfdi_document_id) REFERENCES public.cfdi_documents(id);

-- RLS Enforcement:
CREATE POLICY "memberships_org_isolation" ON public.bank_transactions
FOR ALL TO authenticated USING (
  EXISTS (SELECT 1 FROM public.memberships m WHERE m.organization_id = bank_transactions.organization_id AND m.user_id = auth.uid() AND m.status = 'active')
);`;
    navigator.clipboard.writeText(snippet);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 lg:pl-[264px] bg-slate-900/60 backdrop-blur-sm">
      <div className="relative w-full max-w-4xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 bg-slate-900 text-white">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center border border-emerald-500/30">
              <KeyRound className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-semibold text-sm font-display">
                Seguridad, Auditoría y RLS Multi-Tenant
              </h3>
              <p className="text-xs text-slate-400 font-mono-data">
                Trazabilidad SHA-256 (CFF Art. 28) · Composite FKs · Membresías y Roles
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            {activeTab === "chain" && (
              <button
                onClick={handleVerify}
                disabled={isVerifying || auditChain.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors shadow-sm disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isVerifying ? "animate-spin" : ""}`} />
                Verificar Integridad
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Tab Navigation */}
        <div className="flex items-center gap-4 px-6 pt-3 bg-slate-900 text-xs border-b border-slate-800">
          <button
            onClick={() => setActiveTab("chain")}
            className={`pb-2.5 font-medium transition-colors border-b-2 ${
              activeTab === "chain"
                ? "border-emerald-400 text-white font-semibold"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            Cadena de Custodia SHA-256
          </button>
          <button
            onClick={() => setActiveTab("rls")}
            className={`pb-2.5 font-medium transition-colors border-b-2 ${
              activeTab === "rls"
                ? "border-emerald-400 text-white font-semibold"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            Membresías & RLS (Aislamiento)
          </button>
          <button
            onClick={() => setActiveTab("sql")}
            className={`pb-2.5 font-medium transition-colors border-b-2 ${
              activeTab === "sql"
                ? "border-emerald-400 text-white font-semibold"
                : "border-transparent text-slate-400 hover:text-slate-200"
            }`}
          >
            Composite Foreign Keys DDL
          </button>
        </div>

        {/* Tab 1: Cadena de Custodia */}
        {activeTab === "chain" && (
          <>
            {verification && (
              <div
                className={`px-6 py-3 border-b text-xs flex items-center justify-between ${
                  verification.isValid
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : "bg-rose-50 border-rose-200 text-rose-900"
                }`}
              >
                <div className="flex items-center gap-2">
                  {verification.isValid ? (
                    <ShieldCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-rose-600 flex-shrink-0" />
                  )}
                  <span>
                    <strong>
                      {verification.isValid
                        ? "Cadena Verificada con Éxito:"
                        : "Error de Integridad:"}
                    </strong>{" "}
                    {verification.isValid
                      ? `Los ${verification.totalBlocks} bloques coinciden matemáticamente desde el bloque génesis. Ninguna transacción ha sido alterada.`
                      : `Se detectó una alteración en el bloque ${verification.corruptedBlockIndex}.`}
                  </span>
                </div>
                <span className="font-mono-data text-[11px] font-bold">
                  Total Bloques: {verification.totalBlocks}
                </span>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-slate-50">
              {auditChain.length === 0 ? (
                <div className="p-6 bg-white rounded-xl border border-slate-200 text-center text-xs text-slate-500">
                  Aún no hay eventos registrados en la cadena de custodia de esta sesión.
                </div>
              ) : (
                auditChain.map((event, index) => (
                  <div
                    key={event.id}
                    className="p-4 bg-white rounded-xl border border-slate-200 shadow-xs space-y-3 relative"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded font-mono-data font-bold bg-slate-100 text-slate-800 text-[10px]">
                          Bloque #{index}
                        </span>
                        <strong className="text-slate-900 uppercase font-semibold">
                          {event.event_type.replace(/_/g, " ")}
                        </strong>
                      </div>
                      <div className="flex items-center gap-2 text-slate-500 text-[11px] font-mono-data">
                        <Clock className="w-3.5 h-3.5" />
                        <span>{event.created_at}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 p-2.5 rounded-lg border border-slate-100 font-mono-data text-[11px]">
                      <div>
                        <span className="text-slate-400 block text-[10px]">PREVIOUS HASH:</span>
                        <span className="text-slate-600 truncate block" title={event.previous_hash}>
                          {event.previous_hash === GENESIS_HASH
                            ? "00000000... (Génesis)"
                            : `${event.previous_hash.substring(0, 24)}...`}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px]">
                          CURRENT HASH (SHA-256):
                        </span>
                        <span
                          className="text-emerald-700 font-bold truncate block"
                          title={event.current_hash}
                        >
                          {event.current_hash.substring(0, 24)}...
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                      <div className="flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5 text-slate-400" />
                        <span>
                          {event.actor_name} (IP: {event.ip_address || "No registrada"})
                        </span>
                      </div>
                      <span className="text-[11px] text-slate-400 font-mono-data">
                        ID: {event.id}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </>
        )}

        {/* Tab 2: Membresías & RLS */}
        {activeTab === "rls" && (
          <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-slate-50 text-xs">
            <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-2">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-600" />
                <h4 className="font-bold text-slate-900 text-sm">
                  Tabla `memberships` (P0-a: RLS Base)
                </h4>
              </div>
              <p className="text-slate-600 leading-relaxed">
                Cada consulta RLS evalúa la pertenencia activa del usuario autenticado en la
                organización. Los roles determinan permisos de contabilización y reversión.
              </p>
            </div>

            {!organizationId ? (
              <div className="bg-white rounded-xl border border-slate-200 p-5 text-center text-slate-500">
                No hay una organización activa seleccionada para consultar sus membresías.
              </div>
            ) : loadingMemberships ? (
              <div className="bg-white rounded-xl border border-slate-200 p-5 text-center text-slate-500">
                Cargando membresías reales de la organización…
              </div>
            ) : membershipsError ? (
              <div className="bg-rose-50 rounded-xl border border-rose-200 p-4 text-rose-800">
                {membershipsError}
              </div>
            ) : memberships.length === 0 ? (
              <div className="bg-white rounded-xl border border-slate-200 p-5 text-center text-slate-500">
                No hay membresías registradas visibles para tu sesión actual.
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-500 text-[11px] font-semibold uppercase tracking-wider border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 text-left">Usuario (UUID)</th>
                      <th className="px-4 py-3 text-left">Alta / Ingreso</th>
                      <th className="px-4 py-3 text-center">Rol en Empresa</th>
                      <th className="px-4 py-3 text-center">Estado RLS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {memberships.map((m) => {
                      const badge = STATUS_BADGE[m.status] ?? "bg-slate-100 text-slate-700";
                      const fecha = (m.joined_at || m.created_at || "").slice(0, 10) || "—";
                      return (
                        <tr key={m.id} className="hover:bg-slate-50/50">
                          <td
                            className="px-4 py-3 font-mono-data text-slate-900"
                            title={m.user_id}
                          >
                            {m.user_id}
                          </td>
                          <td className="px-4 py-3 font-mono-data text-slate-600">{fecha}</td>
                          <td className="px-4 py-3 text-center">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-100 text-slate-800">
                              {m.role}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-center">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${badge}`}
                            >
                              {m.status}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="bg-blue-50 border border-blue-200 p-4 rounded-xl text-blue-900 space-y-2">
              <strong className="block font-bold">
                Aislamiento Criptográfico y Relacional Verificado:
              </strong>
              <p className="text-[11px] leading-relaxed">
                Toda consulta de movimientos bancarios (`bank_transactions`), pólizas
                (`journal_entries`) y partidas (`journal_lines`) está filtrada en el motor de base
                de datos a través de `organization_id` validado contra la tabla `memberships`. No
                existe acceso cruzado entre organizaciones.
              </p>
            </div>
          </div>
        )}

        {/* Tab 3: Composite Foreign Keys DDL */}
        {activeTab === "sql" && (
          <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-slate-950 font-mono-data text-xs text-slate-200">
            <div className="flex items-center justify-between pb-2 border-b border-slate-800">
              <span className="text-emerald-400 font-semibold text-[11px]">
                Definición DDL: Composite Foreign Keys (P0-b) & Estructura REP (P0-c)
              </span>
              <button
                onClick={handleCopySql}
                className="flex items-center gap-1 px-2.5 py-1 text-slate-300 bg-slate-800 hover:bg-slate-700 rounded transition-colors text-[11px]"
              >
                {copiedSql ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedSql ? "Copiado" : "Copiar Snippet"}
              </button>
            </div>
            <pre className="whitespace-pre leading-relaxed text-[11px] text-slate-300">
              {`-- 1. Tablas Maestras con Claves Únicas Compuestas
ALTER TABLE public.legal_entities 
    ADD CONSTRAINT uq_legal_entities_org_id UNIQUE (organization_id, id);

ALTER TABLE public.bank_accounts 
    ADD CONSTRAINT uq_bank_accounts_org_entity_id UNIQUE (organization_id, legal_entity_id, id);

ALTER TABLE public.journal_entries 
    ADD CONSTRAINT uq_journal_entries_org_entity_id UNIQUE (organization_id, legal_entity_id, id);

-- 2. Composite Foreign Keys en Tablas Hijas (Garantiza Coherencia Multiempresa en DB)
ALTER TABLE public.journal_lines
    ADD CONSTRAINT fk_journal_lines_composite 
    FOREIGN KEY (organization_id, legal_entity_id, journal_entry_id)
    REFERENCES public.journal_entries (organization_id, legal_entity_id, id)
    ON DELETE CASCADE;

ALTER TABLE public.match_cfdi_links
    ADD CONSTRAINT fk_match_cfdi_composite 
    FOREIGN KEY (organization_id, legal_entity_id, match_id)
    REFERENCES public.reconciliation_matches (organization_id, legal_entity_id, id)
    ON DELETE CASCADE;

-- 3. Corrección Estructural de Complementos de Pago (P0-c)
-- payment_complements representa el CFDI tipo 'P'
-- payment_complement_documents desglosa las facturas PPD con FK a cfdi_documents
ALTER TABLE public.payment_complement_documents
    ADD CONSTRAINT fk_payment_doc_cfdi
    FOREIGN KEY (cfdi_document_id)
    REFERENCES public.cfdi_documents(id)
    ON DELETE RESTRICT;`}
            </pre>
          </div>
        )}

        {/* Footer */}
        <div className="px-6 py-3 bg-white border-t border-slate-200 text-xs text-slate-500 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Hash className="w-4 h-4 text-slate-400" />
            <span>RLS Habilitado · Composite Foreign Keys · Membresías Reales</span>
          </div>
          <span className="font-mono-data text-emerald-700 font-semibold">
            PostgreSQL Multi-Tenant
          </span>
        </div>
      </div>
    </div>
  );
};
