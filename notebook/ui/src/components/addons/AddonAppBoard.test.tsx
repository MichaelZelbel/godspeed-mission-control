// @vitest-environment jsdom

import { createHash, webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WAIT } from "@/test/wait-limits";
import { AddonPart, type Api } from "./AddonParts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const part = {
  kind: "app-board", id: "apps", title: "", instruction: "Drag apps to arrange them.", assistantName: "Wingman",
  sections: [
    { id: "in-use", title: "In use", empty: "No apps here.", apps: [{ id: "feeld", name: "Feeld", url: "https://feeld.co", source: "Suggested by Wingman",
      assessment: { why: "It fits the people you want to meet.", watch: "The local pool may be smaller.", checked: true, source: "feeld.co" },
      fields: [
        { id: "name", label: "Display name", value: "Fictional Name", hint: "", language: "", proposal: "", conversation: [] },
        { id: "username", label: "Username", input: "text", value: "michael", hint: "", language: "", proposal: "", conversation: [] },
        { id: "handle", label: "Handle", value: "michael-vr", hint: "", language: "", proposal: "", conversation: [] },
        { id: "about", label: "About", input: "textarea", value: "English bio", hint: "", language: "English", proposal: "Deutscher Text", conversation: [] },
        { id: "hidden-bio", label: "Hidden bio", input: "textarea", value: "Private bio", hint: "", language: "English", proposal: "", conversation: [] },
      ], photoIds: ["photo-one", "photo-two"], formatAdvice: "Square crop suggested." }] },
    { id: "candidate", title: "Candidate apps", empty: "No candidates yet.", apps: [] },
    { id: "parked", title: "Parked", empty: "Nothing parked.", apps: [] },
  ],
  files: [
    { id: "photo-one", title: "Portrait", preview: "/photo-one", download: "/photo-one?download=1", actions: [], state: "" },
    { id: "photo-two", title: "Full length", preview: "/photo-two", download: "/photo-two?download=1", actions: [], state: "" },
  ],
  uploads: [{ kind: "photo", title: "Add photo", url: "/upload/photo" }],
  actions: { add: "app-add", move: "app-move", savePatch: "app-save-patch", remove: "app-remove", restore: "app-restore", talk: "app-talk", useText: "app-use-text" },
};

type Board = Omit<typeof part, "actions"> & {
  actions: Omit<typeof part.actions, "savePatch"> & { savePatch?: string };
};

function show(initial: Board = part) {
  vi.stubGlobal("crypto", webcrypto);
  const actLegacy = vi.fn().mockResolvedValue({ state: "done", message: "Wingman prepared a suggestion.", refresh: true });
  const api: Api = {
    actLegacy, act: vi.fn(), job: vi.fn(), observe: vi.fn(), stop: vi.fn(), answer: vi.fn(), upload: vi.fn().mockResolvedValue({ state: "done", message: "Photo added." }), save: vi.fn(), refresh: vi.fn(),
  };
  const board = (next: Board) => <AddonPart addon="wingman" part={next} api={api} listing={{ parts: [next] }} />;
  const { rerender } = render(board(initial));
  return { api, actLegacy, refresh: (next: Board) => rerender(board(next)) };
}

