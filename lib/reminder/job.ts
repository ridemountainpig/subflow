import { clerkClient } from "@clerk/nextjs/server";
import { connectToDatabase } from "@/lib/mongodb";
import { getEmailModel } from "@/models/Email";
import { getPushSubscriptionModel } from "@/models/PushSubscription";
import { isPushConfigured, sendPushToUser } from "@/lib/push/send";
import { getSubscriptionModel } from "@/models/Subscription";
import { maskEmail, sendEmail } from "@/lib/email/send";
import {
    getTodayInTimeZone,
    isChargedTomorrow,
    type CalendarDate,
} from "@/lib/reminder/schedule";
import {
    buildReminderEmail,
    buildReminderPush,
    type ReminderItem,
    type ReminderLanguage,
} from "@/lib/reminder/template";
import { subscriptionServices } from "@/data/subscriptionServices";

// Resend's default rate limit is 2 requests per second.
const SEND_INTERVAL_MS = 600;

// These logos use SVG features the PNG renderer drops, so they come out
// blank; the email shows the first letter instead.
const LOGOS_THAT_RENDER_BLANK = new Set(["Google Antigravity"]);

const servicesWithLogo = new Set(
    subscriptionServices
        .filter(
            (s) =>
                typeof s.icon !== "string" &&
                !LOGOS_THAT_RENDER_BLANK.has(s.name),
        )
        .map((s) => s.uuid),
);
const hasLogo = (serviceId?: string) =>
    Boolean(serviceId && servicesWithLogo.has(serviceId));

const escapeRegex = (value: string) =>
    value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface ReminderRecipient {
    /** Every account that uses this address; their reminders go in one email. */
    userIds: string[];
    email: string;
    language: ReminderLanguage;
}

interface StoredSubscription {
    userId: string;
    serviceId?: string;
    name: string;
    price: number;
    currency: string;
    paymentCycle: string;
    startDate: { year: number; month: number; date: number };
    coSubscribers?: {
        email: string;
        confirm: boolean;
        amount?: number;
        currency?: string;
    }[];
}

export interface ReminderRunOptions {
    now?: Date;
    /** Test mode: only consider this one recipient. */
    onlyEmail?: string;
    /** Test mode: pretend "today" is this date (in the reminder time zone). */
    today?: CalendarDate;
    /** Test mode: include every subscription, not only the ones due tomorrow. */
    includeAll?: boolean;
}

export interface ReminderRunSummary {
    date: CalendarDate;
    test: boolean;
    recipients: number;
    sent: number;
    failed: number;
    /** Push notifications, counted per user (a user can have several devices). */
    push: {
        users: number;
        sent: number;
        failed: number;
        skipped?: "not_configured";
    };
}

/**
 * Split a recipient's due subscriptions into the ones they own and the ones
 * they share as a confirmed co-subscriber (showing their own share).
 */
export function toReminderItems(
    recipient: ReminderRecipient,
    dueSubscriptions: StoredSubscription[],
): { own: ReminderItem[]; shared: ReminderItem[] } {
    const email = recipient.email.toLowerCase().trim();
    const own: ReminderItem[] = [];
    const shared: ReminderItem[] = [];

    for (const s of dueSubscriptions) {
        if (recipient.userIds.includes(s.userId)) {
            own.push({
                serviceId: s.serviceId,
                hasLogo: hasLogo(s.serviceId),
                name: s.name,
                amount: s.price,
                currency: s.currency,
                paymentCycle: s.paymentCycle,
                startDate: s.startDate,
            });
            continue;
        }
        const co = s.coSubscribers?.find(
            (c) => c.confirm && c.email.toLowerCase().trim() === email,
        );
        if (co) {
            shared.push({
                serviceId: s.serviceId,
                hasLogo: hasLogo(s.serviceId),
                name: s.name,
                amount: co.amount ?? s.price,
                currency: co.currency ?? s.currency,
                paymentCycle: s.paymentCycle,
                startDate: s.startDate,
            });
        }
    }

    return { own, shared };
}

/** Sends the reminder email to one address. Push goes out in its own pass. */
export async function sendReminderToUser(
    recipient: ReminderRecipient,
    own: ReminderItem[],
    shared: ReminderItem[],
    chargeDate: CalendarDate,
): Promise<void> {
    const from = process.env.REMINDER_EMAIL_FROM_ADDRESS;
    if (!from) {
        throw new Error("REMINDER_EMAIL_FROM_ADDRESS is not configured");
    }

    const { subject, html } = buildReminderEmail(
        recipient.language,
        own,
        shared,
        chargeDate,
    );
    await sendEmail({
        from: `Subflow <${from}>`,
        to: recipient.email,
        subject,
        html,
    });
}

/**
 * Several accounts can share one address. Merge them so that inbox gets a
 * single reminder instead of one per account.
 */
function groupByEmail(
    rows: { userId: string; email: string; language: ReminderLanguage }[],
): ReminderRecipient[] {
    const byEmail = new Map<string, ReminderRecipient>();
    for (const row of rows) {
        const key = row.email.toLowerCase().trim();
        const existing = byEmail.get(key);
        if (existing) {
            existing.userIds.push(row.userId);
        } else {
            byEmail.set(key, {
                userIds: [row.userId],
                email: row.email.trim(),
                language: row.language,
            });
        }
    }
    return [...byEmail.values()];
}

