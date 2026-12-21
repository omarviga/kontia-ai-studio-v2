/**
 * KONTIA — Copiar catálogo de cuentas entre contribuyentes
 * ---------------------------------------------------------------------------
 * Para despachos con RFCs de estructura similar.
 */
import { useEffect, useState } from 'react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import { getSupabase } from '@/kontia/lib/supabase';
import { copiarCatalogo } from '@/kontia/services/contabilidad/copiarCatalogoService';

const INPUT = 'rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-body-sm';

export default function CopiarCatalogoPage() {
  const { activeOrganization } = useAuth();
  const orgId = activeOrganization?.id ?? null;
  const [entidades, setEntidades] = useState<Array<{ id: string; rfc: string; legal_name: string | null }>>([]);
  const [origen, setOrigen] = useState('');
  const [destino, setDestino] = useState('');
  const [copiando, setCopiando] = useState(false);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) return;
    void getSupabase()
      .from('legal_entities')
      .select('id, rfc, legal_name')
      .eq('organization_id', orgId)
      .order('legal_name')
      .then(({ data }) => setEntidades((data ?? []) as Array<{ id: string; rfc: string; legal_name: string | null }>));
  }, [orgId]);

  const copiar = async () => {
    if (!orgId || !origen || !destino || origen === destino) {
      setError('Selecciona un origen y un destino distintos.');
      return;
    }
    setCopiando(true);
    setError(null);
    setMensaje(null);
    try {
      const r = await copiarCatalogo({ organizationId: orgId, entityOrigenId: origen, entityDestinoId: destino });
      setMensaje(`Catálogo copiado: ${r.copiadas} cuenta(s) nueva(s), ${r.omitidas} omitida(s) (ya existían).`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCopiando(false);
    }
  };

  return (
    <main className="portfolio-page space-y-5">
      <header className="portfolio-heading">
        <div>
          <p className="report-eyebrow">CONFIGURACIÓN</p>
          <h1>Copiar catálogo de cuentas</h1>
          <p className="font-body-sm text-on-surface-variant">Copia el catálogo de un contribuyente a otro de la misma organización. Omite las cuentas que ya existan.</p>
        </div>
      </header>

      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 font-body-sm text-rose-800">{error}</p>}
      {mensaje && <p className="rounded-lg bg-emerald-50 p-2 font-body-sm text-emerald-800">{mensaje}</p>}

      <section className="portfolio-panel p-5 space-y-3">
        <label className="block text-xs">Origen (copiar de)
          <select className={`${INPUT} mt-1 block w-full`} value={origen} onChange={(e) => setOrigen(e.target.value)}>
            <option value="">— Selecciona —</option>
            {entidades.map((e) => <option key={e.id} value={e.id}>{e.legal_name || e.rfc} · {e.rfc}</option>)}
          </select>
        </label>
        <label className="block text-xs">Destino (copiar a)
          <select className={`${INPUT} mt-1 block w-full`} value={destino} onChange={(e) => setDestino(e.target.value)}>
            <option value="">— Selecciona —</option>
            {entidades.map((e) => <option key={e.id} value={e.id}>{e.legal_name || e.rfc} · {e.rfc}</option>)}
          </select>
        </label>
        <button className="rounded-lg bg-primary px-4 py-2 font-label-sm font-semibold text-on-primary disabled:opacity-50" disabled={copiando || !origen || !destino || origen === destino} onClick={() => void copiar()}>
          {copiando ? 'Copiando…' : 'Copiar catálogo'}
        </button>
      </section>
    </main>
  );
}
