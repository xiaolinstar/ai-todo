import { fetchMe } from './api';
import { combineDateTimeToMillis, splitIsoDateTime } from './format';

const STORAGE_PREFIX = 'contentPrefs:v1:';

export type ContactSortMode = 'smart' | 'name' | 'company';

export interface CalendarContentPrefs {
  defaultHasEnd: boolean;
  defaultDurationMinutes: 30 | 60 | 90;
  selectTodayOnOpen: boolean;
}

export interface ContactsContentPrefs {
  sortMode: ContactSortMode;
  showHandleInList: boolean;
}

export interface RemindersContentPrefs {
  showTagsInList: boolean;
}

export interface ContentPrefs {
  calendar: CalendarContentPrefs;
  contacts: ContactsContentPrefs;
  reminders: RemindersContentPrefs;
}

const DEFAULT_PREFS: ContentPrefs = {
  calendar: {
    defaultHasEnd: true,
    defaultDurationMinutes: 60,
    selectTodayOnOpen: true,
  },
  contacts: {
    sortMode: 'smart',
    showHandleInList: false,
  },
  reminders: {
    showTagsInList: true,
  },
};

let cachedUserId = '';

function storageKey(userId: string): string {
  return `${STORAGE_PREFIX}${userId || 'guest'}`;
}

function normalizePrefs(raw: Partial<ContentPrefs> | null): ContentPrefs {
  const calendar = { ...DEFAULT_PREFS.calendar, ...raw?.calendar };
  const duration = calendar.defaultDurationMinutes;
  if (duration !== 30 && duration !== 60 && duration !== 90) {
    calendar.defaultDurationMinutes = 60;
  }
  const contacts = { ...DEFAULT_PREFS.contacts, ...raw?.contacts };
  if (
    contacts.sortMode !== 'smart' &&
    contacts.sortMode !== 'name' &&
    contacts.sortMode !== 'company'
  ) {
    contacts.sortMode = 'smart';
  }
  const reminders = { ...DEFAULT_PREFS.reminders, ...raw?.reminders };
  return { calendar, contacts, reminders };
}

export function readContentPrefsSync(userId?: string): ContentPrefs {
  const id = userId || cachedUserId || 'guest';
  try {
    const stored = wx.getStorageSync(storageKey(id));
    if (stored && typeof stored === 'object') {
      return normalizePrefs(stored as Partial<ContentPrefs>);
    }
  } catch {
    // ignore
  }
  return normalizePrefs(null);
}

export function writeContentPrefs(prefs: ContentPrefs, userId?: string): void {
  const id = userId || cachedUserId || 'guest';
  wx.setStorageSync(storageKey(id), prefs);
}

export function loadContentPrefs(): Promise<ContentPrefs> {
  return fetchMe()
    .then((response) => {
      if (response.ok && response.data?.user.id) {
        cachedUserId = response.data.user.id;
      }
      return readContentPrefsSync(cachedUserId);
    })
    .catch(() => readContentPrefsSync(cachedUserId));
}

export function saveContentPrefs(patch: {
  calendar?: Partial<CalendarContentPrefs>;
  contacts?: Partial<ContactsContentPrefs>;
  reminders?: Partial<RemindersContentPrefs>;
}): Promise<ContentPrefs> {
  return loadContentPrefs().then((current) => {
    const next = normalizePrefs({
      calendar: { ...current.calendar, ...patch.calendar },
      contacts: { ...current.contacts, ...patch.contacts },
      reminders: { ...current.reminders, ...patch.reminders },
    });
    writeContentPrefs(next, cachedUserId);
    return next;
  });
}

export function sortContacts<
  T extends {
    id: string;
    displayName: string;
    handle: string;
    primaryEmail?: string;
    primaryPhone?: string;
    company?: string;
    title?: string;
  },
>(items: T[], mode: ContactSortMode): T[] {
  const copy = [...items];
  if (mode === 'name') {
    copy.sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-CN'));
    return copy;
  }
  if (mode === 'smart') {
    copy.sort((a, b) => {
      const scoreDelta = contactCompletenessScore(b) - contactCompletenessScore(a);
      if (scoreDelta !== 0) return scoreDelta;
      return a.displayName.localeCompare(b.displayName, 'zh-CN');
    });
    return copy;
  }
  if (mode === 'company') {
    copy.sort((a, b) => {
      const aCompany = (a.company || '').trim();
      const bCompany = (b.company || '').trim();
      if (aCompany && !bCompany) return -1;
      if (!aCompany && bCompany) return 1;
      const companyDelta = aCompany.localeCompare(bCompany, 'zh-CN');
      if (companyDelta !== 0) return companyDelta;
      return a.displayName.localeCompare(b.displayName, 'zh-CN');
    });
    return copy;
  }
  return copy;
}

function contactCompletenessScore(item: {
  primaryEmail?: string;
  primaryPhone?: string;
  company?: string;
  title?: string;
}): number {
  let score = 0;
  if (item.primaryEmail) score += 4;
  if (item.primaryPhone) score += 3;
  if (item.company) score += 2;
  if (item.title) score += 1;
  return score;
}

export function buildContactSubtitle(
  item: {
    handle: string;
    primaryEmail?: string;
    primaryPhone?: string;
    company?: string;
    title?: string;
  },
  _prefs: ContactsContentPrefs,
): string {
  return item.primaryEmail || '';
}

export function uniqueContactCompanies<T extends { company?: string }>(items: T[]): string[] {
  return uniqueTrimmedValues(items.map((item) => item.company));
}

export function uniqueContactTitles<T extends { title?: string }>(items: T[]): string[] {
  return uniqueTrimmedValues(items.map((item) => item.title));
}

function uniqueTrimmedValues(values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    const trimmed = (value || '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(trimmed);
  }
  output.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return output;
}

export function applyDefaultEventEnd(
  startDate: string,
  startTime: string,
  durationMinutes: number,
  timeZone?: string,
): { hasEnd: boolean; endDate: string; endTime: string } {
  const startMs = combineDateTimeToMillis(startDate, startTime, timeZone);
  const endMs = startMs + durationMinutes * 60 * 1000;
  const end = splitIsoDateTime(new Date(endMs).toISOString(), timeZone);
  return {
    hasEnd: true,
    endDate: end.date,
    endTime: end.time,
  };
}
