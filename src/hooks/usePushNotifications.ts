import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { PushNotifications } from '@capacitor/push-notifications';
import { Capacitor } from '@capacitor/core';
import { App as NativeApp } from '@capacitor/app';
import { trpcMutate } from '@/hooks/useDeliveryData';
import { toast } from 'sonner';

type PushRole = 'customer' | 'driver' | 'merchant' | 'admin';

const registerPath: Record<PushRole, string> = {
  customer: 'customer.registerDeviceToken',
  driver: 'driver.registerDeviceToken',
  merchant: 'commerce.registerDeviceToken',
  admin: 'admin.registerDeviceToken',
};

function targetFor(role: PushRole, orderId: string): string {
  if (role === 'customer') return `/order/${orderId}`;
  if (role === 'driver') return `/driver/order/${orderId}`;
  if (role === 'admin') return '/admin/orders';
  return '/commerce/orders';
}

export function usePushNotifications(role?: PushRole, enabled: boolean = true) {
  const navigate = useNavigate();

  useEffect(() => {
    // Solo registrar en dispositivos nativos (Android/iOS) y cuando la sesión esté validada
    if (!enabled) return;
    if (!Capacitor.isNativePlatform()) return;
    if (!role) return;

    let isMounted = true;
    const listeners: Array<{ remove: () => Promise<void> }> = [];

    const initPush = async () => {
      try {
        // La APK que se instala junto a producción no tiene proyecto Firebase.
        if (Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('App')) {
          const info = await NativeApp.getInfo().catch(() => null);
          if (!isMounted || info?.id === 'com.yallega.app.qa') return;
        }

        // 1) Suscribir listeners ANTES de register(): el token puede llegar de inmediato
        // y antes se perdía porque el listener se añadía después de registrar.
        listeners.push(await PushNotifications.addListener('registration', async (token) => {
          if (!isMounted) return;
          try {
            await trpcMutate(registerPath[role], { token: token.value, platform: Capacitor.getPlatform() });
          } catch (tokenErr) {
            console.error('[Push] Error guardando token en backend:', tokenErr);
          }
        }));

        listeners.push(await PushNotifications.addListener('registrationError', (error: unknown) => {
          console.error('[Push] Error en registro FCM:', JSON.stringify(error));
        }));

        listeners.push(await PushNotifications.addListener('pushNotificationReceived', (notification) => {
          toast(notification.title || 'Nueva notificación', {
            description: notification.body,
            icon: '🔔',
            duration: 5000,
          });
        }));

        listeners.push(await PushNotifications.addListener('pushNotificationActionPerformed', (action) => {
          const data = action?.notification?.data as Record<string, unknown> | undefined;
          const orderId = data?.orderId != null ? String(data.orderId) : '';
          if (orderId) navigate(targetFor(role, orderId));
        }));

        // 2) Canal Android, permisos y registro
        if (Capacitor.getPlatform() === 'android') {
          await PushNotifications.createChannel({
            id: 'default_channel',
            name: 'Notificaciones de Pedidos',
            description: 'Canal principal para alertas de pedidos y chat',
            importance: 5,
            visibility: 1,
            sound: 'default',
            vibration: true,
          }).catch((err) => console.warn('[Push] Error creando canal:', err));
        }

        let permStatus = await PushNotifications.checkPermissions();
        if (permStatus.receive === 'prompt') {
          permStatus = await PushNotifications.requestPermissions();
        }
        if (permStatus.receive !== 'granted') {
          console.log('[Push] Permiso de notificaciones denegado');
          return;
        }
        if (!isMounted) return;

        await PushNotifications.register();
      } catch (error) {
        console.error('[Push] Hubo un error inicializando push:', error);
      }
    };

    void initPush();

    return () => {
      isMounted = false;
      for (const listener of listeners) {
        void listener.remove().catch(() => {});
      }
    };
  }, [role, enabled, navigate]);
}
