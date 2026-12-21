// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
/**
 * KONTIA — Parser de pólizas contables (layout CONTPAQi «P» / «M»)
 * ---------------------------------------------------------------------------
 * QUÉ RESUELVE
 *
 * Kontia cruza recibos de nómina → dispersión → banco. La PÓLIZA es el eslabón contable:
 * dice a qué cuenta fue cada cargo y cada abono, y es la fuente autoritativa para saber
 * cuánto quedó por pagar.
 *
 * FORMATO (medido sobre una póliza real)
 *
 *   P 30/04/2024 3 19 1 0 "Provisión Nómina Abril 2024" 76669.56 0 0
 *   M 510001001 "Sueldos y Salarios" 66261.68 0 1 ""
 *   M 110001002 "Sueldos x Pagar SPEI" 0 64573.20 1 ""
 *
 * Línea de encabezado:
 *   P · fecha (dd/mm/aaaa) · clase · folio · ? · ? · "concepto" · debe · haber · ?
 * Línea de movimiento:
 *   M · cuenta · "concepto" · debe · haber · ? · "referencia"
 *
 * Los campos que no se conocen con certeza se conservan como metadatos (`extra`) en lugar
 * de inventarles significado: si el layout cambia, se ve en el dato y no en una suposición.
 *
 * POR QUÉ SE RESPETAN LAS COMILLAS
 *
 * Los conceptos contienen espacios y comas. Partir por espacios a lo bruto mezcla el
 * concepto con los importes y descuadra la póliza — el mismo error que en la dispersión.
 */

export interface MovimientoPoliza {
  numero: number;
  cuenta: string;
  concepto: string;
  debe: number;
  haber: number;
  referencia: string | null;
}

export interface PolizaParseada {
  fecha: string;
  clase: string | null;
  folio: string | null;
  concepto: string;
  /** Totales DERIVADOS de los movimientos: son la verdad contable. */
  total_debe: number;
  total_haber: number;
  /**
   * Totales que declare la cabecera, si los trae. Sólo se usan para AVISAR: en la póliza
   * real el segundo importe venía en 0 aunque la póliza cuadraba, así que no se puede
   * confiar en ellos para decidir si cuadra.
   */
  declarado_debe: number | null;
  declarado_haber: number | null;
  movimientos: MovimientoPoliza[];
  /** Campos del encabezado que no se mapean a un significado conocido. */
  extra: string[];
}

export interface ErrorPoliza {
  numero: number;
  contenido: string;
  motivo: string;
}

interface Token {
  valor: string;
  entreComillas: boolean;
}

/**
 * Divide una línea respetando comillas dobles; `""` produce un token vacío entrecomillado.
 * La comptabilidad usa comillas para los conceptos y para las referencias vacías.
 */
export function tokenizar(linea: string): Token[] {
  const tokens: Token[] = [];
  let actual = '';
  let entreComillas = false;
  let huboComillas = false;
  let hayContenido = false;

  const cerrar = () => {
    if (hayContenido || huboComillas) {
      tokens.push({ valor: actual, entreComillas: huboComillas });
    }
    actual = '';
    huboComillas = false;
    hayContenido = false;
  };

  for (let i = 0; i < linea.length; i++) {
    const c = linea[i];
    if (c === '"') {
      if (entreComillas && linea[i + 1] === '"') {
        actual += '"';
        i++;
      } else {
        entreComillas = !entreComillas;
        huboComillas = true;
        hayContenido = true;
      }
      continue;
    }
    if (/\s/.test(c) && !entreComillas) {
      cerrar();
      continue;
    }
    actual += c;
    hayContenido = true;
  }
  cerrar();
  return tokens;
}

function aNumero(texto: string): number | null {
  const limpio = (texto ?? '').replace(/[$\s]/g, '').replace(/,/g, '');
  if (limpio === '') return null;
  const n = Number.parseFloat(limpio);
  return Number.isFinite(n) ? n : null;
}

/** dd/mm/aaaa → aaaa-mm-dd ('' si no es válida). */
export function fechaPolizaAISO(texto: string): string {
  const m = texto.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  const [, d, mes, a] = m;
  const dia = d.padStart(2, '0');
  const mm = mes.padStart(2, '0');
  const f = new Date(Number(a), Number(mm) - 1, Number(dia));
  if (f.getFullYear() !== Number(a) || f.getMonth() !== Number(mm) - 1 || f.getDate() !== Number(dia)) {
    return '';
  }
  return `${a}-${mm}-${dia}`;
}

/**
 * Parsea una póliza completa.
 *
 * @throws si no encuentra el encabezado `P` o si no hay ninguna línea `M`.
 */
