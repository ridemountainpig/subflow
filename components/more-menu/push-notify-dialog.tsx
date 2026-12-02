"use client";

import { useState, useEffect, useCallback } from "react";
import { useTranslations, useLocale } from "next-intl";
import { BellRing, LoaderCircle } from "lucide-react";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";

import {
    isPushSubscribed,
    sendTestPush,
    subscribePush,
    unsubscribePush,
    type BrowserPushSubscription,
} from "@/app/actions/push";

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? "";

type Support = "checking" | "ok" | "ios-install" | "unsupported";

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
    const padding = "=".repeat((4 - (base64.length % 4)) % 4);
    const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
}

function isIos() {
    const ua = navigator.userAgent;
    return (
        /iPad|iPhone|iPod/.test(ua) ||
        // iPadOS reports itself as a Mac.
        (ua.includes("Macintosh") && navigator.maxTouchPoints > 1)
    );
}

function isStandalone() {
    return (
        window.matchMedia("(display-mode: standalone)").matches ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true
    );
}

function detectSupport(): Support {
    const supported =
        "serviceWorker" in navigator &&
        "PushManager" in window &&
        "Notification" in window;
    // iOS only exposes Web Push to apps added to the Home Screen.
    if (isIos() && !isStandalone()) return "ios-install";
    return supported ? "ok" : "unsupported";
}

function toPlainSubscription(sub: PushSubscription): BrowserPushSubscription {
    const json = sub.toJSON();
    return {
        endpoint: sub.endpoint,
        keys: {
            p256dh: json.keys?.p256dh ?? "",
            auth: json.keys?.auth ?? "",
        },
    };
}

export interface PushNotifyDialogProps {
    setDropdownMenuOpen: (open: boolean) => void;
}

