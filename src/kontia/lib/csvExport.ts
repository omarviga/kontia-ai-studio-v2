function escaparCeldaCsv(valor: unknown): string {
  const texto = valor === null || valor === undefined ? "" : String(valor);
  if (/[",\r\n]/.test(texto)) {
    return `"${texto.replace(/"/g, '""')}"`;
  }
  return texto;
}

export function generarCsv(
  encabezados: readonly string[],
  filas: ReadonlyArray<ReadonlyArray<unknown>>,
): string {
  const lineas = [
    encabezados.map(escaparCeldaCsv).join(","),
    ...filas.map((fila) => fila.map(escaparCeldaCsv).join(",")),
  ];
  return lineas.join("\r\n");
}

export function descargarCsv(
  nombreArchivo: string,
  encabezados: readonly string[],
  filas: ReadonlyArray<ReadonlyArray<unknown>>,
): void {
  const contenido = `\uFEFF${generarCsv(encabezados, filas)}`;
  const blob = new Blob([contenido], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement("a");
  enlace.href = url;
  enlace.download = nombreArchivo.endsWith(".csv") ? nombreArchivo : `${nombreArchivo}.csv`;
  document.body.appendChild(enlace);
  enlace.click();
  document.body.removeChild(enlace);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