it("shows the three sections, handle-only movement and Wingman's score-free assessment", () => {
  show();
  expect(screen.getByRole("heading", { name: "In use" })).toBeDefined();
  expect(screen.getByRole("heading", { name: "Candidate apps" })).toBeDefined();
  expect(screen.getByRole("heading", { name: "Parked" })).toBeDefined();
  expect(screen.getAllByText("Drag apps to arrange them.")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Drag Feeld to arrange it" })).toBeDefined();
  expect(screen.queryByRole("button", { name: /move/i })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Wingman assessment of Feeld" }));
  expect(screen.getByText("Why Wingman suggests it")).toBeDefined();
  expect(screen.getByText("What may not fit")).toBeDefined();
  expect(screen.queryByText(/score/i)).toBeNull();
});

it("opens the normal side sheet with field-scoped talk, all photos selected and save disabled until a change", async () => {
  const { api, actLegacy } = show();
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = await screen.findByRole("dialog", undefined, WAIT);
  expect(within(sheet).getByRole("heading", { name: "Configure Feeld" })).toBeDefined();
  expect(within(sheet).getByRole("textbox", { name: "App name" })).toHaveProperty("value", "Feeld");
  expect(within(sheet).getByRole("textbox", { name: "Display name" })).toHaveProperty("value", "Fictional Name");
  const save = within(sheet).getByRole("button", { name: "Save Feeld" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  expect(within(sheet).getByRole("button", { name: "Deselect Portrait" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(sheet).getByRole("button", { name: "Deselect Full length" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(sheet).getByLabelText("Order 1")).toBeDefined();
  expect(within(sheet).getByLabelText("Order 2")).toBeDefined();
  expect(within(sheet).getByLabelText("Username").tagName).toBe("INPUT");
  expect(within(sheet).getByLabelText("Handle").tagName).toBe("INPUT");
  expect(within(sheet).getByLabelText("About").tagName).toBe("TEXTAREA");
  expect(within(sheet).getByRole("link", { name: "Download Portrait" }).getAttribute("href")).toBe("/photo-one?download=1");
  expect(within(sheet).getByRole("link", { name: "Download Full length" }).getAttribute("href")).toBe("/photo-two?download=1");

  fireEvent.click(within(sheet).getByRole("button", { name: "Talk with Wingman about About" }));
  expect(within(sheet).getByText("Only changing: About")).toBeDefined();
  fireEvent.change(within(sheet).getByLabelText("Message Wingman about About"), { target: { value: "Make it German" } });
  fireEvent.click(within(sheet).getByRole("button", { name: "Send message about About" }));
  await waitFor(() => expect(actLegacy).toHaveBeenCalledWith("apps", "app-talk", { app: "feeld", field: "about", message: "Make it German" }), WAIT);

  const photo = new File(["photo"], "new.png", { type: "image/png" });
  fireEvent.change(sheet.querySelector('input[type="file"]')!, { target: { files: [photo] } });
  expect(await within(sheet).findByText("Photo added.", undefined, WAIT)).toBeDefined();
  expect(api.upload).toHaveBeenCalledWith("/upload/photo", photo, { app: "feeld" });

  fireEvent.click(within(sheet).getByRole("button", { name: "Move Full length earlier" }));
  fireEvent.change(within(sheet).getByLabelText("Hidden bio"), { target: { value: "Changed private bio" } });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(actLegacy).toHaveBeenCalledWith("apps", "app-save-patch", {
    app: "feeld",
    fields: JSON.stringify({ "hidden-bio": "Changed private bio" }),
    photos: JSON.stringify(["photo-two", "photo-one"]),
    base: JSON.stringify({ "field:hidden-bio": createHash("sha256").update("Private bio").digest("hex"),
      photos: createHash("sha256").update('["photo-one","photo-two"]').digest("hex") }),
  }), WAIT);
  expect(await within(sheet).findByText("Saved for Feeld", undefined, WAIT)).toBeDefined();
  expect(save.disabled).toBe(true);
});

it("shows the values read-only when the add-on has no patch Save", async () => {
  const initial: Board = structuredClone(part);
  delete initial.actions.savePatch;
  const { actLegacy } = show(initial);
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
  expect(sheet.getByText("This add-on cannot save app changes from the notebook yet.")).toBeDefined();
  expect(sheet.queryByRole("button", { name: /^Save/ })).toBeNull();
  for (const label of ["App name", "Website", "Display name", "About"]) {
    const control = sheet.getByLabelText(label);
    expect(control).toHaveProperty("readOnly", true);
    fireEvent.change(control, { target: { value: "Changed" } });
  }
  expect(sheet.getByLabelText("About")).toHaveProperty("value", "English bio");
  expect(sheet.getByRole("button", { name: "Deselect Portrait" })).toHaveProperty("disabled", true);
  expect(sheet.getByRole("button", { name: "Move Full length earlier" })).toHaveProperty("disabled", true);
  fireEvent.click(sheet.getByRole("button", { name: "Talk with Wingman about About" }));
  expect(sheet.getByRole("button", { name: "Use this text" })).toHaveProperty("disabled", true);
  expect(actLegacy).not.toHaveBeenCalled();
});

it("follows a field conversation the add-on runs as a job and shows its answer", async () => {
  const { api, actLegacy } = show();
  actLegacy.mockResolvedValueOnce({ state: "working", message: "", job: "talk-1" });
  vi.mocked(api.job).mockResolvedValueOnce({ state: "done", message: "Wingman proposed a new About.", refresh: true });
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
  fireEvent.click(sheet.getByRole("button", { name: "Talk with Wingman about About" }));
  fireEvent.change(sheet.getByLabelText("Message Wingman about About"), { target: { value: "Shorter, please" } });
  fireEvent.click(sheet.getByRole("button", { name: "Send message about About" }));
  expect(sheet.getByRole("button", { name: "Send message about About" })).toHaveProperty("disabled", true);
  expect(await sheet.findByText("Wingman proposed a new About.", undefined, WAIT)).toBeDefined();
  expect(api.job).toHaveBeenCalledExactlyOnceWith("talk-1");
  expect(api.refresh).toHaveBeenCalledTimes(1);
  expect(sheet.queryByRole("alert")).toBeNull();
  expect(actLegacy).toHaveBeenCalledTimes(1);
});

it("adds an app with the exact name and URL", async () => {
  const { actLegacy } = show();
  fireEvent.change(screen.getByLabelText("App name"), { target: { value: "Joyclub" } });
  fireEvent.change(screen.getByLabelText("Website"), { target: { value: "https://www.joyclub.de" } });
  fireEvent.click(screen.getByRole("button", { name: "Add app" }));
  await waitFor(() => expect(actLegacy).toHaveBeenCalledWith("apps", "app-add", { name: "Joyclub", url: "https://www.joyclub.de" }), WAIT);
});

it("drops a withdrawn photo from the open editor and saves the remaining draft order", async () => {
  const initial = structuredClone(part);
  const extraPhoto = (id: string, title: string) => ({ ...part.files[0], id, title });
  initial.files.push(extraPhoto("photo-three", "Landscape"), extraPhoto("photo-four", "Outdoors"));
  initial.sections[0].apps[0].photoIds.push("photo-three");

  const { actLegacy, refresh } = show(initial);
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
  const button = (name: string) => sheet.getByRole("button", { name });
  fireEvent.click(button("Deselect Landscape"));
  fireEvent.click(button("Select Outdoors"));
  fireEvent.click(button("Move Outdoors earlier"));

  const refreshed = structuredClone(initial);
  refreshed.files.shift();
  refreshed.files.push(extraPhoto("photo-five", "New upload"));
  refreshed.sections[0].apps[0].photoIds = ["photo-two", "photo-three", "photo-five"];
  refresh(refreshed);

  expect(sheet.queryByRole("button", { name: "Deselect Portrait" })).toBeNull();
  expect(button("Select Landscape").getAttribute("aria-pressed")).toBe("false");
  fireEvent.change(sheet.getByRole("textbox", { name: "App name" }), { target: { value: "Updated Feeld" } });
  fireEvent.click(button("Save Updated Feeld"));

  await waitFor(() => expect(actLegacy).toHaveBeenCalledWith("apps", "app-save-patch", expect.objectContaining({
    name: "Updated Feeld",
    photos: JSON.stringify(["photo-four", "photo-two", "photo-five"]),
  })), WAIT);
  expect(await sheet.findByText("Saved for Updated Feeld", undefined, WAIT)).toBeDefined();
  expect(button("Move Outdoors earlier")).toHaveProperty("disabled", true);
  expect(button("Move New upload later")).toHaveProperty("disabled", true);
  expect(button("Save Updated Feeld")).toHaveProperty("disabled", true);
});

it("renames with a small payload on a large profile and follows refreshed text", async () => {
  const initial: Board = structuredClone(part);
  const fields = initial.sections[0].apps[0].fields;
  for (let index = 0; index < 10; index++) {
    fields.push({ ...fields[3], id: `long-${index}`, label: `Long field ${index}`, value: "x".repeat(8000) });
  }
  expect(new TextEncoder().encode(JSON.stringify(initial)).length).toBeGreaterThan(65536);
  const { actLegacy, refresh } = show(initial);
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
  const name = sheet.getByLabelText("App name");
  fireEvent.change(name, { target: { value: "My Feeld" } });

  const next = structuredClone(initial);
  next.sections[0].apps[0].fields[3].value = "New server bio";
  refresh(next);
  expect(name).toHaveProperty("value", "My Feeld");
  expect(sheet.getByLabelText("About")).toHaveProperty("value", "New server bio");
  fireEvent.click(sheet.getByRole("button", { name: "Save My Feeld" }));
  await waitFor(() => expect(actLegacy).toHaveBeenCalledExactlyOnceWith("apps", "app-save-patch", {
    app: "feeld", name: "My Feeld",
    base: JSON.stringify({ name: "c9475aaad637bfea4c702e294cc5abf55e60ac028c6f90a490c396d638d7feae" }),
  }), WAIT);
  expect(await sheet.findByText("Saved for My Feeld", undefined, WAIT)).toBeDefined();
});

it("pauses Save for overlapping edits and retains both values and other drafts", async () => {
  const { actLegacy, refresh } = show();
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
  const about = sheet.getByLabelText("About");
  fireEvent.change(about, { target: { value: "My bio" } });
  fireEvent.change(sheet.getByLabelText("Display name"), { target: { value: "" } });

  const next = structuredClone(part);
  next.sections[0].apps[0].fields[3].value = "Server bio";
  refresh(next);
  const conflict = within(sheet.getByRole("alert"));
  expect(conflict.getByText("Server bio")).toBeDefined();
  expect(conflict.getByText("My bio")).toBeDefined();
  expect(about).toHaveProperty("value", "My bio");
  const save = sheet.getByRole("button", { name: "Save Feeld" });
  expect(save).toHaveProperty("disabled", true);
  fireEvent.click(save);
  expect(actLegacy).not.toHaveBeenCalled();

  fireEvent.click(conflict.getByRole("button", { name: "Use current value" }));
  expect(about).toHaveProperty("value", "Server bio");
  expect(sheet.getByLabelText("Display name")).toHaveProperty("value", "");
  fireEvent.click(save);
  await waitFor(() => expect(actLegacy).toHaveBeenCalledExactlyOnceWith("apps", "app-save-patch", {
    app: "feeld", fields: JSON.stringify({ name: "" }),
    base: JSON.stringify({ "field:name": createHash("sha256").update("Fictional Name").digest("hex") }),
  }), WAIT);
});

it("hashes the raw rebased text and ordered photo baseline", async () => {
  const initial = structuredClone(part);
  const { actLegacy, refresh } = show(initial);
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
  fireEvent.change(sheet.getByLabelText("Website"), { target: { value: "" } });
  fireEvent.change(sheet.getByLabelText("About"), { target: { value: "My bio" } });
  fireEvent.click(sheet.getByRole("button", { name: "Move Full length earlier" }));

  const next = structuredClone(initial);
  next.sections[0].apps[0].fields[3].value = "  Café\nline two  ";
  refresh(next);
  const save = sheet.getByRole("button", { name: "Save Feeld" });
  expect(save).toHaveProperty("disabled", true);
  expect(actLegacy).not.toHaveBeenCalled();
  fireEvent.click(within(sheet.getByRole("alert")).getByRole("button", { name: "Keep my draft" }));
  fireEvent.click(save);
  await waitFor(() => expect(actLegacy).toHaveBeenCalledExactlyOnceWith("apps", "app-save-patch", {
    app: "feeld", url: "",
    fields: JSON.stringify({ about: "My bio" }),
    photos: JSON.stringify(["photo-two", "photo-one"]),
    base: JSON.stringify({
      url: "a3a0f32a668c4cc734d56493903d63b99db10daaa76c504cf1787963bf1829e5",
      "field:about": "9c59155b009bace803236f8e3cf2c79ea7a8d61cbfd05e6b2dd2403b9a84a1e9",
      photos: "224373bf898028f826cf3fac2bffe95b0e1e6baab16943dc77aa598231556102",
    }),
  }), WAIT);
});

it.each(["reorder", "deselect"] as const)("resolves a concurrent photo %s against the refreshed order", async change => {
  const initial = structuredClone(part);
  initial.files.push({ ...part.files[0], id: "photo-three", title: "Landscape" });
  const { actLegacy, refresh } = show(initial);
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
  const button = (name: string) => sheet.getByRole("button", { name });
  fireEvent.click(button("Select Landscape"));
  fireEvent.change(sheet.getByLabelText("App name"), { target: { value: "My Feeld" } });

  const next = structuredClone(initial);
  const reported = change === "reorder" ? ["photo-two", "photo-one"] : ["photo-two"];
  next.sections[0].apps[0].photoIds = reported;
  refresh(next);
  expect(button("Save My Feeld")).toHaveProperty("disabled", true);
  expect(sheet.getByText("Portrait, Full length, Landscape")).toBeDefined();
  expect(sheet.getByText(change === "reorder" ? "Full length, Portrait" : "Full length", { selector: "dd" })).toBeDefined();

  fireEvent.click(button(change === "reorder" ? "Keep my photo selection" : "Use current photos"));
  if (change === "deselect") {
    expect(button("Select Portrait")).toHaveProperty("disabled", false);
    expect(button("Select Landscape")).toHaveProperty("disabled", false);
  }
  fireEvent.click(button("Save My Feeld"));
  const base: Record<string, string> = { name: createHash("sha256").update("Feeld").digest("hex") };
  const photos = change === "reorder" ? { photos: JSON.stringify(["photo-one", "photo-two", "photo-three"]) } : {};
  if (change === "reorder") base.photos = createHash("sha256").update(JSON.stringify(reported)).digest("hex");
  await waitFor(() => expect(actLegacy).toHaveBeenCalledExactlyOnceWith("apps", "app-save-patch", {
    app: "feeld", name: "My Feeld", ...photos, base: JSON.stringify(base),
  }), WAIT);
  expect(await sheet.findByText("Saved for My Feeld", undefined, WAIT)).toBeDefined();
});

it("drops a withdrawn photo from the patch draft and hashes the remaining server order", async () => {
  const initial = structuredClone(part);
  initial.files.push({ ...part.files[0], id: "photo-three", title: "Landscape" });
  const { actLegacy, refresh } = show(initial);
  fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
  const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
  fireEvent.click(sheet.getByRole("button", { name: "Select Landscape" }));
  const next = structuredClone(initial);
  next.files.shift();
  next.sections[0].apps[0].photoIds = ["photo-two"];
  refresh(next);
  expect(sheet.queryByRole("button", { name: /Portrait/ })).toBeNull();
  fireEvent.click(sheet.getByRole("button", { name: "Save Feeld" }));
  await waitFor(() => expect(actLegacy).toHaveBeenCalledExactlyOnceWith("apps", "app-save-patch", {
    app: "feeld", photos: JSON.stringify(["photo-two", "photo-three"]),
    base: JSON.stringify({ photos: createHash("sha256").update('["photo-two"]').digest("hex") }),
  }), WAIT);
  expect(await sheet.findByText("Saved for Feeld", undefined, WAIT)).toBeDefined();
});

it.each(["refresh before response", "refresh after response", "failure"] as const)(
  "pauses text editing while Save is in flight (%s)", async outcome => {
    const initial = structuredClone(part);
    const { actLegacy, refresh } = show(initial);
    let finish!: (value: { state: string; message?: string }) => void;
    actLegacy.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Feeld" }));
    const sheet = within(await screen.findByRole("dialog", undefined, WAIT));
    const name = sheet.getByLabelText("App name");
    const website = sheet.getByLabelText("Website");
    const username = sheet.getByLabelText("Username");
    const about = sheet.getByLabelText("About");
    fireEvent.click(sheet.getByRole("button", { name: "Talk with Wingman about About" }));
    const useProposal = sheet.getByRole("button", { name: "Use this text" });
    const photo = sheet.getByRole("button", { name: "Deselect Portrait" });
    fireEvent.change(name, { target: { value: "my feeld" } });
    fireEvent.change(about, { target: { value: "My bio" } });
    const save = sheet.getByRole("button", { name: "Save my feeld" });
    fireEvent.click(save);
    await waitFor(() => expect(actLegacy).toHaveBeenCalledTimes(1), WAIT);
    for (const control of [name, website, username, about, useProposal, photo, save]) {
      expect(control).toHaveProperty("disabled", true);
    }
    fireEvent.click(useProposal);
    expect(actLegacy).toHaveBeenCalledTimes(1);
    expect(name).toHaveProperty("value", "my feeld");
    expect(about).toHaveProperty("value", "My bio");

    if (outcome === "failure") {
      finish({ state: "failed", message: "Save failed." });
      expect(await sheet.findByText("Save failed.", undefined, WAIT)).toBeDefined();
      expect(name).toHaveProperty("value", "my feeld");
      expect(about).toHaveProperty("value", "My bio");
      expect(save).toHaveProperty("disabled", false);
    } else {
      const next = structuredClone(initial);
      next.sections[0].apps[0].name = "My Feeld";
      next.sections[0].apps[0].fields[3].value = "My bio";
      if (outcome === "refresh before response") refresh(next);
      finish({ state: "done" });
      expect(await sheet.findByText("Saved for my feeld", undefined, WAIT)).toBeDefined();
      if (outcome === "refresh after response") {
        expect(name).toHaveProperty("value", "my feeld");
        refresh(next);
      }
      expect(name).toHaveProperty("value", "My Feeld");
      expect(about).toHaveProperty("value", "My bio");
      expect(sheet.queryByText(/Save is paused/)).toBeNull();
      expect(sheet.getByRole("button", { name: "Save My Feeld" })).toHaveProperty("disabled", true);
    }
    for (const control of [name, website, username, about, useProposal, photo]) {
      expect(control).toHaveProperty("disabled", false);
    }
  },
);
