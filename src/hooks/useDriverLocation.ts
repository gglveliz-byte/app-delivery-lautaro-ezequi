import { useEffect } from "react";
import { trpc } from "@/providers/trpc";
import { mapCoordinates, type MapCoordinates } from "@/lib/mapCoordinates";
import { getSession } from "@/hooks/useSessionSync";

const UPDATE_INTERVAL_MS = 15_000;
type Send = (coordinates: MapCoordinates) => void;
type Watch = {
  listeners: Set<Send>;
  id: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  latest: MapCoordinates | null;
};

// DriverHome and DriverOrder may briefly overlap in route transitions.
const watches = new Map<number, Watch>();
let lastSent: { driverId: number; at: number } | undefined;

export function useDriverLocation(driverId: number | null, enabled: boolean) {
  const { mutate } = trpc.driver.updateLocation.useMutation();

  useEffect(() => {
    if (!enabled || !driverId || !Number.isSafeInteger(driverId) ||
      getSession()?.role !== "driver" || !navigator.geolocation) return;

    const send: Send = ({ lat, lng }) => mutate({ id: driverId, lat: String(lat), lng: String(lng) });
    let watch = watches.get(driverId);
    if (!watch) {
      const active: Watch = { listeners: new Set(), id: null, timer: null, latest: null };
      const flush = () => {
        active.timer = null;
        if (watches.get(driverId) !== active || getSession()?.role !== "driver") return;
        const listener = active.listeners.values().next().value;
        if (!active.latest || !listener) return;
        const remaining = lastSent?.driverId === driverId ? UPDATE_INTERVAL_MS - (Date.now() - lastSent.at) : 0;
        if (remaining > 0) {
          active.timer = setTimeout(flush, remaining);
          return;
        }
        const coordinates = active.latest;
        active.latest = null;
        lastSent = { driverId, at: Date.now() };
        listener(coordinates);
      };
      active.listeners.add(send);
      watches.set(driverId, active);
      active.id = navigator.geolocation.watchPosition((position) => {
        if (watches.get(driverId) !== active) return;
        const coordinates = mapCoordinates(position.coords.latitude, position.coords.longitude);
        if (!coordinates) return;
        active.latest = coordinates;
        if (active.timer === null) flush();
      }, () => {
        // A denied/unavailable reading is not a position.
      }, { enableHighAccuracy: true, maximumAge: 10_000, timeout: 10_000 });
      watch = active;
    } else {
      watch.listeners.add(send);
    }

    return () => {
      watch.listeners.delete(send);
      if (watch.listeners.size) return;
      watches.delete(driverId);
      if (watch.id !== null) navigator.geolocation.clearWatch(watch.id);
      if (watch.timer !== null) clearTimeout(watch.timer);
    };
  }, [driverId, enabled, mutate]);
}
