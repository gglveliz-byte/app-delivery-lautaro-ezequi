import { useState, useEffect, useCallback, createContext, useContext, type ReactNode } from "react";
import superjson from "superjson";
import { clearSession } from "./useSessionSync";

export interface CustomerSession {
  id: number;
  firstName: string;
  lastName: string;
  phone: string;
  address: string;
}

const CustomerSessionContext = createContext<{
  customer: CustomerSession | null;
  login: (customer: CustomerSession) => void;
  logout: () => Promise<void>;
  checkingSession: boolean;
  checkError: boolean;
  retryCheck: () => void;
  isAuthenticated: boolean;
  refreshToken: () => Promise<boolean>;
} | null>(null);

export function CustomerSessionProvider({ children }: { children: ReactNode }) {
  const [customer, setCustomer] = useState<CustomerSession | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [checkError, setCheckError] = useState(false);
  const [checkNonce, setCheckNonce] = useState(0);

  useEffect(() => {
    let mounted = true;
    let retryTimer: number | undefined;
    let activeAbort: AbortController | null = null;

    // La cookie httpOnly es la fuente de verdad. Si falla la red, reintentar sin cerrar la sesión.
    const run = async (attempt: number) => {
      activeAbort = new AbortController();
      const abortTimer = window.setTimeout(() => activeAbort?.abort(), 10_000);
      try {
        const serialized = superjson.serialize({});
        const res = await fetch(`/api/trpc/customer.checkAuth?input=${encodeURIComponent(JSON.stringify(serialized))}`, {
          method: "GET",
          credentials: "include",
          signal: activeAbort.signal,
        });
        const data = await res.json().catch(() => null);
        const raw = data?.result?.data;
        if (!res.ok || raw === undefined) throw new Error("session-check-failed");
        if (!mounted) return;
        const result = superjson.deserialize<{ customer: CustomerSession | null }>(raw);
        setCustomer(result.customer ?? null);
        setCheckError(false);
        setCheckingSession(false);
      } catch {
        if (!mounted) return;
        if (attempt < 2) {
          retryTimer = window.setTimeout(() => { void run(attempt + 1); }, 800 * (attempt + 1));
        } else {
          setCheckError(true);
          setCheckingSession(false);
        }
      } finally {
        clearTimeout(abortTimer);
      }
    };
    void run(0);
    return () => {
      mounted = false;
      if (retryTimer) clearTimeout(retryTimer);
      activeAbort?.abort();
    };
  }, [checkNonce]);

  const login = useCallback((customerData: CustomerSession) => {
    setCustomer(customerData);
    setCheckError(false);
    setCheckingSession(false);
  }, []);

  const logout = useCallback(async () => {
    const response = await fetch("/api/trpc/customer.logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(superjson.serialize({})),
      credentials: "include",
    });
    if (!response.ok) throw new Error("No se pudo cerrar la sesión");
    clearSession();
    setCustomer(null);
    setCheckError(false);
  }, []);

  const retryCheck = useCallback(() => {
    setCheckError(false);
    setCheckingSession(true);
    setCheckNonce((value) => value + 1);
  }, []);

  const refreshToken = useCallback(async () => {
    try {
      const res = await fetch("/api/trpc/customer.refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include"
      });
      const data = await res.json();
      const deserialized = superjson.deserialize<{ customer: CustomerSession | null } | undefined>(data.result?.data);
      if (deserialized?.customer) {
        setCustomer(deserialized.customer);
        setCheckError(false);
        return true;
      }
    } catch {
      // sin conexión: se conserva la sesión actual y se reintenta en el próximo ciclo
    }
    return false;
  }, []);

  // Refresh automático cada 10 minutos (antes de que expire el access token de 15 min)
  useEffect(() => {
    const interval = setInterval(() => {
      refreshToken().catch(() => {});
    }, 10 * 60 * 1000); // 10 minutos

    return () => clearInterval(interval);
  }, [refreshToken]);

  return (
    <CustomerSessionContext.Provider value={{
      customer, login, logout, checkingSession, checkError, retryCheck, isAuthenticated: !!customer, refreshToken,
    }}>
      {children}
    </CustomerSessionContext.Provider>
  );
}

export function useCustomerSession() {
  const ctx = useContext(CustomerSessionContext);
  if (!ctx) throw new Error("useCustomerSession must be used within CustomerSessionProvider");
  return ctx;
}
