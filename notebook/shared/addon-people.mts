import type { PersonDiscussion } from "./addon-wire.mjs";

export const PERSON_TABS = { profile: 'profile', conversation: 'conversation' } as const;
export type AddonPersonTab = (typeof PERSON_TABS)[keyof typeof PERSON_TABS];

export function addonPersonTab(value: unknown): AddonPersonTab | undefined {
  return Object.values(PERSON_TABS).find(tab => tab === value);
}

const isText = (value: unknown): value is string => typeof value === 'string';
export const isPeopleRecordId = (value: unknown): value is string => isText(value) && !!value.trim();

const isTab = (value: unknown): value is AddonPersonTab => addonPersonTab(value) !== undefined;
const isAppSlug = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);

const presentationFields = { note: isText, open_tab: isTab, app: isAppSlug };
type Guarded<T> = T extends (value: unknown) => value is infer Value ? Value : never;
type PersonPresentation = {
  [Key in keyof typeof presentationFields]?: Guarded<(typeof presentationFields)[Key]>;
};

export type { PersonDiscussion } from "./addon-wire.mjs";

export type ProjectedPersonRow = PersonPresentation & {
  id: string;
  name: string;
  discussions?: PersonDiscussion[];
};

export const peopleRowKeys = new Set([
  'id', 'name', 'discussions', 'person', 'stage', ...Object.keys(presentationFields),
]);

export function readPersonPresentation(row: Record<string, unknown>, line: (value: unknown) => string): PersonPresentation {
  const values = { ...row, note: line(row.note) };
  return Object.fromEntries(Object.entries(presentationFields)
    .filter(([key, valid]) => values[key] !== '' && valid(values[key]))
    .map(([key]) => [key, values[key]]));
}

export function validPersonPresentation(value: unknown): value is Omit<ProjectedPersonRow, 'discussions'> {
  if (!value || typeof value !== 'object') return false;
  const row: Record<string, unknown> = { ...value };
  return isPeopleRecordId(row.id) && isText(row.name) &&
    Object.entries(presentationFields).every(([key, valid]) => row[key] === undefined || valid(row[key]));
}

export function projectPersonRow(
  id: string, name: unknown, presentation: PersonPresentation, discussions: ProjectedPersonRow['discussions'],
): ProjectedPersonRow {
  return {
    ...presentation, id, name: isText(name) ? name : '',
    ...(discussions ? { discussions } : {}),
  };
}
