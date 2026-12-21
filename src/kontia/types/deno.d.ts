/**
 * Declaración mínima del entorno de Deno para el código compartido de las Edge
 * Functions.
 *
 * POR QUÉ EXISTE
 *
 * Las Edge Functions de Supabase corren en Deno, donde `Deno` es un global. Ese
 * código vive en `supabase/functions/_shared/` y `tsconfig.json` lo EXCLUYE, así
 * que TypeScript no lo revisaba y no le hacía falta esta declaración.
 *
 * Pero las pruebas de línea de comandos (Node/tsx) importan ese código
 * directamente —por ejemplo `test:crypto-bridge`, que ejercita el mismo algoritmo
 * de cifrado que corre en producción para no duplicarlo—. Al entrar en el
 * programa de TypeScript, `Deno` pasa a ser un nombre desconocido y `tsc` falla:
 *
 *     error TS2304: Cannot find name 'Deno'
 *
 * `declare global` es necesario porque este archivo es un MÓDULO (tiene `export`).
 * Un `declare const` a nivel de módulo NO es global; sin el bloque, la
 * declaración no aplica y el error persiste.
 *
 * ALCANCE: sólo lo que el código compartido usa. No pretende ser la API completa
 * de Deno; si el código necesita más, se añade aquí explícitamente.
 */
declare global {
  const Deno: {
    readonly env: {
      get(name: string): string | undefined;
      set(name: string, value: string): void;
      has(name: string): boolean;
      delete(name: string): void;
      toObject(): Record<string, string>;
    };
  };
}

// NO se declara `ImportMeta` aquí. La primera versión de este archivo añadía
// `readonly dirname?: string` a `ImportMeta` y eso rompió seis scripts: al
// fusionarse con la declaración de Node, `import.meta.dirname` pasó de `string` a
// `string | undefined` y `resolve(import.meta.dirname, ...)` dejó de compilar.
//
// TypeScript fusiona las interfaces `ImportMeta` de distintos archivos, así que
// una declaración «de más» aquí degrada los tipos de todo el programa.

export {};
