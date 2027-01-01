import { buildPushPayload, type PushSubscription, type VapidKeys } from "@block65/webcrypto-web-push";
import type { PushSubscriptionPayload } from "../types/curator";

export interface PushNotificationData {
  title: string;
  body: string;
  url: string;
}

export async function sendWebPushNotifications(
  subs: PushSubscriptionPayload[],
  payload: PushNotificationData,
  vapid: VapidKeys,
): Promise<{ sent: number; failed: number }> {
  if (!vapid.publicKey || !vapid.privateKey || !vapid.subject || subs.length === 0) {
    return { sent: 0, failed: 0 };
  }

  let sent = 0;
  let failed = 0;

  await Promise.all(
    subs.map(async (sub) => {
      try {
        const subscription: PushSubscription = {
          endpoint: sub.endpoint,
          expirationTime: null,
          keys: {
            p256dh: sub.keys.p256dh,
            auth: sub.keys.auth,
          },
        };
        const built = await buildPushPayload(
          {
            data: JSON.stringify(payload),
            options: { ttl: 3600, urgency: "normal" },
          },
          subscription,
          vapid,
        );
        const resp = await fetch(sub.endpoint, {
          method: built.method,
          headers: built.headers,
          body: built.body,
        });
        if (resp.ok) {
          sent += 1;
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
    }),
  );

  return { sent, failed };
}
