/**
 * KONTIA — Panel de Catálogo de CLABEs de Trabajadores (local por empresa)
 * ---------------------------------------------------------------------------
 * Permite capturar, editar, importar (CSV/TSV) y exportar las CLABEs reales
 * de 18 dígitos de cada trabajador para desbloquear el layout bancario de 6
 * campos en la exportación de nómina.
 */
import { useRef, useState } from "react";
import { AlertCircle, Download, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { Button } from "@/kontia/components/ui/button";
import {
  detectarBancoPorClabe,
  eliminarClabeTrabajador,
  exportarClabesCsv,
  extraerClabesDesdeDispersion,
  importarClabesDesdeCsv,
  normalizarClabe,
  upsertClabeTrabajador,
  validarDigitoVerificadorClabe,
  type RegistroClabeTrabajador,
} from "@/kontia/services/nominaClabeCatalogo";
import { esClabeValida, type LineaDispersionConFecha } from "@/kontia/services/nominaBatchTxt";
import type { ReciboNominaExportable } from "@/kontia/services/nominaExportService";

export interface NominaClabeCatalogoPanelProps {
  legalEntityId: string;
  empresaRfc?: string | null;
  registros: RegistroClabeTrabajador[];
  recibosSinClabe?: ReciboNominaExportable[];
  lineasDispersion?: LineaDispersionConFecha[];
  onChange: (nuevos: RegistroClabeTrabajador[]) => void;
}

export function NominaClabeCatalogoPanel({
  legalEntityId,
  empresaRfc = null,
  registros,
  recibosSinClabe = [],
  lineasDispersion = [],
  onChange,
}: NominaClabeCatalogoPanelProps) {
  const [rfc, setRfc] = useState("");
  const [clabe, setClabe] = useState("");
  const [nombre, setNombre] = useState("");
  const [numEmpleado, setNumEmpleado] = useState("");
  const [mostrarPegar, setMostrarPegar] = useState(false);
  const [textoImportar, setTextoImportar] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const clabeLimpia = normalizarClabe(clabe);
  const bancoDetectado = detectarBancoPorClabe(clabeLimpia);
  const alertaVerificador =
    esClabeValida(clabeLimpia) && !validarDigitoVerificadorClabe(clabeLimpia);

  const limpiarFormulario = () => {
    setRfc("");
    setClabe("");
    setNombre("");
    setNumEmpleado("");
  };

  const handleGuardar = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMensaje(null);
    try {
      const siguientes = upsertClabeTrabajador(legalEntityId, {
        rfc,
        clabe: clabeLimpia,
        nombre,
        numEmpleado: numEmpleado || undefined,
      });
      onChange(siguientes);
      setMensaje(`CLABE guardada para ${rfc.trim().toUpperCase()}.`);
      limpiarFormulario();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar la CLABE.");
    }
  };

  const handleEditar = (reg: RegistroClabeTrabajador) => {
    setRfc(reg.rfc);
    setClabe(reg.clabe);
    setNombre(reg.nombre);
    setNumEmpleado(reg.numEmpleado ?? "");
    setError(null);
    setMensaje(null);
  };

  const handleEliminar = (rfcObjetivo: string) => {
    const siguientes = eliminarClabeTrabajador(legalEntityId, rfcObjetivo);
    onChange(siguientes);
    setError(null);
    setMensaje(`Se eliminó la CLABE de ${rfcObjetivo}.`);
  };

  const procesarTextoImportado = (contenido: string) => {
    setError(null);
    setMensaje(null);
    const res = importarClabesDesdeCsv(legalEntityId, contenido);
    onChange(res.registros);
    const partes: string[] = [];
    if (res.agregados > 0) partes.push(`${res.agregados} nuevo(s)`);
    if (res.actualizados > 0) partes.push(`${res.actualizados} actualizado(s)`);
    if (partes.length > 0) {
      setMensaje(`Importación completada: ${partes.join(", ")}.`);
    }
    if (res.errores.length > 0) {
      setError(res.errores.slice(0, 3).join(" "));
    }
    if (partes.length > 0 && res.errores.length === 0) {
      setTextoImportar("");
      setMostrarPegar(false);
    }
  };

  const handleArchivoCsv = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      procesarTextoImportado(String(reader.result ?? ""));
    };
    reader.readAsText(file, "utf-8");
    e.target.value = "";
  };

  const handleExtraerDispersiones = () => {
    setError(null);
    setMensaje(null);
    const res = extraerClabesDesdeDispersion(legalEntityId, lineasDispersion);
    onChange(res.registros);
    if (res.agregados > 0) {
      setMensaje(
        `Se agregaron ${res.agregados} CLABE(s) reales desde las dispersiones guardadas${
          res.omitidos > 0 ? ` (${res.omitidos} omitido(s) por duplicado o ya existente)` : ""
        }.`,
      );
    } else {
      setMensaje("No se encontraron CLABEs nuevas únicas en las dispersiones guardadas.");
    }
  };

  const handleExportarCsv = () => {
    if (registros.length === 0) return;
    const csv = exportarClabesCsv(registros);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const sufijo = (empresaRfc ?? legalEntityId).replace(/[^A-Za-z0-9Ñ&]/g, "").slice(0, 16);
    a.download = `catalogo-clabes-${sufijo}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const pendientesUnicos = (() => {
    const vistos = new Set<string>();
    const lista: ReciboNominaExportable[] = [];
    for (const r of recibosSinClabe) {
      const clave = (r.rfc || r.id).toUpperCase();
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      lista.push(r);
    }
    return lista;
  })();

  return (
    <div className="rounded-lg border border-outline-variant bg-surface-container-lowest p-3 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-label-sm font-semibold">Catálogo de CLABEs de trabajadores</p>
          <p className="font-label-xs text-on-surface-variant">
            Se guarda localmente en este navegador para la empresa activa (aún no sincroniza entre
            equipos). Al completar las CLABEs se habilita el layout bancario de 6 campos.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.tsv,.txt"
            className="hidden"
            onChange={handleArchivoCsv}
          />
          <Button
            size="sm"
            variant="outline"
            type="button"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={13} className="mr-1" />
            Importar CSV
          </Button>
          <Button
            size="sm"
            variant="outline"
            type="button"
            onClick={() => setMostrarPegar((v) => !v)}
          >
            Pegar lista
          </Button>
          {lineasDispersion.length > 0 && (
            <Button size="sm" variant="outline" type="button" onClick={handleExtraerDispersiones}>
              Extraer de dispersiones
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            type="button"
            disabled={registros.length === 0}
            onClick={handleExportarCsv}
          >
            <Download size={13} className="mr-1" />
            Exportar CSV
          </Button>
        </div>
      </div>

      {mostrarPegar && (
        <div className="space-y-2 rounded-lg bg-surface-container-low p-2.5 border border-outline-variant/60">
          <p className="font-label-xs text-on-surface-variant">
            Pega filas separadas por coma, tabulador o pipe en orden{" "}
            <code>RFC, CLABE, NOMBRE, NUM_EMPLEADO</code> (acepta encabezado opcional):
          </p>
          <textarea
            rows={4}
            value={textoImportar}
            onChange={(e) => setTextoImportar(e.target.value)}
            placeholder="RFC,CLABE,NOMBRE,NUM_EMPLEADO"
            className="w-full rounded-md border border-outline-variant bg-surface-container-lowest p-2 font-mono text-xs"
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" type="button" onClick={() => setMostrarPegar(false)}>
              Cancelar
            </Button>
            <Button
              size="sm"
              variant="primary"
              type="button"
              disabled={!textoImportar.trim()}
              onClick={() => procesarTextoImportado(textoImportar)}
            >
              Procesar lista
            </Button>
          </div>
        </div>
      )}

      {pendientesUnicos.length > 0 && (
        <div className="rounded-lg bg-amber-500/10 border border-amber-700/30 p-2.5 space-y-1.5">
          <p className="font-label-xs font-semibold text-amber-900">
            Pendientes sin CLABE en este periodo ({pendientesUnicos.length}): haz clic para llenar
          </p>
          <div className="flex flex-wrap gap-1.5">
            {pendientesUnicos.slice(0, 12).map((r) => (
              <button
                key={r.rfc || r.id}
                type="button"
                onClick={() => {
                  setRfc(r.rfc);
                  setNombre(r.nombre);
                  setNumEmpleado(r.numEmpleado ?? "");
                  setClabe("");
                  setError(null);
                  setMensaje(null);
                }}
                className="rounded-md border border-amber-700/40 bg-surface-container-lowest px-2 py-1 text-left font-label-xs hover:bg-amber-50"
              >
                <span className="font-semibold">{r.nombre}</span>{" "}
                <span className="text-on-surface-variant font-mono">({r.rfc})</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={handleGuardar} className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
        <label className="md:col-span-2 flex flex-col gap-1">
          <span className="font-label-xs text-on-surface-variant">RFC</span>
          <input
            type="text"
            value={rfc}
            onChange={(e) => setRfc(e.target.value.toUpperCase())}
            placeholder="XAXX010101000"
            maxLength={13}
            className="rounded-md border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-mono text-xs uppercase"
          />
        </label>
        <label className="md:col-span-3 flex flex-col gap-1">
          <span className="font-label-xs text-on-surface-variant">
            CLABE (18 díg.){bancoDetectado ? ` · ${bancoDetectado}` : ""}
          </span>
          <input
            type="text"
            inputMode="numeric"
            value={clabe}
            onChange={(e) => setClabe(e.target.value.replace(/[^\d\s-]/g, ""))}
            placeholder="18 dígitos"
            maxLength={22}
            className="rounded-md border border-outline-variant bg-surface-container-lowest px-2 py-1.5 font-mono text-xs tabular-nums"
          />
        </label>
        <label className="md:col-span-4 flex flex-col gap-1">
          <span className="font-label-xs text-on-surface-variant">Nombre completo</span>
          <input
            type="text"
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            placeholder="Nombre del trabajador"
            className="rounded-md border border-outline-variant bg-surface-container-lowest px-2 py-1.5 text-xs"
          />
        </label>
        <label className="md:col-span-1 flex flex-col gap-1">
          <span className="font-label-xs text-on-surface-variant">Núm.</span>
          <input
            type="text"
            value={numEmpleado}
            onChange={(e) => setNumEmpleado(e.target.value)}
            placeholder="Opc."
            className="rounded-md border border-outline-variant bg-surface-container-lowest px-2 py-1.5 text-xs"
          />
        </label>
        <div className="md:col-span-2 flex justify-end">
          <Button size="sm" variant="primary" type="submit" className="w-full">
            <Plus size={13} className="mr-1" />
            Guardar
          </Button>
        </div>
      </form>

      {alertaVerificador && (
        <div className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2.5 py-1.5 font-label-xs text-amber-900">
          <AlertCircle size={14} className="shrink-0 mt-0.5 text-amber-800" />
          <span>
            El dígito verificador ABM de esta CLABE no coincide. Verifica que no falte o se haya
            invertido ningún dígito antes de enviarla al banco.
          </span>
        </div>
      )}

      {error && (
        <p className="rounded-md bg-error-container/40 border-l-2 border-error px-2.5 py-1.5 text-xs text-on-error-container">
          {error}
        </p>
      )}
      {mensaje && (
        <p className="rounded-md bg-emerald-500/10 border-l-2 border-emerald-600 px-2.5 py-1.5 text-xs text-emerald-800">
          {mensaje}
        </p>
      )}

      {registros.length === 0 ? (
        <p className="font-label-xs text-on-surface-variant py-1">
          Aún no hay trabajadores registrados en este catálogo. Captura uno arriba o importa un
          archivo CSV.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-outline-variant/60">
          <table className="w-full text-xs">
            <thead className="bg-surface-container-low text-on-surface-variant border-b border-outline-variant/60">
              <tr>
                <th className="px-2.5 py-1.5 text-left font-medium">RFC</th>
                <th className="px-2.5 py-1.5 text-left font-medium">Trabajador</th>
                <th className="px-2.5 py-1.5 text-left font-medium">CLABE</th>
                <th className="px-2.5 py-1.5 text-left font-medium">Banco</th>
                <th className="px-2.5 py-1.5 text-left font-medium">Núm. emp.</th>
                <th className="px-2.5 py-1.5 text-right font-medium">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/40">
              {registros.map((reg) => {
                const checkOk = validarDigitoVerificadorClabe(reg.clabe);
                return (
                  <tr key={reg.rfc}>
                    <td className="px-2.5 py-1.5 font-mono">{reg.rfc}</td>
                    <td className="px-2.5 py-1.5">{reg.nombre}</td>
                    <td className="px-2.5 py-1.5 font-mono tabular-nums">
                      {reg.clabe}
                      {!checkOk && (
                        <span
                          className="ml-1.5 text-[10px] text-amber-800 font-sans"
                          title="El dígito verificador ABM no coincide"
                        >
                          (revisar dígito)
                        </span>
                      )}
                    </td>
                    <td className="px-2.5 py-1.5 text-on-surface-variant">
                      {reg.banco ?? detectarBancoPorClabe(reg.clabe) ?? "—"}
                    </td>
                    <td className="px-2.5 py-1.5 text-on-surface-variant">
                      {reg.numEmpleado ?? "—"}
                    </td>
                    <td className="px-2.5 py-1.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleEditar(reg)}
                          aria-label={`Editar CLABE de ${reg.rfc}`}
                          className="p-1 rounded hover:bg-surface-container-low text-on-surface-variant hover:text-on-surface"
                        >
                          <Pencil size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEliminar(reg.rfc)}
                          aria-label={`Eliminar CLABE de ${reg.rfc}`}
                          className="p-1 rounded hover:bg-error-container/40 text-on-surface-variant hover:text-error"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
