import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
import './lib/leaflet-fix'
import { TRPCProvider } from "@/providers/trpc"
import { CartProvider } from "@/hooks/useCart"
import { CustomerSessionProvider } from "@/hooks/useCustomerSession"
import App from './App.tsx'
import { AndroidBack } from '@/hooks/useAndroidBack'
import AppErrorBoundary from '@/components/AppErrorBoundary'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <BrowserRouter>
        <AndroidBack />
        <TRPCProvider>
          <CustomerSessionProvider>
            <CartProvider>
              <App />
            </CartProvider>
          </CustomerSessionProvider>
        </TRPCProvider>
      </BrowserRouter>
    </AppErrorBoundary>
  </StrictMode>,
)
