import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Newsreader } from "next/font/google";
import { cookies } from "next/headers";
import { AppSidebar } from "@/components/app-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { sweepsMenuCookie } from "@/lib/sidebar-cookie.ts";
import { loadSidebarData } from "@/lib/sidebar-data.ts";
import { cn } from "@/lib/utils";

import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });
const newsreader = Newsreader({
  axes: ["opsz"],
  subsets: ["latin"],
  variable: "--font-serif",
});
const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
});

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  description:
    "Compare Sage's eval sweeps, read each report, and see how far to trust the judge.",
  // Every page but the overview gives only its own name, and the template adds the app's.
  title: {
    default: "Sage Eval Dashboard",
    template: "%s · Sage Eval Dashboard",
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [sidebar, cookieStore] = await Promise.all([
    loadSidebarData(),
    cookies(),
  ]);
  return (
    <html
      className={cn(
        "antialiased",
        "font-sans",
        inter.variable,
        newsreader.variable,
        jetbrainsMono.variable
      )}
      lang="en"
      suppressHydrationWarning
    >
      <body>
        <ThemeProvider>
          <TooltipProvider>
            <SidebarProvider>
              <AppSidebar
                defaultSweepsOpen={
                  cookieStore.get(sweepsMenuCookie)?.value !== "false"
                }
                gradeProgress={sidebar.gradeProgress}
                showGrading={process.env.NODE_ENV === "development"}
                sweeps={sidebar.sweeps}
                trainingCount={sidebar.trainingCount}
              />
              <SidebarInset className="min-w-0">
                {/* As tall as the sidebar's header, so the button lines up with "Sage Eval Dashboard". Each page places its breadcrumbs beside the button with `topRowClass`. */}
                <div className="flex h-14 flex-none items-center px-4">
                  <SidebarTrigger />
                </div>
                {/* 8px down, as in the sidebar, so a page's 36px title lines up with the 36px Sweeps menu item. */}
                <div className="max-w-page flex w-full flex-col gap-6 self-center px-8 pt-2 pb-8">
                  {children}
                </div>
              </SidebarInset>
            </SidebarProvider>
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
