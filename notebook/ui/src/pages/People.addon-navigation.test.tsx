// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { Link, MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AddonPart, type Api } from "@/components/addons/AddonParts";
import type { Person } from "@/hooks/usePeople";
import People from "./People";

const { changePerson, touch, device, mutation } = vi.hoisted(() => {
  const changePerson = vi.fn();
  return {
    changePerson, touch: vi.fn(), device: { stacked: false },
    mutation: () => ({ mutate: changePerson, isPending: false }),
  };
});

vi.mock("@/hooks/usePeople", () => ({
  usePeople: () => ({ data: [], total: 0 }),
  usePinnedPeople: () => ({ data: [] }),
  usePerson: (id: string) => ({ data: contacts.find(person => person.id === id) }),
  useCreatePerson: mutation, useDeletePerson: mutation, useToggleFavoritePerson: mutation,
  useUpdatePerson: mutation, useTouchPersonViewed: () => ({ mutate: touch }),
}));
vi.mock("@/hooks/useGroups", () => ({
  useGroups: () => ({ data: [] }), useCreateGroup: mutation, useUpdateGroup: mutation,
  useArchiveGroup: mutation, useRestoreGroup: mutation,
}));
vi.mock("@/hooks/useGroupMemberships", () => ({
  useAllMemberships: () => ({ data: [] }), useAddMembership: mutation, useRemoveMembership: mutation,
}));
vi.mock("@/hooks/use-mobile", () => ({
  useIsMobile: () => device.stacked, usePanesTogether: () => !device.stacked,
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: vi.fn(async () => ({ data: [], error: null })) },
}));
vi.mock("@/components/SEOHead", () => ({ SEOHead: () => null }));
vi.mock("@/components/people/PeopleTree", () => ({ PeopleTree: () => null }));
vi.mock("@/components/people/ContactProfileTab", () => ({ ContactProfileTab: () => null }));
vi.mock("@/components/people/MergePersonDialog", () => ({ MergePersonDialog: () => null }));
vi.mock("@/components/people/ConversationTab", () => ({ ConversationTab: () => null }));
vi.mock("@/components/people/ProfileHealthChip", () => ({ ProfileHealthChip: () => null }));
vi.mock("@/components/people/ContactTopicsPanel", () => ({ ContactTopicsPanel: () => null }));
vi.mock("@/components/people/PersonTimeline", () => ({ PersonTimeline: () => null }));
vi.mock("@/components/people/PersonDocuments", () => ({ PersonDocuments: () => null }));
vi.mock("@/components/people/PersonGroupsTab", () => ({ PersonGroupsTab: () => null }));
vi.mock("@/components/common/AiVisibilityButton", () => ({ AiVisibilityButton: () => null }));

const mara: Person = {
  id: "rec-1f2e3d", name: "Mara Klein", user_id: "owner", relationship: "dating",
  metadata: { wingman: { version: 1, id: "p-4a5b6c", app: "feeld", stage: "date-planned" } },
  app_mappings: { feeld: { display_name: "Starling" }, discord: { display_name: "mara.k" } },
  notes: null, tags: [], aliases: [], merged_into: null, is_favorite: false, last_viewed_at: null,
  created_at: "2026-12-01", updated_at: "2026-12-01",
};
const contacts: Person[] = [
  mara,
  { ...mara, id: "legacy", name: "Legacy Person", relationship: undefined, metadata: {}, app_mappings: {} },
  { ...mara, id: "no-wingman", name: "Another Date", metadata: {} },
  { ...mara, id: "friend", name: "A Friend", relationship: "friend" },
  { ...mara, id: "literal", name: "Literal App", metadata: { wingman: { app: "<b>source</b>" } } },
];
const addonPath = "/dashboard/addons/wingman/dates";
const maraPath = `/dashboard/people/${mara.id}`;
const note = "Feeld · date planned · your turn · <b>Café Nord</b>";
const api: Api = {
  actLegacy: vi.fn(), act: vi.fn(), job: vi.fn(), observe: vi.fn(), stop: vi.fn(),
  answer: vi.fn(), upload: vi.fn(), save: vi.fn(), refresh: vi.fn(),
};
const part = {
  kind: "people",
  people: [
    { id: mara.id, name: mara.name, note, open_tab: "conversation", app: "feeld" },
    { id: "legacy", name: "Legacy Person" },
    { id: "no-wingman", name: "Another Date", open_tab: "profile", app: "other" },
    { id: "friend", name: "A Friend", open_tab: "invalid" },
  ],
};

