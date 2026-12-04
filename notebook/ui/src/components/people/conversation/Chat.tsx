import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize2, Minimize2, Sparkles } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ChatInput, type ChatAttachment } from "./ChatInput";
import { ChatMessages, type ChatMessage } from "./ChatMessages";
import { BRAND } from "@/lib/brand";

interface ChatProps {
  personId: string;
  personName: string;
  settings: { status: "loading" | "error" } | {
    status: "ready";
    context: { context: string; intent: string; presetTone: string; customTone: string };
  };
  showContext: boolean;
  retrySettings: () => void;
}

function validSavedMessage(value: unknown): value is Pick<ChatMessage, "role" | "content"> {
  if (!value || typeof value !== "object") return false;
  const row: Record<string, unknown> = { ...value };
  return (row.role === "user" || row.role === "assistant") && typeof row.content === "string";
}

export function Chat({ personId, personName, settings, showContext, retrySettings }: ChatProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [loading, setLoading] = useState(false);
  const [historyStatus, setHistoryStatus] = useState<"loading" | "ready" | "error">("loading");
  const [historyAttempt, retryHistory] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    setHistoryStatus("loading");
    const loadHistory = async () => {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Could not read the current user.");
      if (!current) return;
      const { data, error } = await supabase
        .from("conversation_messages")
        .select("role, content")
        .eq("user_id", user.id)
        .eq("person_id", personId)
        .order("created_at", { ascending: true });
      if (error || !Array.isArray(data) || !data.every(validSavedMessage)) throw new Error("Could not read conversation history.");
      if (!current) return;
      setMessages(data.length ? data.map(({ role, content }) => ({ role, content })) : [{ role: "assistant", content: `Hi - I'm ${BRAND.personaName}. I can help you think through conversations, memories, and context around ${personName}.` }]);
      setHistoryStatus("ready");
    };
    void loadHistory().catch(() => { if (current) setHistoryStatus("error"); });
    return () => { current = false; };
  }, [personId, personName, historyAttempt]);

  const scrollToBottom = useCallback(() => {
    const viewport = scrollRef.current?.querySelector("[data-radix-scroll-area-viewport]") as HTMLElement | null;
    viewport?.scrollTo({ top: viewport.scrollHeight, behavior: "smooth" });
  }, []);

  useEffect(() => { const timer = setTimeout(scrollToBottom, 50); return () => clearTimeout(timer); }, [messages, loading, scrollToBottom]);

  const conversationContext = settings.status === "ready" ? settings.context : undefined;
  const canCompose = historyStatus === "ready" && !!conversationContext;
  const sendMessage = async () => {
    if (historyStatus !== "ready" || !conversationContext || loading || (!input.trim() && attachments.length === 0)) return;
    const userMessage = input.trim() || `Please review the attached document${attachments.length > 1 ? "s" : ""}.`;
    const currentAttachments = attachments;
    setInput("");
    setAttachments([]);
    setMessages((prev) => [...prev, { role: "user", content: userMessage, attachments: currentAttachments.map(({ name, size }) => ({ name, size })) }]);
    setLoading(true);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) throw new Error("Please sign in again.");
      const { data, error } = await supabase.functions.invoke("conversation-chat", {
        headers: { Authorization: `Bearer ${session.access_token}` },
        body: { message: userMessage, personId, request_id: crypto.randomUUID(), conversationContext, attachments: currentAttachments.map(({ name, content }) => ({ name, content })), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      });
      if (error || (data as any)?.error) throw new Error((data as any)?.error || error?.message || `${BRAND.personaName} could not reply.`);
      const notesCreated = Array.isArray((data as any).notes_created)
        ? (data as any).notes_created
        : undefined;
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content: (data as any).reply,
          ...(notesCreated?.length ? { notesCreated } : {}),
        },
      ]);
      // A new note (and possibly a new folder) exists now, so the notes screen
      // must not serve a stale list when the user navigates back to it.
      if (notesCreated?.length) {
        queryClient.invalidateQueries({ queryKey: ["notes"] });
        queryClient.invalidateQueries({ queryKey: ["note-folders"] });
      }
    } catch (error: any) {
      toast({ variant: "destructive", title: "Chat failed", description: error?.message || "Please try again." });
    } finally {
      setLoading(false);
    }
  };

  const content = (
    <Card className="flex h-[620px] flex-col">
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><Sparkles className="h-4 w-4 text-primary" /> {BRAND.personaName} with {personName}</CardTitle>
        <Button aria-label={fullscreen ? "Exit full screen" : "Full screen"} variant="ghost" size="icon" onClick={() => setFullscreen((value) => !value)}>
          {fullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </Button>
      </CardHeader>
      <CardContent className="flex min-h-0 flex-1 flex-col gap-3">
        {historyStatus === "error" ? (
          <div>
            <p role="alert">Could not load conversation history.</p>
            <Button variant="outline" onClick={() => {
              setHistoryStatus("loading");
              retryHistory(attempt => attempt + 1);
            }}>Retry history</Button>
          </div>
        ) : (
          <ScrollArea ref={scrollRef} className="min-h-0 flex-1 pr-4">
            <ChatMessages messages={messages} loading={loading} loadingHistory={historyStatus === "loading"} />
          </ScrollArea>
        )}
        {settings.status === "loading" && <p role="status">Loading conversation settings...</p>}
        {settings.status === "error" && (
          <div>
            <p role="alert">Could not load conversation settings.</p>
            <Button variant="outline" onClick={retrySettings}>Retry settings</Button>
          </div>
        )}
        {fullscreen && settings.status === "ready" && (
          <details open={showContext}>
            <summary>Conversation settings</summary>
            <dl className="max-h-40 overflow-auto whitespace-pre-wrap text-sm">
              <dt>Context</dt><dd>{settings.context.context}</dd>
              <dt>Your Intent</dt><dd>{settings.context.intent}</dd>
              <dt>Quick Tone</dt><dd>{settings.context.presetTone}</dd>
              <dt>Custom Tone</dt><dd>{settings.context.customTone}</dd>
            </dl>
          </details>
        )}
        {canCompose && (
          <div className="border-t pt-3"><ChatInput input={input} setInput={setInput} onSend={sendMessage} loading={loading} attachments={attachments} onAddAttachment={(a) => setAttachments((prev) => [...prev, a])} onRemoveAttachment={(i) => setAttachments((prev) => prev.filter((_, idx) => idx !== i))} /></div>
        )}
      </CardContent>
    </Card>
  );

  return <>
    {!fullscreen && content}
    <Dialog open={fullscreen} onOpenChange={setFullscreen}>
      <DialogContent className="max-w-5xl p-0" aria-describedby={undefined}>
        <DialogTitle className="sr-only">Conversation with {personName}</DialogTitle>
        {content}
      </DialogContent>
    </Dialog>
  </>;
}
