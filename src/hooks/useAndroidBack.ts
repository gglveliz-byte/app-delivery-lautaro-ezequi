import { useEffect, useEffectEvent } from "react";
import { App as NativeApp } from "@capacitor/app";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { useLocation, useNavigate } from "react-router";
import { chooseAndroidBack } from "@/lib/androidBack";

const dismissers: Array<() => void> = [];

/** Local overlays get first chance to close, even when the current URL is a home screen. */
export function useAndroidBackDismiss(active: boolean, dismiss: () => void) {
  const onDismiss = useEffectEvent(dismiss);
  useEffect(() => {
    if (!active) return;
    const handle = () => onDismiss();
    dismissers.push(handle);
    return () => {
      const i = dismissers.lastIndexOf(handle);
      if (i >= 0) dismissers.splice(i, 1);
    };
  }, [active]);
}

export function AndroidBack() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const onBack = useEffectEvent((canGoBack: boolean) => {
    // Radix/Vaul overlays handle Escape. Only consider open, visible portal content;
    // old elements can stay mounted briefly for exit animations.
    const portal = Array.from(document.querySelectorAll<HTMLElement>(
      '[data-state="open"][role="dialog"], [data-state="open"][role="alertdialog"], [data-state="open"][role="menu"], [data-state="open"][role="listbox"]',
    )).reverse().find((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
    if (portal) {
      portal.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
      return;
    }
    const dismiss = dismissers.at(-1);
    if (dismiss) {
      dismiss();
      return;
    }

    const action = chooseAndroidBack(pathname, canGoBack, window.history.state?.idx);
    if (action.type === "history") navigate(-1);
    else if (action.type === "route") navigate(action.to, { replace: true });
    else void NativeApp.exitApp().catch(console.error);
  });

  useEffect(() => {
    // Web and existing native packages without the plugin continue unchanged.
    if (Capacitor.getPlatform() !== "android" || !Capacitor.isPluginAvailable("App")) return;
    let removed = false;
    let listener: PluginListenerHandle | undefined;
    void NativeApp.addListener("backButton", ({ canGoBack }) => {
      if (!removed) onBack(canGoBack);
    }).then((handle) => {
      if (removed) void handle.remove();
      else listener = handle;
    }).catch(console.error);
    return () => {
      removed = true;
      if (listener) void listener.remove();
    };
  }, []);

  return null;
}
