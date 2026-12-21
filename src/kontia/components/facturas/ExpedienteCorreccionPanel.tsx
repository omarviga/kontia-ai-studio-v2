import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, CheckCircle2, FileCheck2, FolderOpen, History, Upload } from 'lucide-react';
import { useAuth } from '@/kontia/contexts/AuthContext';
import {
  actualizarExpediente,
  agregarNota,
  cargarExpediente,
  crearExpediente,
  estadoPlazo,
  listarEventos,
  listarEvidencias,
  miembrosExpediente,
  subirEvidencia,
  urlEvidencia,
  type EstadoExpediente,
  type EvidenciaExpediente,
  type EventoExpediente,
  type ExpedienteCorreccion,
  type MiembroExpediente,
  type PrioridadExpediente,
} from '@/kontia/services/cfdiExpediente';

const ESTADOS: Array<{ value: EstadoExpediente; label: string }> = [
  { value: 'abierto', label: 'Abierto' },
  { value: 'en_proceso', label: 'En proceso' },
  { value: 'corregido', label: 'Corregido' },
  { value: 'descartado', label: 'Descartado' },
];
const PRIORIDADES: Array<{ value: PrioridadExpediente; label: string }> = [
  { value: 'alta', label: 'Alta' },
  { value: 'media', label: 'Media' },
  { value: 'baja', label: 'Baja' },
];
const input = 'mt-1 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1.5 text-xs';
const btn = 'rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 text-xs font-semibold text-on-surface hover:bg-surface-container disabled:opacity-50';

const hoy = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

