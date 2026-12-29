import { useState, useEffect, useRef, useCallback, type ReactNode } from "react"
import { useNavigate } from "react-router"
import { getSession, setSession, useSessionSync, clearSession } from "@/hooks/useSessionSync"
import { useCustomerSession } from "@/hooks/useCustomerSession"
import { trpcCall } from "@/hooks/useDeliveryData"
import { usePushNotifications } from "@/hooks/usePushNotifications"
import { Loader2, RefreshCw } from "lucide-react"

type GuardRole = "customer" | "admin" | "merchant" | "driver"

export default function SessionGuard({ role, children }: { role: GuardRole; children: ReactNode }) {
  const navigate = useNavigate()
  const { isAuthenticated, checkingSession, checkError, retryCheck } = useCustomerSession()
  const [verifiedRole, setVerifiedRole] = useState<GuardRole | null>(null)
  const [verifyError, setVerifyError] = useState(false)
  const [verifyNonce, setVerifyNonce] = useState(0)
  const redirected = useRef(false)

  const pushEnabled = role === "customer" ? isAuthenticated : (verifiedRole === role && !verifyError)
  usePushNotifications(role, pushEnabled)

  const redirectOut = useCallback(() => {
    if (redirected.current) return
    redirected.current = true
    clearSession()
    localStorage.removeItem("merchant_user")
    localStorage.removeItem("driver_user")
    if (role === "customer") navigate("/customer-login", { replace: true })
    else navigate("/login", { replace: true })
  }, [role, navigate])

  const handleSessionChange = useCallback((session: { role?: string } | null) => {
    if (!session || session.role !== role) {
      redirectOut()
    }
  }, [role, redirectOut])

  useSessionSync(handleSessionChange)

  // Verificación contra el backend: la cookie httpOnly es la fuente de verdad y renueva el acceso.
  useEffect(() => {
    if (role === "customer") return
    let cancelled = false
    let retryTimer: number | undefined
    const verify = async (attempt: number) => {
      try {
        const result = await trpcCall<{
          authenticated: boolean; role: string | null; user?: Record<string, unknown>
        }>("login.checkAuth")
        if (cancelled) return
        if (result.authenticated && result.role === role) {
          // Restaura el espejo local si se perdió (sin pedir un nuevo login).
          const current = getSession()
          if (!current || current.role !== role) setSession(role)
          if (role === "merchant" && result.user) {
            const stored = localStorage.getItem("merchant_user")
            if (!stored) {
              localStorage.setItem("merchant_user", JSON.stringify(result.user))
            } else if (result.user.commerceId) {
              try {
                const parsed = JSON.parse(stored)
                if (parsed?.commerceId !== result.user.commerceId) {
                  localStorage.setItem("merchant_user", JSON.stringify({ ...parsed, ...result.user }))
                }
              } catch {
                localStorage.setItem("merchant_user", JSON.stringify(result.user))
              }
            }
          }
          if (role === "driver" && result.user && !localStorage.getItem("driver_user")) {
            localStorage.setItem("driver_user", JSON.stringify(result.user))
          }
          setVerifyError(false)
          setVerifiedRole(role)
          return
        }
        // Respuesta definitiva del backend: no hay sesión válida para este panel.
        redirectOut()
      } catch {
        if (cancelled) return
        if (attempt < 2) {
          retryTimer = window.setTimeout(() => { void verify(attempt + 1) }, 900 * (attempt + 1))
        } else {
          // Sin conexión o error temporal: no cerrar la sesión guardada.
          setVerifyError(true)
        }
      }
    }
    void verify(0)
    return () => {
      cancelled = true
      if (retryTimer) clearTimeout(retryTimer)
    }
  }, [role, verifyNonce, redirectOut])

  useEffect(() => {
    if (role !== "customer") return
    if (!isAuthenticated && !checkingSession && !checkError) redirectOut()
  }, [role, isAuthenticated, checkingSession, checkError, redirectOut])

  const retry = () => {
    if (role === "customer") retryCheck()
    else {
      setVerifyError(false)
      setVerifiedRole(null)
      setVerifyNonce((value) => value + 1)
    }
  }

  const errorVisible = role === "customer" ? (checkError && !isAuthenticated) : verifyError
  if (errorVisible) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 px-6 text-center">
        <p className="text-sm text-gray-700 max-w-sm">
          No pudimos verificar tu sesión por un problema de conexión. Tu sesión guardada sigue intacta.
        </p>
        <button
          onClick={retry}
          className="inline-flex items-center gap-2 rounded-xl bg-[#2E7D32] px-4 py-2 text-sm font-medium text-white"
        >
          <RefreshCw className="h-4 w-4" /> Reintentar
        </button>
        <button
          onClick={() => navigate(role === "customer" ? "/customer-login" : "/login", { replace: true })}
          className="text-xs text-gray-500 underline"
        >
          Ir a iniciar sesión
        </button>
      </div>
    )
  }

  const waiting = role === "customer" ? !isAuthenticated : verifiedRole !== role
  if (waiting) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 text-[#2E7D32] animate-spin" />
      </div>
    )
  }

  return <>{children}</>
}
