import { useState, useRef, useEffect, useCallback, useMemo, useSyncExternalStore, lazy, Suspense } from "react";
import { flushNoteSave, applyNoteEdit, applyNoteEditVerified, hashNoteContent } from "@/lib/note-ai-edit";
import { toast } from "sonner";
import { readScopedChat, updateScopedChat, persistScopedChat } from "@/local/scoped-chat-state.mjs";

import {noAiAnswer} from '../../../../core/no-ai.mjs';

import { Link, useLocation } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useIsMobile } from "@/hooks/use-mobile";
import { triggerCreditsRefresh } from "@/lib/credits-events";
import { summarizeChat, type ChatFunction } from "@/lib/chat-summary";
import { functionErrorMessage, OUT_OF_CREDITS_MESSAGE } from "@/lib/function-error";
import {
  loadChatState,
  saveChatState,
  clearChatState,
  buildApiMessages,
  withSummary,
  unansweredReason,
  unansweredNote,
  unusableAnswer,
  NOTE_MODIFYING_TOOLS,
  NOTE_CREATING_TOOLS,
  COLLECTION_MODIFYING_TOOLS,
  type PersistedChatMessage,
  type PersistedChatState,
} from "@/lib/chat-history";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/common/ConfirmDialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  Bot,
  X,
  Send,
  Loader2,
  User,
  Wrench,
  AlertCircle,
  Trash2,
  FilePlus2,
  Maximize2,
  Minimize2,
  Expand,
  Shrink,
  ExternalLink,
} from "lucide-react";
// Lazy: this component is in DashboardLayout, so a static import put the
// Markdown stack into the main chunk. See ChatMarkdown.tsx.
const ChatMarkdown = lazy(() => import("./ChatMarkdown"));

import ChatComposer, {type ChatFile} from "./ChatComposer";
import {ChatConnectionEmptyState,chatAIState,stateSaid} from "./ChatConnectionEmptyState";
import {isCurrentAIError,listenForChatOptions} from "@/local/chat-options.mjs";
import { useChatEntryInView } from "./chat-entry";
import { BRAIN_PAGE } from "@/lib/brain-page";
import { askAddon, type AddonReply, type AddonProposal, type AddonTurnContext, type DiscussionSelector } from "@/lib/addon-chat";
import { personLabel } from "@/components/timeline/people";
type ChatMessage = PersistedChatMessage;
type SizeMode = "docked" | "expanded" | "fullscreen";

const SIZE_STORAGE_KEY = "menerio:chat-fab-size";

function loadSizeMode(): SizeMode {
  if (typeof window === "undefined") return "docked";
  const v = window.localStorage.getItem(SIZE_STORAGE_KEY);
  return v === "expanded" || v === "fullscreen" ? v : "docked";
}

// pageContext: a page with a conversation of its own, docked beside it (Godspeed's brain,
// lib/brain-page.ts). Each message carries the page's name, the server tells the assistant what
// the page shows (core/domains.mjs), and an answer that changed it tells the page to show it.
type PageContext={page:string;label:string;toggleEvent?:string;changedEvent?:string};
export type AddonChatTarget = { field?: string; focused?: boolean; visit?: object; visibility: string };
// The question an add-on page proposes when its Discuss with Godspeed or chat button opens the chat.
// It waits in the message box with its topic; nothing is sent until the person sends it.
export type AddonStarter = { id: string; message: string; target?: AddonChatTarget };
const unansweredAddonTargets = new WeakMap<ChatMessage, AddonChatTarget>();

export type AddonChatContext = {
  addon: string;
  page: string;
  focus: (target?: Pick<AddonChatTarget, "field" | "focused">) => string | undefined;
  target: (explicit?: { field?: string }) => AddonChatTarget;
  startTurn?: (target?: AddonChatTarget) => ((error?: string) => void) | undefined;
  prepare: (target?: AddonChatTarget) => Promise<{
    request: AddonTurnContext;
    isCurrent?: () => boolean;
    onReply?: (reply: AddonReply) => string | undefined;
    receive: (proposal: AddonProposal) => void;
    onDraftUnavailable?: () => void;
  }>;
  // The page's guided walk (#1184): a step word the walk answers itself ("next", "skip", "stop"),
  // and what the walk says at each step, added to this conversation once.
  command?: (text: string) => string | undefined;
  isCommand?: (text: string) => boolean;
  visit?: object;
  activeQuestion?: string;
  notice?: { id: string; message: PersistedChatMessage };
};
// Keep resolved questions in the transcript without marking them as abandoned on return.
function resolveWalkQuestion(messages: PersistedChatMessage[], question?: string): PersistedChatMessage[] {
  if (!question) return messages;
  return messages.map(message => message.walkQuestion === question ? { ...message, walkQuestion: undefined } : message);
}

