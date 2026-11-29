import { supabase } from "@/integrations/supabase/client";
import { functionErrorMessage } from "@/lib/function-error";

export type AddonFieldValue = string | string[];

export type AddonProposal = {
  id: string;
  token: string;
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
