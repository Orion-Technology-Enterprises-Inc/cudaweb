/**
 * The LinkdOut profile, as both tabs that edit it understand it.
 *
 * There are two places a person edits this — the LinkdOut tab, where they are
 * describing themselves to the people they pool machines with, and the Profile
 * tab, which is where anyone looks for their own account details. Both write
 * the same record through the same endpoint, so the rules about how a field is
 * read and what a comma means live here rather than being written twice and
 * drifting apart.
 *
 * The split mirrors `split_entries` in cudawebalpha/linkdout-backend/app/store.py.
 * The service is authoritative — it canonicalises what it stores — and this
 * copy exists so the UI can show the entries as they will be saved while
 * somebody is still typing, rather than after a round trip.
 */

export const MAX_ENTRY_CHARS = 200;
export const MAX_ENTRIES = 50;

/** The four fields, in the order they are shown, and how each is laid out. */
export const PROFILE_FIELDS = [
  {
    key: 'org_role',
    label: 'Organization Role',
    rows: 1,
    hint: 'Head of Research, Advisor'
  },
  {
    key: 'skills',
    label: 'Skills',
    rows: 1,
    hint: 'Data Science, Computational Science, CUDA'
  },
  {
    key: 'education',
    label: 'Education',
    rows: 3,
    // Each entry reads as a phrase, so the comma is free to do its one job.
    // "BSc Physics at Rice University" is one degree; a comma inside it would
    // be read as two, which is what the placeholder is there to prevent.
    hint: 'BSc Physics at Rice University, MSc Computer Science at UT Austin'
  },
  {
    key: 'work_history',
    label: 'Work History',
    rows: 3,
    hint: 'Staff Engineer at Acme, Research Engineer at Globex'
  }
];

export const PROFILE_FIELD_KEYS = PROFILE_FIELDS.map((field) => field.key);

/**
 * What both tabs tell people about the comma, in the same words.
 *
 * The placeholders stop helping the moment somebody types, and the comma rule
 * is the one thing about this form that is not self-evident - so it is said in
 * text that stays on screen, and said once so the two tabs cannot disagree.
 */
export const ENTRY_GUIDANCE =
  'Separate entries with a comma — “Data Science, Computational Science” is two ' +
  'skills. Keep each entry to one phrase: write “BSc Physics at Rice University” rather ' +
  'than “BSc Physics, Rice University”, which would be read as two.';

export const EMPTY_ENTRIES = Object.fromEntries(PROFILE_FIELD_KEYS.map((key) => [key, []]));

/**
 * The separate entries somebody meant by what they typed.
 *
 * A comma separates entries, the way it does everywhere else people fill in
 * skills: "Data Science, Computational Science" is two skills, not one string
 * with punctuation in it. Duplicates collapse case-insensitively, so listing
 * a skill twice does not put it on screen twice.
 */
export function splitEntries(value) {
  const raw = Array.isArray(value) ? value.join('\n') : String(value ?? '');
  const seen = new Map();
  for (const piece of raw.split(/[,;\n]/)) {
    const entry = piece.trim().replace(/\s+/g, ' ').slice(0, MAX_ENTRY_CHARS);
    if (entry && !seen.has(entry.toLowerCase())) seen.set(entry.toLowerCase(), entry);
    if (seen.size >= MAX_ENTRIES) break;
  }
  return [...seen.values()];
}

/** Entries as one editable line — what a text box is filled with. */
export function joinEntries(value) {
  return splitEntries(value).join(', ');
}

/** A profile response as `{ field: 'a, b' }`, ready for the text boxes. */
export function entriesToText(profile) {
  return Object.fromEntries(
    PROFILE_FIELD_KEYS.map((key) => [key, joinEntries(profile?.[key])])
  );
}

/** The half of a profile response other people are actually shown. */
export function confirmedEntries(profile) {
  return Object.fromEntries(
    PROFILE_FIELD_KEYS.map((key) => [key, splitEntries(profile?.confirmed?.[key])])
  );
}

export function hasAnyEntries(entries) {
  return PROFILE_FIELD_KEYS.some((key) => (entries?.[key] || []).length > 0);
}

/** The renderer holds the token; every LinkdOut call forwards it. */
function authToken() {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem('auth_token') || localStorage.getItem('token') || '';
  } catch (_) {
    return '';
  }
}

/** Read this account's profile, or write it. Both tabs use this one path. */
export async function fetchProfile() {
  return linkdout('profile');
}

export async function saveProfile(text) {
  // Sent as entries rather than as the typed line: the service splits either,
  // but sending what will be stored means the box and the record cannot
  // disagree about where an entry ended.
  const body = Object.fromEntries(
    PROFILE_FIELD_KEYS.map((key) => [key, splitEntries(text?.[key])])
  );
  return linkdout('profile', { method: 'PUT', body });
}

async function linkdout(path, { method = 'GET', body } = {}) {
  const token = authToken();
  const res = await fetch(`/api/linkdout/${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
