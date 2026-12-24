import { getSupabase } from '@/kontia/lib/supabase';
export type EstadoCargo = 'pending' | 'partial' | 'paid' | 'overdue' | 'cancelled';
export type TipoDescuento = 'none' | 'percent' | 'fixed';
export type MetodoPago = 'transfer' | 'cash' | 'card' | 'other';
export interface Plan { id: string; name: string; description: string | null; monthlyPriceCents: number; active: boolean; sortOrder: number; }
export interface Cliente { id: string; displayName: string; legalName: string | null; rfc: string | null; email: string | null; phone: string | null; notes: string | null; organizationId?: string | null; status: 'active'|'archived'; createdAt: string; }
export interface Suscripcion { id: string; clientId: string; planId: string | null; monthlyPriceCents: number; billingDay: number; startDate: string; status: 'active'|'paused'|'archived'; discountType: TipoDescuento; discountValue: number; }
export interface Cargo { id: string; clientId: string; subscriptionId: string | null; planId: string | null; period: string; concept: string; planName: string | null; subtotalCents: number; discountType: TipoDescuento; discountValue: number; discountCents: number; totalCents: number; paidCents: number; dueDate: string; status: EstadoCargo; notes: string | null; createdAt: string; }
export interface Pago { id: string; chargeId: string; amountCents: number; paymentDate: string; method: MetodoPago; reference: string | null; notes: string | null; createdAt: string; }

const mapPlan=(r:any):Plan=>({id:String(r.id),name:String(r.name),description:r.description??null,monthlyPriceCents:Number(r.monthly_price_cents),active:Boolean(r.active),sortOrder:Number(r.sort_order??100)});
const mapCliente=(r:any):Cliente=>({id:String(r.id),displayName:String(r.display_name),legalName:r.legal_name??null,rfc:r.rfc??null,email:r.email??null,phone:r.phone??null,notes:r.notes??null,organizationId:r.organization_id?String(r.organization_id):null,status:String(r.status) as Cliente['status'],createdAt:String(r.created_at)});
const mapSuscripcion=(r:any):Suscripcion=>({id:String(r.id),clientId:String(r.client_id),planId:r.plan_id?String(r.plan_id):null,monthlyPriceCents:Number(r.monthly_price_cents),billingDay:Number(r.billing_day),startDate:String(r.start_date),status:String(r.status) as Suscripcion['status'],discountType:String(r.discount_type??'none') as TipoDescuento,discountValue:Number(r.discount_value??0)});
const mapCargo=(r:any):Cargo=>({id:String(r.id),clientId:String(r.client_id),subscriptionId:r.subscription_id?String(r.subscription_id):null,planId:r.plan_id?String(r.plan_id):null,period:String(r.period),concept:String(r.concept),planName:r.plan_name??null,subtotalCents:Number(r.subtotal_cents),discountType:String(r.discount_type) as TipoDescuento,discountValue:Number(r.discount_value),discountCents:Number(r.discount_cents),totalCents:Number(r.total_cents),paidCents:Number(r.paid_cents),dueDate:String(r.due_date),status:String(r.status) as EstadoCargo,notes:r.notes??null,createdAt:String(r.created_at)});
const mapPago=(r:any):Pago=>({id:String(r.id),chargeId:String(r.charge_id),amountCents:Number(r.amount_cents),paymentDate:String(r.payment_date),method:String(r.method) as MetodoPago,reference:r.reference??null,notes:r.notes??null,createdAt:String(r.created_at)});