// The same conversation opened in its own window (/dashboard/chat?page=identity).
const PAGE_CHATS:Record<string,PageContext>={identity:{page:'identity',label:BRAIN_PAGE.label}};
export const OPEN_CHAT_EVENT="godspeed:open-chat";
// Handed to sendMessage by a note's "Send again": sends the message at that index again, in place, without a copy.
class Resend{constructor(readonly index:number){}}
// Opens the floating chat when one is on the page, and sends `message` there when one is given (the
// dashboard's "Tell Godspeed about you" sends "context"); returns false when no floating chat answered.
export function openFloatingChat(message?:string){const event=new CustomEvent(OPEN_CHAT_EVENT,{cancelable:true,detail:{message}});window.dispatchEvent(event);return event.defaultPrevented;}
export function GlobalAIChatFAB({page=false,embedded=false,noteTitle,onOpenChange,pageContext,addonChat,addonTranscripts,discussion,initiallyOpen=false,starter,captureAddonRetryTopic}:{page?:boolean;embedded?:boolean;noteTitle?:string;onOpenChange?:(open:boolean)=>void;pageContext?:PageContext;addonChat?:AddonChatContext;addonTranscripts?:Map<string,PersistedChatState>;discussion?:DiscussionSelector;initiallyOpen?:boolean;starter?:AddonStarter;captureAddonRetryTopic?:(target: AddonChatTarget)=>() => void}) {
  const { user, session } = useAuth();
  const location = useLocation();
  const talkId=page?new URLSearchParams(location.search).get('talk'):null;
  const pageChat=pageContext??(page?PAGE_CHATS[new URLSearchParams(location.search).get('page')||'']:undefined);
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  // The on-screen keyboard shrinks only the visual viewport, so dvh does not track it (#1017).
  const [visibleHeight,setVisibleHeight]=useState(()=>window.visualViewport?.height??window.innerHeight);
  useEffect(()=>{const vv=window.visualViewport;const target:EventTarget=vv??window;const read=()=>setVisibleHeight(vv?.height??window.innerHeight);read();target.addEventListener("resize",read);return()=>target.removeEventListener("resize",read);},[]);
  // A narrow window shows one way into the chat at a time (chat-entry.ts, issue #530).
  const entryInView = useChatEntryInView();
  const [open, setOpen] = useState(page || initiallyOpen);
  const openChangeRef=useRef(onOpenChange);openChangeRef.current=onOpenChange;
  useEffect(()=>{openChangeRef.current?.(open);},[open]);
  const toggleEvent=pageContext?.toggleEvent??"godspeed:toggle-note-chat";
  useEffect(()=>{if(!embedded)return;const toggle=()=>setOpen(v=>!v);window.addEventListener(toggleEvent,toggle);return()=>window.removeEventListener(toggleEvent,toggle);},[embedded,toggleEvent]);
  // The dashboard's "Chat with Godspeed" button opens this same floating chat (OPEN_CHAT_EVENT);
  // preventDefault tells the button it was opened here, so it does not go to the chat page instead.
  const [pendingMessage,setPendingMessage]=useState<string|null>(null);
  useEffect(()=>{if(page||embedded)return;const show=(event:Event)=>{event.preventDefault();setOpen(true);const message=(event as CustomEvent).detail?.message;if(typeof message==='string'&&message.trim())setPendingMessage(message);};window.addEventListener(OPEN_CHAT_EVENT,show);return()=>window.removeEventListener(OPEN_CHAT_EVENT,show);},[page,embedded]);
  const [confirm, confirmDialog] = useConfirmDialog();
  const [sending, setIsLoading] = useState(false);
  // target: the topic the words in the box belong to (a failed send's, or a proposed question's).
  // proposed: the proposed question as it was put there, so an untouched one can be replaced.
  const [composer, setComposer] = useState<{ text: string; target?: AddonChatTarget; proposed?: string }>({ text: "" });
  const { text: input, target: retryTarget, proposed } = composer;
  const [sendingAt, setSendingAt] = useState<number | null>(null);
  const [isClearing, setIsClearing] = useState(false);
  const clearingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(()=>listenForChatOptions(options=>{if(options.usable)setError(previous=>isCurrentAIError(previous)?null:previous);}),[]);
  const [sizeMode, setSizeModeState] = useState<SizeMode>(() => embedded ? "docked" : loadSizeMode());
  const scrollRef = useRef<HTMLDivElement>(null);
  const followRef=useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [contextTitle,setContextTitle]=useState("");
  const [files,setFiles]=useState<ChatFile[]>([]),[model,setModel]=useState(''),[effort,setEffort]=useState('');
  const requestRef=useRef<string|null>(null),stoppedRef=useRef(false);
  const sendingVisit=useRef<object>();
  const finishAddonTurn = useRef<(error?: string) => void>();
  useEffect(() => () => { finishAddonTurn.current?.(); }, []);
  const visit=addonChat?.visit;
  useEffect(() => {
    if (!sendingVisit.current || sendingVisit.current === visit) return;
    finishAddonTurn.current?.();
    sendingVisit.current = undefined;
    requestRef.current = null;
    setIsLoading(false);
    setSendingAt(null);
  }, [visit]);
  // The AI's state every chat surface shares (ChatConnectionEmptyState polls it under an open
  // conversation): a "No answer" note shows only while its failure still applies (#790). Read from
  // the shared answer only, so a closed floating chat asks the server nothing.
  const aiState=useSyncExternalStore(useCallback((changed:()=>void)=>queryClient.getQueryCache().subscribe(changed),[queryClient]),()=>chatAIState(queryClient.getQueryData(['chat-options'])));

  const setSizeMode = useCallback((m: SizeMode) => {
    setSizeModeState(m);
    try {
      window.localStorage.setItem(SIZE_STORAGE_KEY, m);
    } catch {
      // ignore
    }
  }, []);

  // Force docked on mobile (expanded == docked visually there)
  const effectiveMode: SizeMode = isMobile && sizeMode === "expanded" ? "docked" : sizeMode;

  // Detect note context from the current route
  const noteId = useMemo(() => {
    const match = location.pathname.match(/^\/dashboard\/notes\/([^/]+)$/);
    return match ? match[1] : page?new URLSearchParams(location.search).get("note"):null;
  }, [location.pathname,location.search,page]);

  // Returning to the note list on a phone must reveal the tree again.
  useEffect(()=>{if(embedded&&isMobile&&!noteId&&!pageContext)setOpen(false);},[embedded,isMobile,noteId,pageContext]);

  // Detect person context (People profile page) so the assistant knows whose
  // profile the user is looking at
  const personId = useMemo(() => {
    const match = location.pathname.match(/^\/dashboard\/people\/([^/]+)$/);
    return match ? match[1] : page?new URLSearchParams(location.search).get("person"):null;
  }, [location.pathname,location.search,page]);

  // Detect collection context from /collections/:slug and optional /:itemId; the chat in its own
  // window (/dashboard/chat?collection=slug&item=id) reads the same from its address (issue #588).
  const collectionSlug = useMemo(() => {
    const match = location.pathname.match(/^\/collections\/([^/]+)/);
    return match ? match[1] : page?new URLSearchParams(location.search).get("collection"):null;
  }, [location.pathname,location.search,page]);

  const collectionItemId = useMemo(() => {
    // /collections/:slug/:itemId - but skip reserved subroutes like /schema
    const match = location.pathname.match(/^\/collections\/[^/]+\/([^/]+)$/);
    if (!match) return page&&collectionSlug?new URLSearchParams(location.search).get("item"):null;
    const seg = match[1];
    if (seg === "schema" || seg === "new") return null;
    return seg;
  }, [location.pathname,location.search,page,collectionSlug]);


  const [collectionId, setCollectionId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!collectionSlug || !user) {
      setCollectionId(null);
      return;
    }
    supabase
      .from("collections")
      .select("id")
      .eq("slug", collectionSlug)
      .eq("user_id", user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (!cancelled) setCollectionId(data?.id ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [collectionSlug, user?.id]);

  const contextKey = talkId?'coach:'+talkId:pageChat?'page:'+pageChat.page:collectionId
    ? `collection:${collectionId}`
    : noteId
      ? `note:${noteId}`
      : personId
        ? `person:${personId}`
        : "general";

  useEffect(()=>{let active=true;setContextTitle(noteTitle||'');if(noteId&&noteTitle===undefined)supabase.from('notes').select('*').eq('id',noteId).single().then(({data}:any)=>{if(active&&data)setContextTitle(data.title||'Untitled note');});else if(personId)supabase.from('contacts').select('*').eq('id',personId).single().then(({data}:any)=>{if(active&&data)setContextTitle(personLabel(data));});return()=>{active=false;};},[noteId,personId,noteTitle]);

  // The same conversation in its own window: the address names the context in the order contextKey picks it.
  const popOutHref='/dashboard/chat'+(pageChat?'?page='+encodeURIComponent(pageChat.page):collectionSlug?'?collection='+encodeURIComponent(collectionSlug)+(collectionItemId?'&item='+encodeURIComponent(collectionItemId):''):noteId?'?note='+encodeURIComponent(noteId):personId?'?person='+encodeURIComponent(personId):'');

  // Persisted chat state for the current context
  const chatKey = `${user?.id ?? "anon"}|${contextKey}`;
  const scopedAddon = !!addonChat;
  const readChat = useCallback((): PersistedChatState => scopedAddon
    ? addonTranscripts?.get(chatKey) ?? { messages: [], summary: "", summarizedUpTo: 0 }
    : loadChatState(user?.id, contextKey), [scopedAddon, addonTranscripts, chatKey, user?.id, contextKey]);
  const [chatBinding,setChatBinding] = useState<{key:string;state:PersistedChatState}>(() =>
    ({key:chatKey,state:readChat()}),
  );
  const state: PersistedChatState = readScopedChat(chatBinding, chatKey, readChat);
  const isLoading = sending || !!state.discussionRequest;
  const setState=useCallback((update:PersistedChatState|((previous:PersistedChatState)=>PersistedChatState))=>{
    setChatBinding(previous=>updateScopedChat(previous,chatKey,update,readChat));
  },[chatKey,readChat]);
  const saveAddonTranscript=useCallback((key:string,next:PersistedChatState)=>{
    addonTranscripts?.set(key,next);
    window.dispatchEvent(new CustomEvent('godspeed:addon-transcript',{detail:{key}}));
  },[addonTranscripts]);
  useEffect(()=>{
    if(!scopedAddon)return;
    const changed=(event:Event)=>{if((event as CustomEvent).detail?.key===chatKey){setState(readChat());setError(null);}};
    window.addEventListener('godspeed:addon-transcript',changed);
    return()=>window.removeEventListener('godspeed:addon-transcript',changed);
  },[scopedAddon,chatKey,readChat,setState]);

  // Re-hydrate when context (note or general) changes
  useEffect(() => {
    setState(readChat());
    setError(null);
  }, [readChat, setState]);
  const noticeRef=useRef<string>(undefined);
  const notice=addonChat?.notice;
  useEffect(()=>{
    if(discussion||!notice||noticeRef.current===notice.id)return;
    noticeRef.current=notice.id;
    setState(previous=>({...previous,messages:[...previous.messages,notice.message]}));
  },[discussion,notice,setState]);

  // Persist on every change
  useEffect(() => {
    if (scopedAddon) {
      if (chatBinding.key === chatKey) addonTranscripts?.set(chatKey, chatBinding.state);
      return;
    }
    persistScopedChat(chatBinding,chatKey,(saved:PersistedChatState)=>saveChatState(user?.id,contextKey,saved));
  }, [chatBinding,chatKey,contextKey,user?.id,scopedAddon,addonTranscripts]);

  const stopReply=async()=>{
    const id=state.discussionRequest??requestRef.current;
    if(!id)return;
    try{
      const response=await fetch('/api/chat/stop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id})});
      if(!response.ok){
        let reason='The reply could not be stopped.';
        try{const body=await response.json();if(typeof body?.error==='string')reason=body.error;}catch{}
        if(discussion){
          const saved=addonTranscripts?.get(chatKey)??state;
          const at=saved.messages.map(message=>message.role).lastIndexOf('user');
          saveAddonTranscript(chatKey,{...saved,messages:saved.messages.map((message,index)=>index===at?{...message,lastFailure:reason}:message)});
        }
        setError(reason);
        return;
      }
      if(discussion){
        const saved=addonTranscripts?.get(chatKey)??state;
        if(saved.discussionRequest===id)saveAddonTranscript(chatKey,{...saved,discussionRequest:undefined});
      }
      if(requestRef.current===id){
        stoppedRef.current=true;
        finishAddonTurn.current?.();
        setIsLoading(false);
        setSendingAt(null);
      }
    }catch(error:any){
      const reason=error?.message||'The reply could not be stopped.';
      if(discussion){
        const saved=addonTranscripts?.get(chatKey)??state;
        const at=saved.messages.map(message=>message.role).lastIndexOf('user');
        saveAddonTranscript(chatKey,{...saved,messages:saved.messages.map((message,index)=>index===at?{...message,lastFailure:reason}:message)});
      }
      setError(reason);
    }
  };

  // Keyboard shortcut: Cmd/Ctrl+Shift+K; Escape steps size down before closing
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if(page)return;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "K") {
        e.preventDefault();
        setOpen((prev) => !prev);
        return;
      }
      // An open dialog takes its own Escape; the docked chat beside it stays open.
      if (e.key === "Escape" && open && !(embedded && document.querySelector('[role="dialog"],[role="alertdialog"]'))) {
        if (effectiveMode === "fullscreen") {
          setSizeMode(isMobile ? "docked" : "expanded");
        } else if (effectiveMode === "expanded") {
          setSizeMode("docked");
        } else {
          setOpen(false);
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [page, embedded, open, effectiveMode, isMobile, setSizeMode]);

  useEffect(()=>{if(open&&!addonChat)setState(loadChatState(user?.id,contextKey));},[open]);
  useEffect(()=>{const changed=(event:Event)=>{if(!scopedAddon&&(event as CustomEvent).detail?.key===contextKey)setState(loadChatState(user?.id,contextKey));};window.addEventListener('godspeed:chat-history-updated',changed);return()=>window.removeEventListener('godspeed:chat-history-updated',changed);},[contextKey,user?.id,setState,scopedAddon]);

  // Focus textarea when opened
  useEffect(() => {
    if (open && textareaRef.current) {
      setTimeout(() => textareaRef.current?.focus(), 50);
    }
  }, [open]);

  // Auto-scroll to the newest message. Runs on new messages, while loading,
  // AND when the panel is (re)opened or resized - reopening remounts the
  // scroll container at the top, so without `open`/`effectiveMode` here you'd
  // land on the first message and have to scroll down manually. The rAF waits
  // for layout (and markdown/images) to settle before pinning to the bottom.
  useEffect(() => {
    if (!open||!followRef.current) return;
    const pinToBottom = () => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    };
    pinToBottom();
    const raf = requestAnimationFrame(pinToBottom);
    return () => cancelAnimationFrame(raf);
  }, [state.messages, isLoading, open, effectiveMode]);

  // The conversation a reply belongs to. The panel stays open while the user
  // moves between notes, and a reply takes 10 to 30 seconds: applying it to
  // whatever conversation is open by then replaced that one's saved history
  // with the other's, and the conversation that asked never got its answer.
  const chatKeyRef = useRef(chatKey);
  useEffect(() => {
    chatKeyRef.current = chatKey;
  }, [chatKey]);
  const summarizingRef = useRef(false);

  /** Put a finished turn where it belongs: on screen if its conversation is open, else into its saved history. */
  const deliver = useCallback(
    (key: string, userId: string | undefined, ctx: string, next: PersistedChatState) => {
      if (addonChat) {
        saveAddonTranscript(key,next);
        if (chatKeyRef.current === key) setState(next);
      } else if (chatKeyRef.current === key) setState(next);
      else saveChatState(userId, ctx, next);
    },
    [setState, addonChat, saveAddonTranscript],
  );

  /** Fold older turns into the summary after the reply is shown, without holding it back. */
  const summarizeLater = useCallback(
    (chatFn: ChatFunction, key: string, userId: string | undefined, ctx: string, from: PersistedChatState) => {
      if (summarizingRef.current) return;
      summarizingRef.current = true;
      void summarizeChat(chatFn, from)
        .then((res) => {
          if (!res) return;
          if (chatKeyRef.current === key) {
            setState((prev) => withSummary(prev, res.summary, res.upTo, res.messageCount, from.session_id));
          } else {
            saveChatState(userId, ctx, withSummary(loadChatState(userId, ctx), res.summary, res.upTo, res.messageCount, from.session_id));
          }
        })
        .finally(() => {
          summarizingRef.current = false;
        });
    },
    [setState],
  );

  const sendMessage = useCallback(async (override?: unknown) => {
    const resend = override instanceof Resend;
    // A message handed in (openFloatingChat) is sent as if typed; a click or key event is not one.
    const text = (typeof override === "string" ? override : input).trim();
    if (clearingRef.current || !session) return;
    // A proposed question keeps its topic, but Next, Back, Skip or Stop typed over it still steer the walk.
    const walked = !discussion && !resend && (!retryTarget || proposed !== undefined) && !files.length ? addonChat?.command?.(text) : undefined;
    if (walked !== undefined) {
      setError(null);
      setComposer({ text: "" });
      followRef.current = true;
      setState(previous => ({ ...previous, messages: [...previous.messages,
        { role: "user", content: text }, { role: "assistant", content: walked },
      ] }));
      return;
    }
    if (isLoading || requestRef.current || (discussion && addonTranscripts?.get(chatKey)?.discussionRequest)) return;
    const failed = resend && unansweredReason(state.messages, override.index, aiState) ? state.messages[override.index] : undefined;
    if (resend ? !failed : !text && !files.length) return;
    const content = text||"Please describe the attached files.";
    // The same words sent again after a send that got no answer (the newest message is still the
    // person's) replace that message instead of standing under it, so a question shows once (#790).
    const last = state.messages.at(-1);
    const repeated = !failed && last?.role === "user" && last.content === content;

    setError(null);
    const sentKey = chatKey;
    const sentUserId = user?.id;
    const sentContext = contextKey;
    const retry = !resend ? retryTarget : undefined;
    const target = discussion ? undefined : failed ? unansweredAddonTargets.get(failed) : retry ?? addonChat?.target();
    if (resend && addonChat && !target) {
      setError("Open the field discussion again to send a new message.");
      return;
    }
    const restoreTopic = target && (resend || retry) ? captureAddonRetryTopic?.(target) : undefined;
    const userMsg: ChatMessage = failed ?? { role: "user", content, attachments:files };
    const nextState: PersistedChatState = failed ? state : {
      ...state,
      messages: [...(repeated ? state.messages.slice(0, -1) : state.messages), userMsg],
    };
    const at = resend ? override.index : nextState.messages.length - 1;
    followRef.current = true;
    if (!discussion) setState(nextState);
    if (!resend) {setComposer({ text: "" });setFiles([]);}
    // Its words were put back in the box when it failed; sent again from the transcript, that copy
    // would only be sent twice, and it would keep the next proposed question out of the box.
    else if (target) setComposer(previous => previous.target === target && previous.text === failed?.content ? { text: "" } : previous);
    const requestId = crypto.randomUUID();
    requestRef.current = requestId;
    if (discussion) saveAddonTranscript(sentKey,{ ...nextState, discussionStarted: true, discussionRequest: requestId });
    sendingVisit.current = target?.visit;
    setIsLoading(true);setSendingAt(at);stoppedRef.current=false;

    const notify = addonChat?.startTurn?.(target);
    let finished = false;
    const finish = (error?: string) => {
      if (finished) return;
      finished = true;
      if (finishAddonTurn.current === finish) finishAddonTurn.current = undefined;
      notify?.(error);
    };
    if (notify) finishAddonTurn.current = finish;
    let isCurrent: (() => boolean) | undefined;
    try {
      if (addonChat && discussion) {
        const response = await askAddon({ addon: addonChat.addon, page: addonChat.page, discussion, message: userMsg.content }, requestId);
        const saved=addonTranscripts?.get(sentKey)??nextState;
        if (saved.discussionRequest===requestId) deliver(sentKey,sentUserId,sentContext,{
          ...saved,
          discussionStarted: true,
          discussionRequest: undefined,
          messages: [
            ...saved.messages.slice(0, at), { ...saved.messages[at], lastFailure: undefined },
            { role: "assistant", content: response.reply }, ...saved.messages.slice(at + 1),
          ],
        });
        triggerCreditsRefresh();
        return;
      }
      if (addonChat) {
        const { request, receive, onDraftUnavailable, isCurrent: currentVisit, onReply } = await addonChat.prepare(target);
        isCurrent = currentVisit;
        if (requestRef.current !== requestId || stoppedRef.current || isCurrent?.() === false) return;
        restoreTopic?.();
        const response = await askAddon({ addon: addonChat.addon, page: addonChat.page, ...request, message: userMsg.content }, requestId);
        if (requestRef.current !== requestId || stoppedRef.current) return;
        if (isCurrent?.() === false) {
          if (!request.guided && response.proposal) receive(response.proposal);
          return;
        }
        const resolvedQuestion = onReply?.(response);
        if (response.draftUnavailable) onDraftUnavailable?.();
        if (response.proposal) receive(response.proposal);
        deliver(sentKey,sentUserId,sentContext,{
          ...nextState,
          messages: resolveWalkQuestion([
            ...nextState.messages.slice(0, at), { ...userMsg, lastFailure: undefined },
            { role: "assistant", content: response.reply, walkQuestion: response.walkQuestion }, ...nextState.messages.slice(at + 1),
          ], resolvedQuestion),
        });
        triggerCreditsRefresh();
        return;
      }
      // The AI is asked an earlier message now, with everything said since as its context.
      const apiMessages = buildApiMessages(failed && at < nextState.messages.length - 1
        ? {
            ...nextState,
            messages: [...nextState.messages.filter((_, i) => i !== at), failed],
            summarizedUpTo: at < nextState.summarizedUpTo ? nextState.summarizedUpTo - 1 : nextState.summarizedUpTo,
          }
        : nextState);
      const chatFn = collectionId ? "collection-chat" : noteId ? "note-chat" : "conversation-chat";
      // Flush the open editor's pending autosave so the agent edits on top of
      // the user's newest text (and knows which version it is based on). The
      // chat in its own window (/dashboard/chat?note=...) has no editor to ask:
      // waiting for one held every send there for the whole flush timeout, with
      // the reply spinning and nothing sent to the AI (#758). The note's own
      // window saves its text as the person types, as it always did.
      const flushed =
        noteId && !collectionId && !page
          ? await flushNoteSave(noteId)
          : { updatedAt: null, content: null };
      const invokeBody = collectionId
        ? {
            collection_id: collectionId,
            item_id: collectionItemId || undefined,
            messages: apiMessages,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }
        : {
            note_id: noteId || undefined,
            base_updated_at: flushed.updatedAt,
            base_content_hash:
              flushed.content !== null ? hashNoteContent(flushed.content) : undefined,
            person_id: personId || undefined,
            messages: apiMessages,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          };


      const { data, error: fnErr } = await supabase.functions.invoke(chatFn, {
        body: {...invokeBody,conversation_session:state.session_id||'',message:userMsg.content,conversation_id:'notebook:'+contextKey,talk_id:talkId||undefined,page:pageChat?.page,page_label:pageChat?.label,files:userMsg.attachments?.length?userMsg.attachments:state.messages.slice().reverse().find(m=>m.attachments?.length)?.attachments||[],model:model||undefined,effort:effort||undefined,request_id:requestRef.current},
      });

      // A non-2xx answer (out of credits is a 402) arrives as fnErr with
      // data null, so the reason is read from the answer itself.
      if (fnErr) {
        throw new Error(await functionErrorMessage(fnErr, "The assistant could not answer. Please try again."));
      }

      if (data?.error) {
        throw new Error(
          data.error === "Insufficient AI credits" || data.code === "INSUFFICIENT_CREDITS"
            ? OUT_OF_CREDITS_MESSAGE
            : "The assistant could not answer. Please try again.",
        );
      }

      const notesCreated: ChatMessage["notesCreated"] = Array.isArray(data.notes_created)
        ? data.notes_created
        : undefined;
      const interimMsgs: ChatMessage[] = (Array.isArray(data.interim) ? data.interim : [])
        .filter((text: unknown): text is string => typeof text === "string" && text !== "")
        .map((content: string) => ({ role: "assistant", content }));
      const assistantMsg: ChatMessage = {
        role: "assistant",
        content: data.reply || "",
        toolResults: data.tool_results,
        ...(notesCreated?.length ? { notesCreated } : {}),
      };
      const answeredUser = { ...nextState.messages[at] };
      delete answeredUser.lastFailure;
      const updated: PersistedChatState = {
        ...nextState,
        messages: [...nextState.messages.slice(0, at), answeredUser, ...interimMsgs, assistantMsg, ...nextState.messages.slice(at + 1)],
      };

      // If a note-modifying tool ran, refresh the editor live + invalidate queries.
      // `note_edit` carries the exact resulting content, so the editor can apply
      // it without refetching and without losing the user's in-flight text.
      if (
        noteId &&
        (data.note_edit ||
          data.tool_results?.some((tr: any) => NOTE_MODIFYING_TOOLS.includes(tr.tool)))
      ) {
        queryClient.invalidateQueries({ queryKey: ["notes"] });
        const result = await applyNoteEditVerified(
          noteId,
          data.note_edit?.content ?? null,
          data.note_edit?.updated_at ?? null,
        );
        if (result.status === "failed") {
          toast.warning("Saved. The editor view may be out of date.", {
            description: "Reload the note to see the change.",

            action: {
              label: "Reload note",
              onClick: () => {
                queryClient.invalidateQueries({ queryKey: ["note", noteId] });
                applyNoteEdit(noteId, null, null);
              },
            },
          });
        }
      }



      // A created note is a new row and possibly a new folder, so both the note
      // list and the folder tree need to refetch. This is independent of
      // `noteId`: the general assistant creates notes with no note open.
      if (
        notesCreated?.length ||
        data.folders_created?.length ||
        data.tool_results?.some((tr: any) => NOTE_CREATING_TOOLS.includes(tr.tool))
      ) {
        queryClient.invalidateQueries({ queryKey: ["notes"] });
        queryClient.invalidateQueries({ queryKey: ["note-folders"] });
      }

      // If a collection-modifying tool ran, dispatch a refresh event
      if (
        collectionId &&
        data.tool_results?.some((tr: any) => COLLECTION_MODIFYING_TOOLS.includes(tr.tool))
      ) {
        window.dispatchEvent(
          new CustomEvent("menerio:collection-updated", { detail: { collectionId } }),
        );
      }

      // The page this conversation belongs to shows what the assistant changed on it.
      if (pageChat && data.identity_changed) {
        window.dispatchEvent(new CustomEvent(pageChat.changedEvent ?? "godspeed:page-chat-changed", { detail: { page: pageChat.page } }));
      }

      deliver(sentKey, sentUserId, sentContext, updated);
      summarizeLater(chatFn, sentKey, sentUserId, sentContext, updated);

      triggerCreditsRefresh();
    } catch (err: any) {
      if (requestRef.current !== requestId || isCurrent?.() === false || (addonChat && err instanceof DOMException && err.name === "AbortError")) return;
      // The error belongs to the conversation that asked; do not show it in another.
      const reason: string = stoppedRef.current ? "Reply stopped." : err.message || "Something went wrong";
      if (discussion) {
        const saved=addonTranscripts?.get(sentKey)??nextState;
        if (saved.discussionRequest===requestId) {
          deliver(sentKey,sentUserId,sentContext,{ ...saved, discussionStarted: true, messages: saved.messages.map((message, index) =>
            index === at ? { ...message, lastFailure: reason } : message) });
          setError(reason);
        }
        return;
      }
      const shown = chatKeyRef.current === sentKey;
      // A send with no AI connected, or that the AI refused, could not be reached for, or answered
      // unusably, stays marked on its message until it is answered, so the reason survives a reload;
      // a conversation cleared meanwhile has no such message left to mark. Any other failure (no
      // credits, a stop) is said as before: on the line under the conversation, with the words back
      // in the composer.
      finish(stoppedRef.current ? undefined : reason);
      const said = stoppedRef.current ? null : stateSaid(reason);
      const cleared = !scopedAddon && (loadChatState(sentUserId, sentContext).session_id || "") !== (nextState.session_id || "");
      const down = said === "refused" || said === "unreachable";
      const noAI = !stoppedRef.current && noAiAnswer(reason);
      if(scopedAddon&&!stoppedRef.current&&!cleared){
        const unanswered={...userMsg,lastFailure:reason};
        if(target)unansweredAddonTargets.set(unanswered,target);
        deliver(sentKey,sentUserId,sentContext,{...nextState,messages:nextState.messages.map((message,index)=>index===at?unanswered:message)});
        if(shown)setError(reason);
        if(!resend)setComposer(previous=>previous.text?previous:{text,target});
        return;
      }
      if ((down || noAI || (!stoppedRef.current && unusableAnswer(reason))) && !cleared) {
        const unanswered = { ...userMsg, lastFailure: reason };
        if (target) unansweredAddonTargets.set(unanswered, target);
        deliver(sentKey, sentUserId, sentContext, {
          ...nextState,
          messages: nextState.messages.map((m, i) => i === at ? unanswered : m),
        });
        // The notebook now reads the AI as this send found it (the newest request wins, ai-health.mjs):
        // every surface in this window says so at once, not at the next read. An unusable answer says
        // nothing about whether the AI answers, so it leaves the shared state alone.
        if (down) queryClient.setQueryData(['chat-options'], (previous: any) => ({connected: true, ...previous, usable: false, availability: said}));
        if (noAI) queryClient.setQueryData(['chat-options'], (previous: any) => ({...previous, connected: false}));
      } else if (shown) {
        setError(reason);
        if (!stoppedRef.current && !resend) {
          setComposer(previous => previous.text ? previous : { text, target });
          setFiles(prev => prev.length ? prev : userMsg.attachments ?? []);
        }
      }
    } finally {
      finish();
      const saved = discussion && addonTranscripts?.get(sentKey);
      if (saved && saved.discussionRequest === requestId) deliver(sentKey,sentUserId,sentContext,{ ...saved, discussionRequest: undefined });
      if (requestRef.current === requestId) {
        sendingVisit.current = undefined;
        setIsLoading(false);setSendingAt(null);requestRef.current=null;
      }
    }
  }, [setState, input, retryTarget, proposed, captureAddonRetryTopic, files, model, effort, isLoading, session, state, aiState, page, noteId, personId,talkId, pageChat, addonChat, collectionId, collectionItemId, queryClient, chatKey, contextKey, user?.id, deliver, summarizeLater, discussion, addonTranscripts, saveAddonTranscript, scopedAddon]);

  // An add-on page's Discuss with Godspeed or chat button puts its proposed question in the box and
  // sends nothing (it used to send it at once, and the person could only wait for the answer). An
  // untouched earlier proposal or an empty box takes the new one; words the person typed stay.
  // A person's discussion that has already begun gets no proposal.
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [proposalShown, setProposalShown] = useState(0);
  const focusedProposal = useRef(0);
  const discussionStarted = !!(discussion && addonTranscripts?.get(chatKey)?.discussionStarted);
  useEffect(() => {
    if (!starter?.message || discussionStarted) {
      setComposer(previous => previous.proposed !== undefined && previous.text === previous.proposed ? { text: "" } : previous);
      return;
    }
    const { message, target } = starter;
    setComposer(previous => !previous.text.trim() || previous.text === previous.proposed ? { text: message, target, proposed: message } : previous);
    setProposalShown(count => count + 1);
  }, [starter, discussionStarted]);
  useEffect(() => {
    if (!open || proposalShown === focusedProposal.current) return;
    const timer = setTimeout(() => {
      const box = composerRef.current;
      if (!box) return;
      focusedProposal.current = proposalShown;
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }, 0);
    return () => clearTimeout(timer);
  }, [open, proposalShown]);

  // A message handed in with openFloatingChat goes out once the panel is open and free; after a
  // moment, so the conversation the panel just loaded is the one it is added to.
  const sendRef=useRef(sendMessage);sendRef.current=sendMessage;
  useEffect(()=>{if(!pendingMessage||!open||!session||isLoading||clearingRef.current||requestRef.current)return;const message=pendingMessage;const timer=setTimeout(()=>{setPendingMessage(null);void sendRef.current(message);},60);return()=>clearTimeout(timer);},[pendingMessage,open,session,isLoading]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Enter sends; Shift+Enter inserts a newline. This matches the in-note and
    // Mira chats and the usual convention (ChatGPT/Claude/etc.). Cmd/Ctrl+Enter
    // still sends too, since it has no Shift - so the old shortcut keeps working.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleClear = async () => {
    if (!(await confirm({ title: "Clear this conversation?", description: scopedAddon ? "Start a fresh conversation about this page." : "Start a fresh conversation. Earlier messages stay in your archive. Saved notes and changes stay.", confirmLabel: "Clear", destructive: true }))) return;
    if (requestRef.current || clearingRef.current) return;
    const clearedKey = chatKey;
    clearingRef.current = true;
    setIsClearing(true);
    try {
      const cleared = scopedAddon ? { messages: [], summary: "", summarizedUpTo: 0 } : await clearChatState(user?.id, contextKey);
      deliver(clearedKey, user?.id, contextKey, cleared);
      // A failed send's words go with its message; a proposed question still fits the topic.
      setComposer(previous => previous.target && previous.proposed === undefined ? { text: "" } : previous);
      setFiles([]);
      setError(null);
    } catch (error: any) {
      setError(error.message || "This conversation could not be cleared. Please try again.");
    } finally {
      clearingRef.current = false;
      setIsClearing(false);
    }
  };

  if (!user) return null;

  const emptyText = addonChat ? "Ask about this page or request a change to a field." : pageChat
    ? "Ask me to change any part of this page by its number, for example \"Change rule 3 so that it also covers bookings\"."
    : collectionId
    ? "Ask me to add, update, or search items in this collection."
    : noteId
    ? "Ask me about this note or your knowledge base."
    : personId
      ? "Ask me about this person or anything in your knowledge base."
      : "Ask me anything about your notes, people, and media.";

  const headerTitle = pageChat
    ? "Godspeed / "+pageChat.label
    : noteId
      ? "Godspeed / "+(noteTitle||contextTitle||"Current note")
      : "Godspeed";
  const shortHeaderTitle = headerTitle.length <= 20;

  // Dimensions per mode
  const isLarge = page || embedded || effectiveMode !== "docked";
  const panelStyle: React.CSSProperties =
    embedded ? {height:isMobile?addonChat?"clamp(200px, 44dvh, 360px)":Math.max(290,Math.round(visibleHeight)-104):"100%",width:isMobile?"100%":effectiveMode==="docked"?"clamp(320px, 35vw, 480px)":"clamp(360px, 42vw, 620px)",maxWidth:isMobile?"100%":"50%",flexShrink:0} : page ? {height:"calc(100dvh - 104px)",minHeight:400,width:"100%"} : effectiveMode === "fullscreen"
      ? {
          top: 16,
          right: 16,
          bottom: 16,
          left: 16,
          width: "auto",
          height: "auto",
        }
      : effectiveMode === "expanded"
        ? {
            bottom: 24,
            right: 24,
            width: "min(720px, calc(100vw - 48px))",
            height: "min(85dvh, calc(100dvh - 80px))",
          }
        : {
            bottom: 24,
            right: 24,
            width: isMobile ? "calc(100vw - 24px)" : "min(420px, calc(100vw - 48px))",
            height: "min(560px, calc(100dvh - 80px))",
          };

  return (
    <>
      {/* FAB button */}
      {!page && !embedded && !open && !(isMobile && entryInView) && (
        <button
          onClick={() => setOpen(true)}
          className={cn(
            "fixed bottom-6 right-6 z-50 flex items-center justify-center",
            "h-14 w-14 rounded-full bg-primary text-primary-foreground shadow-lg",
            "hover:bg-primary/90 transition-all hover:scale-105 active:scale-95",
            "focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2 focus:ring-offset-background",
          )}
          title="Chat with Godspeed (Ctrl+Shift+K)"
          aria-label="Chat with Godspeed"
        >
          <Bot className="h-6 w-6" />
        </button>
      )}

      {/* Optional backdrop in fullscreen for focus */}
      {!page && !embedded && open && effectiveMode === "fullscreen" && (
        <div
          className="fixed inset-0 z-40 bg-background/40 backdrop-blur-sm animate-in fade-in duration-150"
          onClick={() => setSizeMode(isMobile ? "docked" : "expanded")}
        />
      )}

      {/* Docked / expanded / fullscreen panel */}
      {open && (
        <div
          className={embedded ? "relative min-w-0 border-r border-border" : page ? "relative mx-auto max-w-5xl" : "fixed z-50 animate-in fade-in slide-in-from-bottom-2 duration-200"}
          style={panelStyle}
        >
          <div className={page||embedded?"bg-background overflow-hidden flex flex-col h-full w-full":"bg-card border border-border rounded-2xl shadow-2xl overflow-hidden flex flex-col h-full w-full"}>
            {/* Header */}
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-border shrink-0 max-sm:flex-wrap">
              <div className="flex items-start gap-2 min-w-0 max-h-16 overflow-y-auto sm:max-h-none sm:overflow-visible" data-testid="chat-header-title">
                <Bot className="h-4 w-4 text-primary shrink-0 my-auto" />
                <span className={cn("text-sm font-semibold min-w-0 my-auto [overflow-wrap:anywhere]", shortHeaderTitle && "truncate whitespace-nowrap")} title={pageChat?.label||noteTitle||contextTitle||"Godspeed"}>
                  {headerTitle}
                </span>
                {!embedded && state.messages.length > 0 && (

                  <span className="hidden sm:inline text-[10px] text-muted-foreground shrink-0 my-auto">
                     /  {state.messages.length} {state.messages.length===1?"message":"messages"}{state.summary ? "  /  summary" : ""}
                  </span>
                )}
              </div>
              {page&&state.messages.length>0&&<Button variant="ghost" className="h-11 shrink-0 max-sm:w-11 max-sm:px-0" aria-label="Clear conversation" title="Clear conversation" onClick={handleClear} disabled={isLoading || isClearing}><Trash2 className="h-4 w-4 sm:hidden" aria-hidden="true"/><span className="max-sm:hidden">Clear conversation</span></Button>}
              {!page&&<div className="flex items-center gap-1 shrink-0">
                {!addonChat && <a className="inline-flex h-11 w-11 sm:h-10 sm:w-10 items-center justify-center rounded hover:bg-muted" href={popOutHref} target="_blank" rel="noreferrer" aria-label="Open chat in a new window" title="Open chat in a new window"><ExternalLink className="h-4 w-4"/></a>}
                {!embedded&&<span className="text-[10px] text-muted-foreground hidden xl:inline mr-1">Ctrl+Shift+K</span>}
                {!addonChat && state.messages.length > 0 && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-11 w-11 sm:h-7 sm:w-7"
                    onClick={handleClear}
                    disabled={isLoading || isClearing}
                    title="Clear conversation"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
                {!isMobile && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className={addonChat ? "size-11" : "h-11 w-11 sm:h-7 sm:w-7"}
                    onClick={() => setSizeMode(effectiveMode === "docked" ? "expanded" : "docked")}
                    title={effectiveMode === "docked" ? "Expand" : "Collapse"}
                  >
                    {effectiveMode === "docked" ? (
                      <Maximize2 className="h-3.5 w-3.5" />
                    ) : (
                      <Minimize2 className="h-3.5 w-3.5" />
                    )}
                  </Button>
                )}
                {!embedded&&<>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 sm:h-7 sm:w-7"
                  onClick={() =>
                    setSizeMode(
                      effectiveMode === "fullscreen" ? (isMobile ? "docked" : "expanded") : "fullscreen",
                    )
                  }
                  title={effectiveMode === "fullscreen" ? "Exit fullscreen" : "Fullscreen"}
                >
                  {effectiveMode === "fullscreen" ? (
                    <Shrink className="h-3.5 w-3.5" />
                  ) : (
                    <Expand className="h-3.5 w-3.5" />
                  )}
                </Button>
                </>}
                <Button variant="ghost" size="icon" className={addonChat ? "size-11" : "h-11 w-11 sm:h-7 sm:w-7"} onClick={() => setOpen(false)} title="Close">
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>}
            </div>

            {/* Messages */}
            <div
              ref={scrollRef}
              onScroll={()=>{const el=scrollRef.current;if(el)followRef.current=el.scrollHeight-el.scrollTop-el.clientHeight<80;}}
              className={cn(
                "flex-1 overflow-y-auto min-h-0 space-y-4",
                isLarge ? "px-5 py-4" : "p-3",
              )}
            >
              {state.messages.length === 0 && (
                <ChatConnectionEmptyState ready={<div className={cn("text-center text-muted-foreground text-sm",embedded&&isMobile?"py-2 space-y-2":"py-12 space-y-3")}>
                  {!(embedded&&isMobile)&&<Bot className="h-8 w-8 mx-auto opacity-40" />}
                  <h2 className={cn("font-semibold text-foreground",embedded&&isMobile?"text-base":"text-xl")}>{embedded&&isMobile?(pageChat?'Ask about this page':'Ask about this note'):'What would you like to work on?'}</h2><p>{emptyText}</p>
                  {!(embedded&&isMobile)&&<p className="text-[10px]">
                    Attach a document or image, or ask about a note. Your conversations are saved here.
                  </p>}
                </div>}/>
              )}

              {state.messages.map((msg, i) => {
                const newest = i === state.messages.length - 1;
                const note = isLoading && i === sendingAt ? null : unansweredNote(state.messages, i, aiState);
                const unanswered = note?.text ?? null;
                return (
                <div key={i}>
                <div className={`flex gap-2 ${msg.role === "user" ? "justify-end" : ""}`}>

                  <div
                    className={cn(
                      "rounded-lg px-3 py-2 text-sm",
                      msg.role === "user"
                        ? "bg-muted text-foreground max-w-[85%]"
                        : cn(
                            "bg-transparent px-0",
                            isLarge ? "max-w-full md:max-w-[75ch]" : "max-w-full",
                          ),
                    )}
                  >
                    {msg.role === "assistant" ? (
                      <div className="prose prose-sm dark:prose-invert max-w-none">
                        <Suspense fallback={<p className="whitespace-pre-wrap">{msg.content}</p>}>
                          <ChatMarkdown>{msg.content}</ChatMarkdown>
                        </Suspense>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap">{msg.content}</p>
                    )}

                    {msg.walkQuestion && msg.walkQuestion !== addonChat?.activeQuestion && (
                      <p className="text-xs text-muted-foreground">This guided question is closed. Use Lead me through to start a walk or Draft to ask again.</p>
                    )}

                    {msg.toolResults && msg.toolResults.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-border/50 space-y-1">
                        {msg.toolResults.map((tr, j) => (
                          <div
                            key={j}
                            className="flex items-center gap-1.5 text-[10px] text-muted-foreground"
                          >
                            <Wrench className="h-3 w-3" />
                            <span className="font-mono">
                              {tr.tool.replace(/_/g, " ")}
                            </span>
                            {(tr.result as any)?.success && (
                              <span className="text-primary">Saved</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {msg.notesCreated && msg.notesCreated.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-border/50 space-y-1">
                        {msg.notesCreated.map((n) => (
                          <Link
                            key={n.id}
                            to={`/dashboard/notes/${n.id}`}
                            onClick={() => isMobile && setOpen(false)}
                            className="flex items-center gap-1.5 text-xs text-primary hover:underline"
                          >
                            <FilePlus2 className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">
                              {n.title || "Untitled"}
                              {n.folder_path ? `  /  ${n.folder_path}` : ""}
                            </span>
                          </Link>
                        ))}
                      </div>
                    )}
                  </div>

                </div>
                {note?.plain && (
                  <div role={newest ? "alert" : undefined} data-chat-reply-error={newest ? "" : undefined} className="mt-1 text-right text-destructive text-xs">{note.text}</div>
                )}
                {unanswered && !note?.plain && (
                  <div
                    role={newest ? "alert" : undefined}
                    data-chat-reply-error={newest ? "" : undefined}
                    className="mt-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-destructive text-xs"
                  >
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>No answer.</span>
                    <span>{unanswered}</span>
                    <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => sendMessage(new Resend(i))} disabled={isLoading || isClearing}>
                      Send again
                    </Button>
                  </div>
                )}
                </div>
                );
              })}

              {/* An open conversation keeps its replies and shows the AI's current state under them, so a
                  refused key, an outage or recovery is seen without a reload (#590). */}
              {state.messages.length > 0 && <ChatConnectionEmptyState ready={null} said={error ?? unansweredReason(state.messages, state.messages.length - 1, aiState)}/>}

              {isLoading && (
                <div className="flex items-center gap-2">

                  <div className="bg-muted rounded-lg px-3 py-2">
                    <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                  </div>
                </div>
              )}

              {error && (
                <div role="alert" data-chat-reply-error className="flex items-center gap-2 text-destructive text-xs bg-destructive/10 rounded-lg px-3 py-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}
            </div>

            <div className="shrink-0 pt-3 pb-1 px-1">
              <ChatComposer compact={embedded} textOnly={!!addonChat} value={input} inputRef={composerRef} onChange={text => setComposer(previous => previous.proposed !== undefined ? { ...previous, text } : { text })} onSend={sendMessage} onStop={stopReply} sendWhileBusy={!discussion && !isClearing && addonChat?.isCommand?.(input)} busy={isLoading || isClearing} files={files} onFiles={setFiles} model={model} effort={effort} onModel={setModel} onEffort={setEffort} reply={state.messages.filter(m=>m.role==='assistant').at(-1)?.content||''} context={pageChat?'This page: '+pageChat.label:noteId?undefined:personId?'Current person: '+(contextTitle||'Loading...'):collectionId?'Current collection':'Your notebook / Relevant notes and people'} onError={setError}/>
              <p className="text-[11px] text-muted-foreground text-center pt-2 max-sm:hidden">Enter to send · Shift+Enter for a new line</p>
            </div>
          </div>
        </div>
      )}
      {confirmDialog}
    </>
  );
}
