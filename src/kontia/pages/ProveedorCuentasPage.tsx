import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { cargarEmpresasYActiva } from '@/kontia/hooks/useActiveEntity';
import { listarProveedores, listarCuentasProveedor, guardarCuentaProveedor, desactivarCuentaProveedor, type ProveedorResumen, type CuentaProveedor } from '../services/providerBankAccountsService';
type Entidad = { id: string; rfc: string; legal_name: string | null };
const INPUT = 'rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm';
export function ProveedorCuentasPage() {
  const { activeOrganization, activeLegalEntityId, activeRole, canAccessEntity } = useAuth();
  const org = activeOrganization?.id ?? '';
  const puede = ['owner', 'admin', 'accountant', 'treasury'].includes(activeRole ?? '');
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState('');
  const [proveedores, setProveedores] = useState<ProveedorResumen[]>([]);
  const [cuentas, setCuentas] = useState<CuentaProveedor[]>([]);
  const [provider, setProvider] = useState('');
  const [alias, setAlias] = useState('');
  const [bank, setBank] = useState('');
  const [clabe, setClabe] = useState('');
  const [beneficiario, setBeneficiario] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  useEffect(() => { if (!org) return; void cargarEmpresasYActiva(org).then(({ entities, activa }) => { const l = entities.filter((e) => canAccessEntity(e.id)); const target = activeLegalEntityId && l.some((e) => e.id === activeLegalEntityId) ? activeLegalEntityId : activa; const preferida = l.find((e) => e.id === target)?.id ?? l[0]?.id ?? ''; setEntidades(l); setEntidad(preferida); }); }, [org, activeLegalEntityId]);
  const cargar = async () => { if (!org || !entidad) return; setError(null); try { const [p, c] = await Promise.all([listarProveedores(org, entidad), listarCuentasProveedor(org, entidad)]); setProveedores(p); setCuentas(c); } catch (e) { setError((e as Error).message); } };
  useEffect(() => { void cargar(); }, [org, entidad]);
  const guardar = async (e: React.FormEvent) => { e.preventDefault(); setError(null); setAviso(null); try { await guardarCuentaProveedor({ organizationId: org, entity: entidad, providerId: provider, alias, bankName: bank, clabe, beneficiaryName: beneficiario }); setAviso('Cuenta bancaria guardada.'); setAlias(''); setBank(''); setClabe(''); setBeneficiario(''); await cargar(); } catch (err) { setError((err as Error).message); } };
  return (<main className="mx-auto max-w-6xl space-y-5 p-6"><header className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-bold">Cuentas bancarias de proveedores</h1><p className="mt-1 text-sm text-on-surface-variant">CLABE registrada por proveedor para validar pagos del lote.</p></div><label className="text-xs">Entidad<select className={INPUT + ' ml-2'} value={entidad} onChange={(e) => setEntidad(e.target.value)}>{entidades.map((x) => <option key={x.id} value={x.id}>{x.legal_name || x.rfc}</option>)}</select></label></header>
    {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}{aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}
    {puede && <section className="rounded-xl border border-outline-variant bg-surface-container-lowest p-4"><h2 className="font-semibold">Registrar cuenta</h2><form className="mt-3 grid gap-3 md:grid-cols-3" onSubmit={(e) => void guardar(e)}><label className="flex flex-col gap-1 text-xs">Proveedor<select className={INPUT} value={provider} onChange={(e) => setProvider(e.target.value)} required><option value="">Selecciona</option>{proveedores.map((p) => <option key={p.id} value={p.id}>{p.nombre} · {p.rfc}</option>)}</select></label><label className="flex flex-col gap-1 text-xs">Banco<input className={INPUT} value={bank} onChange={(e) => setBank(e.target.value)} /></label><label className="flex flex-col gap-1 text-xs">Alias<input className={INPUT} value={alias} onChange={(e) => setAlias(e.target.value)} /></label><label className="flex flex-col gap-1 text-xs">CLABE<input className={INPUT} value={clabe} onChange={(e) => setClabe(e.target.value)} maxLength={18} required /></label><label className="flex flex-col gap-1 text-xs">Beneficiario<input className={INPUT} value={beneficiario} onChange={(e) => setBeneficiario(e.target.value)} required /></label><div className="flex items-end"><button type="submit" className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-on-primary">Guardar</button></div></form></section>}
    <section className="overflow-x-auto rounded-xl border border-outline-variant bg-surface-container-lowest"><table className="w-full text-left text-sm"><thead className="border-b border-outline-variant text-xs uppercase text-on-surface-variant"><tr><th className="p-3">Proveedor</th><th className="p-3">Banco</th><th className="p-3">CLABE</th><th className="p-3">Beneficiario</th><th className="p-3">Estado</th><th className="p-3">Acción</th></tr></thead><tbody>{cuentas.map((c) => <tr key={c.id} className="border-b border-outline-variant/60"><td className="p-3">{c.providerName}<span className="block text-xs text-on-surface-variant">{c.providerRfc}</span></td><td className="p-3">{c.bankName || c.alias || '—'}</td><td className="p-3 font-mono">{c.clabe}</td><td className="p-3">{c.beneficiaryName}</td><td className="p-3">{c.isActive ? 'Activa' : 'Inactiva'}</td><td className="p-3">{c.isActive && puede && <button type="button" className="rounded border border-outline-variant px-2 py-1 text-xs" onClick={() => void desactivarCuentaProveedor(c.id).then(cargar)}>Desactivar</button>}</td></tr>)}{cuentas.length === 0 && <tr><td colSpan={6} className="p-4 text-sm text-on-surface-variant">Sin cuentas registradas.</td></tr>}</tbody></table></section>
  </main>);
}
