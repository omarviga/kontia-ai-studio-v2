// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { getSupabase } from '@/kontia/lib/supabase';
import { validarClabe } from './bankValidation';

export type TipoImportacion = 'cuentas_proveedor' | 'proveedores' | 'clientes' | 'cuentas_propias' | 'contribuyentes' | 'catalogo_contpaq' | 'polizas_contpaq';
export interface PlantillaImportacion { tipo: TipoImportacion; titulo: string; descripcion: string; columnas: string[]; ejemplo: string[][]; }
export const PLANTILLAS: PlantillaImportacion[] = [
  { tipo: 'cuentas_proveedor', titulo: 'Cuentas bancarias de proveedores', descripcion: 'CLABE y beneficiario para validar pagos.', columnas: ['rfc_proveedor', 'banco', 'alias', 'clabe', 'beneficiario'], ejemplo: [['AAA010101AAA', 'BBVA', 'Cuenta principal', '012180001234567897', 'PROVEEDOR SA DE CV']] },
  { tipo: 'proveedores', titulo: 'Datos de proveedores', descripcion: 'Contacto y condiciones que no vienen en el CFDI.', columnas: ['rfc', 'razon_social', 'contacto', 'email', 'telefono', 'dias_credito', 'metodo_pago', 'moneda'], ejemplo: [['AAA010101AAA', 'PROVEEDOR SA DE CV', 'Juan Pérez', 'pagos@proveedor.mx', '5512345678', '30', 'PPD', 'MXN']] },
  { tipo: 'clientes', titulo: 'Datos de clientes', descripcion: 'Condiciones de crédito y contacto.', columnas: ['rfc', 'razon_social', 'contacto', 'email', 'telefono', 'dias_credito'], ejemplo: [['BBB010101BBB', 'CLIENTE SA DE CV', 'María López', 'cobranza@cliente.mx', '5587654321', '30']] },
  { tipo: 'cuentas_propias', titulo: 'Cuentas bancarias propias', descripcion: 'Cuentas de la entidad para tesorería y conciliación.', columnas: ['banco', 'cuenta', 'clabe', 'moneda'], ejemplo: [['BBVA', '0123456789', '012180001234567890', 'MXN']] },
  { tipo: 'contribuyentes', titulo: 'Alta masiva de contribuyentes (RFC)', descripcion: 'Registra varias empresas/contribuyentes a la vez en la organización.', columnas: ['rfc', 'razon_social', 'regimen'], ejemplo: [['AAA010101AAA', 'EMPRESA SA DE CV', '601']] },
  { tipo: 'catalogo_contpaq', titulo: 'Catálogo de cuentas (migración CONTPAQ)', descripcion: 'Importa el catálogo contable exportado de CONTPAQ. Resuelve la jerarquía por código.', columnas: ['account_code', 'account_name', 'account_type', 'sat_grouping_code', 'parent_code'], ejemplo: [['1101', 'Caja', 'activo', '101', ''], ['1102', 'Bancos', 'activo', '102', ''], ['6010', 'Gastos generales', 'gastos', '501', '']] },
  { tipo: 'polizas_contpaq', titulo: 'Pólizas de diario (migración CONTPAQ)', descripcion: 'Importa pólizas a la bandeja de posteo (journal_imports). Una fila por movimiento.', columnas: ['fecha', 'folio', 'clase', 'concepto', 'cuenta', 'cuenta_nombre', 'debe', 'haber'], ejemplo: [['2026-01-15', 'P-001', 'Diario', 'Venta de contado', '1102', 'Bancos', '1160', ''], ['2026-01-15', 'P-001', 'Diario', 'Venta de contado', '4010', 'Ingresos', '', '1000'], ['2026-01-15', 'P-001', 'Diario', 'IVA trasladado', '2111', 'IVA trasladado', '', '160']] },
];
export function templateCsv(tipo: TipoImportacion): string {
  const p = PLANTILLAS.find((x) => x.tipo === tipo); if (!p) return '';
  return [p.columnas.join(','), ...p.ejemplo.map((e) => e.map((c) => /[",]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c).join(','))].join('\n');
}
export function parseCsv(texto: string): string[][] {
  const filas: string[][] = []; let actual: string[] = []; let campo = ''; let comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"') { if (texto[i + 1] === '"') { campo += '"'; i++; } else comillas = false; }
      else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ',') { actual.push(campo.trim()); campo = ''; }
    else if (c === '\n') { actual.push(campo.trim()); if (actual.some((x) => x)) filas.push(actual); actual = []; campo = ''; }
    else if (c !== '\r') campo += c;
  }
  actual.push(campo.trim()); if (actual.some((x) => x)) filas.push(actual);
  return filas;
}
const RFC = /^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIPO_CUENTA: Record<string, string> = {
  activo: 'asset', pasivo: 'liability', capital: 'equity', patrimonio: 'equity',
  ingresos: 'revenue', ingreso: 'revenue', gastos: 'expense', gasto: 'expense',
  costos: 'cost', costo: 'cost',
  asset: 'asset', liability: 'liability', equity: 'equity', revenue: 'revenue', expense: 'expense', cost: 'cost',
};
function normalizarTipoCuenta(valor: string): string | null {
  return TIPO_CUENTA[valor.trim().toLowerCase()] ?? null;
}
export { normalizarTipoCuenta };

export interface PolizaContpaq {
  fecha: string;
  folio: string | null;
  clase: string;
  concepto: string;
  lineas: Array<{ numero: number; cuenta: string; concepto: string; debe: number; haber: number }>;
  totalDebe: number;
  totalHaber: number;
  diferencia: number;
  cuadra: boolean;
}

/** Agrupa filas (una por movimiento) en pólizas y calcula el cuadre. Puro. */
export function agruparPolizasContpaq(filas: Array<Record<string, string>>): PolizaContpaq[] {
  const grupos = new Map<string, PolizaContpaq>();
  for (const f of filas) {
    const key = `${f.fecha}|${f.folio ?? ''}`;
    let g = grupos.get(key);
    if (!g) {
      g = { fecha: f.fecha, folio: f.folio || null, clase: f.clase || 'Diario', concepto: f.concepto || '', lineas: [], totalDebe: 0, totalHaber: 0, diferencia: 0, cuadra: false };
      grupos.set(key, g);
    }
    g.lineas.push({ numero: g.lineas.length + 1, cuenta: f.cuenta, concepto: f.cuenta_nombre || f.concepto || '', debe: Number(f.debe || 0), haber: Number(f.haber || 0) });
  }
  for (const g of grupos.values()) {
    g.totalDebe = Math.round(g.lineas.reduce((a, l) => a + l.debe, 0) * 100) / 100;
    g.totalHaber = Math.round(g.lineas.reduce((a, l) => a + l.haber, 0) * 100) / 100;
    g.diferencia = Math.round((g.totalDebe - g.totalHaber) * 100) / 100;
    g.cuadra = Math.abs(g.diferencia) < 0.01;
  }
  return [...grupos.values()];
}

function hashTexto(texto: string): string {
  let h = 5381;
  for (let i = 0; i < texto.length; i++) h = ((h << 5) + h + texto.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}
export interface ErrorFila { fila: number; campo: string; mensaje: string; }
export function validarFilas(tipo: TipoImportacion, filas: string[][]): { validas: Array<Record<string, string>>; errores: ErrorFila[] } {
  const p = PLANTILLAS.find((x) => x.tipo === tipo); if (!p) return { validas: [], errores: [{ fila: 0, campo: '', mensaje: 'Tipo inválido.' }] };
  if (!filas.length) return { validas: [], errores: [{ fila: 0, campo: '', mensaje: 'El archivo está vacío.' }] };
  const headers = filas[0].map((h) => h.toLowerCase().trim());
  const faltantes = p.columnas.filter((c) => !headers.includes(c));
  if (faltantes.length) return { validas: [], errores: [{ fila: 1, campo: '' , mensaje: 'Faltan columnas: ' + faltantes.join(', ') }] };
  const validas: Array<Record<string, string>> = []; const errores: ErrorFila[] = [];
  for (let i = 1; i < filas.length; i++) {
    const row = filas[i]; const obj: Record<string, string> = {};
    headers.forEach((h, idx) => { obj[h] = row[idx] ?? ''; });
    const add = (campo: string, mensaje: string) => errores.push({ fila: i + 1, campo, mensaje });
    if (tipo === 'cuentas_proveedor') {
      if (!RFC.test(obj.rfc_proveedor ?? '')) add('rfc_proveedor', 'RFC inválido.');
      if (!validarClabe(obj.clabe ?? '')) add('clabe', 'CLABE inválida.');
      if (!obj.beneficiario) add('beneficiario', 'Requerido.');
    } else if (tipo === 'proveedores' || tipo === 'clientes') {
      if (!RFC.test(obj.rfc ?? '')) add('rfc', 'RFC inválido.');
      if (!obj.razon_social) add('razon_social', 'Requerido.');
      if (obj.email && !EMAIL.test(obj.email)) add('email', 'Correo inválido.');
      if (tipo === 'proveedores' && obj.dias_credito && !/^\d{1,3}$/.test(obj.dias_credito)) add('dias_credito', 'Días inválidos.');
    } else if (tipo === 'cuentas_propias') {
      if (!obj.banco || !obj.cuenta) add('banco', 'Banco y cuenta son obligatorios.');
      if (obj.clabe && !validarClabe(obj.clabe)) add('clabe', 'CLABE inválida.');
    } else if (tipo === 'contribuyentes') {
      if (!RFC.test(obj.rfc ?? '')) add('rfc', 'RFC inválido.');
      if (!obj.razon_social) add('razon_social', 'Requerido.');
      if (!['601', '603', '612', '626'].includes(obj.regimen ?? '')) add('regimen', 'Régimen inválido (601/603/612/626).');
    } else if (tipo === 'catalogo_contpaq') {
      if (!obj.account_code) add('account_code', 'Código requerido.');
      if (!obj.account_name) add('account_name', 'Nombre requerido.');
      if (!normalizarTipoCuenta(obj.account_type ?? '')) add('account_type', 'Tipo inválido (activo/pasivo/capital/ingresos/gastos/costos).');
    } else if (tipo === 'polizas_contpaq') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(obj.fecha ?? '')) add('fecha', 'Fecha inválida (AAAA-MM-DD).');
      if (!obj.cuenta) add('cuenta', 'Cuenta requerida.');
      if (!obj.debe && !obj.haber) add('debe', 'Debe o haber requerido.');
      if (obj.debe && !/^\d+(\.\d+)?$/.test(obj.debe)) add('debe', 'Debe inválido.');
      if (obj.haber && !/^\d+(\.\d+)?$/.test(obj.haber)) add('haber', 'Haber inválido.');
    }
    if (!errores.some((e) => e.fila === i + 1)) validas.push(obj);
  }
  return { validas, errores };
}
export async function importar(tipo: TipoImportacion, org: string, entity: string, filas: Array<Record<string, string>>): Promise<{ importadas: number; omitidas: number }> {
  const sb = getSupabase(); let importadas = 0; let omitidas = 0;
  if (tipo === 'cuentas_proveedor') {
    for (const f of filas) {
      const { data: prov } = await sb.from('providers').select('id').eq('organization_id', org).eq('legal_entity_id', entity).eq('rfc', f.rfc_proveedor.toUpperCase()).maybeSingle();
      if (!prov) { omitidas++; continue; }
      const { error } = await sb.from('provider_bank_accounts').upsert({ organization_id: org, legal_entity_id: entity, provider_id: prov.id, bank_name: f.banco || null, alias: f.alias || null, clabe: f.clabe.replace(/\s/g, ''), beneficiary_name: f.beneficiario, is_active: true }, { onConflict: 'provider_id,clabe' });
      if (error) throw new Error('Fila ' + f.rfc_proveedor + ': ' + error.message); importadas++;
    }
  } else if (tipo === 'proveedores') {
    for (const f of filas) {
      const { data: prov } = await sb.from('providers').select('id').eq('organization_id', org).eq('legal_entity_id', entity).eq('rfc', f.rfc.toUpperCase()).maybeSingle();
      if (!prov) { omitidas++; continue; }
      const { error } = await sb.from('providers').update({ contact_name: f.contacto || null, contact_email: f.email || null, contact_phone: f.telefono || null, payment_terms_days: f.dias_credito ? Number(f.dias_credito) : null, default_payment_method: f.metodo_pago || null, default_currency: f.moneda || 'MXN' }).eq('id', prov.id);
      if (error) throw new Error('RFC ' + f.rfc + ': ' + error.message); importadas++;
    }
  } else if (tipo === 'clientes') {
    for (const f of filas) {
      const { error } = await sb.rpc('save_customer', { p_entity: entity, p_rfc: f.rfc.toUpperCase(), p_name: f.razon_social, p_terms: f.dias_credito ? Number(f.dias_credito) : 30, p_email: f.email || null });
      if (error) throw new Error('RFC ' + f.rfc + ': ' + error.message); importadas++;
    }
  } else if (tipo === 'cuentas_propias') {
    for (const f of filas) {
      const { error } = await sb.rpc('create_client_bank_account', { p_entity: entity, p_bank_name: f.banco, p_account_number: f.cuenta, p_clabe: f.clabe || null, p_currency: f.moneda || 'MXN' });
      if (error) throw new Error('Cuenta ' + f.cuenta + ': ' + error.message); importadas++;
    }
  } else if (tipo === 'contribuyentes') {
    for (const f of filas) {
      const { error } = await sb.rpc('create_onboarding_entity', { p_org: org, p_rfc: f.rfc.toUpperCase(), p_name: f.razon_social, p_regime: f.regimen });
      if (error) { omitidas++; continue; }
      importadas++;
    }
  } else if (tipo === 'polizas_contpaq') {
    const grupos = agruparPolizasContpaq(filas);
    const { data: userData } = await sb.auth.getUser();
    const importedBy = userData.user?.id ?? null;
    const fileHash = hashTexto(JSON.stringify(filas));
    for (const g of grupos) {
      // El hash debe identificar al DIARIO, no al archivo: con el hash del CSV
      // completo, el primer diario ocupaba la huella (índice único) y los demás
      // se contaban como omitidos sin guardar jamás sus líneas. Así, cada grupo
      // tiene su huella y reimportar el mismo CSV sigue detectando duplicados.
      const grupoHash = hashTexto(JSON.stringify({ fileHash, fecha: g.fecha, folio: g.folio, clase: g.clase, lineas: g.lineas }));
      const { data: imp, error: errImp } = await sb.from('journal_imports').insert({
        organization_id: org,
        legal_entity_id: entity,
        fecha: g.fecha,
        folio: g.folio,
        clase: g.clase,
        concepto: g.concepto || `Póliza ${g.folio ?? ''}`,
        total_debe: g.totalDebe,
        total_haber: g.totalHaber,
        cuadra: g.cuadra,
        diferencia: g.diferencia,
        source: 'contpaq_csv',
        file_hash: grupoHash,
        imported_by: importedBy,
      }).select('id').single();
      if (errImp) { omitidas++; continue; }
      const lineas = g.lineas.map((l) => ({
        journal_import_id: imp.id,
        numero: l.numero,
        cuenta: l.cuenta,
        concepto: l.concepto,
        debe: l.debe,
        haber: l.haber,
      }));
      const { error: errLineas } = await sb.from('journal_import_lines').insert(lineas);
      if (errLineas) { omitidas++; continue; }
      importadas++;
    }
  } else if (tipo === 'catalogo_contpaq') {
    // Ordena por código (padres primero) y resuelve parent_account_id.
    const orden = [...filas].sort((a, b) => String(a.account_code).localeCompare(String(b.account_code), undefined, { numeric: true }));
    const idPorCodigo = new Map<string, string>();
    for (const f of orden) {
      const accountType = normalizarTipoCuenta(f.account_type ?? '');
      if (!accountType) { omitidas++; continue; }
      const parentId = f.parent_code ? idPorCodigo.get(f.parent_code) ?? null : null;
      const { data, error } = await sb.from('chart_of_accounts').upsert({
        organization_id: org,
        legal_entity_id: entity,
        account_code: f.account_code,
        account_name: f.account_name,
        account_type: accountType,
        sat_grouping_code: f.sat_grouping_code || null,
        parent_account_id: parentId,
        is_active: true,
      }, { onConflict: 'organization_id,legal_entity_id,account_code' }).select('id').single();
      if (error) { omitidas++; continue; }
      idPorCodigo.set(f.account_code, String(data.id));
      importadas++;
    }
  }
  return { importadas, omitidas };
}