function PersonRoute() {
  const navigate = useNavigate();
  return <>
    <People />
    <Link to={`${maraPath}?tab=profile`}>Request Profile</Link>
    <Link to={`${maraPath}?tab=conversation`}>Request Conversation</Link>
    <Link to={`${maraPath}?tab=invalid`}>Request Invalid</Link>
    <button onClick={() => navigate(-1)}>Browser back</button>
    <button onClick={() => navigate(1)}>Browser forward</button>
  </>;
}

function view(path = addonPath) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={addonPath} element={<AddonPart part={part} api={api} addon="wingman" page="dates" listing={{}} />} />
          <Route path="/dashboard/people/:id" element={<PersonRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const link = (name: string) => screen.getByRole("link", { name });
const open = (name: string) => fireEvent.click(link(name));
const selected = (name: string) => expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
const switchTab = (name: string) => fireEvent.keyDown(screen.getByRole("tab", { name }), { key: "Enter" });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  device.stacked = false;
});

it.each([false, true])("opens the requested tab and returns to Dates (stacked: %s)", stacked => {
  device.stacked = stacked;
  view();
  const personLink = link(mara.name);
  expect(personLink).toHaveAttribute("href", `${maraPath}?tab=conversation`);
  const row = within(personLink.closest("li")!);
  const noteLine = row.getByText(note);
  expect(noteLine).toHaveAttribute("title", note);
  expect(noteLine.previousElementSibling).toContainElement(personLink);
  expect(noteLine.querySelector("b")).toBeNull();
  expect(row.getByText("feeld")).toBeVisible();
  expect(screen.queryByText("other")).toBeNull();

  fireEvent.click(personLink);
  selected("Conversation");
  const badges = within(screen.getByText("Wingman date").parentElement!);
  expect(badges.getAllByText("feeld")).toHaveLength(1);
  expect(badges.getByText("feeld").nextElementSibling).toBe(badges.getByText("discord"));
  expect(Boolean(screen.queryByRole("button", { name: "People" }))).toBe(stacked);
  switchTab("Profile");
  selected("Profile");
  expect(touch).toHaveBeenCalledExactlyOnceWith(mara.id);
  expect(changePerson).not.toHaveBeenCalled();
  expect(link("Back to add-on page")).toHaveAttribute("href", addonPath);
  open("Back to add-on page");
  expect(link(mara.name)).toBeVisible();
});

it.each([
  ["Legacy Person", "/dashboard/people/legacy"],
  ["Another Date", "/dashboard/people/no-wingman?tab=profile"],
  ["A Friend", "/dashboard/people/friend"],
])("opens %s on Profile without a Wingman badge", (name, href) => {
  view();
  expect(link(name)).toHaveAttribute("href", href);
  open(name);
  selected("Profile");
  expect(screen.queryByText("Wingman date")).toBeNull();
  expect(link("Back to add-on page")).toHaveAttribute("href", addonPath);
});

it("applies same-person address changes and browser history", () => {
  view(`${maraPath}?tab=conversation`);
  selected("Conversation");
  expect(screen.queryByRole("link", { name: "Back to add-on page" })).toBeNull();
  open("Request Profile");
  selected("Profile");
  open("Request Conversation");
  selected("Conversation");
  switchTab("Groups");
  selected("Groups");
  open("Request Conversation");
  selected("Conversation");
  open("Request Invalid");
  selected("Profile");
  fireEvent.click(screen.getByRole("button", { name: "Browser back" }));
  selected("Conversation");
  fireEvent.click(screen.getByRole("button", { name: "Browser forward" }));
  selected("Profile");
  switchTab("Groups");
  open("Request Invalid");
  selected("Groups");
});

it("displays tag-looking recorded app names as text", () => {
  view("/dashboard/people/literal");
  selected("Profile");
  expect(screen.queryByRole("link", { name: "Back to add-on page" })).toBeNull();
  const pill = screen.getByText("<b>source</b>");
  expect(pill).toBeVisible();
  expect(pill.querySelector("b")).toBeNull();
});
