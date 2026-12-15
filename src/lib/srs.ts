// Spanish between sets. Spaced repetition (Leitner boxes) decides WHICH word comes up;
// the question changes each time so it isn't rote: the word shows up in different
// sentences, and the task moves between "what does it mean", fill-in-the-blank,
// "what does the sentence mean" and "say it in Spanish". Every few cards a short
// story (written by Claude, stored for offline) gives real reading practice.
import { BASE_DECK, SAME_USE } from '../data/spanish';
import type { CardProgress, Context, SpanishCard, SpanishState, Story } from './types';
import { addDays, isoDate, shuffle } from './util';

const MIN = 60_000;
const DAY = 86_400_000;
/** Wait before a card is due again, by box (index = box). */
export const INTERVALS = [0, 2 * MIN, 15 * MIN, 1 * DAY, 3 * DAY, 7 * DAY, 16 * DAY, 35 * DAY];
export const MAX_BOX = INTERVALS.length - 1;
/**
 * Boxes 1–2 are the learning steps (minutes apart). From box 3 on, a word is learned: it
 * comes back after days, and no longer counts toward the words being learned at once.
 */
export const LEARNED_BOX = 3;
/** Never more than this many words in the learning steps at once. */
export const MAX_LEARNING = 12;
/** New words come one at a time: at least this many other cards between two new ones (when there are other cards to show). */
export const NEW_WORD_GAP = 2;
/** Cards seen in the last few turns aren't picked again if anything else will do. */
export const RECENT_SPREAD = 3;

export type Mode = 'word' | 'cloze' | 'sentence' | 'reverse';

export interface Question {
  card: SpanishCard;
  mode: Mode;
  /** The big line on the card. */
  prompt: string;
  promptLang: 'es' | 'en';
  /** Part of the prompt to emphasise (word mode) or blank out (cloze). */
  highlight: [string, string, string] | null;
  /** Smaller supporting line under the prompt (English meaning in cloze mode). */
  support: string | null;
  question: string;
  options: string[];
  optionsLang: 'es' | 'en';
  answerIndex: number;
  explain: string;
  /** The sentence used this time, with its English. */
  context: Context;
}

export const allCards = (sp: SpanishState): SpanishCard[] => [...BASE_DECK, ...sp.extraCards];
/** Cards that can still come up (everything but skipped ones). */
export const activeCards = (sp: SpanishState): SpanishCard[] => allCards(sp).filter((c) => !sp.progress[c.id]?.skipped);
/** "Confident" sends a word to this box: learned, next check in a week. */
export const CONFIDENT_BOX = 5;

export function recentAccuracy(sp: SpanishState): number | null {
  const r = sp.recent.slice(-20);
  if (r.length < 6) return null;
  return r.filter(Boolean).length / r.length;
}

/** How many words can be in the learning steps at once — more when you're getting them right. */
export function learningCap(sp: SpanishState): number {
  const acc = recentAccuracy(sp);
  if (acc === null) return 6;
  if (acc >= 0.85) return 10;
  if (acc >= 0.65) return 8;
  return 4;
}

export function stats(sp: SpanishState, now = Date.now()) {
  const ids = new Set(allCards(sp).map((c) => c.id));
  const all = Object.entries(sp.progress).filter(([id]) => ids.has(id)).map(([, p]) => p);
  const skipped = all.filter((p) => p.skipped).length;
  const entries = all.filter((p) => !p.skipped);
  const learning = entries.filter((p) => p.box >= 1 && p.box < LEARNED_BOX).length;
  const learned = entries.filter((p) => p.box >= LEARNED_BOX).length;
  const due = entries.filter((p) => p.box >= 1 && p.due <= now).length;
  const mastered = entries.filter((p) => p.box >= 5).length;
  const seen = entries.filter((p) => p.box >= 1).length;
  const total = activeCards(sp).length;
  const unseen = allCards(sp).filter((c) => !sp.progress[c.id]).length;
  const storiesWaiting = sp.stories.filter((s) => !s.seenAt).length;
  return { learning, learned, due, mastered, seen, unseen, total, skipped, storiesWaiting, level: 1 + Math.floor(mastered / 25) };
}

