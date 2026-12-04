import { READING_VOCAB_WORDS } from './data/readingVocab'
import { isDue, newSrs } from './srs'
import type { Word } from './types'

/** Bump when the baked list changes so new entries are inserted. Existing ids are left alone. */
export const READING_VOCAB_VERSION = '20251203-1260'
export const READING_VOCAB_KEY = 'sat-study:reading-vocab'
export const NEW_PER_DAY_KEY = 'sat-study:new-per-day'
/** New-card ids already admitted today, per flashcard pool. Stops the daily cap from refilling after each rating. */
export const NEW_INTRODUCED_KEY = 'sat-study:new-introduced'
export const PREFS_EVENT = 'sat-study-prefs'

export function readingVocabId(setCode: string, word: string): string {
  return `rv:${setCode}:${word}`
}

export function buildReadingVocabWords(now = Date.now()): Word[] {
  return READING_VOCAB_WORDS.map((entry, index) => ({
    id: readingVocabId(entry.setCode, entry.word),
    createdAt: now + index,
    word: entry.word,
    partOfSpeech: entry.pos,
    definition: entry.english,
    chinese: entry.chinese,
    example: '',
    notes: '',
    source: `${entry.setName} · ${entry.setCode}`,
    setCode: entry.setCode,
    setName: entry.setName,
    srs: newSrs(now),
    lapses: 0,
  }))
}

/**
 * Entries to insert.
 * `null` means this version is already installed: do not rewrite glosses or SRS,
 * and do not bring back words the user deleted.
 */
export function readingVocabMissing(existing: { id: string }[], storedVersion: string | null): Word[] | null {
  const installed = storedVersion === READING_VOCAB_VERSION && existing.some((word) => word.id.startsWith('rv:'))
  if (installed) return null
  const have = new Set(existing.map((word) => word.id))
  return buildReadingVocabWords().filter((word) => !have.has(word.id))
}

let workbookOrder: Map<string, number> | null = null

function workbookIndex(): Map<string, number> {
  workbookOrder ??= new Map(READING_VOCAB_WORDS.map((entry, index) => [readingVocabId(entry.setCode, entry.word), index]))
  return workbookOrder
}

/**
 * The whole reading list as one list, in workbook order. Hand-entered words (no setCode) are omitted.
 * `createdAt` is only insert time, so words added by a later list version would otherwise sort last.
 */
export function readingVocabList(words: Word[]): Word[] {
  return words.filter((word) => word.setCode).sort(documentOrder)
}

/** Workbook order first; words not in the workbook (hand-entered, old seed words) follow by insert time. */
export function documentOrder(a: Word, b: Word): number {
  const order = workbookIndex()
  const rank = (word: Word) => order.get(word.id) ?? Number.POSITIVE_INFINITY
  return rank(a) - rank(b) || a.createdAt - b.createdAt
}

/** 1-based position in the baked list. Fixed per word, so it does not shift when words are deleted or filtered. */
export function readingVocabNumber(id: string): number | undefined {
  const index = workbookIndex().get(id)
  return index === undefined ? undefined : index + 1
}

export const SELECTED_WORDS_KEY = 'sat-study:selected-words'
export const CARD_SCOPE_KEY = 'sat-study:card-scope'
export type CardScope = 'all' | 'selected'

