// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Validación estructural del XML PLZ (Anexo 24 v1.3)
 * ---------------------------------------------------------------------------
 * Candado previo a liberar un archivo de pólizas desde el navegador. NO
 * sustituye la validación contra el XSD oficial (esa vive en el centro
 * contable, `src/server/validarArchivos.ts` + `docs/anexo24/`): verifica las
 * reglas que un archivo defectuoso rompería de entrada (raíz, namespaces,
 * obligatorios, transacciones y balance) para que no se descargue un PLZ
 * "presentable" que el SAT rechazaría.
 */

export interface ResultadoValidacionPlz {
  valido: boolean;
  errores: string[];
}

const ATRIBUTO = (attrs: string, nombre: string): string | null => {
  const m = new RegExp(`\\b${nombre}="([^"]*)"`).exec(attrs);
  return m ? m[1] : null;
};

export function validarXmlPlz(xml: string): ResultadoValidacionPlz {
  const errores: string[] = [];
  const texto = String(xml ?? '').trim();
  if (!texto) return { valido: false, errores: ['El XML está vacío.'] };

  if (!texto.startsWith('<?xml')) errores.push('Falta la declaración XML.');
  if (!/<PLZ:Polizas\b/.test(texto)) errores.push('Falta el nodo raíz <PLZ:Polizas>.');
  if (!/xmlns:PLZ="[^"]+"/.test(texto)) errores.push('Falta el namespace xmlns:PLZ.');
  if (!/xmlns:xsi="[^"]+"/.test(texto)) errores.push('Falta el namespace xmlns:xsi.');
  if (!/xsi:schemaLocation="[^"]+"/.test(texto)) errores.push('Falta xsi:schemaLocation.');

  const raiz = /<PLZ:Polizas\b([^>]*)>/.exec(texto)?.[1] ?? '';
  if (ATRIBUTO(raiz, 'Version') !== '1.3') errores.push('Version debe ser 1.3.');
  const rfc = ATRIBUTO(raiz, 'RFC');
  if (!rfc) errores.push('Falta el RFC del contribuyente.');
  if (!/^\d{4}$/.test(ATRIBUTO(raiz, 'Anio') ?? '')) errores.push('Falta o es inválido el Año.');
  if (!/^(0[1-9]|1[0-2])$/.test(ATRIBUTO(raiz, 'Mes') ?? '')) errores.push('Mes inválido (01–12).');
  if (!/^(AF|FC|DE|CO)$/.test(ATRIBUTO(raiz, 'TipoSolicitud') ?? '')) errores.push('TipoSolicitud inválido (AF/FC/DE/CO).');

  const politicas = [...texto.matchAll(/<PLZ:Poliza\b([^>]*)>/g)];
  if (politicas.length === 0) errores.push('No hay pólizas en el archivo.');
  for (const [i, p] of politicas.entries()) {
    if (!ATRIBUTO(p[1], 'NumUnIdenPol')) errores.push(`Póliza ${i + 1} sin NumUnIdenPol.`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ATRIBUTO(p[1], 'Fecha') ?? '')) errores.push(`Póliza ${i + 1} con fecha inválida.`);
  }

  const transacciones = [...texto.matchAll(/<PLZ:Transaccion\b([^>]*)>/g)];
  if (transacciones.length === 0) errores.push('No hay transacciones en el archivo.');
  let debe = 0;
  let haber = 0;
  for (const [i, t] of transacciones.entries()) {
    const attrs = t[1];
    if (!ATRIBUTO(attrs, 'NumCta')) errores.push(`Transacción ${i + 1} sin NumCta.`);
    if (!ATRIBUTO(attrs, 'DesCta')) errores.push(`Transacción ${i + 1} sin DesCta.`);
    if (!ATRIBUTO(attrs, 'Concepto')) errores.push(`Transacción ${i + 1} sin Concepto.`);
    const d = Number(ATRIBUTO(attrs, 'Debe'));
    const h = Number(ATRIBUTO(attrs, 'Haber'));
    if (!Number.isFinite(d)) errores.push(`Transacción ${i + 1} con Debe inválido.`);
    if (!Number.isFinite(h)) errores.push(`Transacción ${i + 1} con Haber inválido.`);
    debe += Number.isFinite(d) ? d : 0;
    haber += Number.isFinite(h) ? h : 0;
  }
  if (Math.round(debe * 100) !== Math.round(haber * 100)) {
    errores.push(`La póliza no está balanceada: debe ${debe.toFixed(2)} vs haber ${haber.toFixed(2)}.`);
  }

  return { valido: errores.length === 0, errores };
}
