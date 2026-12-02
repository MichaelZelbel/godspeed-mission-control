// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WAIT } from "@/test/wait-limits";
import { AddonPart, type Api } from "./AddonParts";

afterEach(cleanup);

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
  actions: { add: "app-add", move: "app-move", save: "app-save", remove: "app-remove", restore: "app-restore", talk: "app-talk", useText: "app-use-text" },
};

function show(initial = part) {
  const actLegacy = vi.fn().mockResolvedValue({ state: "done", message: "Wingman prepared a suggestion.", refresh: true });
  const api: Api = {
    actLegacy, act: vi.fn(), job: vi.fn(), observe: vi.fn(), stop: vi.fn(), answer: vi.fn(), upload: vi.fn().mockResolvedValue({ state: "done", message: "Photo added." }), save: vi.fn(), refresh: vi.fn(),
  };
  const board = (next: typeof part) => <AddonPart addon="wingman" part={next} api={api} listing={{ parts: [next] }} />;
  const { rerender } = render(board(initial));
  return { api, actLegacy, refresh: (next: typeof part) => rerender(board(next)) };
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
  await waitFor(() => expect(actLegacy).toHaveBeenCalledWith("apps", "app-save", {
    app: "feeld", name: "Feeld", url: "https://feeld.co",
    fields: JSON.stringify({ name: "Fictional Name", username: "michael", handle: "michael-vr", about: "English bio", "hidden-bio": "Changed private bio" }),
    photos: JSON.stringify(["photo-two", "photo-one"]),
  }), WAIT);
  expect(await within(sheet).findByText("Saved for Feeld", undefined, WAIT)).toBeDefined();
  expect(save.disabled).toBe(true);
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

  await waitFor(() => expect(actLegacy).toHaveBeenCalledWith("apps", "app-save", expect.objectContaining({
    name: "Updated Feeld",
    photos: JSON.stringify(["photo-four", "photo-two", "photo-five"]),
  })), WAIT);
  expect(await sheet.findByText("Saved for Updated Feeld", undefined, WAIT)).toBeDefined();
  expect(button("Move Outdoors earlier")).toHaveProperty("disabled", true);
  expect(button("Move New upload later")).toHaveProperty("disabled", true);
  expect(button("Save Updated Feeld")).toHaveProperty("disabled", true);
});