/**
 * Which card next:
 * 1. a card that's due (not one of the last few shown);
 * 2. a new word, while fewer than the cap are in the learning steps. Learned words (box 3+,
 *    back in days) don't count, so they never hold up new words;
 * 3. otherwise extra practice on the words still being learned, spread out so no two cards
 *    ping-pong; learned words only if there's nothing else.
 * `practice` is the Spanish tab: a session there can bring in a few more new words at once,
 * as long as recent answers are mostly right.
 * `recent` is the ids shown most recently (newest last).
 */
export function pickCard(sp: SpanishState, now = Date.now(), recent: string | string[] = [], practice = false): SpanishCard | null {
  const cards = activeCards(sp);
  const byId = new Map(cards.map((c) => [c.id, c]));
  const shown = (Array.isArray(recent) ? recent : [recent]).filter(Boolean);
  const seen = Object.entries(sp.progress).filter(([id, p]) => p.box >= 1 && byId.has(id));
  // With only a handful of words so far, a shorter gap, so a new word can be practised again soon.
  const avoid = new Set(shown.slice(-Math.max(1, Math.min(RECENT_SPREAD, seen.length - 1))));
  const fresh = cards.filter((c) => !sp.progress[c.id]).sort((a, b) => a.level - b.level);
  // One new word at a time: if one was just introduced (seen once, in the last couple of cards),
  // show something else first, as long as there is something else to show.
  const justIntroduced = shown.slice(-NEW_WORD_GAP).some((id) => sp.progress[id]?.seen === 1);
  const somethingElse = seen.some(([id]) => !avoid.has(id));
  const waitForNew = justIntroduced && somethingElse;
  // Next new word: lowest level first, preferring a different topic from the cards just shown,
  // so similar words (taxi, colectivo, camión) don't arrive back to back.
  const nextFresh = () => {
    const lvl = fresh[0].level;
    const recentCats = new Set(shown.slice(-4).map((id) => byId.get(id)?.cat));
    return fresh.find((c) => c.level === lvl && !recentCats.has(c.cat)) ?? fresh[0];
  };

  const due = seen.filter(([, p]) => p.due <= now).sort((a, b) => a[1].due - b[1].due);
  const dueOk = due.filter(([id]) => !avoid.has(id));
  if (dueOk.length) return byId.get(dueOk[0][0])!;

  const learning = seen.filter(([, p]) => p.box < LEARNED_BOX);
  const acc = recentAccuracy(sp);
  const cap = Math.min(MAX_LEARNING, learningCap(sp) + (practice && (acc === null || acc >= 0.65) ? 3 : 0));
  if (fresh.length && learning.length < cap && !waitForNew) return nextFresh();

  // Only recently shown cards are due: show one anyway rather than nothing.
  if (due.length) return byId.get(due[0][0])!;

  // Nothing due: extra practice on the words being learned, the one waiting longest first.
  const byLast = (a: [string, CardProgress], b: [string, CardProgress]) => a[1].last - b[1].last;
  const drill = learning.filter(([id]) => !avoid.has(id)).sort(byLast);
  if (drill.length) return byId.get(drill[0][0])!;
  const anySeen = seen.filter(([id]) => !avoid.has(id)).sort(byLast);
  if (anySeen.length) return byId.get(anySeen[0][0])!;
  return (fresh.length ? nextFresh() : null) ?? cards.find((c) => !avoid.has(c.id)) ?? cards[0] ?? null;
}

/** New words start with meaning; later reviews rotate through harder, more varied tasks. */
export function modeFor(p: CardProgress | undefined): Mode {
  const box = p?.box ?? 0;
  const n = p?.seen ?? 0;
  if (box <= 1) return 'word';
  if (box === 2) return n % 2 === 0 ? 'cloze' : 'word';
  if (box <= 4) return (['cloze', 'sentence', 'word'] as const)[n % 3];
  return (['reverse', 'cloze', 'sentence'] as const)[n % 3];
}

const PUNCT = /[¿?¡!]/g;
export const stripArticle = (w: string) => w.replace(/^(el|la|los|las|un|una)\s+/i, '').replace(PUNCT, '').trim();

