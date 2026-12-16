// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { CollectionItemsTree, type CollectionItemsTreeProps } from "./CollectionItemsTree";

// A collection's tree opens the way it was left in that collection, and a refresh of the
// items does not reopen a folder the person closed around the open item.

const noop = () => {};
const items = [{ id: "i1", title: "Item one", folder_id: "f1" }];
const folders = [{ id: "f1", name: "Folder one", parent_folder_id: null }];
const tree = (more: Partial<CollectionItemsTreeProps> = {}) => (
  <CollectionItemsTree
    collectionId="c1" items={items} folders={folders} selectedItemId={null} searchQuery=""
    onSelectItem={noop} onToggleFavorite={noop} onCreateFolder={noop} onRenameFolder={noop}
    onDeleteFolder={noop} onReparentFolder={noop} onMoveItemToFolder={noop} onCreateItem={noop}
    onDuplicateItem={noop} onDeleteItem={noop} {...more}
  />
);
const itemShown = () => screen.queryAllByText("Item one").length;
const stored = (id: string) => window.localStorage.getItem(`godspeed:tree-open:collection:${id}`);

describe("a collection's tree", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it("remembers its open folders for each collection apart", () => {
    const view = render(tree());
    expect(itemShown()).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /Folder one/ }));
    expect(itemShown()).toBe(1);
    expect(JSON.parse(stored("c1")!)).toContain("folder:f1");

    view.rerender(tree({ collectionId: "c2" }));
    expect(itemShown()).toBe(0);
    expect(stored("c2")).toBeNull();

    view.rerender(tree({ collectionId: "c1" }));
    expect(itemShown()).toBe(1);
  });

  it("keeps a closed folder closed when the items refresh while an item in it is open", () => {
    const view = render(tree({ selectedItemId: "i1" }));
    expect(itemShown()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /Folder one/ }));
    expect(itemShown()).toBe(0);

    view.rerender(tree({ selectedItemId: "i1", items: items.map((item) => ({ ...item })) }));
    expect(itemShown()).toBe(0);
  });

  it("still opens the folder of an item opened later", () => {
    const view = render(tree());
    expect(itemShown()).toBe(0);
    view.rerender(tree({ selectedItemId: "i1" }));
    expect(itemShown()).toBe(1);
  });
});
