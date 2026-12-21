// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FileText, FileImage, FileSpreadsheet, Link2, Search, UploadCloud, Download, Eye,
  Share2, History, Archive, RotateCcw, X, Copy, Mail, MessageCircle, LayoutGrid, List,
} from 'lucide-react';
import {
  CATEGORIA_LABEL, CATEGORIAS_DOCUMENTO,
  archivarDocumento, cargarDocumentos, crearDocumentoEnlace, enlaceCorreo, enlaceWhatsApp,
  esPrevisualizable, filtrarDocumentos, formatearTamano, parseTags, subirDocumento,
  subirNuevaVersion, urlFirmadaVersion, urlParaCompartir,
  type CategoriaDocumento, type DocumentoConVersionActual, type VersionDocumento,
} from '../services/panelDocumentosService';
import { fecha } from '../services/panelVentasService';

const input = 'w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 text-sm outline-none focus:border-secondary';
const button = 'rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary disabled:opacity-40';
const secondary = 'inline-flex items-center gap-1.5 rounded-lg border border-outline-variant px-3 py-1.5 text-xs font-medium hover:bg-surface-container-low';

function tipoArchivo(doc: DocumentoConVersionActual): { etiqueta: string; clase: string } {
  if (doc.kind === 'link') return { etiqueta: 'ENLACE', clase: 'bg-sky-700' };
  const mime = doc.versionActual?.mimeType ?? '';
  if (mime === 'application/pdf') return { etiqueta: 'PDF', clase: 'bg-red-700' };
  if (mime.startsWith('image/')) return { etiqueta: 'IMAGEN', clase: 'bg-emerald-700' };
  if (mime.includes('presentation')) return { etiqueta: 'PPTX', clase: 'bg-orange-700' };
  if (mime.includes('wordprocessing')) return { etiqueta: 'DOCX', clase: 'bg-blue-800' };
  return { etiqueta: 'ARCHIVO', clase: 'bg-slate-700' };
}
function IconoTipo({ doc, size = 20 }: { doc: DocumentoConVersionActual; size?: number }) {
  if (doc.kind === 'link') return <Link2 size={size} />;
  const mime = doc.versionActual?.mimeType ?? '';
  if (mime.startsWith('image/')) return <FileImage size={size} />;
  if (mime.includes('presentation')) return <FileSpreadsheet size={size} />;
  return <FileText size={size} />;
}
/** Miniatura real solo para imágenes; el resto usa bloque tipográfico. */
function Miniatura({ doc }: { doc: DocumentoConVersionActual }) {
  const [url, setUrl] = useState<string | null>(null);
  const esImagen = doc.kind === 'file' && (doc.versionActual?.mimeType ?? '').startsWith('image/');
  useEffect(() => {
    if (!esImagen || !doc.versionActual) return;
    let vivo = true;
    void urlFirmadaVersion(doc.versionActual).then((u) => { if (vivo) setUrl(u); }).catch(() => undefined);
    return () => { vivo = false; };
  }, [esImagen, doc.versionActual]);
  const tipo = tipoArchivo(doc);
  if (url) return <img alt={doc.title} src={url} className="h-28 w-full rounded-t-[10px] object-cover" />;
  return (
    <div className={`flex h-28 items-end justify-between rounded-t-[10px] p-3 text-white ${tipo.clase}`}>
      <IconoTipo doc={doc} size={28} />
      <span className="text-xs font-bold tracking-widest">{tipo.etiqueta}</span>
    </div>
  );
}

