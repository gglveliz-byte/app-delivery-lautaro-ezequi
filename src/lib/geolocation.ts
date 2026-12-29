import { Capacitor } from "@capacitor/core";

export type GeoCoords = { latitude: number; longitude: number };
export type GeoFailureReason = "unsupported" | "permission" | "unavailable" | "timeout" | "unknown";

export class GeoError extends Error {
  reason: GeoFailureReason;

  constructor(reason: GeoFailureReason) {
    super(reason);
    this.name = "GeoError";
    this.reason = reason;
  }
}

function mapErrorCode(code: number | undefined): GeoFailureReason {
  if (code === 1) return "permission";
  if (code === 2) return "unavailable";
  if (code === 3) return "timeout";
  return "unknown";
}

/**
 * Obtiene la ubicación actual en web y en la app nativa.
 * En Android/iOS usa @capacitor/geolocation para pedir el permiso de ubicación en tiempo de ejecución:
 * `navigator.geolocation` dentro del WebView no muestra ese diálogo por sí solo.
 */
export async function getCurrentPosition(): Promise<GeoCoords> {
  if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable("Geolocation")) {
    const { Geolocation } = await import("@capacitor/geolocation");
    try {
      let permissions = await Geolocation.checkPermissions();
      if (permissions.location !== "granted" && permissions.coarseLocation !== "granted") {
        permissions = await Geolocation.requestPermissions({ permissions: ["location"] });
      }
      if (permissions.location !== "granted" && permissions.coarseLocation !== "granted") {
        throw new GeoError("permission");
      }
      const position = await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 30000,
      });
      return { latitude: position.coords.latitude, longitude: position.coords.longitude };
    } catch (error) {
      if (error instanceof GeoError) throw error;
      throw new GeoError(mapErrorCode((error as { code?: number })?.code));
    }
  }

  type BrowserGeo = {
    getCurrentPosition: (
      success: (position: { coords: { latitude: number; longitude: number } }) => void,
      error: (error: { code?: number }) => void,
      options?: { enableHighAccuracy?: boolean; timeout?: number; maximumAge?: number },
    ) => void;
  };
  const geo = (globalThis as unknown as { navigator?: { geolocation?: BrowserGeo } }).navigator?.geolocation;
  if (!geo) throw new GeoError("unsupported");
  try {
    const position = await new Promise<{ coords: { latitude: number; longitude: number } }>((resolve, reject) =>
      geo.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: true,
        timeout: 15000,
        maximumAge: 30000,
      })
    );
    return { latitude: position.coords.latitude, longitude: position.coords.longitude };
  } catch (error) {
    throw new GeoError(mapErrorCode((error as { code?: number })?.code));
  }
}

export function geoErrorReason(error: unknown): GeoFailureReason {
  return error instanceof GeoError ? error.reason : "unknown";
}

export function geoErrorMessage(reason: GeoFailureReason, context: "address" | "location" = "address"): string {
  if (reason === "permission") {
    return context === "address"
      ? "Ubicación bloqueada. Activá el permiso de ubicación de Ya Llega en Ajustes del teléfono o escribí la dirección manualmente."
      : "Ubicación bloqueada. Activá el permiso de ubicación de Ya Llega en Ajustes del teléfono o elegí la dirección manualmente.";
  }
  if (reason === "timeout") {
    return "No pudimos obtener tu ubicación a tiempo. Probá de nuevo o escribí la dirección manualmente.";
  }
  if (reason === "unavailable") {
    return "Tu ubicación no está disponible ahora (GPS desactivado o sin señal). Activá la ubicación o escribí la dirección manualmente.";
  }
  if (reason === "unsupported") {
    return "Este dispositivo no permite geolocalización. Escribí la dirección manualmente.";
  }
  return "No pudimos obtener tu ubicación. Escribí la dirección manualmente.";
}