export async function runPaymentReminders(
    options: ReminderRunOptions = {},
): Promise<ReminderRunSummary> {
    const onlyEmail = options.onlyEmail?.toLowerCase().trim();
    const test = Boolean(onlyEmail);
    if (!test && (options.today || options.includeAll)) {
        throw new Error("today and includeAll require onlyEmail");
    }
    const today = options.today ?? getTodayInTimeZone(options.now);
    const tomorrowUtc = new Date(
        Date.UTC(today.year, today.month - 1, today.date + 1),
    );
    const tomorrow: CalendarDate = {
        year: tomorrowUtc.getUTCFullYear(),
        month: tomorrowUtc.getUTCMonth() + 1,
        date: tomorrowUtc.getUTCDate(),
    };
    const db = await connectToDatabase();
    const EmailModel = getEmailModel(db);
    const SubscriptionModel = getSubscriptionModel(db);

    const recipientFilter = onlyEmail
        ? // Test mode reaches the one address even if its reminders are off.
          {
              email: {
                  $regex: `^\\s*${escapeRegex(onlyEmail)}\\s*$`,
                  $options: "i",
              },
          }
        : { notify: true, email: { $nin: [null, ""] } };
    const rows = (await EmailModel.find(recipientFilter)
        .select("userId email language")
        .lean()) as unknown as {
        userId: string;
        email: string;
        language: ReminderLanguage;
    }[];
    const recipients = groupByEmail(rows);

    const summary: ReminderRunSummary = {
        date: today,
        test,
        recipients: 0,
        sent: 0,
        failed: 0,
        push: { users: 0, sent: 0, failed: 0 },
    };

    let attempted = 0;
    for (const recipient of recipients) {
        try {
            const email = recipient.email.toLowerCase().trim();
            const subscriptions = (await SubscriptionModel.find({
                $or: [
                    { userId: { $in: recipient.userIds } },
                    {
                        coSubscribers: {
                            $elemMatch: { email, confirm: true },
                        },
                    },
                ],
            }).lean()) as unknown as StoredSubscription[];

            const due = options.includeAll
                ? subscriptions
                : subscriptions.filter((s) => isChargedTomorrow(s, today));
            const { own, shared } = toReminderItems(recipient, due);
            if (own.length + shared.length === 0) continue;

            summary.recipients += 1;
            if (attempted > 0) {
                await new Promise((r) => setTimeout(r, SEND_INTERVAL_MS));
            }
            attempted += 1;
            await sendReminderToUser(recipient, own, shared, tomorrow);
            summary.sent += 1;
        } catch (error) {
            summary.failed += 1;
            console.error(
                `Payment reminder failed for ${maskEmail(recipient.email)}:`,
                error,
            );
        }
    }

    // Push is independent of email: a user may have push on and email off.
    if (!isPushConfigured()) {
        summary.push.skipped = "not_configured";
    } else {
        const PushSubscriptionModel = getPushSubscriptionModel(db);
        let pushUserIds: string[] = [];
        try {
            pushUserIds = (await PushSubscriptionModel.distinct(
                "userId",
                test ? { userId: { $in: rows.map((r) => r.userId) } } : {},
            )) as string[];
        } catch (error) {
            // Email already went out; don't let push turn the run into a 500.
            summary.push.failed += 1;
            console.error("Could not load push subscriptions:", error);
        }

        for (const userId of pushUserIds) {
            try {
                const latest = (await PushSubscriptionModel.findOne({ userId })
                    .sort({ updatedAt: -1 })
                    .select("language")
                    .lean()) as unknown as {
                    language: ReminderLanguage;
                } | null;
                const email = await getClerkPrimaryEmail(userId);
                const recipient: ReminderRecipient = {
                    userIds: [userId],
                    email,
                    language: latest?.language ?? "en",
                };

                const subscriptions = (await SubscriptionModel.find({
                    $or: [
                        { userId },
                        ...(email
                            ? [
                                  {
                                      coSubscribers: {
                                          $elemMatch: { email, confirm: true },
                                      },
                                  },
                              ]
                            : []),
                    ],
                }).lean()) as unknown as StoredSubscription[];

                const due = options.includeAll
                    ? subscriptions
                    : subscriptions.filter((s) => isChargedTomorrow(s, today));
                const { own, shared } = toReminderItems(recipient, due);
                if (own.length + shared.length === 0) continue;

                summary.push.users += 1;
                const { title, body } = buildReminderPush(
                    recipient.language,
                    own,
                    shared,
                );
                const result = await sendPushToUser(userId, {
                    title,
                    body,
                    url: "/subscription",
                    tag: `payment-reminder-${tomorrow.year}-${tomorrow.month}-${tomorrow.date}`,
                });
                summary.push.sent += result.sent;
                summary.push.failed += result.failed;
            } catch (error) {
                summary.push.failed += 1;
                console.error(
                    `Push reminder failed for user ${userId}:`,
                    error,
                );
            }
        }
    }

    console.log("Payment reminder run finished:", summary);
    return summary;
}

/**
 * Shared subscriptions are matched by email, so push needs the user's
 * address too. Only Clerk's verified primary address is trusted here: the
 * saved notification email is user-typed and could belong to someone else.
 * Without it, only the user's own subscriptions are included.
 */
async function getClerkPrimaryEmail(userId: string): Promise<string> {
    try {
        const client = await clerkClient();
        const user = await client.users.getUser(userId);
        const primary = user.emailAddresses.find(
            (e) => e.id === user.primaryEmailAddressId,
        );
        if (primary?.verification?.status !== "verified") return "";
        return primary.emailAddress.toLowerCase().trim();
    } catch (error) {
        console.error(`Could not load Clerk user ${userId}:`, error);
        return "";
    }
}