export function DocumentosVentasPanel() {
  const [docs, setDocs] = useState<DocumentoConVersionActual[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [busqueda, setBusqueda] = useState('');
  const [categoria, setCategoria] = useState('all');
  const [tag, setTag] = useState('');
  const [verArchivados, setVerArchivados] = useState(false);
  const [vista, setVista] = useState<'grid' | 'list'>('grid');
  const [detalle, setDetalle] = useState<DocumentoConVersionActual | null>(null);
  const [vistaPrevia, setVistaPrevia] = useState<{ url: string; mimeType: string; title: string } | null>(null);
  const [compartirDe, setCompartirDe] = useState<string | null>(null);
  const [form, setForm] = useState({ title: '', description: '', category: 'ficha_producto' as CategoriaDocumento, tags: '', externalUrl: '' });
  const [archivos, setArchivos] = useState<File[]>([]);
  const [modo, setModo] = useState<'file' | 'link'>('file');
  const [subiendo, setSubiendo] = useState(false);
  const [arrastrando, setArrastrando] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [archivoVersion, setArchivoVersion] = useState<File | null>(null);
  const [notaVersion, setNotaVersion] = useState('');
  const [nuevaVersionPara, setNuevaVersionPara] = useState<string | null>(null);

  const cargar = useCallback(async () => {
    setCargando(true); setError(null);
    try { setDocs(await cargarDocumentos()); }
    catch (e) { setError((e as Error).message); }
    finally { setCargando(false); }
  }, []);
  useEffect(() => { void cargar(); }, [cargar]);

  const tagsDisponibles = useMemo(() => [...new Set(docs.flatMap((d) => d.tags))].sort(), [docs]);
  const visibles = useMemo(
    () => filtrarDocumentos(docs, { busqueda, categoria, tag: tag || undefined, incluirArchivados: verArchivados }),
    [docs, busqueda, categoria, tag, verArchivados]
  );
  const conteoCategoria = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of docs.filter((x) => x.status === 'active')) m.set(d.category, (m.get(d.category) ?? 0) + 1);
    return m;
  }, [docs]);
  const activos = docs.filter((d) => d.status === 'active').length;
  const actualizadosSemana = docs.filter((d) => Date.now() - new Date(d.updatedAt).getTime() < 7 * 864e5).length;

  const ejecutar = async (fn: () => Promise<void>, msg: string) => {
    setError(null); setAviso(null);
    try { await fn(); await cargar(); setAviso(msg); }
    catch (e) { setError((e as Error).message); }
  };

  const guardar = async () => {
    setSubiendo(true);
    try {
      if (modo === 'link') {
        if (!form.title.trim()) { setError('El título es obligatorio.'); return; }
        await ejecutar(() => crearDocumentoEnlace({ title: form.title, description: form.description, category: form.category, tags: parseTags(form.tags), externalUrl: form.externalUrl }), 'Enlace guardado en la biblioteca.');
      } else {
        if (archivos.length === 0) { setError('Elige o arrastra al menos un archivo.'); return; }
        await ejecutar(async () => {
          for (const file of archivos) {
            const titulo = archivos.length === 1 && form.title.trim() ? form.title.trim() : file.name.replace(/\.[^.]+$/, '');
            await subirDocumento({ title: titulo, description: form.description, category: form.category, tags: parseTags(form.tags), file });
          }
        }, `${archivos.length} documento(s) subido(s) a la biblioteca.`);
        setArchivos([]);
      }
      setForm({ title: '', description: '', category: 'ficha_producto', tags: '', externalUrl: '' });
    } finally { setSubiendo(false); }
  };

  const abrirVersion = async (v: VersionDocumento, descargar: boolean, doc: DocumentoConVersionActual) => {
    try {
      const url = await urlFirmadaVersion(v, descargar);
      if (!descargar && esPrevisualizable(v.mimeType)) setVistaPrevia({ url, mimeType: v.mimeType, title: doc.title });
      else window.open(url, '_blank', 'noopener');
    } catch (e) { setError((e as Error).message); }
  };

  const compartir = async (doc: DocumentoConVersionActual, canal: 'copiar' | 'whatsapp' | 'correo') => {
    try {
      const url = doc.kind === 'link' ? (doc.externalUrl ?? '') : doc.versionActual ? await urlParaCompartir(doc.versionActual) : '';
      if (!url) { setError('Este documento no tiene archivo para compartir.'); return; }
      const texto = `Te comparto «${doc.title}» de Kontia:`;
      if (canal === 'copiar') {
        await navigator.clipboard.writeText(url);
        setAviso(doc.kind === 'link' ? 'Enlace copiado.' : 'Enlace copiado (válido 24 horas).');
      } else if (canal === 'whatsapp') window.open(enlaceWhatsApp(texto, url), '_blank', 'noopener');
      else window.location.href = enlaceCorreo(doc.title, `${texto}\n${url}`);
      setCompartirDe(null);
    } catch (e) { setError((e as Error).message); }
  };

  const guardarNuevaVersion = async (doc: DocumentoConVersionActual) => {
    if (!archivoVersion) { setError('Elige el archivo de la nueva versión.'); return; }
    await ejecutar(() => subirNuevaVersion({ documentId: doc.id, currentVersion: doc.currentVersion, file: archivoVersion, changeNote: notaVersion }), `Nueva versión (v${doc.currentVersion + 1}) guardada.`);
    setNuevaVersionPara(null); setArchivoVersion(null); setNotaVersion(''); setDetalle(null);
  };

  const acciones = (d: DocumentoConVersionActual) => (
    <div className="flex flex-wrap items-center gap-1.5">
      {d.kind === 'link' && d.externalUrl && <a className={secondary} href={d.externalUrl} target="_blank" rel="noopener noreferrer"><Eye size={13} /> Abrir</a>}
      {d.kind === 'file' && d.versionActual && <>
        {esPrevisualizable(d.versionActual.mimeType) && <button className={secondary} onClick={() => void abrirVersion(d.versionActual!, false, d)}><Eye size={13} /> Ver</button>}
        <button className={secondary} onClick={() => void abrirVersion(d.versionActual!, true, d)}><Download size={13} /> Descargar</button>
      </>}
      <div className="relative">
        <button className={secondary} aria-expanded={compartirDe === d.id} onClick={() => setCompartirDe(compartirDe === d.id ? null : d.id)}><Share2 size={13} /> Compartir</button>
        {compartirDe === d.id && (
          <div className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-outline-variant bg-white p-1.5 shadow-xl">
            <button className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-surface-container-low" onClick={() => void compartir(d, 'copiar')}><Copy size={13} /> Copiar enlace (24 h)</button>
            <button className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-surface-container-low" onClick={() => void compartir(d, 'whatsapp')}><MessageCircle size={13} /> Enviar por WhatsApp</button>
            <button className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-surface-container-low" onClick={() => void compartir(d, 'correo')}><Mail size={13} /> Enviar por correo</button>
          </div>
        )}
      </div>
      <button className={secondary} onClick={() => setDetalle(d)}><History size={13} /> Detalle</button>
    </div>
  );

  return (
    <section className="space-y-4">
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {aviso && <p className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{aviso}</p>}

      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <p className="text-sm"><strong className="text-2xl font-bold tabular-nums">{activos}</strong> <span className="text-on-surface-variant">documentos activos</span></p>
        <p className="text-sm"><strong className="text-2xl font-bold tabular-nums">{actualizadosSemana}</strong> <span className="text-on-surface-variant">actualizados esta semana</span></p>
        <p className="text-sm"><strong className="text-2xl font-bold tabular-nums">{tagsDisponibles.length}</strong> <span className="text-on-surface-variant">etiquetas</span></p>
      </div>

      <div
        className={`rounded-xl border-2 border-dashed p-4 transition-colors ${arrastrando ? 'border-primary bg-primary/5' : 'border-outline-variant bg-surface-container-lowest'}`}
        onDragOver={(e) => { e.preventDefault(); setArrastrando(true); }}
        onDragLeave={() => setArrastrando(false)}
        onDrop={(e) => { e.preventDefault(); setArrastrando(false); setModo('file'); setArchivos([...e.dataTransfer.files]); }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <UploadCloud size={26} className="text-on-surface-variant" />
            <div>
              <p className="font-semibold">Arrastra archivos aquí o elige desde tu equipo</p>
              <p className="text-xs text-on-surface-variant">PDF, DOCX, PPTX, PNG, JPG, WEBP · máx. 25 MB c/u · puedes soltar varios a la vez</p>
            </div>
          </div>
          <div className="flex gap-2">
            <button className={modo === 'file' ? button : secondary} onClick={() => { setModo('file'); fileRef.current?.click(); }}>Elegir archivos</button>
            <button className={modo === 'link' ? button : secondary} onClick={() => setModo('link')}>Agregar enlace</button>
          </div>
        </div>
        <input ref={fileRef} className="hidden" type="file" multiple accept=".pdf,.docx,.pptx,.png,.jpg,.jpeg,.webp" onChange={(e) => setArchivos([...(e.target.files ?? [])])} />
        {archivos.length > 0 && <p className="mt-2 text-xs font-medium">{archivos.map((f) => f.name).join(' · ')}</p>}
        <div className="mt-3 grid gap-2 md:grid-cols-4">
          <input className={input} placeholder={archivos.length > 1 ? 'Título (se usa el nombre de cada archivo)' : 'Título'} value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
          <select className={input} value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as CategoriaDocumento }))}>
            {CATEGORIAS_DOCUMENTO.map((c) => <option key={c} value={c}>{CATEGORIA_LABEL[c]}</option>)}
          </select>
          <input className={input} placeholder="Etiquetas: Kontia, nómina, precios" value={form.tags} onChange={(e) => setForm((f) => ({ ...f, tags: e.target.value }))} />
          {modo === 'link'
            ? <input className={input} placeholder="https://…" value={form.externalUrl} onChange={(e) => setForm((f) => ({ ...f, externalUrl: e.target.value }))} />
            : <input className={input} placeholder="Descripción breve" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />}
        </div>
        {modo === 'link' && <input className={input + ' mt-2'} placeholder="Descripción breve" value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />}
        <button className={button + ' mt-3'} disabled={subiendo} onClick={() => void guardar()}>{subiendo ? 'Subiendo…' : modo === 'link' ? 'Guardar enlace' : 'Subir a la biblioteca'}</button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="relative min-w-64 flex-1">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant" />
          <input className={input + ' pl-9'} placeholder="Busca una ficha, argumentario, etiqueta…" value={busqueda} onChange={(e) => setBusqueda(e.target.value)} />
        </label>
        <select className={input + ' w-auto'} value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">Todas las etiquetas</option>
          {tagsDisponibles.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <div className="flex rounded-lg border border-outline-variant" role="group" aria-label="Vista">
          <button className={`px-3 py-2 ${vista === 'grid' ? 'bg-primary text-on-primary' : ''}`} aria-label="Vista de tarjetas" onClick={() => setVista('grid')}><LayoutGrid size={15} /></button>
          <button className={`px-3 py-2 ${vista === 'list' ? 'bg-primary text-on-primary' : ''}`} aria-label="Vista de lista" onClick={() => setVista('list')}><List size={15} /></button>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={verArchivados} onChange={(e) => setVerArchivados(e.target.checked)} /> Archivados</label>
      </div>

      <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Categorías">
        {[['all', 'Todo', activos], ...CATEGORIAS_DOCUMENTO.map((c) => [c, CATEGORIA_LABEL[c], conteoCategoria.get(c) ?? 0] as const)].map(([id, label, n]) => (
          <button key={String(id)} role="tab" aria-selected={categoria === id} onClick={() => setCategoria(String(id))}
            className={categoria === id ? 'rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-on-primary' : 'rounded-full border border-outline-variant px-3.5 py-1.5 text-xs hover:bg-surface-container-low'}>
            {String(label)} <span className="opacity-70">{String(n)}</span>
          </button>
        ))}
      </div>

      {cargando ? <p className="p-8 text-sm text-on-surface-variant">Cargando biblioteca…</p> : visibles.length === 0 ? (
        <div className="rounded-xl border border-outline-variant bg-surface-container-lowest p-10 text-center">
          <UploadCloud size={32} className="mx-auto text-on-surface-variant" />
          <p className="mt-2 font-semibold">{docs.length === 0 ? 'Tu biblioteca está vacía' : 'Nada coincide con ese filtro'}</p>
          <p className="text-sm text-on-surface-variant">{docs.length === 0 ? 'Arrastra la primera ficha o argumentario arriba y quedará disponible para todo el equipo.' : 'Prueba otra búsqueda o categoría.'}</p>
        </div>
      ) : vista === 'grid' ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {visibles.map((d) => (
            <article key={d.id} className="overflow-hidden rounded-[10px] border border-outline-variant bg-surface-container-lowest shadow-sm">
              <button className="block w-full text-left" onClick={() => d.versionActual && esPrevisualizable(d.versionActual.mimeType) ? void abrirVersion(d.versionActual, false, d) : setDetalle(d)}>
                <Miniatura doc={d} />
              </button>
              <div className="space-y-2 p-3.5">
                <div>
                  <h3 className="leading-snug font-semibold">{d.title}</h3>
                  <p className="mt-0.5 line-clamp-2 text-xs text-on-surface-variant">{d.description || 'Sin descripción'}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <span className="rounded bg-surface-container-high px-1.5 py-0.5 text-[11px] font-semibold">{CATEGORIA_LABEL[d.category]}</span>
                  {d.tags.slice(0, 3).map((t) => <span key={t} className="rounded bg-surface-container-low px-1.5 py-0.5 text-[11px]">{t}</span>)}
                  {d.status === 'archived' && <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px]">archivado</span>}
                </div>
                <p className="text-[11px] text-on-surface-variant">
                  {d.kind === 'file' && d.versionActual ? `v${d.versionActual.version} · ${formatearTamano(d.versionActual.sizeBytes)} · ` : ''}Actualizado {fecha(d.updatedAt)}
                </p>
                {acciones(d)}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div className="divide-y divide-outline-variant/60 rounded-xl border border-outline-variant bg-surface-container-lowest">
          {visibles.map((d) => (
            <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="flex min-w-0 items-center gap-3">
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-white ${tipoArchivo(d).clase}`}><IconoTipo doc={d} size={16} /></span>
                <div className="min-w-0">
                  <p className="truncate font-semibold">{d.title}</p>
                  <p className="text-xs text-on-surface-variant">{CATEGORIA_LABEL[d.category]}{d.tags.length ? ` · ${d.tags.join(', ')}` : ''} · Actualizado {fecha(d.updatedAt)}</p>
                </div>
              </div>
              {acciones(d)}
            </div>
          ))}
        </div>
      )}

      {detalle && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-label={`Detalle de ${detalle.title}`}>
          <div className="max-h-[90vh] w-full max-w-2xl overflow-auto rounded-2xl bg-white p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold">{detalle.title}</h3>
                <p className="text-xs text-on-surface-variant">{CATEGORIA_LABEL[detalle.category]} · Actualizado {fecha(detalle.updatedAt)}{detalle.tags.length ? ` · ${detalle.tags.join(', ')}` : ''}</p>
              </div>
              <button aria-label="Cerrar detalle" onClick={() => setDetalle(null)}><X size={20} /></button>
            </div>
            <p className="mt-2 text-sm">{detalle.description || 'Sin descripción'}</p>
            <div className="mt-3">{acciones(detalle)}</div>
            {detalle.kind === 'file' && (
              <div className="mt-4 space-y-2">
                <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-container-low p-3">
                  <input className={input + ' max-w-xs'} type="file" accept=".pdf,.docx,.pptx,.png,.jpg,.jpeg,.webp" onChange={(e) => setArchivoVersion(e.target.files?.[0] ?? null)} />
                  <input className={input + ' max-w-xs'} placeholder="Nota del cambio" value={notaVersion} onChange={(e) => setNotaVersion(e.target.value)} />
                  <button className={button} onClick={() => { setNuevaVersionPara(detalle.id); void guardarNuevaVersion(detalle); }}>Guardar v{detalle.currentVersion + 1}</button>
                </div>
                <h4 className="flex items-center gap-1.5 text-sm font-semibold"><History size={14} /> Historial de versiones</h4>
                {detalle.versiones.map((v) => (
                  <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/50 py-1.5 text-xs">
                    <span>v{v.version} · {v.fileName} · {formatearTamano(v.sizeBytes)} · {fecha(v.createdAt)}{v.changeNote ? ` · ${v.changeNote}` : ''}</span>
                    <button className="underline" onClick={() => void abrirVersion(v, true, detalle)}>Descargar</button>
                  </div>
                ))}
                <button className={secondary} onClick={() => void ejecutar(() => archivarDocumento(detalle.id, detalle.status !== 'archived'), detalle.status === 'archived' ? 'Documento reactivado.' : 'Documento archivado.').then(() => setDetalle(null))}>
                  {detalle.status === 'archived' ? <><RotateCcw size={13} /> Reactivar</> : <><Archive size={13} /> Archivar</>}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {vistaPrevia && (
        <div className="fixed inset-0 z-[121] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-label={`Vista previa de ${vistaPrevia.title}`}>
          <div className="flex max-h-[92vh] w-full max-w-4xl flex-col rounded-2xl bg-white p-4 shadow-2xl">
            <div className="flex items-center justify-between"><h3 className="font-semibold">{vistaPrevia.title}</h3><button aria-label="Cerrar vista previa" onClick={() => setVistaPrevia(null)}><X size={20} /></button></div>
            {vistaPrevia.mimeType === 'application/pdf'
              ? <iframe title={vistaPrevia.title} src={vistaPrevia.url} className="mt-3 h-[74vh] w-full rounded-lg border" />
              : <img alt={vistaPrevia.title} src={vistaPrevia.url} className="mt-3 max-h-[74vh] w-full rounded-lg object-contain" />}
          </div>
        </div>
      )}
    </section>
  );
}

