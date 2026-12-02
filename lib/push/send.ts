import webpush, { WebPushError } from "web-push";
import { connectToDatabase } from "@/lib/mongodb";
import { getPushSubscriptionModel } from "@/models/PushSubscription";

export interface PushPayload {
    title: string;
    body: string;
    /** Page to open when the notification is tapped. */
    url?: string;
    /** Notifications with the same tag replace each other on the device. */
    tag?: string;
}

export interface PushResult {
    sent: number;
    failed: number;
    /** Subscriptions removed because the browser said they are gone. */
    removed: number;
}

const PUSH_TIMEOUT_MS = 10_000;

// Endpoints browsers hand out. Anything else is refused so a stored
// subscription can't make the server call an arbitrary host.
const PUSH_SERVICE_HOSTS = [
    "fcm.googleapis.com",
    "android.googleapis.com",
    "updates.push.services.mozilla.com",
    "push.services.mozilla.com",
    "web.push.apple.com",
];
const PUSH_SERVICE_SUFFIXES = [".push.apple.com", ".notify.windows.com"];

export function isAllowedPushEndpoint(endpoint: string): boolean {
    let url: URL;
    try {
        url = new URL(endpoint);
    } catch {
        return false;
    }
    if (url.protocol !== "https:" || url.port !== "" || url.username) {
        return false;
    }
    const host = url.hostname.toLowerCase();
    return (
        PUSH_SERVICE_HOSTS.includes(host) ||
        PUSH_SERVICE_SUFFIXES.some((suffix) => host.endsWith(suffix))
    );
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    return Promise.race([
        promise,
        new Promise<never>((_, reject) => {
            timer = setTimeout(
                () => reject(new Error(`Push request timed out after ${ms}ms`)),
                ms,
            );
        }),
    ]).finally(() => clearTimeout(timer));
}

let configured = false;

export function isPushConfigured(): boolean {
    return Boolean(
        process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY &&
        process.env.VAPID_PRIVATE_KEY &&
        process.env.VAPID_SUBJECT,
    );
}

function configure() {
    if (configured) return;
    if (!isPushConfigured()) {
        throw new Error(
            "Push is not configured: set NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT",
        );
    }
    webpush.setVapidDetails(
        process.env.VAPID_SUBJECT as string,
        process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY as string,
        process.env.VAPID_PRIVATE_KEY as string,
    );
    configured = true;
}

/**
 * Send one notification to every device the user turned push on for.
 * Subscriptions the push service reports as expired (404/410) are deleted.
 */
export async function sendPushToUser(
    userId: string,
    payload: PushPayload,
): Promise<PushResult> {
    configure();

    const db = await connectToDatabase();
    const PushSubscription = getPushSubscriptionModel(db);
    const subscriptions = (await PushSubscription.find({ userId })
        .select("endpoint keys")
        .lean()) as unknown as {
        _id: unknown;
        endpoint: string;
        keys: { p256dh: string; auth: string };
    }[];

    const result: PushResult = { sent: 0, failed: 0, removed: 0 };
    const body = JSON.stringify(payload);

    await Promise.all(
        subscriptions.map(async (sub) => {
            if (!isAllowedPushEndpoint(sub.endpoint)) {
                await PushSubscription.deleteOne({ _id: sub._id });
                result.removed += 1;
                return;
            }
            try {
                await withTimeout(
                    webpush.sendNotification(
                        { endpoint: sub.endpoint, keys: sub.keys },
                        body,
                        {
                            TTL: 60 * 60 * 24,
                            urgency: "normal",
                            timeout: PUSH_TIMEOUT_MS,
                        },
                    ),
                    PUSH_TIMEOUT_MS + 2_000,
                );
                result.sent += 1;
            } catch (error) {
                if (
                    error instanceof WebPushError &&
                    (error.statusCode === 404 || error.statusCode === 410)
                ) {
                    await PushSubscription.deleteOne({ _id: sub._id });
                    result.removed += 1;
                    return;
                }
                result.failed += 1;
                console.error(
                    "Push notification failed:",
                    error instanceof WebPushError
                        ? `status=${error.statusCode} ${error.body}`
                        : error,
                );
            }
        }),
    );

    return result;
}
