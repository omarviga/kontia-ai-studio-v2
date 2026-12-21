import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  Mail,
  MessageCircle,
  NotebookPen,
  Phone,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  UserRound,
  UsersRound,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { PLANS } from '../lib/plans';
import { DEFAULT_TRIAL_DAYS, getTrialState, trialDaysLeft, type TrialState } from '../lib/ownerCrm';
import { agregarActividad, cargarActividades, cargarProspectos, convertirProspecto, crearProspecto, extenderPrueba, type Prospect, type ProspectActivity } from '../services/ownerCrmService';
import { Button } from './ui/button';
import { Alert } from './ui/alert';
import { LoadingState } from './ui/loading';

const FILTERS: Array<{ value: 'all' | TrialState; label: string }> = [
  { value: 'all', label: 'Todos' },
  { value: 'active', label: 'Activas' },
  { value: 'expiring', label: 'Por vencer' },
  { value: 'expired', label: 'Vencidas' },
  { value: 'converted', label: 'Convertidos' },
];

function formatDate(iso: string): string {
  const date = new Date(iso.length <= 10 ? iso + 'T12:00:00' : iso);
  return date.toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });
}

function initials(name: string): string {
  return name.split(' ').map((part) => part[0] ?? '').join('').slice(0, 2).toUpperCase();
}

function TrialBadge({ prospect, now }: { prospect: Prospect; now: string }) {
  const state = getTrialState(prospect, now);
  const label =
    state === 'converted'
      ? `Convertido · ${prospect.plan_name ?? 'cliente'}`
      : state === 'expired'
        ? 'Vencida'
        : state === 'expiring'
          ? 'Por vencer'
          : 'Activa';
  const className = state === 'expired' ? 'trial-badge' : `trial-badge is-${state}`;
  return (
    <span className={className}>
      <span />
      {label}
    </span>
  );
}