export default function PushNotifyDialog({
    setDropdownMenuOpen,
}: PushNotifyDialogProps) {
    const t = useTranslations("MoreMenu.pushNotifyDialog");
    const locale = useLocale() as "en" | "zh" | "ja" | "es";
    const [open, setOpen] = useState(false);
    const [support, setSupport] = useState<Support>("checking");
    const [permission, setPermission] =
        useState<NotificationPermission>("default");
    const [subscribed, setSubscribed] = useState(false);
    // The switch stays disabled until the saved state is known, so a late
    // status read can't overwrite the result of a tap.
    const [statusLoaded, setStatusLoaded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [testing, setTesting] = useState(false);

    const refresh = useCallback(async () => {
        setStatusLoaded(false);
        const s = detectSupport();
        setSupport(s);
        if (s !== "ok") return;
        setPermission(Notification.permission);
        const registration = await navigator.serviceWorker.getRegistration();
        const sub = await registration?.pushManager.getSubscription();
        setSubscribed(sub ? await isPushSubscribed(sub.endpoint) : false);
        setStatusLoaded(true);
    }, []);

    useEffect(() => {
        if (!open) return;
        refresh().catch(() => {
            setSubscribed(false);
            setStatusLoaded(true);
        });
    }, [open, refresh]);

    const enable = async () => {
        // Ask first, while still inside the tap: iOS requires a user gesture.
        const result = await Notification.requestPermission();
        setPermission(result);
        if (result !== "granted") return;

        const registration = await navigator.serviceWorker.register("/sw.js");
        await navigator.serviceWorker.ready;
        const sub =
            (await registration.pushManager.getSubscription()) ??
            (await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
            }));
        await subscribePush(
            toPlainSubscription(sub),
            locale,
            navigator.userAgent,
        );
        setSubscribed(true);
        toast.success(t("enabled"));
    };

    const disable = async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        const sub = await registration?.pushManager.getSubscription();
        if (sub) {
            await unsubscribePush(sub.endpoint);
            await sub.unsubscribe();
        }
        setSubscribed(false);
        toast.success(t("disabled"));
    };

    const handleToggle = async (checked: boolean) => {
        if (busy) return;
        setBusy(true);
        try {
            if (checked) await enable();
            else await disable();
        } catch (error) {
            console.error("Push notification toggle failed:", error);
            toast.error(t("failed"));
        } finally {
            setBusy(false);
        }
    };

    const handleTest = async () => {
        setTesting(true);
        try {
            const result = await sendTestPush(t("testTitle"), t("testBody"));
            if (result.sent > 0) toast.success(t("testSent"));
            else toast.error(t("testFailed"));
        } catch (error) {
            console.error("Test push failed:", error);
            toast.error(t("testFailed"));
        } finally {
            setTesting(false);
        }
    };

    const notice =
        support === "ios-install"
            ? t("iosInstall")
            : support === "unsupported"
              ? t("unsupported")
              : !VAPID_PUBLIC_KEY
                ? t("notConfigured")
                : permission === "denied"
                  ? t("denied")
                  : null;
    const canToggle =
        support === "ok" &&
        Boolean(VAPID_PUBLIC_KEY) &&
        permission !== "denied";

    return (
        <Dialog
            open={open}
            onOpenChange={(open) => {
                setOpen(open);
                if (!open) setDropdownMenuOpen(false);
            }}
        >
            <DialogTrigger title="Push Notify">
                <DropdownMenuItem
                    className="cursor-pointer"
                    onSelect={(e) => {
                        e.preventDefault();
                        setOpen(true);
                    }}
                >
                    <BellRing
                        strokeWidth={2.8}
                        className="h-5 w-5 text-black"
                    />
                    <span>{t("title")}</span>
                </DropdownMenuItem>
            </DialogTrigger>
            <DialogContent className="bg-subflow-900 border-subflow-100 w-120 rounded-2xl border-[3px] p-3 select-none sm:p-4">
                <DialogHeader className="text-left">
                    <DialogTitle className="text-subflow-50 text-lg tracking-widest">
                        {t("title")}
                    </DialogTitle>
                    <DialogDescription />
                    <div className="flex h-fit items-center justify-between gap-2 pb-0.5">
                        <span className="text-subflow-50 text-sm tracking-widest sm:text-base">
                            {t("notify")}
                        </span>
                        <div className="flex items-center gap-2">
                            {busy && (
                                <LoaderCircle
                                    className="text-subflow-50 animate-spin"
                                    size={18}
                                    strokeWidth={3}
                                />
                            )}
                            <Switch
                                checked={subscribed}
                                onCheckedChange={handleToggle}
                                disabled={!canToggle || !statusLoaded || busy}
                                aria-label={t("notify")}
                                className="data-[state=checked]:bg-subflow-100 data-[state=unchecked]:bg-subflow-600 mr-1 scale-125 focus-visible:ring-0 focus-visible:ring-offset-0"
                            />
                        </div>
                    </div>
                    <div className="text-subflow-300 pb-2 text-xs tracking-widest sm:text-sm">
                        {t("notifyDescription")}
                    </div>
                    {notice && support !== "checking" && (
                        <div className="bg-subflow-800 text-subflow-100 rounded-md p-3 text-xs leading-relaxed tracking-widest sm:text-sm">
                            {notice}
                        </div>
                    )}
                    <button
                        className={`bg-subflow-600 text-subflow-50 mt-4 h-10 w-full rounded-md text-xs tracking-widest sm:text-base ${
                            !subscribed || testing
                                ? "cursor-not-allowed opacity-60"
                                : "cursor-pointer"
                        }`}
                        onClick={handleTest}
                        disabled={!subscribed || testing}
                    >
                        {testing ? (
                            <div className="flex items-center justify-center gap-2">
                                <LoaderCircle
                                    className="animate-spin"
                                    size={20}
                                    strokeWidth={3}
                                />
                                <span>{t("sendingTest")}</span>
                            </div>
                        ) : (
                            t("sendTest")
                        )}
                    </button>
                </DialogHeader>
            </DialogContent>
        </Dialog>
    );
}
