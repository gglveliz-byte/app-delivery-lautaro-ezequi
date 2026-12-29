import { describe, expect, it } from "vitest";
import { GeoError, geoErrorMessage, geoErrorReason } from "../src/lib/geolocation";

describe("mensajes de geolocalización", () => {
  it("traduce cada causa a un mensaje accionable en español", () => {
    expect(geoErrorMessage("permission", "address")).toMatch(/permiso de ubicación/i);
    expect(geoErrorMessage("permission", "location")).toMatch(/Ajustes del teléfono/i);
    expect(geoErrorMessage("timeout")).toMatch(/a tiempo/i);
    expect(geoErrorMessage("unavailable")).toMatch(/GPS desactivado/i);
    expect(geoErrorMessage("unsupported")).toMatch(/no permite geolocalización/i);
    expect(geoErrorMessage("unknown")).toMatch(/Escribí la dirección manualmente/i);
    for (const reason of ["permission", "timeout", "unavailable", "unsupported", "unknown"] as const) {
      expect(geoErrorMessage(reason)).not.toMatch(/undefined|null/);
    }
  });

  it("identifica la causa de un GeoError y usa unknown para errores desconocidos", () => {
    expect(geoErrorReason(new GeoError("permission"))).toBe("permission");
    expect(geoErrorReason(new Error("otro"))).toBe("unknown");
  });
});
