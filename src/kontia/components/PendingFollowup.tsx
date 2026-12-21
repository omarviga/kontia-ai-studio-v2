import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getSupabase } from '@/kontia/lib/supabase';
import { Button } from '@/kontia/components/ui/button';

export const ESTADOS: Record<string, string> = {
  todo: 'Por hacer',
  in_progress: 'En curso',
  waiting: 'En espera',
  attended: 'Atendido',
};

export function PendingFollowup({ orgId, entityId, pendingKey, userId, editable }: {
  orgId: string;
  entityId: string;
  pendingKey: string;
  userId: string;
  editable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<{ assignee: string; note: string } | null>(null);
  const [avance, setAvance] = useState<{ estado: string; motivo: string; fecha: string } | null>(null);
  const client = useQueryClient();
  const key = ['pending-followup', userId, entityId, pendingKey];
  const followup = useQuery({
    queryKey: key,
    enabled: open,
    retry: false,
    queryFn: async () => {
      const { data, error } = await getSupabase().from('dashboard_pending_followups')
        .select('assignee_user_id,note,progress,progress_reason,commitment_date').eq('legal_entity_id', entityId).eq('pending_key', pendingKey).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const members = useQuery({
    queryKey: ['pending-followup-members', userId, orgId, entityId],
    enabled: open && editable,
    retry: false,
    queryFn: async () => {
      const { data, error } = await getSupabase().rpc('dashboard_followup_members', { p_entity: entityId });
      if (error) throw error;
      return data as { user_id: string; full_name: string }[];
    },
  });
  const saved = { assignee: followup.data?.assignee_user_id ?? '', note: followup.data?.note ?? '' };
  const values = draft ?? saved;
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await getSupabase().from('dashboard_pending_followups').upsert({
        legal_entity_id: entityId,
        pending_key: pendingKey,
        assignee_user_id: values.assignee || null,
        note: values.note.trim(),
      }, { onConflict: 'legal_entity_id,pending_key' });
      if (error) throw error;
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['pending-followup-assigned', userId, entityId] }),
      ]);
      setDraft(null);
    },
  });

  const progreso = avance ?? {
    estado: followup.data?.progress ?? 'todo',
    motivo: followup.data?.progress_reason ?? '',
    fecha: followup.data?.commitment_date ?? '',
  };
  const puedeActualizar = Boolean(followup.data && (editable || saved.assignee === userId));
  const guardarAvance = useMutation({
    mutationFn: async () => {
      const { error } = await getSupabase().rpc('update_dashboard_pending_progress', {
        p_entity: entityId,
        p_key: pendingKey,
        p_progress: progreso.estado,
        p_reason: progreso.motivo.trim(),
        p_commitment: progreso.fecha || null,
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['pending-followup-assigned', userId, entityId] }),
      ]);
      setAvance(null);
    },
  });

  return (
    <details className="basis-full rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2"
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-label-sm font-semibold text-primary">Seguimiento</summary>
      {open && (
        <div className="mt-2 space-y-2 font-body-sm">
          {followup.isPending && <p role="status">Cargando seguimiento…</p>}
          {followup.isError && <p role="alert">No se pudo cargar el seguimiento.</p>}
          {followup.isSuccess && (
            editable ? (
              <form className="space-y-2" onSubmit={(event) => {
                event.preventDefault();
                if (members.isSuccess && draft && !save.isPending) save.mutate();
              }}>
                <label className="block">
                  Responsable
                  <select className="block w-full rounded border border-outline-variant p-2" value={values.assignee}
                    disabled={!members.isSuccess || save.isPending}
                    onChange={(event) => setDraft({ ...values, assignee: event.target.value })}>
                    <option value="">Sin asignar</option>
                    {values.assignee && !members.data?.some((member) => member.user_id === values.assignee) &&
                      <option value={values.assignee} disabled>Responsable no disponible</option>}
                    {members.data?.map((member) => <option key={member.user_id} value={member.user_id}>{member.full_name}</option>)}
                  </select>
                </label>
                <label className="block">
                  Nota de seguimiento
                  <textarea className="block w-full rounded border border-outline-variant p-2" rows={2}
                    maxLength={2000} value={values.note} disabled={save.isPending}
                    onChange={(event) => setDraft({ ...values, note: event.target.value })} />
                </label>
                {members.isError && <p role="alert">No se pudo cargar la lista de responsables.</p>}
                {save.isError && <p role="alert">No se guardó el seguimiento. Revisa el responsable seleccionado e intenta de nuevo.</p>}
                {save.isSuccess && !draft && <p role="status">Seguimiento guardado.</p>}
                <Button type="submit" size="sm" disabled={!draft || !members.isSuccess || save.isPending}>
                  {save.isPending ? 'Guardando…' : 'Guardar seguimiento'}
                </Button>
              </form>
            ) : (
              <>
                <p>{saved.assignee === userId ? 'Asignado a ti' : saved.assignee ? 'Asignado' : 'Sin asignar'}</p>
                <p className="whitespace-pre-wrap break-words">{saved.note || 'Sin nota de seguimiento'}</p>
              </>
            )
          )}
          {followup.isSuccess && (
            <section className="space-y-2 border-t border-outline-variant pt-3">
              <h3 className="font-semibold">Avance y fecha compromiso</h3>
              {puedeActualizar ? (
                <form className="space-y-2" onSubmit={(event) => {
                  event.preventDefault();
                  if (avance && !guardarAvance.isPending) guardarAvance.mutate();
                }}>
                  <label className="block">Estado
                    <select className="block w-full rounded border border-outline-variant p-2" value={progreso.estado}
                      disabled={guardarAvance.isPending} onChange={(event) => setAvance({ ...progreso, estado: event.target.value })}>
                      {Object.entries(ESTADOS).map(([id, nombre]) => <option key={id} value={id}>{nombre}</option>)}
                    </select>
                  </label>
                  <label className="block">Fecha compromiso
                    <input type="date" className="block w-full rounded border border-outline-variant p-2" value={progreso.fecha}
                      disabled={guardarAvance.isPending} onChange={(event) => setAvance({ ...progreso, fecha: event.target.value })} />
                  </label>
                  <label className="block">Motivo {progreso.estado === 'waiting' ? '(obligatorio)' : '(opcional)'}
                    <textarea className="block w-full rounded border border-outline-variant p-2" rows={2} maxLength={2000}
                      value={progreso.motivo} disabled={guardarAvance.isPending}
                      onChange={(event) => setAvance({ ...progreso, motivo: event.target.value })} />
                  </label>
                  {guardarAvance.isError && <p role="alert">No se pudo guardar el avance. Vuelve a abrir el seguimiento e intenta de nuevo.</p>}
                  {guardarAvance.isSuccess && !avance && <p role="status">Avance guardado.</p>}
                  <Button type="submit" size="sm" disabled={!avance || guardarAvance.isPending || (progreso.estado === 'waiting' && !progreso.motivo.trim())}>
                    {guardarAvance.isPending ? 'Guardando…' : 'Guardar avance'}
                  </Button>
                </form>
              ) : (
                <>
                  <p>{ESTADOS[progreso.estado]}{progreso.fecha && ` · Compromiso: ${progreso.fecha}`}</p>
                  {progreso.motivo && <p className="whitespace-pre-wrap break-words">{progreso.motivo}</p>}
                </>
              )}
              <p className="text-xs text-on-surface-variant">El aviso seguirá en la bandeja mientras el módulo detecte el pendiente.</p>
            </section>
          )}
        </div>
      )}
    </details>
  );
}
