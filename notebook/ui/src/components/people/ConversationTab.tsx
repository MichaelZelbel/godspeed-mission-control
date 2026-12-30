import { useEffect, useRef, useState } from "react";
import { Brain, Heart, Shield, Sparkles, Waves } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Chat } from "@/components/people/conversation/Chat";
import { cn } from "@/lib/utils";
import { showDate } from "@/lib/local-date";

const TONES = [
  { label: "Loving", value: "loving", icon: Heart },
  { label: "Calm", value: "calm", icon: Waves },
  { label: "Flirty", value: "flirty", icon: Sparkles },
  { label: "Thoughtful", value: "thoughtful", icon: Brain },
  { label: "Sincere", value: "sincere", icon: Shield },
];

const SETTINGS_FIELDS = [
  "conversation_context", "conversation_intent", "conversation_preset_tone",
  "conversation_custom_tone", "conversation_updated_at",
] as const satisfies readonly (keyof Tables<"contacts">)[];

function validSettings(value: unknown): value is Partial<Record<typeof SETTINGS_FIELDS[number], string | null>> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row: Record<string, unknown> = { ...value };
  return SETTINGS_FIELDS.every(field => row[field] == null || typeof row[field] === "string");
}

interface ConversationTabProps {
  personId: string;
  personName: string;
  pendingReflection?: string;
  consumeReflection?: () => void;
}

