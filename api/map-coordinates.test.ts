import { describe, expect, it } from "vitest";
import { escapeMapLabel, mapCoordinates } from "@/lib/mapCoordinates";

describe("delivery map coordinates", () => {
  it("accepts SQL decimal strings, browser coordinates, and valid zeroes", () => {
    expect(mapCoordinates("-34.60370000", "-58.38160000")).toEqual({ lat: -34.6037, lng: -58.3816 });
    expect(mapCoordinates(0, "0")).toEqual({ lat: 0, lng: 0 });
  });

  it("skips unlocated points instead of giving them a false map pin", () => {
    expect(mapCoordinates(null, null)).toBeNull();
    expect(mapCoordinates(" ", "0")).toBeNull();
    expect(mapCoordinates("-34", undefined)).toBeNull();
  });

  it("rejects non-finite and out-of-range inputs before Leaflet sees them", () => {
    expect(mapCoordinates("Infinity", "-58")).toBeNull();
    expect(mapCoordinates(-91, -58)).toBeNull();
    expect(mapCoordinates(-34, 181)).toBeNull();
  });

  it("keeps untrusted popup labels plain text", () => {
    expect(escapeMapLabel('Tienda "Uno" & Hijos <centro>')).toBe("Tienda &quot;Uno&quot; &amp; Hijos &lt;centro&gt;");
  });
});
