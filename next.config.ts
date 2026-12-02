import { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
    async headers() {
        return [
            {
                // Browsers must always fetch the latest service worker.
                source: "/sw.js",
                headers: [
                    {
                        key: "Cache-Control",
                        value: "no-cache, no-store, must-revalidate",
                    },
                    {
                        key: "Content-Type",
                        value: "application/javascript; charset=utf-8",
                    },
                ],
            },
        ];
    },
    experimental: {
        serverActions: {
            bodySizeLimit: "10mb",
        },
    },
};

const withNextIntl = createNextIntlPlugin();
export default withNextIntl(nextConfig);
