import { useEffect, useMemo, useRef, useState } from 'react'
import type { Rating, Word } from '../types'
import { isDue, previewInterval } from '../srs'
import { useI18n } from '../i18n'
import type { Messages } from '../messages'
import type { SrsState } from '../types'
import { groupVocabSets, msUntilNextDay, planReviewQueue, readCardSet, readIntroduced, readNewPerDay, sameIds, todayStamp, wordsForSet, writeCardSet, writeIntroduced, writeNewPerDay } from '../readingVocab'
import { useStore } from '../store'

const RATING_KEYS: { r: Rating; key: string }[] = [
  { r: 'again', key: '1' },
  { r: 'hard', key: '2' },
  { r: 'good', key: '3' },
  { r: 'easy', key: '4' },
]

type Mode = 'en-zh' | 'zh-en'

export function FlashcardsPage() {
  const { words, rateWord } = useStore()
  const { t } = useI18n()
  const sets = useMemo(() => groupVocabSets(words), [words])
  const [newPerDay, setNewPerDay] = useState(readNewPerDay)
  const [setCode, setSetCode] = useState(readCardSet)
  const [mode, setMode] = useState<Mode>('en-zh')
  const [cram, setCram] = useState(false)
  const [flipped, setFlipped] = useState(false)
  const [done, setDone] = useState(0)
  const [cramQueue, setCramQueue] = useState<string[]>([])

  const active = setCode !== 'all' && sets.some((set) => set.code === setCode) ? setCode : 'all'
  const activeSet = sets.find((set) => set.code === active)
  const pool = useMemo(() => wordsForSet(words, active), [words, active])
  const [introPool, setIntroPool] = useState(active)
  const [introDay, setIntroDay] = useState(todayStamp)
  const [introduced, setIntroduced] = useState(() => readIntroduced(active))
  const [retryTick, setRetryTick] = useState(0)
  const [pendingIds, setPendingIds] = useState<string[]>([])
  const [cramGen, setCramGen] = useState(0)
  const lockedRef = useRef(new Set<string>())
  const today = todayStamp()
  let introducedNow = introduced
  if (introDay !== today || introPool !== active) {
    introducedNow = readIntroduced(active)
    if (introDay !== today) setIntroDay(today)
    if (introPool !== active) setIntroPool(active)
    setIntroduced(introducedNow)
  }
  const plan = planReviewQueue(pool, newPerDay, introducedNow)
  if (!cram && introDay === today && introPool === active && !sameIds(plan.introduced, introduced)) setIntroduced(plan.introduced)

  const queue = cram ? cramQueue.map((id) => words.find((w) => w.id === id)).filter((w): w is Word => !!w) : plan.queue
  const [shownId, setShownId] = useState<string | null>(null)
  const stillPending = pendingIds.filter((id) => plan.queue.some((word) => word.id === id))
  if (stillPending.length !== pendingIds.length) setPendingIds(stillPending)
  const hidden = new Set(stillPending)
  const visible = cram ? queue : queue.filter((word) => !hidden.has(word.id))
  const held = !cram && shownId ? visible.find((word) => word.id === shownId) : undefined
  const card = held ?? visible[0] ?? null
  if ((card?.id ?? null) !== shownId) {
    setShownId(card?.id ?? null)
    setFlipped(false)
  }

  useEffect(() => {
    if (cram) return
    if (!sameIds(readIntroduced(active), introduced)) writeIntroduced(active, introduced)
  }, [active, introduced, cram])

  const queueIds = queue.map((word) => word.id).join('\n')
  useEffect(() => {
    if (cram) {
      lockedRef.current.clear()
      return
    }
    const queued = new Set(queueIds ? queueIds.split('\n') : [])
    for (const id of lockedRef.current) {
      if (!queued.has(id)) lockedRef.current.delete(id)
    }
  }, [cram, cramGen, queueIds])

  useEffect(() => {
    const refreshDay = () => {
      const stamp = todayStamp()
      if (stamp === introDay) return
      setIntroDay(stamp)
      setIntroduced(readIntroduced(active))
    }
    const timer = window.setTimeout(refreshDay, msUntilNextDay())
    window.addEventListener('focus', refreshDay)
    document.addEventListener('visibilitychange', refreshDay)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refreshDay)
      document.removeEventListener('visibilitychange', refreshDay)
    }
  }, [introDay, active])

  useEffect(() => {
    const nextDue = pool.reduce((soon, word) => ((word.lapses ?? 0) > 0 && word.srs.reps === 0 && !isDue(word.srs) ? Math.min(soon, word.srs.due) : soon), Number.POSITIVE_INFINITY)
    if (nextDue === Number.POSITIVE_INFINITY) return
    const timer = window.setTimeout(() => setRetryTick((n) => n + 1), Math.max(250, nextDue - Date.now() + 30))
    return () => window.clearTimeout(timer)
  }, [pool, retryTick])

  const freshInPool = pool.filter((w) => w.srs.reps === 0 && (w.lapses ?? 0) === 0).length
  const ratingLabel: Record<Rating, string> = { again: t.cards.again, hard: t.cards.hard, good: t.cards.good, easy: t.cards.easy }

  function selectSet(code: string) {
    writeCardSet(code)
    setSetCode(code)
    setCram(false)
    setCramQueue([])
    setFlipped(false)
    setDone(0)
  }

  async function rate(r: Rating) {
    if (!card || lockedRef.current.has(card.id)) return
    const id = card.id
    lockedRef.current.add(id)
    setFlipped(false)
    if (cram) {
      setCramQueue((q) => (r === 'again' ? [...q.slice(1), q[0]] : q.slice(1)))
      setCramGen((n) => n + 1)
      setDone((d) => d + 1)
      return
    }
    setPendingIds((ids) => (ids.includes(id) ? ids : [...ids, id]))
    try {
      await rateWord(id, r)
      setDone((d) => d + 1)
    } catch (err) {
      lockedRef.current.delete(id)
      setPendingIds((ids) => ids.filter((x) => x !== id))
      throw err
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return
      if (e.key === ' ') {
        e.preventDefault()
        setFlipped((f) => !f)
      } else if (flipped) {
        const hit = RATING_KEYS.find((x) => x.key === e.key)
        if (hit) rate(hit.r)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const subtitle = cram ? t.cards.cramLeft(queue.length) : activeSet ? t.cards.todaySet(activeSet.name, queue.length, done) : t.cards.today(queue.length, done)

  return (
    <div className="page narrow">
      <div className="page-head">
        <div>
          <h1>{t.cards.title}</h1>
          <p className="sub">{subtitle}</p>
        </div>
        <div className="row-gap">
          <div className="seg">
            <button className={mode === 'en-zh' ? 'on' : ''} onClick={() => setMode('en-zh')}>
              {t.cards.enZh}
            </button>
            <button className={mode === 'zh-en' ? 'on' : ''} onClick={() => setMode('zh-en')}>
              {t.cards.zhEn}
            </button>
          </div>
          <label className="check">
            {t.cards.newPerDay}
            <input
              type="number"
              className="num"
              min={0}
              value={newPerDay}
              onChange={(e) => {
                const v = Math.max(0, +e.target.value || 0)
                setNewPerDay(v)
                writeNewPerDay(v)
              }}
            />
          </label>
        </div>
      </div>

      {sets.length > 0 && (
        <div className="chips-select" role="group" aria-label={t.cards.setAria}>
          <button className={`chip-btn ${active === 'all' ? 'on' : ''}`} onClick={() => selectSet('all')}>
            {t.cards.allSets}
          </button>
          {sets.map((set) => (
            <button key={set.code} className={`chip-btn ${active === set.code ? 'on' : ''}`} title={set.code} onClick={() => selectSet(set.code)}>
              {set.name}
              <span className="count">{set.words.length}</span>
            </button>
          ))}
        </div>
      )}
      {freshInPool > newPerDay && !cram && (
        <p className="hint">{activeSet ? t.cards.moreNew(freshInPool, newPerDay) : t.cards.moreNewAll(freshInPool, newPerDay)}</p>
      )}

      {card ? (
        <>
          <div className={`flashcard ${flipped ? 'flipped' : ''}`} onClick={() => setFlipped((f) => !f)}>
            {(card.setName || card.setCode) && (
              <div className="fc-set">
                {card.setName}
                {card.setCode ? ` · ${card.setCode}` : ''}
              </div>
            )}
            {mode === 'en-zh' || flipped ? (
              <div className="fc-word">
                {card.word} {card.partOfSpeech && <span className="pos">{card.partOfSpeech}</span>}
              </div>
            ) : (
              <div className="fc-prompt">{card.chinese || card.definition || t.cards.noChinese}</div>
            )}
            {mode === 'zh-en' && !flipped && card.example && <div className="fc-example muted">{blankOut(card.example, card.word)}</div>}
            {flipped ? (
              <div className="fc-back">
                {card.chinese && <div className="fc-zh">{card.chinese}</div>}
                {card.definition && <div className="fc-def">{card.definition}</div>}
                {card.example && <div className="fc-example">“{card.example}”</div>}
                {card.notes && <div className="fc-notes">{card.notes}</div>}
              </div>
            ) : (
              <div className="fc-hint">{t.cards.flip}</div>
            )}
          </div>
          {flipped && (
            <div className="rating-row">
              {RATING_KEYS.map(({ r, key }) => (
                <button key={r} className={`rate-btn ${r}`} onClick={() => rate(r)}>
                  <b>{ratingLabel[r]}</b>
                  <span>{cram ? key : intervalText(card.srs, r, t)}</span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="card done-card">
          <h2>🎉 {cram ? t.cards.cramDone : t.cards.todayDone}</h2>
          <p className="sub">{pool.length === 0 ? t.cards.empty : t.cards.keepGoing}</p>
          {pool.length > 0 && (
            <button
              className="btn primary"
              onClick={() => {
                setCram(true)
                setCramQueue([...pool].sort(() => Math.random() - 0.5).map((w) => w.id))
              }}
            >
              {activeSet ? t.cards.cramSet(activeSet.name, pool.length) : t.cards.cramAll(pool.length)}
            </button>
          )}
        </div>
      )}
      {cram && (
        <button className="btn ghost" onClick={() => setCram(false)}>
          {t.cards.back}
        </button>
      )}
      <p className="hint center">{t.cards.shortcuts}</p>
    </div>
  )
}

function intervalText(s: SrsState, rating: Rating, t: Messages) {
  const iv = previewInterval(s, rating)
  return iv.unit === 'min' ? t.common.minutes(iv.n) : t.common.days(iv.n)
}

function blankOut(sentence: string, word: string) {
  const stem = word.slice(0, Math.max(3, word.length - 2))
  return sentence.replace(new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\w*`, 'gi'), '_____')
}