export const money = (cents:number):string => new Intl.NumberFormat('es-MX',{style:'currency',currency:'MXN'}).format((Number.isFinite(cents)?cents:0)/100);
export const fecha = (iso:string):string => { const d=new Date(iso.length<=10?iso+'T12:00:00':iso); return d.toLocaleDateString('es-MX',{day:'2-digit',month:'short',year:'numeric'}); };
export const hoyIso = ():string => new Date().toISOString().slice(0,10);
export function calcularDescuento(subtotalCents:number,tipo:TipoDescuento,valor:number):{discountCents:number;totalCents:number}{
  const subtotal=Math.max(0,Math.round(subtotalCents));
  if(tipo==='none') return {discountCents:0,totalCents:subtotal};
  const bruto=tipo==='percent'?Math.round(subtotal*(Math.min(100,Math.max(0,valor))/100)):Math.max(0,Math.round(valor));
  const discount=Math.min(subtotal,bruto);
  return {discountCents:discount,totalCents:subtotal-discount};
}
export function resumenPanel(cargos:Cargo[],pagos:Pago[],suscripciones:Suscripcion[],hoy=hoyIso()){
  const hoyD=new Date(hoy+'T12:00:00'); const fin7=new Date(hoyD); fin7.setDate(fin7.getDate()+7); const fin30=new Date(hoyD); fin30.setDate(fin30.getDate()+30);
  const saldo=(c:Cargo)=>Math.max(0,c.totalCents-c.paidCents);
  const vencidos=cargos.filter(c=>c.status!=='paid'&&c.status!=='cancelled'&&c.dueDate<hoy).reduce((a,c)=>a+saldo(c),0);
  const prox7=cargos.filter(c=>c.status!=='paid'&&c.status!=='cancelled'&&c.dueDate>=hoy&&c.dueDate<=fin7.toISOString().slice(0,10)).reduce((a,c)=>a+saldo(c),0);
  const porCobrar=cargos.filter(c=>c.status!=='cancelled').reduce((a,c)=>a+saldo(c),0);
  const mes=hoy.slice(0,7); const cobrado=pagos.filter(p=>p.paymentDate.slice(0,7)===mes).reduce((a,p)=>a+p.amountCents,0);
  const mrr=suscripciones.filter(s=>s.status==='active').reduce((a,s)=>a+s.monthlyPriceCents,0);
  return {vencidos,prox7,porCobrar,cobrado,mrr};
}
export async function cargarPlanes():Promise<Plan[]>{const {data,error}=await getSupabase().from('admin_plans').select('*').order('sort_order').order('name');if(error)throw new Error(error.message);return (data??[]).map(mapPlan);}
export async function cargarClientes():Promise<Cliente[]>{const {data,error}=await getSupabase().from('admin_clients').select('*').order('created_at',{ascending:false});if(error)throw new Error(error.message);return (data??[]).map(mapCliente);}
export async function cargarSuscripciones():Promise<Suscripcion[]>{const {data,error}=await getSupabase().from('admin_subscriptions').select('*').order('created_at',{ascending:false});if(error)throw new Error(error.message);return (data??[]).map(mapSuscripcion);}
export async function cargarCargos():Promise<Cargo[]>{const {data,error}=await getSupabase().from('admin_charges').select('*').order('due_date',{ascending:true});if(error)throw new Error(error.message);return (data??[]).map(mapCargo);}
export async function cargarPagos():Promise<Pago[]>{const {data,error}=await getSupabase().from('admin_payments').select('*').order('payment_date',{ascending:false}).order('created_at',{ascending:false});if(error)throw new Error(error.message);return (data??[]).map(mapPago);}
export async function crearPlan(input:{name:string;description?:string;monthlyPriceCents:number}):Promise<void>{const {error}=await getSupabase().from('admin_plans').insert({name:input.name,description:input.description||null,monthly_price_cents:input.monthlyPriceCents});if(error)throw new Error(error.message);}
export async function actualizarPlan(id:string,patch:{name?:string;description?:string;monthlyPriceCents?:number;active?:boolean}):Promise<void>{const {error}=await getSupabase().from('admin_plans').update({name:patch.name,description:patch.description,monthly_price_cents:patch.monthlyPriceCents,active:patch.active,updated_at:new Date().toISOString()}).eq('id',id);if(error)throw new Error(error.message);}
export async function crearCliente(input:{displayName:string;legalName?:string;rfc?:string;email?:string;phone?:string;notes?:string;organizationId?:string|null}):Promise<void>{const payload:Record<string,unknown>={display_name:input.displayName,legal_name:input.legalName||null,rfc:input.rfc||null,email:input.email||null,phone:input.phone||null,notes:input.notes||null};if(input.organizationId)payload['organization_id']=input.organizationId;const {error}=await getSupabase().from('admin_clients').insert(payload);if(error)throw new Error(error.message);}
export async function actualizarCliente(id:string,patch:Partial<Pick<Cliente,'displayName'|'legalName'|'rfc'|'email'|'phone'|'notes'|'organizationId'|'status'>>):Promise<void>{const row:any={updated_at:new Date().toISOString()};if(patch.displayName!==undefined)row.display_name=patch.displayName;if(patch.legalName!==undefined)row.legal_name=patch.legalName;if(patch.rfc!==undefined)row.rfc=patch.rfc;if(patch.email!==undefined)row.email=patch.email;if(patch.phone!==undefined)row.phone=patch.phone;if(patch.notes!==undefined)row.notes=patch.notes;if(patch.organizationId!==undefined)row.organization_id=patch.organizationId||null;if(patch.status!==undefined)row.status=patch.status;const {error}=await getSupabase().from('admin_clients').update(row).eq('id',id);if(error)throw new Error(error.message);}
export async function crearSuscripcion(input:{clientId:string;planId:string;monthlyPriceCents:number;billingDay:number;startDate:string;discountType:TipoDescuento;discountValue:number}):Promise<void>{const {error}=await getSupabase().from('admin_subscriptions').insert({client_id:input.clientId,plan_id:input.planId,monthly_price_cents:input.monthlyPriceCents,billing_day:input.billingDay,start_date:input.startDate,discount_type:input.discountType,discount_value:input.discountValue});if(error)throw new Error(error.message);}
export async function actualizarSuscripcion(id:string,patch:{status?:Suscripcion['status'];billingDay?:number;monthlyPriceCents?:number;discountType?:TipoDescuento;discountValue?:number}):Promise<void>{const row:any={updated_at:new Date().toISOString()};if(patch.status)row.status=patch.status;if(patch.billingDay)row.billing_day=patch.billingDay;if(patch.monthlyPriceCents!==undefined)row.monthly_price_cents=patch.monthlyPriceCents;if(patch.discountType)row.discount_type=patch.discountType;if(patch.discountValue!==undefined)row.discount_value=patch.discountValue;const {error}=await getSupabase().from('admin_subscriptions').update(row).eq('id',id);if(error)throw new Error(error.message);}
export async function sincronizarSuscripcionOrganizacion(params:{clientId:string;subscriptionStatus:'active'|'trial'|'past_due'|'suspended'|'cancelled';planCode?:string}):Promise<{synced:boolean;message?:string}>{try{const {data,error}=await getSupabase().rpc('admin_sync_subscription_status',{p_client_id:params.clientId,p_subscription_status:params.subscriptionStatus,p_plan_code:params.planCode??null});if(error)return {synced:false,message:error.message};return {synced:Boolean(data?.synced??true)};}catch(e){return {synced:false,message:e instanceof Error?e.message:'No sincronizado'};}}
export async function crearCargo(input:{clientId:string;planId?:string|null;period:string;concept:string;subtotalCents:number;discountType:TipoDescuento;discountValue:number;dueDate:string;notes?:string}):Promise<void>{const {discountCents,totalCents}=calcularDescuento(input.subtotalCents,input.discountType,input.discountValue);const {error}=await getSupabase().from('admin_charges').insert({client_id:input.clientId,plan_id:input.planId||null,period:input.period,concept:input.concept,subtotal_cents:Math.round(input.subtotalCents),discount_type:input.discountType,discount_value:input.discountValue,discount_cents:discountCents,total_cents:totalCents,due_date:input.dueDate,notes:input.notes||null});if(error)throw new Error(error.message);}
export async function generarCargos():Promise<number>{const {data,error}=await getSupabase().rpc('admin_generate_charges');if(error)throw new Error(error.message);return Number(data??0);}
export async function generarCargosPeriodo(periodIso:string):Promise<number>{const p=periodIso.length===7?periodIso+'-01':periodIso.slice(0,10);const {data,error}=await getSupabase().rpc('admin_generate_charges',{p_period:p});if(error)throw new Error(error.message);return Number(data??0);}
export async function refrescarEstados():Promise<number>{const {data,error}=await getSupabase().rpc('admin_refresh_charge_statuses');if(error)throw new Error(error.message);return Number(data??0);}
export async function cancelarCargo(id:string,motivo?:string):Promise<void>{const patch:Record<string,unknown>={status:'cancelled',updated_at:new Date().toISOString()};if(motivo?.trim())patch['notes']=motivo.trim();const {error}=await getSupabase().from('admin_charges').update(patch).eq('id',id);if(error)throw new Error(error.message);}
export async function crearPago(input:{chargeId:string;amountCents:number;paymentDate:string;method:MetodoPago;reference?:string;notes?:string}):Promise<void>{if(input.amountCents<=0)throw new Error('El importe debe ser mayor a cero.');const {error}=await getSupabase().from('admin_payments').insert({charge_id:input.chargeId,amount_cents:Math.round(input.amountCents),payment_date:input.paymentDate,method:input.method,reference:input.reference||null,notes:input.notes||null});if(error)throw new Error(error.message);}
export async function eliminarPago(id:string):Promise<void>{const {error}=await getSupabase().from('admin_payments').delete().eq('id',id);if(error)throw new Error(error.message);}
export async function cargarCatalogoOficial(existentes:readonly Plan[],catalogo:ReadonlyArray<{name:string;monthly:number;rfcs:number;users:number;history:string}>):Promise<number>{const nombres=new Set(existentes.map(p=>p.name.trim().toLowerCase()));let creados=0;for(const item of catalogo){if(nombres.has(item.name.trim().toLowerCase()))continue;await crearPlan({name:item.name,description:`Hasta ${item.rfcs} RFC · ${item.users} usuarios · ${item.history}`,monthlyPriceCents:Math.round(item.monthly*100)});creados+=1;}return creados;}

