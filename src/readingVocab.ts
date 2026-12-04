import { READING_VOCAB_SETS, READING_VOCAB_WORDS } from './data/readingVocab'
import { isDue, newSrs } from './srs'
import type { Word } from './types'

/** Bump when the baked list changes so new entries are inserted. Existing ids are left alone. */
export const READING_VOCAB_VERSION = '20251203-1260'
export const READING_VOCAB_KEY = 'sat-study:reading-vocab'
export const CARD_SET_KEY = 'sat-study:card-set'
export const NEW_PER_DAY_KEY = 'sat-study:new-per-day'
/** New-card ids already admitted today, per set. Stops the daily cap from refilling after each rating. */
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

export interface VocabSetGroup {
  code: string
  name: string
  words: Word[]
}

/** Reading-vocab sets in workbook order. Hand-entered words (no setCode) are omitted. */
export function groupVocabSets(words: Word[]): VocabSetGroup[] {
  const byCode = new Map<string, Word[]>()
  for (const word of words) {
    if (!word.setCode) continue
    const list = byCode.get(word.setCode) ?? []
    list.push(word)
    byCode.set(word.setCode, list)
  }
  const known = new Set(READING_VOCAB_SETS.map((set) => set.code))
  const groups: VocabSetGroup[] = []
  for (const set of READING_VOCAB_SETS) {
    const list = byCode.get(set.code)
    if (!list?.length) continue
    groups.push({ code: set.code, name: set.name, words: list.slice().sort((a, b) => a.createdAt - b.createdAt) })
  }
  for (const [code, list] of byCode) {
    if (known.has(code)) continue
    groups.push({
      code,
      name: list.find((word) => word.setName)?.setName || code,
      words: list.slice().sort((a, b) => a.createdAt - b.createdAt),
    })
  }
  return groups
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

export function readCardSet(): string {
  try {
    return localStorage.getItem(CARD_SET_KEY) || 'all'
  } catch {
    return 'all'
  }
}

export function writeCardSet(code: string) {
  try {
    localStorage.setItem(CARD_SET_KEY, code)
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

export function wordsForSet(words: Word[], setCode: string): Word[] {
  if (!setCode || setCode === 'all') return words
  return words.filter((word) => word.setCode === setCode)
}

/**
 * Due reviews, then today's new cards.
 * `introducedIds` are the unseen cards already admitted for this set today. Rating one
 * does not free a slot. A card marked Again (reps back to 0, lapses > 0) stays due on
 * its 10-minute timer and does not take a new-card slot.
 */
export function planReviewQueue(words: Word[], newPerDay: number, introducedIds: string[]): { queue: Word[]; introduced: string[] } {
  const cap = Math.max(0, newPerDay)
  const known = new Set(words.map((word) => word.id))
  const introduced = introducedIds.filter((id) => known.has(id))
  const introducedSet = new Set(introduced)
  const slots = Math.max(0, cap - introduced.length)
  const extra = words
    .filter((word) => (word.lapses ?? 0) === 0 && word.srs.reps === 0 && isDue(word.srs) && !introducedSet.has(word.id))
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, slots)
  const nextIntroduced = extra.length ? [...introduced, ...extra.map((word) => word.id)] : introduced
  const admitted = new Set(nextIntroduced)
  const again = words.filter((word) => (word.lapses ?? 0) > 0 && word.srs.reps === 0 && isDue(word.srs)).sort((a, b) => a.srs.due - b.srs.due)
  const reviews = words.filter((word) => word.srs.reps > 0 && isDue(word.srs)).sort((a, b) => a.srs.due - b.srs.due)
  const fresh = words
    .filter((word) => (word.lapses ?? 0) === 0 && word.srs.reps === 0 && isDue(word.srs) && admitted.has(word.id))
    .sort((a, b) => a.createdAt - b.createdAt)
  return { queue: [...again, ...reviews, ...fresh], introduced: nextIntroduced }
}
