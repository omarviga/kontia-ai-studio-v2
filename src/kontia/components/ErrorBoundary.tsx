// @ts-nocheck -- migrated KONTIA code, typed under its original looser tsconfig
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportarErrorCliente } from '../services/monitoreoClient';

interface Props { children: ReactNode; nombre?: string }
interface State { error: Error | null }

/** Red de seguridad por sección: un error de render ya no deja la app en blanco. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    try {
      const route = typeof window !== 'undefined' ? window.location.pathname : '/';
      reportarErrorCliente(error?.message || 'Error de renderizado en interfaz', route, {
        boundary: this.props.nombre ?? 'seccion',
        componentStack: (info?.componentStack ?? '').slice(0, 400),
      });
    } catch {
      // No propagar errores de telemetría
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 p-4 font-body-sm text-rose-900">
          <p className="font-semibold">Algo falló al mostrar {this.props.nombre ?? 'esta sección'}.</p>
          <p className="mt-1">{this.state.error.message}</p>
          <button
            type="button"
            className="mt-3 rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-1.5 font-label-sm font-semibold text-on-surface"
            onClick={() => this.setState({ error: null })}
          >
            Reintentar
          </button>{' '}
          <button
            type="button"
            className="mt-3 rounded-lg border border-outline-variant px-3 py-1.5 font-label-sm font-semibold"
            onClick={() => window.location.reload()}
          >
            Recargar la página
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
