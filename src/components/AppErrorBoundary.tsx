import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = { children: ReactNode };
type State = { hasError: boolean };

/** Evita una pantalla en blanco si falla un render o la carga de un chunk. */
export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Error no controlado en la interfaz de Ya Llega", error, info.componentStack);
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <main className="min-h-screen bg-gray-50 flex items-center justify-center px-6">
        <section className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 text-center shadow-sm" role="alert">
          <h1 className="text-xl font-bold text-gray-900">Algo salió mal</h1>
          <p className="mt-2 text-sm text-gray-600">
            No pudimos mostrar esta pantalla. Revisa tu conexión e inténtalo de nuevo.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 min-h-11 w-full rounded-xl bg-[#2E7D32] px-4 py-3 text-sm font-semibold text-white hover:bg-[#1B5E20]"
          >
            Reintentar
          </button>
        </section>
      </main>
    );
  }
}