export function ConversationTab({ personId, personName, pendingReflection, consumeReflection }: ConversationTabProps) {
  const { toast } = useToast();
  const [context, setContext] = useState("");
  const [intent, setIntent] = useState("");
  const [presetTone, setPresetTone] = useState("");
  const [customTone, setCustomTone] = useState("");
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout>>();
  const contextRevision = useRef(0);
  const savedContextRevision = useRef(0);
  const [reflection, setReflection] = useState("");

  const [settingsStatus, setSettingsStatus] = useState<"loading" | "ready" | "error">("loading");
  const [settingsAttempt, retrySettings] = useState(0);

  useEffect(() => {
    let current = true;
    const load = async () => {
      const { data, error } = await supabase
        .from("contacts")
        .select(SETTINGS_FIELDS.join(", "))
        .eq("id", personId)
        .single();
      if (!current) return;
      if (error || !validSettings(data)) {
        setSettingsStatus("error");
        return;
      }
      setContext(data.conversation_context || "");
      setIntent(data.conversation_intent || "");
      setPresetTone(data.conversation_preset_tone || "");
      setCustomTone(data.conversation_custom_tone || "");
      setLastUpdated(data.conversation_updated_at || null);
      setSettingsStatus("ready");
    };
    void load().catch(() => { if (current) setSettingsStatus("error"); });
    return () => { current = false; };
  }, [personId, settingsAttempt]);

  useEffect(() => {
    if (settingsStatus === "ready" && pendingReflection) {
      setReflection(pendingReflection);
      consumeReflection?.();
    }
  }, [pendingReflection, consumeReflection, settingsStatus]);

  const writeSettings = async (updates: Record<string, string | null>) => {
    const { data, error } = await supabase.from("contacts").update(updates)
      .eq("id", personId).single();
    return error?.message || (data?.id !== personId ? "Could not update this contact." : null);
  };

  const save = async (updates: Record<string, string | null>, showToast = false) => {
    const revision = contextRevision.current;
    const payload = { ...updates, conversation_updated_at: new Date().toISOString() };
    const problem = await writeSettings(payload);
    if (problem) {
      toast({ variant: "destructive", title: "Save failed", description: problem });
      return;
    }
    if ("conversation_context" in updates) savedContextRevision.current = revision;
    setLastUpdated(payload.conversation_updated_at);
    if (showToast) toast({ title: "Saved" });
  };

  const debouncedSave = (updates: Record<string, string | null>) => {
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    saveTimeoutRef.current = setTimeout(() => save(updates), 1000);
  };

  const clearFields = async () => {
    // A pending debounced save would write the old text back after the clear.
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    const problem = await writeSettings(Object.fromEntries(SETTINGS_FIELDS.map(field => [field, null])));
    if (problem) {
      // Emptying the fields anyway would show a clear that never reached the database.
      toast({ variant: "destructive", title: "Clear failed", description: problem });
      return;
    }
    savedContextRevision.current = contextRevision.current;
    setReflection("");
    setContext(""); setIntent(""); setPresetTone(""); setCustomTone(""); setLastUpdated(null);
    toast({ title: "Conversation fields cleared" });
  };

  const blurSave = (updates: Record<string, string | null>) => {
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current);
    save(updates, true);
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      {settingsStatus === "ready" && <div className="space-y-4">
        {reflection && <section aria-label="Timeline reflection" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">Timeline reflection</span>
            <Button type="button" variant="ghost" size="sm" onClick={() => setReflection("")}>Remove reflection</Button>
          </div>
          <p className="whitespace-pre-wrap break-words text-sm">{reflection}</p>
        </section>}
        <div className="space-y-2">
          <Label htmlFor="conversation-context">Context <span className="text-xs font-normal text-muted-foreground">optional</span></Label>
          <Textarea id="conversation-context" value={context} maxLength={5000} rows={10} placeholder="Paste a chat excerpt, diary note, or describe what's happening." onChange={(e) => { const value = e.target.value.slice(0, 5000); contextRevision.current += 1; setContext(value); debouncedSave({ conversation_context: value }); }} onBlur={() => {
            if (contextRevision.current === savedContextRevision.current) return;
            blurSave({ conversation_context: context });
          }} />
          <div className="flex justify-between text-xs text-muted-foreground"><span>Saved to {personName} only</span><span>{context.length} / 5,000</span></div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="conversation-intent">Your Intent <span className="text-xs font-normal text-muted-foreground">optional</span></Label>
          <Textarea id="conversation-intent" value={intent} maxLength={800} rows={4} placeholder="What do you want to express or achieve?" onChange={(e) => { const value = e.target.value.slice(0, 800); setIntent(value); debouncedSave({ conversation_intent: value }); }} onBlur={() => blurSave({ conversation_intent: intent })} />
          <div className="flex justify-between text-xs text-muted-foreground"><span>Saved to {personName} only</span><span>{intent.length} / 800</span></div>
        </div>
        <Card>
          <CardContent className="space-y-4 pt-4">
            <div className="space-y-2">
              {/* A group of buttons, not a field: named as a group, so no label dangles (#887). */}
              <span id="conversation-quick-tone" className="text-sm font-medium leading-none">Quick Tone</span>
              <div role="group" aria-labelledby="conversation-quick-tone" className="flex flex-wrap gap-2">
                {TONES.map((tone) => {
                  const Icon = tone.icon;
                  return <Button key={tone.value} type="button" variant={presetTone === tone.value ? "default" : "outline"} size="sm" className={cn("gap-1.5")} onClick={() => { const next = presetTone === tone.value ? "" : tone.value; setPresetTone(next); save({ conversation_preset_tone: next }); }}><Icon className="h-3.5 w-3.5" />{tone.label}</Button>;
                })}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="conversation-custom-tone">Custom Tone</Label>
              <Input id="conversation-custom-tone" value={customTone} placeholder="Describe your tone" onChange={(e) => { setCustomTone(e.target.value); debouncedSave({ conversation_custom_tone: e.target.value }); }} onBlur={() => blurSave({ conversation_custom_tone: customTone })} />
            </div>
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{lastUpdated ? `Last updated ${showDate(lastUpdated, "time")}` : "Not saved yet"}</span>
              <AlertDialog><AlertDialogTrigger asChild><Button variant="ghost" size="sm">Clear fields</Button></AlertDialogTrigger><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Clear conversation fields?</AlertDialogTitle><AlertDialogDescription>This removes the saved context, intent, and tone for {personName}.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction onClick={clearFields}>Clear</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
            </div>
          </CardContent>
        </Card>
      </div>}
      <Chat personId={personId} personName={personName}
        settings={settingsStatus === "ready"
          ? { status: "ready", context: { context: [reflection, context].filter(Boolean).join("\n\n"), intent, presetTone, customTone } }
          : { status: settingsStatus }}
        retrySettings={() => {
          setSettingsStatus("loading");
          retrySettings(attempt => attempt + 1);
        }}
      />
    </div>
  );
}
