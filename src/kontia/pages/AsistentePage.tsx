// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getSupabase } from '../lib/supabase';
import { preguntarAsistente, type ChatTurn } from '../services/aiChatService';

type Entidad = { id: string; rfc: string; legal_name: string | null };

const sugerencias = [
  'Audita los CFDI recibidos del mes y dime si hay proveedores 69-B.',
  '¿Qué depósitos de la última semana están sin conciliar?',
  'Muéstrame los gastos de combustibles de los últimos 3 meses.',
  'Redacta un análisis financiero mensual del cliente.',
];

export function AsistentePage() {
  const { activeOrganization } = useAuth();
  const org = activeOrganization?.id ?? '';
  const [entidades, setEntidades] = useState<Entidad[]>([]);
  const [entidad, setEntidad] = useState('');
  const [mensajes, setMensajes] = useState<ChatTurn[]>([
    { role: 'assistant', content: 'Hola. Soy el asistente de KONTIA. Puedo revisar CFDI, 69-B, contabilidad y conciliación con datos de tu organización. ¿Qué quieres revisar?' },
  ]);
  const [texto, setTexto] = useState('');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fin = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!org) return;
    void getSupabase().from('legal_entities').select('id,rfc,legal_name').eq('organization_id', org).order('rfc')
      .then(({ data }) => setEntidades((data ?? []) as Entidad[]));
  }, [org]);

  useEffect(() => { fin.current?.scrollIntoView({ behavior: 'smooth' }); }, [mensajes, cargando]);

  const enviar = async (textoForzado?: string) => {
    const contenido = (textoForzado ?? texto).trim();
    if (!contenido || !org || cargando) return;
    setTexto('');
    setError(null);
    const historial = mensajes.filter((m) => m.role === 'user' || m.role === 'assistant');
    setMensajes((prev) => [...prev, { role: 'user', content: contenido }]);
    setCargando(true);
    try {
      const respuesta = await preguntarAsistente({ organizationId: org, legalEntityId: entidad || undefined, message: contenido, history: historial });
      setMensajes((prev) => [...prev, { role: 'assistant', content: respuesta.answer }]);
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      setMensajes((prev) => [...prev, { role: 'assistant', content: 'No pude completar la consulta: ' + msg }]);
    } finally {
      setCargando(false);
    }
  };

  return (
    <main className="mx-auto flex h-[calc(100vh-4rem)] max-w-5xl flex-col p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Asistente IA</h1>
          <p className="mt-1 max-w-3xl text-sm text-on-surface-variant">
            Chat conectado al servidor central de KONTIA. No necesitas instalar MCP en tu computadora.
          </p>
        </div>
        <label className="text-xs text-on-surface-variant">
          Entidad
          <select className="ml-2 rounded-lg border border-outline-variant bg-surface-container-lowest p-2 text-sm" value={entidad} onChange={(e) => setEntidad(e.target.value)}>
            <option value="">Toda la organización</option>
            {entidades.map((x) => <option key={x.id} value={x.id}>{x.legal_name || x.rfc} · {x.rfc}</option>)}
          </select>
        </label>
      </header>

      <div className="mt-4 flex-1 space-y-3 overflow-y-auto rounded-xl border border-outline-variant bg-surface-container-lowest p-4">
        {mensajes.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm ${m.role === 'user' ? 'bg-primary text-on-primary' : 'bg-surface-container-high text-on-surface'}`}>
              {m.content}
            </div>
          </div>
        ))}
        {cargando && <p className="text-sm text-on-surface-variant">Consultando datos de KONTIA…</p>}
        <div ref={fin} />
      </div>

      {error && <p role="alert" className="mt-2 rounded-lg border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900">{error}</p>}

      <div className="mt-3 flex flex-wrap gap-2">
        {sugerencias.map((s) => (
          <button key={s} type="button" disabled={cargando || !org} onClick={() => void enviar(s)} className="rounded-full border border-outline-variant px-3 py-1.5 text-xs hover:bg-surface-container-high disabled:opacity-50">
            {s}
          </button>
        ))}
      </div>

      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void enviar(); }}>
        <textarea
          className="min-h-12 flex-1 resize-none rounded-xl border border-outline-variant bg-surface-container-lowest p-3 text-sm"
          placeholder="Pregunta sobre CFDI, 69-B, cuentas, conciliación…"
          value={texto}
          maxLength={4000}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void enviar(); } }}
          disabled={cargando || !org}
        />
        <button type="submit" disabled={cargando || !texto.trim() || !org} className="rounded-xl bg-primary px-5 py-2 text-sm font-medium text-on-primary disabled:opacity-50">
          Enviar
        </button>
      </form>
      <p className="mt-2 text-[11px] text-on-surface-variant">
        El asistente usa herramientas de solo lectura. El estatus SAT guardado no es una consulta en vivo y las cifras no sustituyen estados financieros auditados.
      </p>
    </main>
  );
}
