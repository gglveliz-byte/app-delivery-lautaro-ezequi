import { useCallback, useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { ARGENTINA_OVERVIEW } from "@/lib/mapCoordinates";

const TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
type TileState = "loading" | "ready" | "unavailable";

export function useDeliveryMap({ scrollWheelZoom = false }: { scrollWheelZoom?: boolean } = {}) {
  const [container, containerRef] = useState<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const [tileState, setTileState] = useState<TileState>("loading");
  const retryRef = useRef<(() => void) | null>(null);
  const retryTiles = useCallback(() => retryRef.current?.(), []);

  useEffect(() => {
    if (!container) return;

    const instance = L.map(container, { scrollWheelZoom }).setView(ARGENTINA_OVERVIEW, 5);
    const tiles = L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    });
    let timeout: number | undefined;
    let raf = 0;
    const hasLoadedTile = () => Boolean(tiles.getContainer()?.querySelector(".leaflet-tile-loaded"));
    const startTimeout = () => {
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => {
        if (!hasLoadedTile()) setTileState("unavailable");
      }, 8000);
    };
    const loadedTile = () => {
      window.clearTimeout(timeout);
      setTileState("ready");
    };
    const settled = () => {
      // Leaflet decorates the tile after emitting tileload and may still be
      // removing old tiles from a previous zoom; check on the next frame.
      window.clearTimeout(timeout);
      timeout = window.setTimeout(() => {
        setTileState(hasLoadedTile() ? "ready" : "unavailable");
      }, 300);
    };
    tiles.on("loading", startTimeout).on("tileload", loadedTile).on("load", settled);
    setTileState("loading");
    startTimeout();
    tiles.addTo(instance);
    instance.attributionControl.setPrefix(false);
    setMap(instance);
    retryRef.current = () => {
      setTileState("loading");
      startTimeout();
      // Retry just the base layer, keeping the selected zoom and markers.
      tiles.redraw();
    };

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
      retryRef.current = null;
      observer?.disconnect();
      window.clearTimeout(timeout);
      cancelAnimationFrame(raf);
      tiles.off();
      instance.remove();
      setMap(null);
    };
  }, [container, scrollWheelZoom]);

  return { map, containerRef, tileState, retryTiles };
}
