export type MapCoordinates = Readonly<{ lat: number; lng: number }>;

function coordinate(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !value.trim()) return NaN;
  return Number(value);
}

export function mapCoordinates(latValue: unknown, lngValue: unknown): MapCoordinates | null {
  const lat = coordinate(latValue);
  const lng = coordinate(lngValue);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    ? { lat, lng }
    : null;
}

export const ARGENTINA_OVERVIEW: MapCoordinates = { lat: -35.5, lng: -65.5 };

/** Leaflet treats strings as HTML; never interpolate raw order/commerce data. */
export function escapeMapLabel(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]!);
}