export interface AltaCompletaClienteInput {
  displayName: string;
  legalName?: string;
  rfc?: string;
  email?: string;
  phone?: string;
  notes?: string;
  planId?: string | null;
  monthlyPriceCents?: number;
  billingDay?: number;
  startDate?: string;
  discountType?: TipoDescuento;
  discountValue?: number;
  generarPrimerCargo?: boolean;
}

export interface AltaCompletaClienteResultado {
  cliente: Cliente;
  suscripcion: Suscripcion | null;
  primerCargo: Cargo | null;
}

export async function crearClienteConResultado(input: {
  displayName: string;
  legalName?: string;
  rfc?: string;
  email?: string;
  phone?: string;
  notes?: string;
}): Promise<Cliente> {
  const { data, error } = await getSupabase()
    .from("admin_clients")
    .insert({
      display_name: input.displayName.trim(),
      legal_name: input.legalName?.trim() || null,
      rfc: input.rfc?.trim().toUpperCase() || null,
      email: input.email?.trim() || null,
      phone: input.phone?.trim() || null,
      notes: input.notes?.trim() || null,
    })
    .select("*")
    .single();
  if (error || !data) throw new Error(error?.message || "No se pudo crear el cliente.");
  return mapCliente(data);
}

/**
 * Alta sencilla en un solo paso:
 *   1. Guarda el despacho/cliente en `admin_clients`.
 *   2. Si se eligió plan, crea la suscripción recurrente en `admin_subscriptions`.
 *   3. Si `generarPrimerCargo` está activo, dispara `admin_generate_charges` para
 *      el mes de inicio y devuelve el cargo recién creado con su referencia SPEI.
 */
