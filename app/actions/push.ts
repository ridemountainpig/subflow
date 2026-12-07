"use server";

import { requireAuth } from "@/app/actions/action";
import { connectToDatabase } from "@/lib/mongodb";
import { getPushSubscriptionModel } from "@/models/PushSubscription";
import { isAllowedPushEndpoint, sendPushToUser } from "@/lib/push/send";

type Language = "en" | "zh" | "ja" | "es";
const LANGUAGES: Language[] = ["en", "zh", "ja", "es"];

export interface BrowserPushSubscription {
    endpoint: string;
    keys: { p256dh: string; auth: string };
}

function assertSubscription(sub: BrowserPushSubscription) {
    if (
        typeof sub?.endpoint !== "string" ||
        !isAllowedPushEndpoint(sub.endpoint) ||
        typeof sub.keys?.p256dh !== "string" ||
        typeof sub.keys?.auth !== "string" ||
        !sub.keys.p256dh ||
        !sub.keys.auth
    ) {
        throw new Error("Invalid push subscription");
    }
}

/** Save (or move to this user) the push subscription of the current device. */
export async function subscribePush(
    subscription: BrowserPushSubscription,
    language: Language,
    userAgent?: string,
) {
    const userId = await requireAuth();
    assertSubscription(subscription);

    const db = await connectToDatabase();
    const PushSubscription = getPushSubscriptionModel(db);
    await PushSubscription.updateOne(
        { endpoint: subscription.endpoint },
        {
            $set: {
                userId,
                keys: {
                    p256dh: subscription.keys.p256dh,
                    auth: subscription.keys.auth,
                },
                language: LANGUAGES.includes(language) ? language : "en",
                userAgent: userAgent?.slice(0, 300),
            },
        },
        { upsert: true },
    );
    return { ok: true };
}

/** Remove this device's subscription. */
export async function unsubscribePush(endpoint: string) {
    const userId = await requireAuth();
    const db = await connectToDatabase();
    const PushSubscription = getPushSubscriptionModel(db);
    await PushSubscription.deleteOne({ userId, endpoint });
    return { ok: true };
}

/** Whether this device's endpoint is saved for the signed-in user. */
export async function isPushSubscribed(endpoint: string): Promise<boolean> {
    const userId = await requireAuth();
    const db = await connectToDatabase();
    const PushSubscription = getPushSubscriptionModel(db);
    return Boolean(await PushSubscription.exists({ userId, endpoint }));
}

/** Send a test notification to every device of the signed-in user. */
export async function sendTestPush(title: string, body: string) {
    const userId = await requireAuth();
    const result = await sendPushToUser(userId, {
        title: title.slice(0, 100),
        body: body.slice(0, 200),
        url: "/subscription",
        tag: "subflow-test",
    });
    return result;
}
