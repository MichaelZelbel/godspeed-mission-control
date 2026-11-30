export const PREPARE_AGAIN = "Prepare again";
export const KEEP_CURRENT = "Keep what I have";

export type AddonFieldValue = string | string[];

export type AddonProposal = {
  id: string;
  token: string;
  baseline: string;
  fields: { id: string; label: string; value: AddonFieldValue; explicit: boolean }[];
};

export type ProposalOperation =
  | { operation: "prepare"; id: string; previous?: AddonProposal; values: Record<string, AddonFieldValue> }
  | { operation: "accept"; token: string };

export type ProposalRequest = ProposalOperation & { page: string };

const failureStates = ["expired", "private", "binding-changed", "rejected", "conflict", "prepare"] as const;
export type ProposalFailure = typeof failureStates[number];

type Failure = { state: ProposalFailure; error: string };
export type PrepareResult = { state: "ready"; proposal: AddonProposal } | Failure;
export type AcceptResult = { state: "saved"; warnings: string[] } | Failure;
export type ProposalResult = PrepareResult | AcceptResult;

export type AddonReply = { reply: string; walkQuestion?: string; walkQuestionClosed?: true } & (
  | { proposal?: AddonProposal; draftUnavailable?: never }
  | { draftUnavailable: true; proposal?: never }
);

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function fieldValue(value: unknown): value is AddonFieldValue {
  return typeof value === "string" || strings(value);
}

function preview(value: unknown): value is AddonProposal {
  return object(value) && typeof value.id === "string" && typeof value.token === "string" &&
    typeof value.baseline === "string" && Array.isArray(value.fields) && value.fields.every(field =>
      object(field) && typeof field.id === "string" && typeof field.label === "string" &&
      typeof field.explicit === "boolean" && fieldValue(field.value),
    );
}

export function isProposalRequest(value: unknown): value is ProposalRequest {
  if (!object(value) || typeof value.page !== "string") return false;
  if (value.operation === "accept") return typeof value.token === "string";
  return value.operation === "prepare" && typeof value.id === "string" &&
    object(value.values) && Object.values(value.values).every(fieldValue) &&
    (value.previous === undefined || preview(value.previous));
}

export function isProposalResult(value: unknown): value is ProposalResult {
  if (!object(value)) return false;
  if (value.state === "ready") return preview(value.proposal);
  if (value.state === "saved") return strings(value.warnings);
  return failureStates.some(state => state === value.state) && typeof value.error === "string";
}

export function isAddonReply(value: unknown): value is AddonReply {
  if (!object(value) || typeof value.reply !== "string" ||
      (value.walkQuestionClosed !== undefined && value.walkQuestionClosed !== true) ||
      (value.walkQuestion !== undefined && typeof value.walkQuestion !== "string")) return false;
  return value.draftUnavailable === undefined
    ? value.proposal === undefined || preview(value.proposal)
    : value.draftUnavailable === true && value.proposal === undefined;
}
