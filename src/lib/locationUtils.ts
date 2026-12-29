export async function getAddressFromCoords(lat: number, lng: number): Promise<string> {
  try {
    // Sin cabecera User-Agent propia: el navegador la envía y no se puede sobrescribir desde fetch.
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json&addressdetails=1&accept-language=es`
    );
    if (!res.ok) return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    const data = await res.json();
    if (data?.display_name) return data.display_name;
    return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  } catch {
    return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
  }
}
