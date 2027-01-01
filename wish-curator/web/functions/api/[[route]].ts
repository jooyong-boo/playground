import { createD1Store } from "../../src/server/d1-store";
import { handleApiRequest } from "../../src/server/router";
import { sendWebPushNotifications } from "../../src/server/web-push";
import type { WishItem } from "../../src/types/curator";

interface Env {
  DB: D1Database;
  API_TOKEN: string;
  INVITE_CODE?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
}

async function dispatchGitHubWorkflow(env: Env, items: WishItem[]): Promise<void> {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO || items.length === 0) return;
  await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "wish-curator-pages-function",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      event_type: "wish_curator_research",
      client_payload: {
        item_ids: items.map((i) => i.id),
      },
    }),
  });
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const store = createD1Store(context.env.DB);
  return handleApiRequest(context.request, {
    store,
    apiToken: context.env.API_TOKEN ?? "",
    inviteCode: context.env.INVITE_CODE,
    vapidPublicKey: context.env.VAPID_PUBLIC_KEY,
    onDispatchResearch: (items) => dispatchGitHubWorkflow(context.env, items),
    onSendPush: async (subs, payload) => {
      await sendWebPushNotifications(subs, payload, {
        publicKey: context.env.VAPID_PUBLIC_KEY,
        privateKey: context.env.VAPID_PRIVATE_KEY,
        subject: context.env.VAPID_SUBJECT ?? "mailto:wish-curator@pages.dev",
      });
    },
  });
};
