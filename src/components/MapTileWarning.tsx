export default function MapTileWarning({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="absolute inset-x-3 top-3 z-[500] flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-2 text-xs text-amber-950 shadow">
      <span role="status">No se pudo cargar el mapa base.</span>
      <button type="button" className="px-2 py-1 font-semibold underline" onClick={onRetry}>Reintentar</button>
    </div>
  );
}