export async function altaCompletaCliente(
  input: AltaCompletaClienteInput,
): Promise<AltaCompletaClienteResultado> {
  if (!input.displayName.trim()) {
    throw new Error("El nombre del cliente o despacho es obligatorio.");
  }

  const cliente = await crearClienteConResultado({
    displayName: input.displayName,
    ...(input.legalName ? { legalName: input.legalName } : {}),
    ...(input.rfc ? { rfc: input.rfc } : {}),
    ...(input.email ? { email: input.email } : {}),
    ...(input.phone ? { phone: input.phone } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
  });

  if (!input.planId) {
    return { cliente, suscripcion: null, primerCargo: null };
  }

  const priceCents = Math.max(0, Math.round(input.monthlyPriceCents ?? 0));
  const billingDay = Math.min(31, Math.max(1, Math.round(input.billingDay ?? 1)));
  const startDate = input.startDate?.slice(0, 10) || hoyIso();
  const discountType: TipoDescuento = input.discountType ?? "none";
  const discountValue = input.discountValue ?? 0;

  const { data: subData, error: subError } = await getSupabase()
    .from("admin_subscriptions")
    .insert({
      client_id: cliente.id,
      plan_id: input.planId,
      monthly_price_cents: priceCents,
      billing_day: billingDay,
      start_date: startDate,
      discount_type: discountType,
      discount_value: discountValue,
    })
    .select("*")
    .single();
  if (subError || !subData) {
    throw new Error(
      `El cliente se guardó, pero no se pudo activar su suscripción: ${subError?.message ?? "error desconocido"}`,
    );
  }
  const suscripcion = mapSuscripcion(subData);

  let primerCargo: Cargo | null = null;
  if (input.generarPrimerCargo) {
    const periodo = `${startDate.slice(0, 7)}-01`;
    await generarCargosPeriodo(periodo);
    const { data: cargoData } = await getSupabase()
      .from("admin_charges")
      .select("*")
      .eq("subscription_id", suscripcion.id)
      .eq("period", periodo)
      .maybeSingle();
    if (cargoData) {
      primerCargo = mapCargo(cargoData);
    }
  }

  return { cliente, suscripcion, primerCargo };
}
