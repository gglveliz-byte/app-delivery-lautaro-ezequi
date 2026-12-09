const homeScreens = new Set(["/", "/home", "/admin", "/commerce", "/driver", "/comercial"]);

export type BackAction =
  | { type: "exit" }
  | { type: "history" }
  | { type: "route"; to: string };

export function chooseAndroidBack(pathname: string, nativeHistory: boolean, index: unknown): BackAction {
  const path = pathname.replace(/\/+$/, "").toLowerCase() || "/";
  if (homeScreens.has(path)) return { type: "exit" };
  if (nativeHistory && typeof index === "number" && Number.isInteger(index) && index > 0) {
    return { type: "history" };
  }

  const driverChat = path.match(/^\/driver\/chat\/(\d+)$/);
  if (driverChat) return { type: "route", to: `/driver/order/${driverChat[1]}` };
  const customerChat = path.match(/^\/chat\/(\d+)$/);
  if (customerChat) return { type: "route", to: `/order/${customerChat[1]}` };
  if (path.startsWith("/driver/")) return { type: "route", to: "/driver" };
  if (path.startsWith("/admin/")) return { type: "route", to: "/admin" };
  if (path.startsWith("/commerce/") && !/^\/commerce\/\d+$/.test(path)) return { type: "route", to: "/commerce" };
  if (/^\/(?:home|search|cart|profile|commerce\/\d+|order\/\d+)$/.test(path)) return { type: "route", to: "/home" };
  return { type: "route", to: "/" };
}
