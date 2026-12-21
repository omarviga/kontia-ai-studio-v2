import { getSupabase } from '@/kontia/lib/supabase';

export interface ChatTurn { role: 'user' | 'assistant'; content: string; }
export interface RespuestaAsistente { answer: string; tools_used?: string[]; modelo?: string; }

export async function preguntarAsistente(input: {
  organizationId: string;
  legalEntityId?: string;
  message: string;
  history: ChatTurn[];
}): Promise<RespuestaAsistente> {
  const { data: { session } } = await getSupabase().auth.getSession();
  if (!session?.access_token) throw new Error('Sesión expirada. Vuelve a iniciar sesión.');
  const response = await fetch('/api/agent', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      organization_id: input.organizationId,
      legal_entity_id: input.legalEntityId || undefined,
      message: input.message,
      history: input.history.slice(-8),
    }),
  });
  const payload = (await response.json().catch(() => null)) as (RespuestaAsistente & { error?: string }) | null;
  if (!response.ok) throw new Error(payload?.error ?? 'El asistente no respondió.');
  if (!payload?.answer) throw new Error('El asistente devolvió una respuesta vacía.');
  return payload;
}