/** Find a whole word/phrase inside a sentence (so "ya" doesn't match "playa"). */
export function findHighlight(sentence: string, word: string): [string, string, string] | null {
  const tries = [...new Set([word.replace(PUNCT, '').trim(), stripArticle(word)])].filter(Boolean);
  for (const t of tries) {
    const esc = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(^|[^\\p{L}])(${esc})(?=[^\\p{L}]|$)`, 'iu').exec(sentence);
    if (m) {
      const start = m.index + m[1].length;
      return [sentence.slice(0, start), sentence.slice(start, start + m[2].length), sentence.slice(start + m[2].length)];
    }
  }
  return null;
}

/** Every sentence available for a card: its own, others in the deck that use the word, and Claude's. */
export function contextsFor(card: SpanishCard, sp: SpanishState): Context[] {
  const out: Context[] = [{ es: card.es, en: card.sentenceEn }];
  for (const c of allCards(sp)) {
    if (c.id === card.id || out.some((o) => o.es === c.es)) continue;
    if (findHighlight(c.es, card.word)) out.push({ es: c.es, en: c.sentenceEn });
  }
  for (const c of sp.contexts[card.id] ?? []) if (!out.some((o) => o.es === c.es)) out.push(c);
  return out;
}

const meaningParts = (en: string) =>
  en
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .split(/,|\/|;|\bor\b/)
    .map((p) => p.replace(/[¿?¡!.]/g, '').replace(/^(the|a|an|to)\s+/, '').trim())
    .filter(Boolean);
/** "excuse me" and "excuse me (passing)", "the ticket" and "the entrance, the ticket". */
const meaningsOverlap = (a: string, b: string) => meaningParts(a).some((x) => meaningParts(b).includes(x));
const USE_GROUP = new Map(SAME_USE.flatMap((g, i) => g.map((w) => [w.toLowerCase(), i] as const)));
const sameUse = (a: string, b: string) => {
  const g = USE_GROUP.get(a.toLowerCase());
  return g !== undefined && g === USE_GROUP.get(b.toLowerCase());
};

/**
 * Wrong answers. Never the right answer itself (a borrowed sentence can belong to another
 * card), never a card that means the same thing (el cuarto / la habitación), never twice.
 */
function distractors(card: SpanishCard, pool: SpanishCard[], get: (c: SpanishCard) => string, n: number, rand: () => number, correct: string): string[] {
  const norm = (x: string) => x.toLowerCase().replace(/[¿?¡!.,]/g, '').trim();
  const right = norm(correct);
  const sameMeaning = (c: SpanishCard) => norm(c.en) === norm(card.en) || meaningsOverlap(c.en, card.en) || sameUse(c.word, card.word);
  const others = pool.filter((c) => c.id !== card.id && !sameMeaning(c));
  const sameCat = shuffle(others.filter((c) => c.cat === card.cat), rand);
  const rest = shuffle(others.filter((c) => c.cat !== card.cat), rand);
  const out: string[] = [];
  for (const c of [...sameCat, ...rest]) {
    const v = get(c);
    if (!v || norm(v) === right || out.some((o) => norm(o) === norm(v))) continue;
    out.push(v);
    if (out.length === n) break;
  }
  return out;
}

/**
 * The English hint under a fill-in-the-blank must not contain the Spanish answer
 * (loanwords like "colectivo" or "cenote" often stay Spanish in English). Swap it for the meaning.
 */
export function maskAnswer(en: string, card: SpanishCard): string {
  const bare = stripArticle(card.word);
  if (!bare) return en;
  const meaning = card.en.replace(/^(the|a|an|to)\s+/i, '');
  if (meaning.toLowerCase() === bare.toLowerCase()) return en; // same word in both languages (taxi, tortilla)
  const esc = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return en.replace(new RegExp(`(^|[^\\p{L}])(${esc})s?(?=[^\\p{L}]|$)`, 'giu'), (m: string, pre: string, word: string, offset: number) => {
    // A capitalized word mid-sentence is a name (Playa del Carmen): leave it.
    const start = offset + pre.length;
    if (start > 0 && word.charAt(0) !== word.charAt(0).toLowerCase()) return m;
    const plural = m.length > pre.length + word.length ? 's' : '';
    const out = (start === 0 ? meaning.charAt(0).toUpperCase() + meaning.slice(1) : meaning) + plural;
    return `${pre}${out}`;
  });
}

export function buildQuestion(
  card: SpanishCard,
  mode: Mode,
  pool: SpanishCard[],
  rand: () => number = Math.random,
  context: Context = { es: card.es, en: card.sentenceEn }
): Question {
  const hook = card.hook ? ` ${card.hook}` : '';
  let correct: string;
  let others: string[];
  let q: Omit<Question, 'options' | 'answerIndex'>;
  const hl = findHighlight(context.es, card.word);

  if (mode === 'cloze' && hl) {
    // Use the form the sentence actually has (with or without article), and match the distractors to it.
    const bare = hl[1].toLowerCase() === stripArticle(card.word).toLowerCase();
    const form = (c: SpanishCard) => (bare ? stripArticle(c.word) : c.word.replace(PUNCT, ''));
    const capital = hl[1].charAt(0) !== hl[1].charAt(0).toLowerCase();
    const matchCase = (s: string) => (capital ? s.charAt(0).toUpperCase() + s.slice(1) : s);
    correct = hl[1];
    others = distractors(card, pool, form, 3, rand, correct).map(matchCase);
    q = {
      card, mode, prompt: context.es, promptLang: 'es', highlight: hl, support: maskAnswer(context.en, card),
      question: 'Which word fills the blank?', optionsLang: 'es', context,
      explain: `${card.word} = ${card.en}${/[.?!]$/.test(card.en) ? '' : '.'}${hook}`
    };
  } else if (mode === 'sentence') {
    // English never keeps the Spanish word (colectivo → shared van), or it gives the answer away.
    correct = maskAnswer(context.en, card);
    others = distractors(card, pool, (c) => maskAnswer(maskAnswer(c.sentenceEn, c), card), 3, rand, correct);
    q = {
      card, mode, prompt: context.es, promptLang: 'es', highlight: null, support: null,
      question: 'What does this sentence mean?', optionsLang: 'en', context,
      explain: `${card.word} = ${card.en}${/[.?!]$/.test(card.en) ? '' : '.'}${hook}`
    };
  } else if (mode === 'reverse') {
    correct = card.word;
    others = distractors(card, pool, (c) => c.word, 3, rand, correct);
    q = {
      card, mode, prompt: maskAnswer(context.en, card), promptLang: 'en', highlight: null, support: null,
      question: `Which word means “${card.en}”?`, optionsLang: 'es', context,
      explain: `“${context.es}”${hook}`
    };
  } else {
    correct = card.en;
    others = distractors(card, pool, (c) => c.en, 3, rand, correct);
    q = {
      card, mode: 'word', prompt: context.es, promptLang: 'es', highlight: hl, support: null,
      question: `What does “${card.word}” mean?`, optionsLang: 'en', context,
      explain: `${card.word} = ${card.en}${/[.?!]$/.test(card.en) ? '' : '.'} “${context.es}” means “${maskAnswer(context.en, card)}”.${hook}`
    };
  }
  const options = shuffle([correct, ...others], rand);
  return { ...q, options, answerIndex: options.indexOf(correct) };
}

export function nextQuestion(sp: SpanishState, now = Date.now(), recent: string | string[] = [], rand: () => number = Math.random, practice = false): Question | null {
  const card = pickCard(sp, now, recent, practice);
  if (!card) return null;
  const p = sp.progress[card.id];
  const ctxs = contextsFor(card, sp);
  // First time: the card's own sentence. After that, rotate so it's a different sentence each review.
  const context = !p || p.seen === 0 ? ctxs[0] : ctxs[p.seen % ctxs.length];
  return buildQuestion(card, modeFor(p), allCards(sp), rand, context);
}

/** Counts one answered card or story toward today (keeps the last 90 days). */
function countDay(sp: SpanishState, now: number): Record<string, number> {
  const today = isoDate(new Date(now));
  const cutoff = isoDate(addDays(new Date(now), -90));
  const kept = Object.fromEntries(Object.entries(sp.daily ?? {}).filter(([d]) => d >= cutoff));
  return { ...kept, [today]: (kept[today] ?? 0) + 1 };
}

export const todayCount = (sp: SpanishState, now = Date.now()) => sp.daily?.[isoDate(new Date(now))] ?? 0;

/** Days in a row with any practice, counting today if done, else up to yesterday. */
export function streak(sp: SpanishState, now = Date.now()): number {
  const d = sp.daily ?? {};
  let day = new Date(now);
  if (!d[isoDate(day)]) day = addDays(day, -1);
  let n = 0;
  while (d[isoDate(day)]) {
    n++;
    day = addDays(day, -1);
  }
  return n;
}

/**
 * Record an answer. A right answer after peeking at the hint keeps the card
 * where it is instead of moving it up. So does a right answer before the card
 * was due (extra practice): it doesn't jump ahead, but a miss still sends it back.
 */
export function answer(sp: SpanishState, cardId: string, correct: boolean, now = Date.now(), hinted = false): SpanishState {
  const prev = sp.progress[cardId] ?? { box: 0, due: now, seen: 0, correct: 0, last: 0 };
  // Early = before it was due. In the learning steps (minutes apart), half the wait is enough;
  // a learned word (days apart) has to wait until it's due to move up.
  const waited = now - (prev.due - INTERVALS[prev.box]);
  const early = prev.box >= 1 && prev.due > now && !(prev.box < LEARNED_BOX && waited >= INTERVALS[prev.box] / 2);
  const box = !correct ? 1 : hinted || early ? Math.max(1, prev.box) : Math.min(MAX_BOX, Math.max(1, prev.box + 1));
  const next: CardProgress = {
    box,
    due: correct && early ? prev.due : now + INTERVALS[box],
    seen: prev.seen + 1,
    correct: prev.correct + (correct && !hinted ? 1 : 0),
    last: now
  };
  return {
    ...sp,
    progress: { ...sp.progress, [cardId]: next },
    recent: [...sp.recent, correct && !hinted].slice(-30),
    daily: countDay(sp, now)
  };
}

// ───────── Confident / Skip ─────────

/** "I'm pretty sure I know this one": counts as learned, and it's checked again in about a week. */
export function markConfident(sp: SpanishState, cardId: string, now = Date.now()): SpanishState {
  const prev = sp.progress[cardId] ?? { box: 0, due: now, seen: 0, correct: 0, last: now };
  const box = Math.min(MAX_BOX, Math.max(CONFIDENT_BOX, prev.box));
  return { ...sp, progress: { ...sp.progress, [cardId]: { ...prev, box, due: now + INTERVALS[box], skipped: undefined } } };
}

/** "Skip": already known or not wanted. Never shown again; `false` brings it back where it was. */
export function setSkipped(sp: SpanishState, cardId: string, skipped = true, now = Date.now()): SpanishState {
  const prev = sp.progress[cardId] ?? { box: 0, due: now, seen: 0, correct: 0, last: 0 };
  const next = { ...prev, skipped: skipped || undefined, due: skipped ? prev.due : Math.min(prev.due, now) };
  return { ...sp, progress: { ...sp.progress, [cardId]: next } };
}

export const skippedCards = (sp: SpanishState): SpanishCard[] => allCards(sp).filter((c) => sp.progress[c.id]?.skipped);

// ───────── how a word is doing, in words ─────────

const inWords = (ms: number): string => {
  if (ms <= 3 * MIN) return 'in a couple of minutes';
  if (ms < 50 * MIN) return `in about ${Math.round(ms / MIN / 5) * 5 || 5} min`;
  if (ms < 20 * 3600_000) return `in about ${Math.round(ms / 3600_000)} h`;
  const days = Math.round(ms / DAY);
  return days <= 1 ? 'tomorrow' : `in ${days} days`;
};

export interface WordProgress {
  /** Box after the answer: 1–2 learning steps, 3+ learned (up to MAX_BOX). */
  box: number;
  tone: 'new' | 'up' | 'learned' | 'same' | 'reset';
  text: string;
}

/** What just happened to this word, for the line under the card. */
export function wordProgress(before: CardProgress | undefined, after: CardProgress, correct: boolean, now = Date.now(), hinted = false): WordProgress {
  const when = inWords(after.due - now);
  const toGo = LEARNED_BOX - after.box;
  const steps = toGo === 1 ? '1 more right answer to learn it' : `${toGo} more right answers to learn it`;
  if (!correct)
    return { box: after.box, tone: 'reset', text: before?.box ? `Back to the start. It comes back ${when}.` : `New word. It comes back ${when}.` };
  if (!before || before.box === 0) return { box: after.box, tone: 'new', text: `New word: ${steps}. Next ${when}.` };
  if (after.box > before.box) {
    if (after.box === LEARNED_BOX) return { box: after.box, tone: 'learned', text: `Learned! Next review ${when}.` };
    if (after.box > LEARNED_BOX) return { box: after.box, tone: 'learned', text: `Stronger. Next review ${when}.` };
    return { box: after.box, tone: 'up', text: `Learning: ${steps}. Next ${when}.` };
  }
  if (hinted) return { box: after.box, tone: 'same', text: `Right with the hint, so it stays at this step. Next ${when}.` };
  return { box: after.box, tone: 'same', text: `Right! It's ahead of schedule, so it stays at this step. Next ${when}.` };
}

// ───────── stories ─────────

export const nextStory = (sp: SpanishState): Story | null => sp.stories.find((s) => !s.seenAt) ?? null;

export function markStory(sp: SpanishState, id: string, correct: boolean, now = Date.now()): SpanishState {
  return {
    ...sp,
    stories: sp.stories.map((s) => (s.id === id ? { ...s, seenAt: new Date(now).toISOString(), correct } : s)).slice(-40),
    daily: countDay(sp, now)
  };
}

// ───────── validating what Claude writes ─────────

const str = (o: Record<string, unknown>, k: string, max: number) => (typeof o[k] === 'string' ? (o[k] as string).trim().slice(0, max) : '');

export function cleanNewCards(raw: unknown, sp: SpanishState): SpanishCard[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set(allCards(sp).map((c) => c.word.toLowerCase()));
  const out: SpanishCard[] = [];
  const base = Date.now().toString(36);
  raw.forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const o = r as Record<string, unknown>;
    const card: SpanishCard = {
      id: `c${base}${i}`,
      word: str(o, 'word', 40),
      en: str(o, 'en', 60),
      es: str(o, 'es', 140),
      sentenceEn: str(o, 'sentence_en', 160),
      level: Math.max(1, Math.min(5, Math.round(Number(o.level) || 2))),
      cat: str(o, 'category', 20) || 'claude',
      hook: str(o, 'hook', 160) || undefined
    };
    if (!card.word || !card.en || !card.es || !card.sentenceEn) return;
    if (known.has(card.word.toLowerCase())) return;
    known.add(card.word.toLowerCase());
    out.push(card);
  });
  return out;
}

