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
  isAuthenticated: boolean;
  refreshToken: () => Promise<boolean>;
} | null>(null);

export function CustomerSessionProvider({ children }: { children: ReactNode }) {
  const [customer, setCustomer] = useState<CustomerSession | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    const serialized = superjson.serialize({});
    const abort = new AbortController();
    const timer = window.setTimeout(() => abort.abort(), 10_000);
    let mounted = true;
    fetch(`/api/trpc/customer.checkAuth?input=${encodeURIComponent(JSON.stringify(serialized))}`, {
      method: "GET",
      credentials: "include",
      signal: abort.signal,
    })
      .then(r => r.json())
      .then((data) => {
        if (!mounted || !data.result?.data) return;
        const result = superjson.deserialize<{ customer: CustomerSession | null }>(data.result.data);
        if (result.customer) setCustomer(result.customer);
      })
      .catch(() => {})
      .finally(() => { if (mounted) setCheckingSession(false); });
    return () => { mounted = false; clearTimeout(timer); abort.abort(); };
  }, []);

  const login = useCallback((customerData: CustomerSession) => {
    setCustomer(customerData);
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
        return true;
      }
    } catch {}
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
    <CustomerSessionContext.Provider value={{ customer, login, logout, checkingSession, isAuthenticated: !!customer, refreshToken }}>
      {children}
    </CustomerSessionContext.Provider>
  );
}

export function useCustomerSession() {
  const ctx = useContext(CustomerSessionContext);
  if (!ctx) throw new Error("useCustomerSession must be used within CustomerSessionProvider");
  return ctx;
}