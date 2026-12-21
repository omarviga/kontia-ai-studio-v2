// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * Fase B — cliente de la Edge Function `rep-import`.
 * El servidor valida permisos, XML, hash y correspondencia; aquí sólo se envía el archivo.
 */
import { getSupabase } from '@/kontia/lib/supabase';
import { notificarActualizacionPpdRep } from '@/kontia/hooks/useRepRealtimeSync';

export interface ImportacionRepResultado {
  ok: boolean;
  status: 'validated' | 'idempotent' | 'exception_required' | 'rejected';
  attempt_id?: string;
  warnings?: Array<{code:string;message:string}>;
  complement_id?: string;
  exception_id?: string;
  documents?: number;
  xml_hash?: string;
  errors?: Array<{ code: string; message: string }>;
  /** Resultado de la verificación criptográfica del SelloSAT en el importador. */
  sello_sat?: { estado: 'valido' | 'invalido' | 'no_verificable'; razon: string };
}

export interface ComplementoRepValidado {
  id: string;
  uuid: string;
  status: string;
  validated_at: string | null;
}

/** Complemento REP validado del cobro (para mostrar la tarjeta verde sin reimportar). */
export async function obtenerComplementoRep(collectionId: string): Promise<ComplementoRepValidado | null> {
  const { data, error } = await getSupabase()
    .from('payment_complements')
    .select('id, uuid, status, validated_at')
    .eq('payment_collection_id', collectionId)
    .order('imported_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return null;
  return {
    id: String(data.id),
    uuid: String(data.uuid),
    status: String(data.status),
    validated_at: data.validated_at ? String(data.validated_at) : null,
  };
}

export async function importarXmlRep(collectionId: string, archivo: File): Promise<ImportacionRepResultado> {
  if (!/\.xml$/i.test(archivo.name) && archivo.type !== 'application/xml' && archivo.type !== 'text/xml') {
    throw new Error('Selecciona un archivo XML.');
  }
  if (archivo.size > 5 * 1024 * 1024) throw new Error('El XML excede 5 MB.');
  const sb = getSupabase();
  const { data: sesion } = await sb.auth.getSession();
  const token = sesion.session?.access_token;
  if (!token) throw new Error('Se requiere sesión.');
  const env=import.meta.env;
  if(!env?.VITE_SUPABASE_URL)throw new Error('Falta configurar la URL de Supabase.');
  const url = `${env.VITE_SUPABASE_URL.replace(/\/$/,'')}/functions/v1/rep-import`;
  const body = new FormData();
  body.append('collection_id', collectionId);
  body.append('file', new Blob([archivo], { type: 'application/xml' }), archivo.name);
  let res:Response;
  try{res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: env.VITE_SUPABASE_PUBLISHABLE_KEY ?? env.VITE_SUPABASE_ANON_KEY ?? '',
    },
    body,
  });
  }catch{throw new Error('No se pudo confirmar la respuesta. Revisa el historial y reintenta el mismo XML; no confirmes nuevamente el cobro.');}
  const resultado = await leerResultadoImportacionRep(res);
  if (resultado.ok) {
    notificarActualizacionPpdRep({ collectionId, motivo: 'rep_xml_validated' });
  }
  return resultado;
}

export async function leerResultadoImportacionRep(res:Response):Promise<ImportacionRepResultado>{
  let data:ImportacionRepResultado;
  try{data=await res.json();}catch{throw new Error('El importador no devolvió JSON válido. Revisa su despliegue y el estado del cobro antes de reintentar.');}
  if(!data||typeof data.ok!=='boolean'||!['validated','idempotent','exception_required','rejected'].includes(data.status)||data.ok!==['validated','idempotent'].includes(data.status))throw new Error('Respuesta del importador no reconocida; consulta el estado persistido del cobro.');
  if (!res.ok && !['exception_required', 'rejected'].includes(data.status)) {
    throw new Error(data.errors?.[0]?.message ?? 'No se pudo importar el XML.');
  }
  return data;
}
