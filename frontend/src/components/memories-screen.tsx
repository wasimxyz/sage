import { useCallback, useEffect, useRef } from "react";

import { renderAboutPage } from "@/components/about-page";
import { onTitlebarPointerDown } from "@/components/app-titlebar";
import { useMemories } from "@/components/memories-provider";
import { AddTopicButton } from "@/components/topic-dialogs";
import { PageBody } from "@/components/topic-page";
import { TopicPane } from "@/components/topic-pane";
import { TopicsPanel } from "@/components/topics-panel";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useIsMobile } from "@/hooks/use-mobile";
import { aboutIntro } from "@/lib/about-lines";
import { pageColumnClass } from "@/lib/page-column";
import { isMemoriesTab } from "@/lib/route";
import { cn } from "@/lib/utils";

export function MemoriesScreen() {
  return <MemoriesWorkspace />;
}

function MemoriesWorkspace() {
  const {
    state: { tab, topicId },
  } = useMemories();
  useReturnFocusToTopicRow(topicId);
  if (tab === "topics" && topicId !== null) {
    return <MemoriesSplitWorkspace topicId={topicId} />;
  }
  return <MemoriesListColumn />;
}

/**
 * When the pane closes, its title goes with it and focus falls to the page.
 * Put it back on the row that was open, so a keyboard user keeps their place.
 * A topic that left the list, such as one just hidden, has no row, so focus
 * goes to the tab. Focus that is already somewhere else stays there.
 */
function useReturnFocusToTopicRow(topicId: number | null) {
  const previousRef = useRef<number | null>(null);
  useEffect(() => {
    const previous = previousRef.current;
    previousRef.current = topicId;
    if (topicId !== null || previous === null) {
      return;
    }
    const active = document.activeElement;
    if (active !== null && active !== document.body) {
      return;
    }
    const row = document.querySelector<HTMLElement>(
      `[data-topic-row="${previous}"]`
    );
    const tab = document.querySelector<HTMLElement>(
      '[role="tab"][aria-selected="true"]'
    );
    (row ?? tab)?.focus();
  }, [topicId]);
}

function MemoriesSplitWorkspace({ topicId }: { topicId: number }) {
  const isMobile = useIsMobile();
  return (
    <ResizablePanelGroup
      className="min-h-0 flex-1"
      orientation={isMobile ? "vertical" : "horizontal"}
    >
      <ResizablePanel defaultSize="40%" id="memories-list" minSize="20%">
        <MemoriesListColumn />
      </ResizablePanel>
      <ResizableHandle />
      <ResizablePanel defaultSize="60%" id="memories-detail" minSize="20%">
        <TopicPane key={topicId} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

function MemoriesListColumn() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <MemoriesHeader />
      <ScrollArea className="min-h-0 flex-1">
        <div className={cn(pageColumnClass, "pt-2 pb-4")}>
          <MemoriesTabs />
        </div>
      </ScrollArea>
    </div>
  );
}

function MemoriesHeader() {
  const {
    state: { tab },
  } = useMemories();
  return (
    <div
      className="shrink-0 pt-(--titlebar-height) pb-1"
      data-slot="window-drag"
      onPointerDown={onTitlebarPointerDown}
    >
      <div
        className={cn(
          pageColumnClass,
          "flex h-8 items-center justify-between gap-2"
        )}
      >
        <h1 className="ml-3 min-w-0 truncate text-base font-medium">
          Memories
        </h1>
        {tab === "topics" ? <AddTopicButton /> : null}
      </div>
    </div>
  );
}

function MemoriesTabs() {
  const {
    actions: { setTab },
    state: { tab },
  } = useMemories();
  const handleTabChange = useCallback(
    (value: unknown) => {
      if (isMemoriesTab(value)) {
        setTab(value);
      }
    },
    [setTab]
  );
  return (
    <Tabs onValueChange={handleTabChange} value={tab}>
      <TabsList variant="line">
        <TabsTrigger value="about">About you</TabsTrigger>
        <TabsTrigger value="topics">Topics</TabsTrigger>
      </TabsList>
      <TabsContent className="pt-4" value="about">
        <AboutPanel />
      </TabsContent>
      <TabsContent className="pt-4" value="topics">
        <TopicsPanel />
      </TabsContent>
    </Tabs>
  );
}

function AboutPanel() {
  const {
    state: { detail, detailFailed },
  } = useMemories();
  return (
    <div className="flex flex-col gap-6">
      <p className="text-muted-foreground px-3 text-sm">{aboutIntro}</p>
      <PageBody
        detail={detail}
        failed={detailFailed}
        label="About you"
        page={renderAboutPage}
      />
    </div>
  );
}
