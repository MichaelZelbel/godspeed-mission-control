import { supabase } from "@/integrations/supabase/client";
import { functionErrorMessage } from "@/lib/function-error";

export type AddonFieldValue = string | string[];

export type AddonProposal = {
  id: string;
  token: string;
  baseline?: string;
  fields: { id: string; label: string; value: AddonFieldValue; explicit: boolean }[];
};

type AddonTurn = {
  addon: string;
  page: string;
  field?: string;
  proposal_id?: string;
} & ({ message: string } | { draft: true });

export async function askAddon(turn: AddonTurn, request_id: string): Promise<{reply: string; proposal?: AddonProposal}> {
  const { data, error } = await supabase.functions.invoke("addon-chat", { body: { ...turn, request_id } });
  if (error) throw new Error(await functionErrorMessage(error, "The assistant could not answer. Please try again."));
  return data;
}

export type ProposalResult =
  | { state: "ready"; proposal: AddonProposal }
  | { state: "saved"; warnings: string[] }
  | { state: string; error: string };

type ProposalOperation =
  | { operation: "prepare"; id: string; previous?: AddonProposal; values: Record<string, AddonFieldValue> }
  | { operation: "accept"; token: string };

export async function fieldProposal(addon: string, page: string, operation: ProposalOperation): Promise<ProposalResult> {
  const response = await fetch("/api/addons/" + encodeURIComponent(addon) + "/field-proposal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ page, ...operation }),
  });
  const result = await response.json();
  if (!response.ok && !result.state) throw new Error(result.error || "The draft could not be checked.");
  return result;
}
