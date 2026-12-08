import { useEffect, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { ARGENTINA_OVERVIEW } from "@/lib/mapCoordinates";

const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
type TileState = "loading" | "ready" | "unavailable";

export function useDeliveryMap({ scrollWheelZoom = false }: { scrollWheelZoom?: boolean } = {}) {
  const [container, containerRef] = useState<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const [tileState, setTileState] = useState<TileState>("loading");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!container) return;

    const instance = L.map(container, { scrollWheelZoom }).setView(ARGENTINA_OVERVIEW, 5);
    const tiles = L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    });
    let loaded = false;
    let failed = false;
    let raf = 0;
    const loading = () => { loaded = false; failed = false; };
    const loadedTile = () => { loaded = true; setTileState("ready"); };
    const failedTile = () => { failed = true; };
    const settled = () => { if (failed && !loaded) setTileState("unavailable"); };
    tiles.on("loading", loading).on("tileload", loadedTile).on("tileerror", failedTile).on("load", settled);
    const timeout = window.setTimeout(() => { if (!loaded) setTileState("unavailable"); }, 8000);
    setTileState("loading");
    tiles.addTo(instance);
    instance.attributionControl.setPrefix(false);
    setMap(instance);

    const resize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        if (container.clientWidth > 0 && container.clientHeight > 0) instance.invalidateSize({ debounceMoveend: true });
      });
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    observer?.observe(container);
    resize();

    return () => {
      observer?.disconnect();
      window.clearTimeout(timeout);
      cancelAnimationFrame(raf);
      tiles.off();
      instance.remove();
      setMap(null);
    };
  }, [container, retry, scrollWheelZoom]);

  return { map, containerRef, tileState, retryTiles: () => setRetry((n) => n + 1) };
}
