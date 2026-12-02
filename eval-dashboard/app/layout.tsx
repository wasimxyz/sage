import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Newsreader } from "next/font/google";
import Link from "next/link";

import { AppSidebar, LeafLogo } from "@/components/app-sidebar";
import { ThemeProvider } from "@/components/theme-provider";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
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
    "Eval dashboard for Sage: ranks sweeps, opens reports, and reads what the judge graded.",
  title: "Sage evals",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const sidebar = await loadSidebarData();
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
            <SidebarProvider
              style={{ "--sidebar-width": "15rem" } as React.CSSProperties}
            >
              <AppSidebar
                gradeProgress={sidebar.gradeProgress}
                recentSweeps={sidebar.recentSweeps}
                showGrading={process.env.NODE_ENV === "development"}
                trainingCount={sidebar.trainingCount}
              />
              <SidebarInset className="min-w-0">
                <header className="bg-sidebar sticky top-0 z-20 flex h-12 items-center gap-2 border-b px-3 md:hidden">
                  <SidebarTrigger />
                  <Link className="flex items-center gap-2" href="/">
                    <LeafLogo />
                    <span className="font-bold tracking-[-0.01em]">
                      Sage evals
                    </span>
                  </Link>
                </header>
                <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-6 px-4 pt-6 pb-16 sm:px-9 sm:pt-7">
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
