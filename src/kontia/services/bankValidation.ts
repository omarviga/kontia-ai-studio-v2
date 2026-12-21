// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/** Validación de CLABE y coincidencia de beneficiario en descripciones bancarias. */
export function validarClabe(clabe: string): boolean {
  const limpia = String(clabe ?? '').replace(/\s/g, '');
  if (!/^\d{18}$/.test(limpia)) return false;
  const pesos = [3, 7, 1];
  let suma = 0;
  for (let i = 0; i < 18; i++) {
    const producto = (Number(limpia[i]) * pesos[i % 3]) % 10;
    suma += producto;
  }
  return (10 - (suma % 10)) % 10 === 0;
}
export function extraerClabe(texto: string): string | null {
  const m = String(texto ?? '').match(/\b\d{18}\b/);
  return m ? m[0] : null;
}
const normalizar = (texto: string): string => String(texto ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
export function similitudBeneficiario(nombre: string, descripcion: string): number {
  const a = new Set(normalizar(nombre).split(' ').filter((t) => t.length >= 3));
  const b = new Set(normalizar(descripcion).split(' ').filter((t) => t.length >= 3));
  if (!a.size) return 0;
  let hit = 0; for (const t of a) if (b.has(t)) hit++;
  return Math.round((hit / a.size) * 100);
}
export interface ValidacionBancaria { clabe: string | null; clabeValida: boolean | null; beneficiarioScore: number; beneficiarioCoincide: boolean; advertencias: string[]; }
export function evaluarValidacionBancaria(nombreProveedor: string, descripcion: string): ValidacionBancaria {
  const clabe = extraerClabe(descripcion);
  const clabeValida = clabe ? validarClabe(clabe) : null;
  const score = similitudBeneficiario(nombreProveedor, descripcion);
  const advertencias: string[] = [];
  if (!clabe) advertencias.push('La descripción no contiene CLABE verificable.');
  else if (!clabeValida) advertencias.push('La CLABE detectada no pasa el dígito verificador.');
  if (score < 60) advertencias.push('El nombre del proveedor no coincide claramente con la descripción.');
  return { clabe, clabeValida, beneficiarioScore: score, beneficiarioCoincide: score >= 60, advertencias };
}

export interface ComparacionClabe { esperada: string; detectada: string | null; coincide: boolean; valida: boolean | null; mensaje: string; }
export function compararClabeEsperada(descripcion: string, esperada: string): ComparacionClabe {
  const detectada = extraerClabe(descripcion);
  const valida = detectada ? validarClabe(detectada) : null;
  if (!detectada) return { esperada, detectada: null, coincide: false, valida: null, mensaje: 'No se detectó CLABE en el movimiento.' };
  if (detectada !== esperada) return { esperada, detectada, coincide: false, valida, mensaje: 'La CLABE del movimiento no coincide con la registrada del proveedor.' };
  return { esperada, detectada, coincide: true, valida, mensaje: 'CLABE coincide con la registrada.' };
}
