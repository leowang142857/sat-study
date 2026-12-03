import { READING_VOCAB_SETS, READING_VOCAB_WORDS } from './data/readingVocab'
import { isDue, newSrs } from './srs'
import type { Word } from './types'

/** Bump when the baked list changes so new entries are inserted. Existing ids are left alone. */
export const READING_VOCAB_VERSION = '20251203-1260'
export const READING_VOCAB_KEY = 'sat-study:reading-vocab'
export const CARD_SET_KEY = 'sat-study:card-set'
export const NEW_PER_DAY_KEY = 'sat-study:new-per-day'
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
}

export function wordsForSet(words: Word[], setCode: string): Word[] {
  if (!setCode || setCode === 'all') return words
  return words.filter((word) => word.setCode === setCode)
}

/** Due reviews, then new cards up to the daily cap, oldest first. */
export function reviewQueue(words: Word[], newPerDay: number): Word[] {
  const reviews = words.filter((word) => word.srs.reps > 0 && isDue(word.srs)).sort((a, b) => a.srs.due - b.srs.due)
  const fresh = words
    .filter((word) => word.srs.reps === 0 && isDue(word.srs))
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, Math.max(0, newPerDay))
  return [...reviews, ...fresh]
}
