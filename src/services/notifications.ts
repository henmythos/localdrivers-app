import { Capacitor, registerPlugin } from '@capacitor/core';
import { apiClient } from './apiClient';
import { authService } from './auth';

interface NativeNotificationsPluginInterface {
  getPermissionStatus(): Promise<{ granted: boolean }>;
  requestPermissionAndGetToken(): Promise<{ granted: boolean; token?: string | null; error?: string }>;
  subscribeTopic(options: { topic: string }): Promise<{ success: boolean }>;
  unsubscribeTopic(options: { topic: string }): Promise<{ success: boolean }>;
}

const NativeNotifications = registerPlugin<NativeNotificationsPluginInterface>('NativeNotifications');

export interface AppNotificationItem {
  id: string;
  recipientRole: string;
  title: string;
  body: string;
  type: string;
  bookingId?: string;
  link?: string;
  isRead: boolean;
  createdAt: string;
}

export interface NotificationIdentity {
  role?: 'customer' | 'driver' | 'admin';
  userId?: string;
  email?: string;
  phone?: string;
}

const FCM_TOKEN_CACHE_KEY = 'localdrivers_fcm_token';

export const notificationsService = {
  async getPermissionStatusAsync(): Promise<boolean> {
    if (Capacitor.isNativePlatform()) {
      try {
        const res = await NativeNotifications.getPermissionStatus();
        return Boolean(res?.granted);
      } catch {
        return false;
      }
    }
    if (typeof window !== 'undefined' && 'Notification' in window) {
      return Notification.permission === 'granted';
    }
    return false;
  },

  /**
   * Requests notification permission (Android 13+ POST_NOTIFICATIONS or Web Notifications API),
   * retrieves the device FCM token on Android, subscribes to broadcast/role topics,
   * and registers the token on the backend for push notifications.
   */
  async registerPushNotificationsAsync(
    identity?: NotificationIdentity
  ): Promise<{ granted: boolean; token?: string; error?: string }> {
    if (Capacitor.isNativePlatform()) {
      try {
        const res = await NativeNotifications.requestPermissionAndGetToken();
        if (!res?.granted) {
          return { granted: false, error: res?.error };
        }

        const roleTopic = identity?.role === 'driver' ? 'drivers' : 'customers';
        NativeNotifications.subscribeTopic({ topic: 'all_users' }).catch(() => {});
        NativeNotifications.subscribeTopic({ topic: roleTopic }).catch(() => {});

        if (res.token) {
          localStorage.setItem(FCM_TOKEN_CACHE_KEY, res.token);
          const headers = await authService.getActorAuthHeaders(identity?.role);
          await apiClient.post(
            '/api/customers/notifications',
            {
              action: 'register_token',
              token: res.token,
              role: identity?.role || 'customer',
              userId: identity?.userId || '',
              email: identity?.email || '',
              phone: identity?.phone || '',
              platform: Capacitor.getPlatform(),
            },
            { headers, fallbackErrorMessage: 'Could not register push token.' }
          ).catch(() => {});
          return { granted: true, token: res.token };
        }

        return { granted: true, error: res?.error };
      } catch (err: any) {
        return { granted: false, error: err?.message || 'Native notification setup failed.' };
      }
    }

    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        const perm =
          Notification.permission === 'granted'
            ? 'granted'
            : await Notification.requestPermission();
        return { granted: perm === 'granted' };
      } catch (err: any) {
        return { granted: false, error: err?.message };
      }
    }

    return { granted: false };
  },

  async syncExistingTokenAsync(identity: NotificationIdentity): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    const granted = await this.getPermissionStatusAsync();
    if (!granted) return;
    await this.registerPushNotificationsAsync(identity);
  },

  async fetchNotificationsAsync(
    identity: NotificationIdentity
  ): Promise<{ notifications: AppNotificationItem[]; unreadCount: number }> {
    const params = new URLSearchParams();
    if (identity.userId) params.set('userId', identity.userId);
    if (identity.email) params.set('email', identity.email);
    if (identity.phone) params.set('phone', identity.phone);

    if (!params.toString()) {
      return { notifications: [], unreadCount: 0 };
    }

    const headers = await authService.getActorAuthHeaders(identity.role);
    if (!headers.Authorization) {
      return { notifications: [], unreadCount: 0 };
    }

    const res = await apiClient.get<{
      success: boolean;
      unreadCount: number;
      notifications: AppNotificationItem[];
    }>(`/api/customers/notifications?${params.toString()}`, { headers });

    if (res.success && Array.isArray(res.data?.notifications)) {
      return {
        notifications: res.data.notifications,
        unreadCount: Number(res.data.unreadCount) || 0,
      };
    }
    return { notifications: [], unreadCount: 0 };
  },

  async markReadAsync(params: NotificationIdentity & { notificationId?: string }): Promise<boolean> {
    const headers = await authService.getActorAuthHeaders(params.role);
    if (!headers.Authorization) return false;
    const res = await apiClient.post<{ success: boolean }>('/api/customers/notifications', {
      action: 'mark_read',
      ...params,
    }, { headers });
    return Boolean(res.success && res.data?.success);
  },
};
