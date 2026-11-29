import { useEffect, useState, type ReactNode } from "react";
import { MessageSquare } from "lucide-react";
import { GlobalAIChatFAB, type AddonChatContext } from "@/components/chat/GlobalAIChatFAB";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import type { PersistedChatState } from "@/lib/chat-history";
import { DISCUSSION_STARTER, type DiscussionSelector } from "@/lib/addon-chat";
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

type ChatStart = { label: string } & (
  | { discussion?: never; field?: string; prompt?: string }
  | { discussion: DiscussionSelector; field?: never; prompt?: never }
);
const focusEvent = (addon: string, page: string) => `godspeed:focus-addon-chat:${addon}:${page}`;

export function openAddonChat(addon: string, page: string, start: ChatStart) {
  window.dispatchEvent(new CustomEvent(focusEvent(addon, page), { detail: start }));
}

export function AddonChatDock({ chat, title, visibility, transcripts, openRequest = 0, children }: Props) {
  const page = JSON.stringify([chat.addon, chat.page, visibility]);
  const [started, setStarted] = useState<string>();
  const [open, setOpen] = useState(false);
  const [topic, setTopic] = useState("");
  const [discussion, setDiscussion] = useState<DiscussionSelector>();
  const [starter, setStarter] = useState<{ id: string; message: string }>();
  const active = started === page;
  useEffect(() => { setStarted(undefined); setDiscussion(undefined); setTopic(""); setStarter(undefined); }, [page]);
  const scope = active && discussion ? JSON.stringify([chat.addon, chat.page, visibility, discussion.person, discussion.id]) : page;
  const toggleEvent = "godspeed:toggle-addon-chat:" + scope;
  const toggle = () => window.dispatchEvent(new Event(toggleEvent));
  useEffect(() => {
    const focus = (event: Event) => {
      const detail = (event as CustomEvent<ChatStart>).detail;
      if (!detail || typeof detail.label !== "string") return;
      if (!detail.discussion) chat.focus?.(detail.field);
      setTopic(detail.label);
      const sameScope = active && detail.discussion?.person === discussion?.person && detail.discussion?.id === discussion?.id;
      if (sameScope && !open) window.dispatchEvent(new Event(toggleEvent));
      setDiscussion(detail.discussion);
      setStarted(page);
      setOpen(true);
      setStarter(detail.discussion ? { id: "discussion", message: DISCUSSION_STARTER }
        : detail.prompt?.trim() ? { id: crypto.randomUUID(), message: detail.prompt.trim() } : undefined);
    };
    const name = focusEvent(chat.addon, chat.page);
    window.addEventListener(name, focus);
    return () => window.removeEventListener(name, focus);
  }, [chat, page, active, discussion, open, toggleEvent]);
  const mobile = useIsMobile();
  const openPageChat = () => {
    setDiscussion(undefined);
    setTopic("");
    setStarter(undefined);
    if (active && !discussion && !open) toggle();
    setStarted(page);
  };
  useEffect(() => {
    if (openRequest) openPageChat();
    // Reopen only on a new request from the walk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest, page]);
  const action = active && open && !discussion ? "Close the chat" : "Chat with Godspeed about this page";
  return (
    <div className={cn("flex", mobile && active && open ? "flex-col" : "h-[calc(100dvh-6.5rem)] overflow-hidden")}>
      {active && <GlobalAIChatFAB key={scope} initiallyOpen embedded pageContext={{ page: scope, label: discussion ? topic : title, toggleEvent }} addonChat={chat} discussion={discussion} addonTranscripts={transcripts} starter={starter} onOpenChange={setOpen} />}
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background px-2 py-1">
          <Button type="button" size="icon" title={action} aria-label={action} aria-expanded={active && open && !discussion}
            onClick={() => active && !discussion ? toggle() : openPageChat()}>
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
          </Button>
          {active && topic && <p className="min-w-0 truncate text-sm" role="status">Talking with Godspeed about {topic}.</p>}
        </div>
        {children}
      </div>
    </div>
  );
}
