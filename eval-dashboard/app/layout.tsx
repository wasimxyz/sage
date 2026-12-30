import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Newsreader } from "next/font/google";
import { AppSidebar } from "@/components/app-sidebar";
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
                {/* The button sits in the page's own padding, so the title stays the first line. */}
                <SidebarTrigger className="absolute top-0 left-0" />
                <div className="max-w-page flex w-full flex-col gap-6 self-center p-8">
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
