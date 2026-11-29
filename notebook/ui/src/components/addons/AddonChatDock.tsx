import { useState, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import { GlobalAIChatFAB, type AddonChatContext } from "@/components/chat/GlobalAIChatFAB";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";

type Props = {
  chat: AddonChatContext;
  title: string;
  visibility: string;
  children: ReactNode;
};

export function AddonChatDock({ chat, title, visibility, children }: Props) {
  const [open, setOpen] = useState(false);
  const mobile = useIsMobile();
  const page = JSON.stringify([chat.addon, chat.page, visibility]);
  const toggleEvent = "godspeed:toggle-addon-chat:" + page;
  const action = open ? "Close the chat" : "Chat with Godspeed about this page";
  return (
    <div className={cn("flex", mobile && open ? "flex-col" : "h-[calc(100dvh-6.5rem)] overflow-hidden")}>
      <GlobalAIChatFAB key={page} embedded pageContext={{ page, label: title, toggleEvent }} addonChat={chat} onOpenChange={setOpen} />
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 border-b bg-background px-2 py-1">
          <Button type="button" size="icon" title={action} aria-label={action} aria-expanded={open}
            onClick={() => window.dispatchEvent(new Event(toggleEvent))}>
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}