export function ExpedienteCorreccionPanel({
  cfdiId,
  organizationId,
  legalEntityId,
  uuid,
}: {
  cfdiId: string;
  organizationId: string;
  legalEntityId: string;
  uuid: string;
}) {
  const { canAccessEntity } = useAuth();
  const editable = canAccessEntity(legalEntityId, true);
  const [expediente, setExpediente] = useState<ExpedienteCorreccion | null>(null);
  const [eventos, setEventos] = useState<EventoExpediente[]>([]);
  const [evidencias, setEvidencias] = useState<EvidenciaExpediente[]>([]);
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [prioridad, setPrioridad] = useState<PrioridadExpediente>('media');
  const [fechaCompromiso, setFechaCompromiso] = useState('');
  const [nota, setNota] = useState('');
  const [archivo, setArchivo] = useState<File | null>(null);
  const [miembros, setMiembros] = useState<MiembroExpediente[]>([]);
  const [responsable, setResponsable] = useState('');
  const [tipoEvidencia, setTipoEvidencia] = useState('otro');

  const cargar = useCallback(async () => {
    setCargando(true);
    setError(null);
    try {
      const e = await cargarExpediente(cfdiId);
      setExpediente(e);
      if (e) {
        setPrioridad(e.prioridad);
        setFechaCompromiso(e.fechaCompromiso ?? '');
        setNota(e.nota);
        setResponsable(e.responsableUserId ?? '');
        const [ev, docs, team] = await Promise.all([listarEventos(e.id), listarEvidencias(e.id), miembrosExpediente(legalEntityId)]);
        setMiembros(team);
        setEventos(ev);
        setEvidencias(docs);
      } else {
        setEventos([]);
        setEvidencias([]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [cfdiId]);

  useEffect(() => { void cargar(); }, [cargar]);

  async function crear() {
    if (!editable) return;
    setGuardando(true); setError(null); setAviso(null);
    try {
      const e = await crearExpediente({ cfdiId, organizationId, legalEntityId, prioridad, fechaCompromiso: fechaCompromiso || null, nota });
      setAviso('Expediente creado con bitácora automática.');
      await cargar();
      setExpediente(e);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  async function guardarEstado(estado: EstadoExpediente) {
    if (!expediente || !editable) return;
    setGuardando(true); setError(null); setAviso(null);
    try {
      await actualizarExpediente(expediente.id, { estado, prioridad, fechaCompromiso: fechaCompromiso || null, nota, responsableUserId: responsable || null });
      setAviso('Estado, prioridad y plazo guardados; el cambio quedó en la bitácora.');
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  async function guardarNota() {
    if (!expediente || !editable) return;
    setGuardando(true); setError(null); setAviso(null);
    try {
      await agregarNota(expediente.id, nota);
      setAviso('Nota agregada a la bitácora.');
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  async function subir() {
    if (!expediente || !editable || !archivo) return;
    setGuardando(true); setError(null); setAviso(null);
    try {
      await subirEvidencia(expediente, archivo, tipoEvidencia);
      setArchivo(null);
      setAviso('Evidencia registrada con hash SHA-256.');
      await cargar();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setGuardando(false);
    }
  }

  async function abrirEvidencia(storagePath: string) {
    setError(null);
    try {
      const url = await urlEvidencia(storagePath);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (cargando) return <p className="mt-3 text-xs text-slate-500">Cargando expediente…</p>;

  return (
    <section className="mt-3 rounded-xl border border-slate-200 bg-white p-3" aria-label="Expediente de corrección">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FolderOpen size={18} className="text-slate-600" aria-hidden="true" />
          <div>
            <h3 className="font-semibold text-slate-900">Expediente de corrección</h3>
            <p className="text-xs text-slate-500">Responsable, plazo, evidencia y bitácora del CFDI {uuid.slice(0, 8)}…</p>
          </div>
        </div>
        {expediente && (
          <span className={`rounded-full px-2 py-1 text-[11px] font-semibold ${expediente.estado === 'corregido' ? 'bg-emerald-100 text-emerald-800' : expediente.estado === 'descartado' ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800'}`}>
            {ESTADOS.find((e) => e.value === expediente.estado)?.label ?? expediente.estado}
          </span>
        )}
      </div>

      {error && <p role="alert" className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">{error}</p>}
      {aviso && <p role="status" className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{aviso}</p>}

      {!expediente ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-2">
          <label className="text-xs font-medium text-slate-600">Prioridad
            <select className={input} value={prioridad} onChange={(e) => setPrioridad(e.target.value as PrioridadExpediente)} disabled={!editable}>
              {PRIORIDADES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </select>
          </label>
          <label className="text-xs font-medium text-slate-600">Fecha compromiso (opcional)
            <input type="date" className={input} value={fechaCompromiso} onChange={(e) => setFechaCompromiso(e.target.value)} disabled={!editable} />
          </label>
          <label className="text-xs font-medium text-slate-600 sm:col-span-2">Nota de apertura
            <textarea className={input} rows={2} maxLength={4000} value={nota} onChange={(e) => setNota(e.target.value)} disabled={!editable} placeholder="Qué se revisará y quién lo atenderá…" />
          </label>
          <div className="sm:col-span-2">
            <button className={btn} disabled={!editable || guardando} onClick={() => void crear()}>{guardando ? 'Creando…' : 'Crear expediente'}</button>
            {!editable && <p className="mt-1 text-xs text-amber-800">No tienes permiso de edición para esta entidad; el expediente se muestra en modo lectura.</p>}
          </div>
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="text-xs font-medium text-slate-600">Estado
              <select className={input} value={expediente.estado} onChange={(e) => void guardarEstado(e.target.value as EstadoExpediente)} disabled={!editable || guardando}>
                {ESTADOS.map((e) => <option key={e.value} value={e.value}>{e.label}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-600">Prioridad
              <select className={input} value={prioridad} onChange={(e) => setPrioridad(e.target.value as PrioridadExpediente)} disabled={!editable}>
                {PRIORIDADES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-600">Fecha compromiso
              <input type="date" className={input} value={fechaCompromiso} onChange={(e) => setFechaCompromiso(e.target.value)} disabled={!editable} />
            </label>
            <label className="text-xs font-medium text-slate-600 sm:col-span-3">Responsable
              <select className={input} value={responsable} onChange={(e) => setResponsable(e.target.value)} disabled={!editable}>
                <option value="">Sin asignar</option>
                {miembros.map((m) => <option key={m.userId} value={m.userId}>{m.fullName}</option>)}
              </select>
            </label>
          </div>
          <p className={`flex items-center gap-1 text-xs ${estadoPlazo(expediente.fechaCompromiso, hoy()) === 'vencido' ? 'text-red-800' : 'text-slate-600'}`}>
            <CalendarClock size={14} aria-hidden="true" />
            {expediente.fechaCompromiso
              ? estadoPlazo(expediente.fechaCompromiso, hoy()) === 'vencido' ? 'Plazo vencido; documenta la regularización.' : 'Fecha compromiso: ' + expediente.fechaCompromiso
              : 'Sin fecha compromiso; no se inventa un plazo legal.'}
          </p>
          <label className="block text-xs font-medium text-slate-600">Nota / criterio
            <textarea className={input} rows={2} maxLength={4000} value={nota} onChange={(e) => setNota(e.target.value)} disabled={!editable} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button className={btn} disabled={!editable || guardando} onClick={() => void guardarNota()}>Guardar nota</button>
            <button className={btn} disabled={!editable || guardando} onClick={() => void guardarEstado(expediente.estado)}>Guardar prioridad/plazo</button>
          </div>

          <div className="rounded-lg border border-slate-200 p-2">
            <h4 className="flex items-center gap-1 text-xs font-semibold text-slate-700"><FileCheck2 size={14} aria-hidden="true" /> Evidencia</h4>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select className="rounded-lg border border-outline-variant bg-surface-container-lowest px-2 py-1 text-xs" value={tipoEvidencia} onChange={(e) => setTipoEvidencia(e.target.value)} disabled={!editable || guardando} aria-label="Tipo de evidencia">
                <option value="acuse_cancelacion">Acuse de cancelación</option>
                <option value="nota_credito">Nota de crédito</option>
                <option value="xml">XML corregido</option>
                <option value="acuse_sat">Acuse SAT</option>
                <option value="otro">Otro</option>
              </select>
              <input type="file" className="text-xs" accept=".pdf,.xml,.png,.jpg,.jpeg" disabled={!editable || guardando} onChange={(e) => setArchivo(e.target.files?.[0] ?? null)} />
              <button className={btn} disabled={!editable || guardando || !archivo} onClick={() => void subir()}><Upload size={13} className="mr-1 inline" aria-hidden="true" />Subir evidencia</button>
            </div>
            <p className="mt-1 text-[11px] text-slate-500">PDF, XML, PNG o JPG; máximo 10 MB. Se guarda hash SHA-256 y no se puede borrar.</p>
            {evidencias.length > 0 && <ul className="mt-2 space-y-1">{evidencias.map((d) => <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 text-xs"><span>{d.fileName} · {d.tipoEvidencia} · {(d.sizeBytes / 1024).toFixed(0)} KB</span><button className="text-secondary underline" onClick={() => void abrirEvidencia(d.storagePath)}>Abrir</button></li>)}</ul>}
          </div>

          <div className="rounded-lg border border-slate-200 p-2">
            <h4 className="flex items-center gap-1 text-xs font-semibold text-slate-700"><History size={14} aria-hidden="true" /> Bitácora</h4>
            {eventos.length === 0 ? <p className="mt-1 text-xs text-slate-500">Sin eventos.</p> : <ul className="mt-2 space-y-1">{eventos.map((ev) => <li key={ev.id} className="text-xs text-slate-600"><span className="font-medium">{ev.tipo}</span> · {ev.detalle} <span className="text-slate-400">({new Date(ev.creadoEn).toLocaleString('es-MX')})</span></li>)}</ul>}
          </div>
        </div>
      )}
      <p className="mt-2 flex items-center gap-1 text-[11px] text-slate-500"><CheckCircle2 size={12} aria-hidden="true" /> Las correcciones son manuales; KONTIA no cancela ni reexpide CFDI.</p>
    </section>
  );
}
