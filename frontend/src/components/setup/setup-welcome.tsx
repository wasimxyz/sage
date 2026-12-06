import {
  LeafIcon,
  MessageCircleIcon,
  MoonStarIcon,
  PencilLineIcon,
} from "lucide-react";
import { type ComponentType, useCallback } from "react";
import { useOnboarding } from "@/components/onboarding-provider";
import {
  SetupBody,
  SetupFrame,
  SetupHeader,
  SetupIntro,
  SetupText,
  SetupTitle,
} from "@/components/setup/setup-frame";
import { Button } from "@/components/ui/button";

const features: ReadonlyArray<{
  description: string;
  icon: ComponentType;
  title: string;
}> = [
  {
    description:
      "Keep a journal in a simple editor, or import the one you already have.",
    icon: PencilLineIcon,
    title: "Write",
  },
  {
    description:
      "Talk through how you feel. Sage uses only what you wrote and never makes up entries.",
    icon: MessageCircleIcon,
    title: "Chat",
  },
  {
    description:
      "Click Dream after you write. Sage summarizes new entries so Chat can find them.",
    icon: MoonStarIcon,
    title: "Dream",
  },
];

export function SetupWelcome() {
  const {
    actions: { goTo, skipSetup },
  } = useOnboarding();
  const handleStart = useCallback(() => goTo("local_ai"), [goTo]);

  return (
    <SetupFrame>
      <SetupHeader onSkip={skipSetup} />
      <SetupBody>
        <div className="flex flex-col gap-3">
          <LeafIcon className="size-8" />
          <SetupIntro>
            <SetupTitle>Welcome to Sage</SetupTitle>
            <SetupText>
              A private AI for your emotional wellbeing. Talk through how you
              feel, and keep a journal it can draw on. Everything runs on this
              Mac, so your entries, chats, and memories never leave it.
            </SetupText>
          </SetupIntro>
        </div>
        <ul className="flex flex-col gap-3">
          {features.map(({ description, icon: Icon, title }) => (
            <li className="flex items-start gap-3" key={title}>
              <span className="bg-card flex size-9 shrink-0 items-center justify-center rounded-lg border [&_svg]:size-4.5">
                <Icon />
              </span>
              <div className="flex flex-col">
                <span className="text-sm font-medium">{title}</span>
                <span className="text-muted-foreground text-sm">
                  {description}
                </span>
              </div>
            </li>
          ))}
        </ul>
        <div>
          <Button onClick={handleStart}>Get started</Button>
        </div>
      </SetupBody>
    </SetupFrame>
  );
}
