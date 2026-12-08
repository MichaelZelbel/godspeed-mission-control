import { supabase } from "@/integrations/supabase/client";
import { AI_UNREADABLE } from "../../../core/no-ai.mjs";
import { ADDON_CHAT_FUNCTION } from "../../../core/notebook-chat.mjs";
import { functionErrorMessage } from "@/lib/function-error";
import type { DiscussionSelector } from "../../../shared/addon-wire.mjs";

import { isAddonReply, isProposalResult, type AcceptResult, type AddonReply, type PrepareResult, type ProposalOperation, type ProposalRequest, type ProposalResult } from "../../../shared/addon-proposal.ts";
export type { AddonFieldValue, AddonProposal, AddonReply, ProposalFailure } from "../../../shared/addon-proposal.ts";

export type { DiscussionSelector } from "../../../shared/addon-wire.mjs";
export const DISCUSSION_STARTER = "Help me think through this discussion.";

export type AddonTurnContext = {
  field?: string;
  // The field's own conversation (its Discuss with Godspeed), which is about that field only.
  field_chat?: true;
  guided?: boolean;
  walk_question?: string;
} & ({ proposal_id: string; proposal_token: string } | { proposal_id?: undefined; proposal_token?: undefined });

type AddonTurn = { addon: string; page: string } & (
  | ({ discussion?: never } & AddonTurnContext & ({ message: string } | { draft: true }))
  | { discussion: DiscussionSelector; message: string }
);

export async function askAddon(turn: AddonTurn, request_id: string): Promise<AddonReply> {
  const { data, error } = await supabase.functions.invoke(ADDON_CHAT_FUNCTION, { body: { ...turn, request_id } });
  if (error) throw new Error(await functionErrorMessage(error, "The assistant could not answer. Please try again."));
  if (!isAddonReply(data)) throw new Error(AI_UNREADABLE);
  return data;
}

export function fieldProposal(addon: string, page: string, operation: Extract<ProposalOperation, { operation: "prepare" }>): Promise<PrepareResult>;
export function fieldProposal(addon: string, page: string, operation: Extract<ProposalOperation, { operation: "accept" }>): Promise<AcceptResult>;
export async function fieldProposal(addon: string, page: string, operation: ProposalOperation): Promise<ProposalResult> {
  const request: ProposalRequest = { page, ...operation };
  const response = await fetch("/api/addons/" + encodeURIComponent(addon) + "/field-proposal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const result = await response.json();
  if (!isProposalResult(result)) throw new Error(!response.ok && typeof result?.error === "string" ? result.error : "The draft could not be checked.");
  if ((result.state === "ready" && operation.operation !== "prepare") ||
      (result.state === "saved" && operation.operation !== "accept")) {
    throw new Error("The draft request returned an unexpected result.");
  }
  return result;
}
