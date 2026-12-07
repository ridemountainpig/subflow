import { Connection, Schema, Document } from "mongoose";

export interface IPushSubscription extends Document {
    userId: string;
    endpoint: string;
    keys: {
        p256dh: string;
        auth: string;
    };
    language: "en" | "zh" | "ja" | "es";
    userAgent?: string;
}

/**
 * One row per browser/device that turned on push notifications. A user can
 * have several (phone, laptop). `keys.auth` is a secret: never send it back
 * to the client or log it.
 */
export const PushSubscriptionSchema = new Schema<IPushSubscription>(
    {
        userId: { type: String, required: true },
        endpoint: { type: String, required: true },
        keys: {
            p256dh: { type: String, required: true },
            auth: { type: String, required: true },
        },
        language: {
            type: String,
            required: true,
            enum: ["en", "zh", "ja", "es"],
        },
        userAgent: { type: String, required: false },
    },
    {
        timestamps: true,
    },
);

PushSubscriptionSchema.index({ endpoint: 1 }, { unique: true });
PushSubscriptionSchema.index({ userId: 1 });

export const getPushSubscriptionModel = (db: Connection) => {
    return (
        db.models.PushSubscription ||
        db.model<IPushSubscription>(
            "PushSubscription",
            PushSubscriptionSchema,
            "push_subscriptions",
        )
    );
};
