export const PERSON_TABS = { profile: 'profile', conversation: 'conversation' } as const;
export type AddonPersonTab = (typeof PERSON_TABS)[keyof typeof PERSON_TABS];

export function addonPersonTab(value: unknown): AddonPersonTab | undefined {
  return Object.values(PERSON_TABS).find(tab => tab === value);
}

type PersonPresentation = { note?: string; open_tab?: AddonPersonTab; app?: string };

export type ProjectedPersonRow = PersonPresentation & {
  id: string;
  name: string;
  discussions?: { id: string; title: string; prompt: string }[];
};

export function isPersonAppSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

export function validPersonPresentation(value: unknown): value is Omit<ProjectedPersonRow, 'discussions'> {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string' && !!row.id.trim() && typeof row.name === 'string' &&
    (row.note === undefined || typeof row.note === 'string') &&
    (row.open_tab === undefined || addonPersonTab(row.open_tab) !== undefined) &&
    (row.app === undefined || isPersonAppSlug(row.app));
}

export function projectPersonRow(
  id: string, name: string, presentation: PersonPresentation, discussions: ProjectedPersonRow['discussions'],
): ProjectedPersonRow {
  const { note, open_tab, app } = presentation;
  return {
    id, name,
    ...(note ? { note } : {}),
    ...(open_tab ? { open_tab } : {}),
    ...(app ? { app } : {}),
    ...(discussions ? { discussions } : {}),
  };
}