/** Extra sentences per card. Keeps only ones that really contain the word; max 4 per card. */
export function cleanContexts(raw: unknown, sp: SpanishState): Record<string, Context[]> {
  const byWord = new Map(allCards(sp).map((c) => [c.word.toLowerCase(), c]));
  const out: Record<string, Context[]> = { ...sp.contexts };
  if (!Array.isArray(raw)) return out;
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const card = byWord.get(str(o, 'word', 40).toLowerCase());
    if (!card || !Array.isArray(o.sentences)) continue;
    const list = [...(out[card.id] ?? [])];
    for (const s of o.sentences as unknown[]) {
      if (!s || typeof s !== 'object') continue;
      const es = str(s as Record<string, unknown>, 'es', 160);
      const en = str(s as Record<string, unknown>, 'en', 180);
      if (!es || !en || !findHighlight(es, card.word) || es === card.es || list.some((x) => x.es === es)) continue;
      list.push({ es, en });
    }
    out[card.id] = list.slice(-4);
  }
  return out;
}

export function cleanStories(raw: unknown): Story[] {
  if (!Array.isArray(raw)) return [];
  const base = Date.now().toString(36);
  const out: Story[] = [];
  raw.forEach((r, i) => {
    if (!r || typeof r !== 'object') return;
    const o = r as Record<string, unknown>;
    const options = Array.isArray(o.options) ? (o.options as unknown[]).filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, 120)) : [];
    const answerIndex = Math.round(Number(o.answer_index));
    const gloss = Array.isArray(o.new_words)
      ? (o.new_words as unknown[])
          .filter((g): g is Record<string, unknown> => !!g && typeof g === 'object')
          .map((g) => ({ es: str(g, 'es', 40), en: str(g, 'en', 60) }))
          .filter((g) => g.es && g.en)
          .slice(0, 3)
      : [];
    const story: Story = {
      id: `s${base}${i}`,
      es: str(o, 'es', 400),
      en: str(o, 'en', 450),
      question: str(o, 'question', 160),
      options,
      answerIndex,
      gloss,
      createdAt: new Date().toISOString()
    };
    if (!story.es || !story.en || !story.question || options.length < 3 || options.length > 4) return;
    if (!(answerIndex >= 0 && answerIndex < options.length) || new Set(options).size !== options.length) return;
    out.push(story);
  });
  return out;
}
