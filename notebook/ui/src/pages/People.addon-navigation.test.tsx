// @vitest-environment jsdom
import { dehydrate, hydrate, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { WAIT } from "@/test/wait-limits";
import { Link, MemoryRouter, Route, Routes, parsePath, useLocation, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AddonPart, type Api, type Part } from "@/components/addons/AddonParts";
import type { Person } from "@/hooks/usePeople";
import People from "./People";

const { changePerson, touch, device, mutation, readDetail } = vi.hoisted(() => {
  const changePerson = vi.fn();
  return {
    changePerson, readDetail: vi.fn(), touch: vi.fn(), device: { stacked: false },
    mutation: () => ({ mutate: changePerson, isPending: false }),
  };
});

vi.mock("@/hooks/usePeople", async (original) => ({
  ...await original<typeof import("@/hooks/usePeople")>(),
  usePeople: () => ({ data: [], total: 0 }),
  usePinnedPeople: () => ({ data: [] }),
  useCreatePerson: mutation, useDeletePerson: mutation, useToggleFavoritePerson: mutation,
  useUpdatePerson: mutation,
}));
vi.mock("@/hooks/usePeopleSync", () => ({ usePeopleSync: () => ({ triggerPeopleSync: vi.fn() }) }));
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
  supabase: {
    rpc: vi.fn(async () => ({ data: [], error: null })),
    from: (table: string) => ({
      update: (values: unknown) => ({ eq: (field: string, id: string) => touch(table, values, field, id) }),
      select(selection: string) {
        let id: string;
        const query = {
          eq: (key: string, value: string) => { if (key === "id") id = value; return query; },
          is: () => query,
          abortSignal: () => query,
          maybeSingle: () => readDetail(id, selection),
        };
        return query;
      },
    }),
  },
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
const contacts: (Omit<Person, "app_mappings"> & { app_mappings: unknown })[] = [
  mara,
  { ...mara, id: "nameless", name: "" },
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
const part: Part = {
  kind: "people",
  people: [
    { id: mara.id, name: mara.name, note, open_tab: "conversation", app: "feeld" },
    { id: "legacy", name: "Legacy Person" },
    { id: "nameless", name: "", open_tab: "conversation" },
    { id: "no-wingman", name: "Another Date", open_tab: "profile", app: "other" },
    { id: "friend", name: "A Friend" },
  ],
};

function readProjectedContact(id: string, selection: string) {
  const person = contacts.find(row => row.id === id);
  return Promise.resolve({
    data: person ? Object.fromEntries(Object.entries(person)
      .filter(([column]) => selection.split(",").map(value => value.trim()).includes(column))) : null,
    error: null,
  });
}

function PersonRoute() {
  const navigate = useNavigate();
  return <>
    <People />
    <output aria-label="Current address">{useLocation().pathname}{useLocation().search}</output>
    <Link to={`${maraPath}?tab=profile`}>Request Profile</Link>
    <Link to={`${maraPath}?tab=conversation`}>Request Conversation</Link>
    <Link to={`${maraPath}?tab=invalid`}>Request Invalid</Link>
    <button onClick={() => navigate(-1)}>Browser back</button>
    <button onClick={() => navigate(1)}>Browser forward</button>
  </>;
}

function GuidedDatesRoute() {
  const { pathname, search, hash } = useLocation();
  return <>
    <output aria-label="Dates address">{pathname}{search}{hash}</output>
    <AddonPart part={part} api={api} addon="wingman" page="dates" listing={{}} />
  </>;
}

function view(path = addonPath, { cachedBeforeUpgrade = false, fromAddon = false } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } });
  if (cachedBeforeUpgrade) {
    const { relationship: _relationship, ...oldDetail } = mara;
    const previousClient = new QueryClient();
    previousClient.setQueryData(["contacts", "owner", "person", mara.id], oldDetail);
    hydrate(client, dehydrate(previousClient));
  }
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[{
        ...parsePath(path),
        state: fromAddon ? { fromAddon: { addon: "wingman", page: "dates" } } : undefined,
      }]}>
        <Routes>
          <Route path={addonPath} element={<GuidedDatesRoute />} />
          <Route path="/dashboard/people/:id?" element={<PersonRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const link = (name: string) => screen.getByRole("link", { name });
const open = (name: string) => fireEvent.click(link(name));
const selected = (name: string) => expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true");
const switchTab = (name: string) => fireEvent.keyDown(screen.getByRole("tab", { name }), { key: "Enter" });

beforeEach(() => {
  readDetail.mockImplementation(readProjectedContact);
  touch.mockResolvedValue({ error: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  readDetail.mockReset();
  device.stacked = false;
});

it.each([false, true])("opens the requested tab and returns to Dates (stacked: %s)", async stacked => {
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
  await screen.findByText("Wingman date", undefined, WAIT);
  selected("Conversation");
  const badges = within(screen.getByText("Wingman date").parentElement!);
  expect(badges.getAllByText("feeld")).toHaveLength(1);
  expect(badges.getByText("feeld").nextElementSibling).toBe(badges.getByText("discord"));
  expect(Boolean(screen.queryByRole("button", { name: "People" }))).toBe(stacked);
  switchTab("Profile");
  selected("Profile");
  expect(changePerson).not.toHaveBeenCalled();
  expect(link("Back to add-on page")).toHaveAttribute("href", addonPath);
  open("Back to add-on page");
  expect(link(mara.name)).toBeVisible();
});

it("returns to the guided Dates address and section", async () => {
  const guidedAddress = `${addonPath}?guide=1#addon-part-dates`;
  view(guidedAddress);
  open(mara.name);
  await screen.findByText("Wingman date", undefined, WAIT);
  selected("Conversation");
  expect(link("Back to add-on page")).toHaveAttribute("href", guidedAddress);
  open("Back to add-on page");
  expect(screen.getByLabelText("Dates address")).toHaveTextContent(guidedAddress);
});

it.each([
  ["Legacy Person", "/dashboard/people/legacy"],
  ["Another Date", "/dashboard/people/no-wingman?tab=profile"],
  ["A Friend", "/dashboard/people/friend"],
])("opens %s on Profile without a Wingman badge", async (name, href) => {
  view();
  expect(link(name)).toHaveAttribute("href", href);
  open(name);
  await screen.findByRole("tab", { name: "Profile" }, WAIT);
  selected("Profile");
  expect(screen.queryByText("Wingman date")).toBeNull();
  expect(link("Back to add-on page")).toHaveAttribute("href", addonPath);
});

it("applies same-person address changes and browser history", async () => {
  view(`${maraPath}?tab=conversation`);
  await screen.findByRole("tab", { name: "Conversation" }, WAIT);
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

it("displays tag-looking recorded app names as text", async () => {
  view("/dashboard/people/literal");
  await screen.findByText("Wingman date", undefined, WAIT);
  selected("Profile");
  expect(screen.queryByRole("link", { name: "Back to add-on page" })).toBeNull();
  const pill = screen.getByText("<b>source</b>");
  expect(pill).toBeVisible();
  expect(pill.querySelector("b")).toBeNull();
});

it.each(["pending", "failed", "missing"])("keeps the add-on return during a %s lookup", async outcome => {
  device.stacked = true;
  readDetail.mockImplementation(outcome === "pending"
    ? () => new Promise(() => {})
    : async () => ({ data: null, error: outcome === "failed" ? new Error("Offline") : null }));
  view();
  open(mara.name);
  await screen.findByText({
    pending: "Loading person...", failed: "Could not load this person.", missing: "Person not found",
  }[outcome], { exact: false }, WAIT);
  if (outcome === "failed") {
    readDetail.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  }
  expect(link("Back to add-on page")).toHaveAttribute("href", addonPath);
  open("Back to add-on page");
  expect(link(mara.name)).toBeVisible();
});

it.each([
  ["/dashboard/people", "conversation", "Conversation"],
  [maraPath, "conversation", "Conversation"],
  ["/dashboard/people", "profile", "Profile"],
  [maraPath, "profile", "Profile"],
])("canonicalizes %s with an explicit %s tab", async (path, tab, label) => {
  view(`${path}?contact=${mara.id}&tab=${tab}`, { fromAddon: true });
  await screen.findByRole("tab", { name: label }, WAIT);
  selected(label);
  expect(screen.getByLabelText("Current address").textContent).toBe(`${maraPath}?tab=${tab}`);
  expect(link("Back to add-on page")).toHaveAttribute("href", addonPath);
});

it("updates Recent for a linked contact loaded only through the detail query", async () => {
  view();
  open(mara.name);
  await screen.findByText("Wingman date", undefined, WAIT);
  await waitFor(() => expect(touch).toHaveBeenCalledExactlyOnceWith(
    "contacts", { last_viewed_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/) }, "id", mara.id,
  ), WAIT);
});

it("refreshes a fresh pre-upgrade detail projection before displaying the Wingman badge", async () => {
  view(maraPath, { cachedBeforeUpgrade: true });
  expect(await screen.findByText("Wingman date", undefined, WAIT)).toBeVisible();
  expect(readDetail).toHaveBeenCalledWith(mara.id, expect.stringMatching(/relationship/));
});

it.each(["discord", ["discord"]].map(app_mappings => ({ app_mappings })))(
  "ignores malformed stored app mappings ($app_mappings)", async ({ app_mappings }) => {
    readDetail.mockImplementation(async (id, selection) => {
      const result = await readProjectedContact(id, selection);
      return { ...result, data: { ...result.data, app_mappings } };
    });
    view(maraPath);
    const badges = within((await screen.findByText("Wingman date", undefined, WAIT)).parentElement!);
    expect(badges.getByText("feeld")).toBeVisible();
    expect(badges.queryByText(/^\d+$/)).toBeNull();
  },
);

it("opens Conversation from a labelled nameless contact", async () => {
  view();
  expect(link("Unnamed person")).toHaveAttribute("href", "/dashboard/people/nameless?tab=conversation");
  open("Unnamed person");
  await screen.findByRole("tab", { name: "Conversation" }, WAIT);
  selected("Conversation");
});