export function parsearPolizaContpaqi(contenido: string): {
  poliza: PolizaParseada;
  errores: ErrorPoliza[];
} {
  const errores: ErrorPoliza[] = [];
  const filas = contenido.replace(/\r\n?/g, '\n').split('\n');

  let cabecera: PolizaParseada | null = null;
  const movimientos: MovimientoPoliza[] = [];

  filas.forEach((fila, idx) => {
    const texto = fila.trim();
    if (texto === '') return;
    const numeroLinea = idx + 1;
    const tokens = tokenizar(texto);
    if (tokens.length === 0) return;

    const tipo = tokens[0].valor.toUpperCase();

    if (tipo === 'P') {
      if (cabecera) {
        errores.push({
          numero: numeroLinea,
          contenido: texto.slice(0, 90),
          motivo: 'segunda cabecera P en el mismo archivo; se permite una póliza por archivo',
        });
        return;
      }
      const fecha = fechaPolizaAISO(tokens[1]?.valor ?? '');
      if (!fecha) {
        errores.push({
          numero: numeroLinea,
          contenido: texto.slice(0, 90),
          motivo: `fecha inválida en la cabecera: «${tokens[1]?.valor ?? ''}» (se espera dd/mm/aaaa)`,
        });
        return;
      }

      // El concepto es el primer token entrecomillado; los dos números que le siguen son
      // debe y haber. Los tokens entre la fecha y el concepto son metadatos (clase, folio…).
      const iConcepto = tokens.findIndex((t, i) => i >= 2 && t.entreComillas);
      if (iConcepto === -1) {
        errores.push({
          numero: numeroLinea,
          contenido: texto.slice(0, 90),
          motivo: 'la cabecera no trae el concepto entre comillas',
        });
        return;
      }
      const resto = tokens.slice(iConcepto + 1);
      const numeros = resto
        .map((t) => aNumero(t.valor))
        .filter((n): n is number => n !== null);
      if (numeros.length < 2) {
        errores.push({
          numero: numeroLinea,
          contenido: texto.slice(0, 90),
          motivo: 'la cabecera no trae los totales de debe y haber',
        });
        return;
      }

      cabecera = {
        fecha,
        clase: tokens[2]?.valor ?? null,
        folio: tokens[3]?.valor ?? null,
        concepto: tokens[iConcepto].valor.trim(),
        // Se rellenan al final con la suma de los movimientos.
        total_debe: 0,
        total_haber: 0,
        declarado_debe: numeros[0] ?? null,
        declarado_haber: numeros[1] ?? null,
        movimientos: [],
        extra: tokens.slice(4, iConcepto).map((t) => t.valor),
      };
      return;
    }

    if (tipo === 'M') {
      if (!cabecera) {
        errores.push({
          numero: numeroLinea,
          contenido: texto.slice(0, 90),
          motivo: 'movimiento sin cabecera P antes',
        });
        return;
      }
      const cuenta = tokens[1]?.valor ?? '';
      if (!cuenta) {
        errores.push({
          numero: numeroLinea,
          contenido: texto.slice(0, 90),
          motivo: 'movimiento sin número de cuenta',
        });
        return;
      }
      const iConcepto = tokens.findIndex((t, i) => i >= 2 && t.entreComillas);
      if (iConcepto === -1) {
        errores.push({
          numero: numeroLinea,
          contenido: texto.slice(0, 90),
          motivo: 'movimiento sin concepto entre comillas',
        });
        return;
      }
      const despues = tokens.slice(iConcepto + 1);
      const numeros = despues
        .map((t) => aNumero(t.valor))
        .filter((n): n is number => n !== null);
      if (numeros.length < 2) {
        errores.push({
          numero: numeroLinea,
          contenido: texto.slice(0, 90),
          motivo: 'movimiento sin importes de debe y haber',
        });
        return;
      }

      // La referencia es la ÚLTIMA cadena entrecomillada después de los importes
      // (en el layout es `""` cuando viene vacía).
      const referencia = [...despues].reverse().find((t) => t.entreComillas)?.valor ?? null;

      movimientos.push({
        numero: movimientos.length + 1,
        cuenta,
        concepto: tokens[iConcepto].valor.trim(),
        debe: numeros[0],
        haber: numeros[1],
        referencia: referencia && referencia.trim() !== '' ? referencia.trim() : null,
      });
      return;
    }

    // Líneas que no son P ni M (encabezados de reporte, totales) se ignoran sin ruido.
  });

  if (!cabecera) {
    throw new Error(
      'No se encontró la cabecera de póliza (línea que empieza con «P» y trae fecha ' +
        'dd/mm/aaaa y concepto entre comillas). ¿Es el layout contable de CONTPAQi?'
    );
  }
  if (movimientos.length === 0) {
    throw new Error('La póliza no tiene movimientos (líneas «M»).');
  }

  // Se construye el resultado en lugar de mutar `cabecera`: TypeScript no sigue las
  // asignaciones hechas dentro del callback de `forEach` y la estrecha a `never`.
  // Los totales se derivan de los movimientos: el layout de la cabecera no es fiable
  // (en la póliza real el segundo importe venía en 0 aunque la póliza cuadra).
  const sumaDebe = Math.round(movimientos.reduce((a, m) => a + m.debe, 0) * 100) / 100;
  const sumaHaber = Math.round(movimientos.reduce((a, m) => a + m.haber, 0) * 100) / 100;
  return {
    poliza: { ...(cabecera as PolizaParseada), movimientos, total_debe: sumaDebe, total_haber: sumaHaber },
    errores,
  };
}
