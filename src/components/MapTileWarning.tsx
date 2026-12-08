export default function MapTileWarning({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="absolute inset-x-2 top-2 z-[500] flex flex-wrap items-center justify-between gap-x-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-950 shadow">
      <span role="status">No se pudo cargar el mapa de calles.</span>
      <button type="button" className="min-h-11 shrink-0 px-2 font-semibold underline focus-visible:outline focus-visible:outline-2" onClick={onRetry}>Reintentar</button>
    </div>
  );
}
