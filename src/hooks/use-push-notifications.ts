import { useEffect } from 'react';
import { PushNotifications, type Token } from '@capacitor/push-notifications';
import { Capacitor } from '@capacitor/core';
import { Device } from '@capacitor/device';
import { supabase } from "@/integrations/supabase/client";

export const usePushNotifications = (userId: string | undefined) => {
  useEffect(() => {
    if (!userId || !Capacitor.isNativePlatform()) return;

    const registerPush = async () => {
      try {
        let permStatus = await PushNotifications.checkPermissions();

        if (permStatus.receive === 'prompt') {
          permStatus = await PushNotifications.requestPermissions();
        }

        if (permStatus.receive !== 'granted') {
          console.warn('Push notification permission denied');
          return;
        }

        if (Capacitor.getPlatform() === 'android') {
          await PushNotifications.createChannel({
            id: 'gushu-channel',
            name: 'Gushu Notifications',
            description: 'General notifications for Gushu',
            importance: 5,
            visibility: 1,
            sound: 'default',
            vibration: true,
          });
        }

        await PushNotifications.register();
      } catch (error) {
        console.error('Error registering push notifications:', error);
      }
    };

    const saveToken = async (token: string) => {
      try {
        // Store token locally for cleanup on logout
        localStorage.setItem("fcm_token", token);

        const info = await Device.getInfo();
        const { error } = await supabase
          .from('user_push_tokens' as any)
          .upsert(
            {
              user_id: userId,
              token: token,
              device_type: info.platform === 'android' ? 'android' : info.platform === 'ios' ? 'ios' : 'web',
            },
            { onConflict: 'token' }
          );

        if (error) {
          console.error('Error saving push token to Supabase:', error);
        }
      } catch (error) {
        console.error('Error in saveToken:', error);
      }
    };

    // Listeners
    const addListeners = async () => {
      await PushNotifications.addListener('registration', (token: Token) => {
        console.log('Push registration success, token:', token.value);
        saveToken(token.value);
      });

      await PushNotifications.addListener('registrationError', (error: any) => {
        console.error('Push registration error:', error);
      });

      await PushNotifications.addListener('pushNotificationReceived', (notification) => {
        console.log('Push notification received:', notification);
      });

      await PushNotifications.addListener('pushNotificationActionPerformed', (notification) => {
        console.log('Push notification action performed:', notification);
        // You could navigate to the conversation here if notification.data.conversation_id exists
      });
    };

    addListeners();
    registerPush();

    return () => {
      PushNotifications.removeAllListeners();
    };
  }, [userId]);
};
