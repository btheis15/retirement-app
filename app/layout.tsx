import type { Metadata, Viewport } from "next";
import "./globals.css";
import { TabBar } from "@/components/TabBar";
import { HouseholdProvider } from "@/components/HouseholdProvider";
import { MathProvider } from "@/components/MathPopup";
import { PricesProvider } from "@/components/PricesProvider";
import { SplashScreen } from "@/components/SplashScreen";
import { TextSize } from "@/components/TextSize";
import { WhatsNew } from "@/components/WhatsNew";
import { PlanScope, PlanSwitcher } from "@/components/PlanSwitcher";

// Runs before first paint so the saved text size never flashes. Keep in sync
// with components/TextSize.tsx (key + scales).
const TEXT_SIZE_SCRIPT = `try{var s=localStorage.getItem("rto-text-size");var z={smaller:"0.92",larger:"1.12",largest:"1.25",huge:"1.4"}[s];if(z)document.documentElement.style.zoom=z}catch(e){}`;

export const metadata: Metadata = {
  title: "Retirement Tax Optimizer",
  description:
    "Plan tax-efficient withdrawals across your 401(k)s, IRAs, Roth, brokerage, and Social Security — filing jointly.",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, statusBarStyle: "default", title: "Retire Tax" },
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
    ],
    apple: { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  },
};

export const viewport: Viewport = {
  themeColor: "#0d4f4a",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className="h-full" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: TEXT_SIZE_SCRIPT }} />
      </head>
      <body className="min-h-full text-foreground antialiased">
        {/* iOS 26 scroll-edge fade suppressor: see .top-band in globals.css. */}
        <div className="top-band" aria-hidden="true" />
        <HouseholdProvider>
          <PricesProvider>
          <MathProvider>
            {/* Offset for the desktop sidebar; phone has a bottom bar instead. */}
            <div className="lg:pl-56">
              <main
                className="page-enter mx-auto w-full max-w-md px-4 lg:max-w-5xl lg:px-6 lg:py-4 xl:max-w-6xl 2xl:max-w-7xl"
                style={{
                  paddingTop: "calc(var(--safe-top) + var(--top-band))",
                  paddingBottom: "calc(6rem + env(safe-area-inset-bottom))",
                }}
              >
                {/* Phone: the plan picker, beside the floating text-size button.
                    The desktop has both in the sidebar. */}
                <PlanSwitcher className="mr-16 max-w-[15rem] pt-2.5 lg:hidden" />
                <PlanScope>{children}</PlanScope>
              </main>
            </div>
            <TabBar />
            <TextSize />
            <WhatsNew />
            {/* Launch splash: server-rendered, so it's on screen from the first
                paint while the app hydrates underneath. */}
            <SplashScreen />
          </MathProvider>
          </PricesProvider>
        </HouseholdProvider>
      </body>
    </html>
  );
}