export function OwnerCrmPanel() {
  const { user } = useAuth();
  const [prospects, setProspects] = useState<Prospect[]>([]);
  const [activities, setActivities] = useState<ProspectActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | TrialState>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [convertOpen, setConvertOpen] = useState(false);
  const [contactName, setContactName] = useState('');
  const [firmName, setFirmName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [estimatedRfcs, setEstimatedRfcs] = useState(3);
  const [trialDays, setTrialDays] = useState<number>(DEFAULT_TRIAL_DAYS);
  const [notes, setNotes] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [activityKind, setActivityKind] = useState<'note' | 'call'>('note');
  const [activityBody, setActivityBody] = useState('');
  const [planName, setPlanName] = useState(PLANS[1]?.name ?? 'Despacho');
  const [now, setNow] = useState(() => new Date().toISOString());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date().toISOString()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const rows = await cargarProspectos();
      setProspects(rows);
      setSelectedId((current) => (current && rows.some((row) => row.id === current) ? current : (rows[0]?.id ?? null)));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No pudimos cargar los prospectos.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const selected = useMemo(() => prospects.find((item) => item.id === selectedId) ?? prospects[0] ?? null, [prospects, selectedId]);

  useEffect(() => {
    let vivo = true;
    if (!selected) {
      setActivities([]);
      return;
    }
    void cargarActividades(selected.id)
      .then((rows) => { if (vivo) setActivities(rows); })
      .catch(() => { if (vivo) setActivities([]); });
    return () => { vivo = false; };
  }, [selected?.id]);

  const counts = useMemo(() => ({
    active: prospects.filter((item) => getTrialState(item, now) === 'active').length,
    expiring: prospects.filter((item) => getTrialState(item, now) === 'expiring').length,
    expired: prospects.filter((item) => getTrialState(item, now) === 'expired').length,
    converted: prospects.filter((item) => getTrialState(item, now) === 'converted').length,
  }), [now, prospects]);

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    return prospects.filter((item) => {
      const state = getTrialState(item, now);
      const matchesFilter = filter === 'all' || state === filter;
      const haystack = `${item.contact_name} ${item.firm_name} ${item.email}`.toLowerCase();
      return matchesFilter && (!term || haystack.includes(term));
    });
  }, [filter, now, prospects, query]);

  const selectedActivities = useMemo(() => (selected ? activities.filter((item) => item.prospect_id === selected.id) : []), [activities, selected]);

  async function resetForm() {
    setContactName('');
    setFirmName('');
    setEmail('');
    setPhone('');
    setEstimatedRfcs(3);
    setTrialDays(DEFAULT_TRIAL_DAYS);
    setNotes('');
    setPassword('');
    setFormError('');
  }

  async function submitProspect(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFormError('');
    try {
      const prospect = await crearProspecto({ ownerId: user?.id ?? '', contactName, firmName, email, phone, estimatedRfcs, trialDays, notes, password });
      await refresh();
      setSelectedId(prospect.id);
      setAddOpen(false);
      setContactName('');
      setFirmName('');
      setEmail('');
      setPhone('');
      setEstimatedRfcs(3);
      setTrialDays(DEFAULT_TRIAL_DAYS);
      setNotes('');
      setPassword('');
      setFeedback(`Prospecto registrado. Su prueba de ${trialDays} días arrancó con fecha de vencimiento.`);
    } catch (failure) {
      setFormError(failure instanceof Error ? failure.message : 'No pudimos registrar al prospecto.');
    } finally {
      setBusy(false);
    }
  }

  async function extendTrial() {
    if (!selected) return;
    setBusy(true);
    try {
      await extenderPrueba(selected.id, user?.id ?? '');
      await refresh();
      setFeedback('Prueba extendida 7 días.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No pudimos extender la prueba.');
    } finally {
      setBusy(false);
    }
  }

  async function submitActivity(event: FormEvent) {
    event.preventDefault();
    if (!selected || activityBody.trim().length < 2) return;
    setBusy(true);
    try {
      await agregarActividad(selected.id, user?.id ?? '', activityKind, activityBody);
      setActivityBody('');
      const rows = await cargarActividades(selected.id);
      setActivities(rows);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No pudimos guardar la actividad.');
    } finally {
      setBusy(false);
    }
  }

  async function submitConversion(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    try {
      await convertirProspecto(selected.id, user?.id ?? '', planName);
      await refresh();
      setConvertOpen(false);
      setFeedback('Prospecto convertido a cliente.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No pudimos convertir al prospecto.');
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <LoadingState label="Cargando prospectos…" />;

  return (
    <>
      <div className="owner-admin-back">
        <Link to="/"><ArrowLeft size={14} />Ver espacio de clientes</Link>
        <span>Privado · No visible para tus clientes</span>
      </div>
      <section className="owner-admin-intro">
        <div>
          <span className="eyebrow"><Sparkles size={14} />Seguimiento simple, decisiones claras</span>
          <h1>Convierte pruebas en clientes.</h1>
          <p>Registra cada contacto, conoce sus días restantes y da seguimiento sin perder el contexto.</p>
        </div>
        <Button size="lg" onClick={() => setAddOpen(true)}><Plus />Nuevo prospecto</Button>
      </section>

      <section className="owner-metrics" aria-label="Resumen comercial">
        <article>
          <span className="metric-icon"><UsersRound /></span>
          <div><small>Pruebas activas</small><strong>{counts.active}</strong><p>Más de 3 días restantes</p></div>
        </article>
        <article>
          <span className="metric-icon is-warning"><CalendarClock /></span>
          <div><small>Por vencer</small><strong>{counts.expiring}</strong><p>Requieren seguimiento</p></div>
        </article>
        <article>
          <span className="metric-icon is-muted"><Clock3 /></span>
          <div><small>Pruebas vencidas</small><strong>{counts.expired}</strong><p>Oportunidades por cerrar</p></div>
        </article>
        <article>
          <span className="metric-icon is-success"><CircleDollarSign /></span>
          <div><small>Convertidos</small><strong>{counts.converted}</strong><p>Clientes registrados</p></div>
        </article>
      </section>

      {error && <Alert tone="danger" title="No pudimos completar la acción.">{error}</Alert>}
      {feedback && <Alert tone="success" title="Listo.">{feedback}</Alert>}

      {prospects.length === 0 ? (
        <section className="owner-empty">
          <span><UserRound /></span>
          <h2>Tu próximo cliente empieza aquí</h2>
          <p>Registra su correo y una prueba de 14 días. Después podrás anotar cada conversación y convertirlo a un plan.</p>
          <Button onClick={() => setAddOpen(true)}><Plus />Registrar primer prospecto</Button>
          <small>El registro no envía correos ni crea accesos automáticamente.</small>
        </section>
      ) : (
        <>
          <div className="owner-toolbar">
            <div className="search-field">
              <Search size={17} />
              <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar nombre, despacho o correo…" aria-label="Buscar prospectos" />
            </div>
            <div className="owner-filters" role="group" aria-label="Filtrar prospectos">
              {FILTERS.map((item) => (
                <Button key={item.value} variant="ghost" size="sm" className={filter === item.value ? 'active' : ''} onClick={() => setFilter(item.value)}>
                  {item.label}
                  {item.value !== 'all' && <span>{counts[item.value]}</span>}
                </Button>
              ))}
            </div>
          </div>
          <div className="owner-crm-layout">
            <section className="prospect-list" aria-label="Prospectos">
              <div className="prospect-list-heading">
                <strong>{visible.length} {visible.length === 1 ? 'registro' : 'registros'}</strong>
                <span>Periodo y contacto</span>
              </div>
              {visible.length === 0 ? (
                <div className="prospect-no-results">
                  <Search />
                  <p>No hay prospectos con estos filtros.</p>
                  <Button variant="ghost" size="sm" onClick={() => { setFilter('all'); setQuery(''); }}>Limpiar búsqueda</Button>
                </div>
              ) : (
                visible.map((item) => {
                  const state = getTrialState(item, now);
                  const days = trialDaysLeft(item.trial_ends_at, now);
                  return (
                    <button key={item.id} type="button" className={`prospect-row ${selected?.id === item.id ? 'is-selected' : ''}`} onClick={() => setSelectedId(item.id)}>
                      <span className="prospect-avatar">{initials(item.contact_name)}</span>
                      <span className="prospect-row-main">
                        <span>
                          <strong>{item.contact_name}</strong>
                          <TrialBadge prospect={item} now={now} />
                        </span>
                        <small>{item.firm_name}</small>
                        <small>{item.email}</small>
                        <span className="prospect-row-foot">
                          {state === 'converted' ? (<><Check size={13} />{item.plan_name}</>) : state === 'expired' ? (<>Venció el {formatDate(item.trial_ends_at)}</>) : (<><Clock3 size={13} />{days} {days === 1 ? 'día restante' : 'días restantes'}</>)}
                        </span>
                      </span>
                      <ChevronRight size={17} />
                    </button>
                  );
                })
              )}
            </section>
            {selected && (
              <aside className="prospect-detail">
                <div className="prospect-detail-top">
                  <div>
                    <TrialBadge prospect={selected} now={now} />
                    <h2>{selected.contact_name}</h2>
                    <p>{selected.firm_name}</p>
                  </div>
                  <span className="prospect-avatar large">{initials(selected.contact_name)}</span>
                </div>
                <div className="prospect-contact">
                  <a href={`mailto:${selected.email}`}><Mail />{selected.email}</a>
                  {selected.phone && <a href={`https://wa.me/${selected.phone.replace(/\D/g, '')}`} target="_blank" rel="noreferrer"><Phone />{selected.phone}<MessageCircle size={14} /></a>}
                  <span><Building2 />{selected.estimated_rfcs} RFC{selected.estimated_rfcs === 1 ? '' : 's'} estimados</span>
                </div>
                {selected.status === 'trial' ? (
                  <div className="trial-progress-block">
                    <div>
                      <span>{getTrialState(selected, now) === 'expired' ? 'La prueba terminó' : `${trialDaysLeft(selected.trial_ends_at, now)} días restantes`}</span>
                      <strong>Vence {formatDate(selected.trial_ends_at)}</strong>
                    </div>
                    <div className="trial-actions">
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => void extendTrial()}><Plus />7 días</Button>
                      <Button size="sm" disabled={busy} onClick={() => setConvertOpen(true)}>Convertir a cliente<ArrowRight /></Button>
                    </div>
                  </div>
                ) : (
                  <div className="converted-note">
                    <CheckCircle2 />
                    <div>
                      <strong>Cliente · {selected.plan_name}</strong>
                      <p>Convertido el {selected.converted_at ? formatDate(selected.converted_at) : formatDate(selected.updated_at)}. El cobro y el acceso se administran por separado.</p>
                    </div>
                  </div>
                )}
                {selected.notes && (
                  <div className="prospect-initial-notes">
                    <small>CONTEXTO INICIAL</small>
                    <p>{selected.notes}</p>
                  </div>
                )}
                <section className="activity-section">
                  <div className="activity-heading">
                    <h3>Seguimiento</h3>
                    <span>{selectedActivities.length} movimientos</span>
                  </div>
                  <form className="activity-form" onSubmit={(event) => void submitActivity(event)}>
                    <div className="activity-kind">
                      <Button type="button" variant={activityKind === 'note' ? 'secondary' : 'ghost'} size="sm" onClick={() => setActivityKind('note')}><NotebookPen />Nota</Button>
                      <Button type="button" variant={activityKind === 'call' ? 'secondary' : 'ghost'} size="sm" onClick={() => setActivityKind('call')}><Phone />Llamada</Button>
                    </div>
                    <textarea className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 font-body-md text-on-surface outline-none" value={activityBody} onChange={(event) => setActivityBody(event.target.value)} placeholder="Ej. Vio la demo de viáticos; retomamos el lunes…" maxLength={2000} required />
                    <Button type="submit" size="sm" disabled={busy || activityBody.trim().length < 2}>Guardar actividad</Button>
                  </form>
                  <div className="activity-timeline">
                    {selectedActivities.map((activity) => (
                      <ActivityItem key={activity.id} activity={activity} />
                    ))}
                  </div>
                </section>
              </aside>
            )}
          </div>
        </>
      )}

      {addOpen && (
        <div className="owner-dialog-overlay">
        <div className="owner-dialog" role="dialog" aria-modal="true" aria-label="Nuevo prospecto">
          <form className="owner-form" onSubmit={(event) => void submitProspect(event)}>
            <div className="owner-form-grid">
              <label>
                <span>Nombre del contacto</span>
                <input className="h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-md text-on-surface outline-none" value={contactName} onChange={(event) => setContactName(event.target.value)} required minLength={2} maxLength={100} placeholder="C.P. Mariana Torres" />
              </label>
              <label>
                <span>Despacho</span>
                <input className="h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-md text-on-surface outline-none" value={firmName} onChange={(event) => setFirmName(event.target.value)} required minLength={2} maxLength={140} placeholder="Torres y Asociados" />
              </label>
            </div>
            <label>
              <span>Correo del prospecto</span>
              <input className="h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-md text-on-surface outline-none" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required maxLength={254} placeholder="contacto@despacho.mx" />
            </label>
            <div className="owner-form-grid">
              <label>
                <span>WhatsApp <small>(opcional)</small></span>
                <input className="h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-md text-on-surface outline-none" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={30} placeholder="52 477 000 0000" />
              </label>
              <label>
                <span>RFC que administra</span>
                <input className="h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-md text-on-surface outline-none" type="number" min={1} max={10000} value={estimatedRfcs} onChange={(event) => setEstimatedRfcs(Number(event.target.value))} required />
              </label>
            </div>
            <label>
              <span>Contraseña temporal para acceso <small>(se comparte con el prospecto)</small></span>
              <input className="h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-md text-on-surface outline-none" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} maxLength={128} autoComplete="new-password" placeholder="Mínimo 8 caracteres" />
            </label>

            <fieldset className="trial-options">
              <legend>Duración de la prueba</legend>
              <div>
                {[7, 14, 30].map((days) => (
                  <button key={days} type="button" className={trialDays === days ? 'active' : ''} onClick={() => setTrialDays(days)}>
                    <strong>{days} días</strong>
                    {days === 14 && <span>Recomendada</span>}
                    {trialDays === days && <Check size={15} />}
                  </button>
                ))}
              </div>
            </fieldset>
            <label>
              <span>Notas iniciales <small>(opcional)</small></span>
              <textarea className="w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2 font-body-md text-on-surface outline-none" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={2000} placeholder="Número de RFC, necesidades o acuerdos de la primera conversación…" />
            </label>
            {formError && <p role="alert" className="font-body-sm text-error">{formError}</p>}
            <Button type="submit" size="lg" disabled={busy}>{busy ? 'Registrando…' : `Iniciar prueba de ${trialDays} días`}<ArrowRight /></Button>
          </form>
        </div>
        </div>
      )}

      {convertOpen && selected && (
        <div className="owner-dialog-overlay">
        <div className="owner-dialog small" role="dialog" aria-modal="true" aria-label="Convertir a cliente">
          <form className="owner-form" onSubmit={(event) => void submitConversion(event)}>
            <h3 className="font-headline-sm text-on-surface">Convertir a cliente</h3>
            <p className="font-body-md text-on-surface-variant">{selected.contact_name} · {selected.firm_name}</p>
            <label>
              <span>Plan comercial</span>
              <select className="h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 font-body-md text-on-surface outline-none" value={planName} onChange={(event) => setPlanName(event.target.value)}>
                {PLANS.map((plan) => <option key={plan.name} value={plan.name}>{plan.name} · ${plan.monthly} MXN/mes</option>)}
              </select>
            </label>
            <div className="notice"><ShieldCheck size={18} /><p>Esto actualiza tu seguimiento comercial. No activa cobros ni acceso a la plataforma.</p></div>
            <Button type="submit" disabled={busy}>{busy ? 'Guardando…' : 'Confirmar conversión'}</Button>
          </form>
        </div>
        </div>
      )}
    </>
  );
}

function ActivityItem({ activity }: { activity: ProspectActivity }) {
  const icon = activity.kind === 'call' ? <Phone /> : activity.kind === 'converted' ? <CheckCircle2 /> : activity.kind === 'trial_extended' ? <CalendarClock /> : activity.kind === 'created' ? <Plus /> : <NotebookPen />;
  return (
    <article className="activity-item">
      <span>{icon}</span>
      <div>
        <p>{activity.body}</p>
        <small>{formatDate(activity.created_at)}</small>
      </div>
    </article>
  );
}
