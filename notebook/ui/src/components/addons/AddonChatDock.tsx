import { useEffect, useState, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import { GlobalAIChatFAB, type AddonChatContext } from "@/components/chat/GlobalAIChatFAB";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import type { PersistedChatState } from "@/lib/chat-history";
import { cn } from "@/lib/utils";

type Props = {
  chat: AddonChatContext;
  title: string;
  visibility: string;
  transcripts?: Map<string, PersistedChatState>;
  // Raised by the page's guided walk: opens the chat beside the page (#1184).
  openRequest?: number;
  children: ReactNode;
};

export function AddonChatDock({ chat, title, visibility, transcripts, openRequest = 0, children }: Props) {
  const page = JSON.stringify([chat.addon, chat.page, visibility]);
  const [started, setStarted] = useState<string>();
  const [open, setOpen] = useState(false);
  const active = started === page;

  const mobile = useIsMobile();
  const toggleEvent = "godspeed:toggle-addon-chat:" + page;
  useEffect(() => {
    if (!openRequest) return;
    if (!active) setStarted(page);
    else if (!open) window.dispatchEvent(new Event(toggleEvent));
    // Reopen only on a new request from the walk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest, page]);
  const action = active && open ? "Close the chat" : "Chat with Godspeed about this page";
  return (
    <div className={cn("flex", mobile && active && open ? "flex-col" : "h-[calc(100dvh-6.5rem)] overflow-hidden")}>
      {active && <GlobalAIChatFAB key={page} initiallyOpen embedded pageContext={{ page, label: title, toggleEvent }} addonChat={chat} addonTranscripts={transcripts} onOpenChange={setOpen} />}
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 border-b bg-background px-2 py-1">
          <Button type="button" size="icon" title={action} aria-label={action} aria-expanded={active && open}
            onClick={() => active ? window.dispatchEvent(new Event(toggleEvent)) : setStarted(page)}>
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}