export function readSelectedWords(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(SELECTED_WORDS_KEY) ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function writeSelectedWords(ids: string[]) {
  try {
    localStorage.setItem(SELECTED_WORDS_KEY, JSON.stringify(ids))
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(PREFS_EVENT))
}

export function readCardScope(): CardScope {
  try {
    return localStorage.getItem(CARD_SCOPE_KEY) === 'selected' ? 'selected' : 'all'
  } catch {
    return 'all'
  }
}

export function writeCardScope(scope: CardScope) {
  try {
    localStorage.setItem(CARD_SCOPE_KEY, scope)
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(PREFS_EVENT))
}

/**
 * Words flashcards draw from, and the key their daily new-card list is stored under.
 * Falls back to every word when nothing selected is still in the word list.
 */
export function cardPool(words: Word[], scope: CardScope, selectedIds: string[]): { key: CardScope; words: Word[] } {
  if (scope === 'selected') {
    const chosen = new Set(selectedIds)
    const picked = words.filter((word) => chosen.has(word.id))
    if (picked.length) return { key: 'selected', words: picked }
  }
  return { key: 'all', words }
}

export function readNewPerDay(): number {
  try {
    const raw = localStorage.getItem(NEW_PER_DAY_KEY)
    const n = Number(raw)
    // Number(null) is 0, so a missing key must not mean "0 new cards".
    if (raw !== null && raw !== '' && Number.isFinite(n) && n >= 0) return n
  } catch {
    /* private mode */
  }
  return 20
}

export function writeNewPerDay(n: number) {
  try {
    localStorage.setItem(NEW_PER_DAY_KEY, String(n))
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(PREFS_EVENT))
}

export function todayStamp() {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export function msUntilNextDay(now = Date.now()) {
  const next = new Date(now)
  next.setHours(24, 0, 1, 0)
  return Math.max(1000, next.getTime() - now)
}

interface IntroducedFile {
  day: string
  pools: Record<string, string[]>
}

function readIntroducedFile(): IntroducedFile {
  const today = todayStamp()
  try {
    const raw = localStorage.getItem(NEW_INTRODUCED_KEY)
    if (!raw) return { day: today, pools: {} }
    const parsed = JSON.parse(raw) as Partial<IntroducedFile>
    if (!parsed || parsed.day !== today || !parsed.pools || typeof parsed.pools !== 'object') return { day: today, pools: {} }
    return { day: today, pools: parsed.pools }
  } catch {
    return { day: today, pools: {} }
  }
}

export function readIntroduced(poolKey: string): string[] {
  const ids = readIntroducedFile().pools[poolKey]
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
}

export function writeIntroduced(poolKey: string, ids: string[]) {
  try {
    const file = readIntroducedFile()
    file.pools[poolKey] = ids
    localStorage.setItem(NEW_INTRODUCED_KEY, JSON.stringify(file))
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(PREFS_EVENT))
}

export function sameIds(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

/**
 * Due reviews, then today's new cards, each in workbook order (#1, #2, …).
 * `introducedIds` are the cards already admitted for this pool today. Rating one does not
 * free a slot, and neither does it leaving the pool (a changed selection, a deleted word):
 * ids outside `words` are kept and still count, so the cap cannot refill the same day.
 * A card marked Again (reps back to 0, lapses > 0) stays due on its 10-minute timer and
 * does not take a new-card slot.
 */
export function planReviewQueue(words: Word[], newPerDay: number, introducedIds: string[]): { queue: Word[]; introduced: string[] } {
  const cap = Math.max(0, newPerDay)
  const introduced = introducedIds
  const introducedSet = new Set(introduced)
  const slots = Math.max(0, cap - introduced.length)
  const extra = words
    .filter((word) => (word.lapses ?? 0) === 0 && word.srs.reps === 0 && isDue(word.srs) && !introducedSet.has(word.id))
    .sort(documentOrder)
    .slice(0, slots)
  const nextIntroduced = extra.length ? [...introduced, ...extra.map((word) => word.id)] : introduced
  const admitted = new Set(nextIntroduced)
  const again = words.filter((word) => (word.lapses ?? 0) > 0 && word.srs.reps === 0 && isDue(word.srs)).sort((a, b) => a.srs.due - b.srs.due)
  const reviews = words.filter((word) => word.srs.reps > 0 && isDue(word.srs)).sort(documentOrder)
  const fresh = words
    .filter((word) => (word.lapses ?? 0) === 0 && word.srs.reps === 0 && isDue(word.srs) && admitted.has(word.id))
    .sort(documentOrder)
  return { queue: [...again, ...reviews, ...fresh], introduced: nextIntroduced }
}
