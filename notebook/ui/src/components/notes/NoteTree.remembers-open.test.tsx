// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import "@testing-library/jest-dom/vitest";

// Opening Favorites in the notes tree, going to People and coming back used to show
// Favorites closed again. The tree now opens the way it was left.

vi.mock("@/hooks/useNotes", () => ({
  useDuplicateNote: () => ({ mutateAsync: vi.fn() }),
  useUpdateNote: () => ({ mutateAsync: vi.fn(), mutate: vi.fn() }),
}));
vi.stubGlobal("matchMedia", (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

const { NoteTree } = await import("./NoteTree");

const noop = () => {};
const note = (id: string, title: string, is_favorite: boolean): any => ({
  id, title, content: "", folder_path: "", is_favorite, is_pinned: false, is_trashed: false,
  created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z",
});
const notes = [note("n-fav", "Starred plan", true), note("n-other", "Plain note", false)];
const tree = () => render(
  <MemoryRouter>
    <NoteTree notes={notes} folderPaths={[]} selectedId={null} activeFolderPath={null} onSelectNote={noop}
      onSelectFolder={noop} onCreateNoteInFolder={noop} onCreateFolderInFolder={noop} onMoveNote={noop} />
  </MemoryRouter>,
);
// The favorite shows once under All Notes; a second time once Favorites is open.
const timesShown = () => screen.queryAllByText("Starred plan").length;

describe("the notes tree", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("keeps Favorites open after leaving the page and coming back", () => {
    const first = tree();
    expect(timesShown()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /Favorites/ }));
    expect(timesShown()).toBe(2);
    first.unmount();

    tree();
    expect(timesShown()).toBe(2);
  });

  it("keeps Favorites closed again once it was closed", () => {
    const first = tree();
    fireEvent.click(screen.getByRole("button", { name: /Favorites/ }));
    fireEvent.click(screen.getByRole("button", { name: /Favorites/ }));
    first.unmount();

    tree();
    expect(timesShown()).toBe(1);
  });
});
