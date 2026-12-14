import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { ThemeProvider } from "next-themes";
import type { CSSProperties } from "react";

import { AppShell } from "@/components/app-shell";
import { ChatProvider } from "@/components/chat-provider";
import { DictationProvider } from "@/components/dictation-provider";
import { DreamProvider } from "@/components/dream-provider";
import { FileMenuProvider } from "@/components/file-menu-provider";
import { useJournalView } from "@/components/journal-context";
import { JournalProvider } from "@/components/journal-provider";
import { LockProvider } from "@/components/lock-provider";
import { MemoriesProvider } from "@/components/memories-provider";
import { MemoryFeatureProvider } from "@/components/memory-feature-provider";
import { ModelDownloadsProvider } from "@/components/model-downloads-provider";
import { ModelSettingsProvider } from "@/components/model-settings-provider";
import { OllamaProvider } from "@/components/ollama-provider";
import {
  OnboardingProvider,
  useOnboarding,
} from "@/components/onboarding-provider";
import { SettingsProvider } from "@/components/settings-provider";
import { SetupFlow } from "@/components/setup/setup-flow";
import { SidebarProvider } from "@/components/ui/sidebar";
import { Toaster } from "@/components/ui/sonner";
import { Spinner } from "@/components/ui/spinner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAutomationRoute } from "@/hooks/use-automation-route";
import { useTextSizeShortcuts } from "@/hooks/use-text-size-shortcuts";

// The sidebar holds the chats or entries, so it is wider than the menu it
// replaced: about 280 points.
const sidebarStyle = { "--sidebar-width": "17.5rem" } as CSSProperties;

export default function App() {
  useTextSizeShortcuts();
  useAutomationRoute();
  // Keep color-scheme off the root so WebKit does not fill the page after reload.
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableColorScheme={false}
      enableSystem
    >
      {/* Only the small `m` components load: no layout or drag code. */}
      <LazyMotion features={domAnimation} strict>
        <MotionConfig reducedMotion="user">
          <TooltipProvider>
            <SidebarProvider
              className="flex h-svh flex-col overflow-hidden"
              style={sidebarStyle}
            >
              <LockProvider>
                <ModelDownloadsProvider>
                  <MemoryFeatureProvider>
                    <OllamaProvider>
                      <ModelSettingsProvider>
                        <DreamProvider>
                          <SettingsProvider>
                            <DictationProvider>
                              <JournalProvider>
                                <FileMenuProvider>
                                  <ChatProvider>
                                    <MemoriesProvider>
                                      <OnboardingProvider>
                                        <OnboardingGate />
                                        <AppToaster />
                                      </OnboardingProvider>
                                    </MemoriesProvider>
                                  </ChatProvider>
                                </FileMenuProvider>
                              </JournalProvider>
                            </DictationProvider>
                          </SettingsProvider>
                        </DreamProvider>
                      </ModelSettingsProvider>
                    </OllamaProvider>
                  </MemoryFeatureProvider>
                </ModelDownloadsProvider>
              </LockProvider>
            </SidebarProvider>
          </TooltipProvider>
        </MotionConfig>
      </LazyMotion>
    </ThemeProvider>
  );
}

/**
 * First launch shows setup in place of the app, with no sidebar. Everyone else
 * lands in the app. The providers above stay mounted either way, so a model
 * download that setup started keeps going after setup ends.
 */
function OnboardingGate() {
  const {
    state: { mode },
  } = useOnboarding();
  if (mode.kind === "loading") {
    return (
      <div className="bg-background flex min-h-0 min-w-0 flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (mode.kind === "setup" || mode.kind === "protect") {
    return <SetupFlow />;
  }
  return <AppShell />;
}

function AppToaster() {
  const { section } = useJournalView();
  const onChat = section === "chat";
  return (
    <Toaster
      offset={
        onChat ? { top: "calc(var(--titlebar-height) + 1rem)" } : undefined
      }
      position={onChat ? "top-right" : "bottom-right"}
      // Sonner shows three toasts by default. A toast it hides keeps counting
      // down, so an older delete could run with no way to undo it.
      visibleToasts={8}
    />
  );
}
