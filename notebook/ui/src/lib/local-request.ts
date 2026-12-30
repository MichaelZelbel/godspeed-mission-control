import { OFFLINE_MESSAGE } from "@/lib/function-error";

// THE ONE WAY THE SETTINGS SCREENS ASK THE NOTEBOOK (28 December 2026). Twelve screens each had their
// own copy of this request, and a notebook that could not be reached showed the browser's own words,
// "Failed to fetch"; an answer that was a page of text and not JSON showed "Unexpected token <". Now
// a request that gets no answer says OFFLINE_MESSAGE, an answer that cannot be read says so in plain
// words, and an error the notebook sent keeps its own sentence.
export const UNREADABLE_ANSWER = "The notebook sent an answer that could not be read. Try again in a moment.";
export const NOT_DONE = "The notebook could not do this. Try again in a moment.";

/** The sentence for an error thrown while asking: no answer at all, or an answer that is not JSON. */
export function askErrorMessage(error: unknown): string {
  const e = error as { name?: string; message?: string } | null;
  if (e?.name === "AbortError") return String(e.message || "The request was stopped.");
  if (e?.name === "SyntaxError") return UNREADABLE_ANSWER;
  return OFFLINE_MESSAGE;
}

/** An error the notebook itself sent, as an answer it understands: it says its own sentence and carries the status.
 *  An error without a status is no answer of the notebook's (it restarts, the network is away, a proxy's page). */
export class NotebookError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "NotebookError"; }
}

/** Ask the notebook: GET without a body, POST with one. Returns the parsed answer or throws an Error with a sentence a person can read. */
export async function localRequest(route: string, body?: unknown, options: { fallback?: string; signal?: AbortSignal } = {}): Promise<any> {
  let response: Response;
  try {
    response = await fetch("/api/" + route, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined, signal: options.signal });
  } catch (error) {
    throw new Error(askErrorMessage(error));
  }
  let data: any = null;
  try {
    data = await response.json();
  } catch {
    // A page of text (a proxy's error page, a login page) is not an answer of the notebook's.
    throw new Error(response.ok ? UNREADABLE_ANSWER : options.fallback || NOT_DONE);
  }
  if (!response.ok) throw new NotebookError((typeof data?.error === "string" && data.error) || options.fallback || NOT_DONE, response.status);
  return data;
}
