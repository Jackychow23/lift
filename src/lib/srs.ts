// Spanish between sets. Spaced repetition (Leitner boxes) decides WHICH word comes up;
// the question changes each time so it isn't rote: the word shows up in different
// sentences, and the task moves between "what does it mean", fill-in-the-blank,
// "what does the sentence mean" and "say it in Spanish". Every few cards a short
// story (written by Claude, stored for offline) gives real reading practice.
import { FORM_FAMILIES, LESSONS, PERSON_OF, QUESTION_WORDS, type Lesson } from '../data/grammar';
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

/** lookalike = just the word, with similar-looking words as the wrong answers (no sentence). */
export type Mode = 'word' | 'cloze' | 'sentence' | 'reverse' | 'lookalike';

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
  /** The sentence used this time, with its English (empty for a look-alike check). */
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
  // A new word never looks like one still being learned (quisiera waits until quiero is solid;
  // qué, quién and cuál come one at a time): similar words learned together interfere.
  const inLearning = seen.filter(([, p]) => p.box < LEARNED_BOX).map(([id]) => byId.get(id)!);
  const nextFresh = (): SpanishCard | null => {
    const ok = fresh.filter((c) => !inLearning.some((l) => tooAlike(c, l)));
    if (!ok.length) return null;
    const lvl = ok[0].level;
    const recentCats = new Set(shown.slice(-4).map((id) => byId.get(id)?.cat));
    return ok.find((c) => c.level === lvl && !recentCats.has(c.cat)) ?? ok[0];
  };

  const due = seen.filter(([, p]) => p.due <= now).sort((a, b) => a[1].due - b[1].due);
  const dueOk = due.filter(([id]) => !avoid.has(id));
  if (dueOk.length) return byId.get(dueOk[0][0])!;

  const learning = seen.filter(([, p]) => p.box < LEARNED_BOX);
  const acc = recentAccuracy(sp);
  const cap = Math.min(MAX_LEARNING, learningCap(sp) + (practice && (acc === null || acc >= 0.65) ? 3 : 0));
  if (fresh.length && learning.length < cap && !waitForNew) {
    const n = nextFresh();
    if (n) return n;
  }

  // Only recently shown cards are due: show one anyway rather than nothing.
  if (due.length) return byId.get(due[0][0])!;

  // Nothing due: extra practice on the words being learned, the one waiting longest first.
  const byLast = (a: [string, CardProgress], b: [string, CardProgress]) => a[1].last - b[1].last;
  const drill = learning.filter(([id]) => !avoid.has(id)).sort(byLast);
  if (drill.length) return byId.get(drill[0][0])!;
  const anySeen = seen.filter(([id]) => !avoid.has(id)).sort(byLast);
  if (anySeen.length) return byId.get(anySeen[0][0])!;
  return (fresh.length ? nextFresh() ?? fresh[0] : null) ?? cards.find((c) => !avoid.has(c.id)) ?? cards[0] ?? null;
}

const FAMILY_OF = new Map(Object.entries(FORM_FAMILIES).flatMap(([verb, forms]) => forms.map((f) => [f, verb] as const)));
const bareWord = (w: string) => stripArticle(w).toLowerCase();
const isQuestionWord = (w: string) => QUESTION_WORDS.includes(bareWord(w)) || bareWord(w) === 'porque';

/** Too alike to learn at the same time: forms of one verb, question words, or near-identical spellings. */
export function tooAlike(a: SpanishCard, b: SpanishCard): boolean {
  if (a.id === b.id) return false;
  const fa = FAMILY_OF.get(bareWord(a.word));
  if (fa && fa === FAMILY_OF.get(bareWord(b.word))) return true;
  if (isQuestionWord(a.word) && isQuestionWord(b.word)) return true;
  return lookDistance(a.word, b.word) <= 0.45;
}

// ───────── grammar notes ─────────

/** The grammar note to show now, if any: pronouns first; question words once he knows a few. */
export function lessonDue(sp: SpanishState): Lesson | null {
  const seen = new Set(sp.lessonsSeen ?? []);
  const byId = new Map(LESSONS.map((l) => [l.id, l]));
  if (!seen.has('pronouns')) return byId.get('pronouns')!;
  const knownQs = allCards(sp).filter((c) => QUESTION_WORDS.includes(bareWord(c.word)) && (sp.progress[c.id]?.box ?? 0) >= LEARNED_BOX).length;
  if (!seen.has('questions') && knownQs >= 3) return byId.get('questions')!;
  return null;
}

export const markLesson = (sp: SpanishState, id: string): SpanishState =>
  (sp.lessonsSeen ?? []).includes(id) ? sp : { ...sp, lessonsSeen: [...(sp.lessonsSeen ?? []), id] };

/** Notes he can re-read (the ones shown so far). */
export const lessonsUnlocked = (sp: SpanishState): Lesson[] => LESSONS.filter((l) => (sp.lessonsSeen ?? []).includes(l.id));

const PERSON_LABEL = ['yo', 'tú', 'él/ella/usted', 'nosotros', 'ellos/ustedes'];

/**
 * "Which form fits?" for a word he knows, once he's had the note: a verb form where the sentence's
 * pronoun decides (¿Tú ___ ir? → quieres, not quiero or quiere), or a question word with the other
 * question words as the choices. Null when the sentence can't decide it.
 */
export function contrastQuestion(card: SpanishCard, context: Context, sp: SpanishState, rand: () => number = Math.random): Question | null {
  const seen = new Set(sp.lessonsSeen ?? []);
  const word = bareWord(card.word);
  const hl = findHighlight(context.es, card.word);
  if (!hl) return null;
  const capital = hl[1].charAt(0) !== hl[1].charAt(0).toLowerCase();
  const matchCase = (s: string) => (capital ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  let set: string[];
  let question: string;
  let explain: string;
  const verb = FAMILY_OF.get(word);
  if (verb && seen.has('pronouns')) {
    const forms = FORM_FAMILIES[verb];
    const person = forms.indexOf(word);
    const words = `${hl[0]} ${hl[2]}`.toLowerCase().match(/\p{L}+/gu) ?? [];
    const pronouns = words.filter((w) => w in PERSON_OF);
    // The sentence has to name who (and only that person), or several forms would fit.
    if (!pronouns.length || pronouns.some((w) => PERSON_OF[w] !== person)) return null;
    set = forms;
    question = 'Which form fits? Look at who’s doing it.';
    explain = `${pronouns[0]} → ${word}. ${forms.map((f, i) => `${PERSON_LABEL[i]} ${f}`).join(' · ')}.`;
  } else if (QUESTION_WORDS.includes(word) && seen.has('questions')) {
    set = QUESTION_WORDS;
    question = 'Which question word fits?';
    const MEANS = ['what', 'who', 'which', 'when', 'how much', 'how', 'where', 'why'];
    explain = `${card.word} = ${card.en}. ${QUESTION_WORDS.map((w, i) => `${w} ${MEANS[i]}`).join(' · ')}.`;
  } else return null;
  const correct = matchCase(hl[1].toLowerCase() === word ? hl[1] : word);
  const others = shuffle(set.filter((f) => f !== word), rand).slice(0, 3).map(matchCase);
  const options = shuffle([correct, ...others], rand);
  return {
    card,
    mode: 'cloze',
    prompt: context.es,
    promptLang: 'es',
    highlight: hl,
    support: maskAnswer(context.en, card),
    question,
    options,
    optionsLang: 'es',
    answerIndex: options.indexOf(correct),
    explain,
    context
  };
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

/**
 * The word really is used in the sentence, not just part of a name: "Playa del Carmen" is a
 * place, not "the beach". (A capital letter mid-sentence means a name.)
 */
export function usesWord(sentence: string, word: string): boolean {
  const hl = findHighlight(sentence, word);
  if (!hl) return false;
  const first = hl[1].charAt(0);
  const before = hl[0].replace(/\s+$/, '');
  const startsSentence = !before || /[¿¡.!?:"“]$/.test(before);
  return startsSentence || first === first.toLowerCase();
}

/** Every sentence available for a card: its own, others in the deck that use the word, and Claude's. */
export function contextsFor(card: SpanishCard, sp: SpanishState): Context[] {
  // Its own sentence, then ones written for it, then other cards' sentences that happen to use it.
  const out: Context[] = [{ es: card.es, en: card.sentenceEn }];
  for (const c of sp.contexts[card.id] ?? []) if (!out.some((o) => o.es === c.es) && usesWord(c.es, card.word)) out.push(c);
  for (const c of allCards(sp)) {
    if (c.id === card.id || out.some((o) => o.es === c.es)) continue;
    if (usesWord(c.es, card.word)) out.push({ es: c.es, en: c.sentenceEn });
  }
  return out;
}

/** Sentences compare equal regardless of case, accents on capitals, spacing and end punctuation. */
export const normSentence = (es: string) => es.toLowerCase().replace(/[¿?¡!.,;:]/g, '').replace(/\s+/g, ' ').trim();

// Little words and polite frames that say nothing about the situation, left out when comparing.
const STOP = new Set(
  ('el la los las un una unos unas de del al en y o u que por para con sin es son esta estan estoy estas hay muy mas mi mis tu tus su sus se ' +
    'me te lo le les nos no si ya yo ella ellos este estos ese esa eso como cuando donde favor gracias puede quiero bien cuanto cuesta').split(' ')
);
const sigCache = new Map<string, Set<string>>();
/** The content words of a sentence, roughly stemmed (gire/gira, cuadra/cuadras count as one). */
function signature(es: string): Set<string> {
  const hit = sigCache.get(es);
  if (hit) return hit;
  const words = es
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => w.replace(/(ar|er|ir|as|es|os|an|en|a|e|o|s)$/, '').slice(0, 6));
  const out = new Set(words);
  if (sigCache.size > 20000) sigCache.clear();
  sigCache.set(es, out);
  return out;
}

/**
 * Two sentences describe the same situation in other words ("Siga derecho y gire a la izquierda"
 * / "Siga derecho dos cuadras y gire a la izquierda"): most of their content words match, not
 * counting the word being learned.
 */
export function sameSituation(a: string, b: string, word = ''): boolean {
  return situationOf(a, word)(b);
}

/** sameSituation with the first sentence worked out once, for checking it against many. */
function situationOf(a: string, word: string): (b: string | Set<string>) => boolean {
  const skip = [...signature(word)];
  const x = [...signature(a)].filter((w) => !skip.includes(w));
  if (x.length < 2) return () => false;
  return (b) => {
    const y = typeof b === 'string' ? signature(b) : b;
    const ySize = y.size - skip.filter((w) => y.has(w)).length;
    if (ySize < 2) return false;
    let shared = 0;
    for (const w of x) if (y.has(w)) shared++;
    return shared >= 2 && shared / Math.min(x.length, ySize) >= 0.6;
  };
}

/** How far back "same situation" is checked (exact repeats are blocked forever). */
const SITUATION_WINDOW = 300;

/**
 * Sentences for this card he has never been asked with — for any word, since a sentence he's
 * seen before can give the answer away by memory rather than by knowing the word. A sentence that
 * just rewords a recent one (same situation) counts as seen too.
 */
const usedMemo = new WeakMap<string[], { all: Set<string>; recent: Set<string>[] }>();
const ownMemo = new WeakMap<object, Map<string, string>>();
export function freshContexts(card: SpanishCard, sp: SpanishState): Context[] {
  const list = sp.usedSentences ?? [];
  let used = usedMemo.get(list);
  if (!used) usedMemo.set(list, (used = { all: new Set(list), recent: list.slice(-SITUATION_WINDOW).map(signature) }));
  const { all, recent } = used;
  // Another word's own sentence is kept back until that word has been introduced, so it's still
  // new when that word's turn comes. (sentence → the card it belongs to, for words not met yet)
  let notMet = ownMemo.get(sp.progress);
  if (!notMet) ownMemo.set(sp.progress, (notMet = new Map(allCards(sp).filter((c) => !sp.progress[c.id]).map((c) => [normSentence(c.es), c.id]))));
  return contextsFor(card, sp).filter((c) => {
    const n = normSentence(c.es);
    if (all.has(n)) return false;
    const owner = notMet!.get(n);
    if (owner && owner !== card.id) return false;
    return !recent.some(situationOf(n, card.word));
  });
}

/**
 * Words that need more sentences from Claude, so none has to repeat: ones he's met that are down
 * to their last unused sentence (soonest due first), then the next few new words, so they have
 * more than their first sentence ready for their second showing.
 */
export function needSentences(sp: SpanishState, max = 25): SpanishCard[] {
  const cards = activeCards(sp);
  const met = cards
    .filter((c) => (sp.progress[c.id]?.box ?? 0) >= 1 && freshContexts(c, sp).length < 2)
    .sort((a, b) => sp.progress[a.id].due - sp.progress[b.id].due);
  const upcoming = cards
    .filter((c) => !sp.progress[c.id])
    .sort((a, b) => a.level - b.level)
    .slice(0, 8)
    .filter((c) => freshContexts(c, sp).length < 3);
  return [...met, ...upcoming].slice(0, max);
}

/** Sentences already used that contain this word (so Claude can be told not to repeat them). */
export const usedFor = (card: SpanishCard, sp: SpanishState): string[] => (sp.usedSentences ?? []).filter((u) => findHighlight(u, card.word));

const fold = (w: string) => stripArticle(w).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Edit distance (with swaps), for "looks like" comparisons. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** Below this, two words look alike enough to mix up (e.g. 0.4: cerca/cerveza, 0.5: tarde/tarjeta). */
export const LOOKS_ALIKE = 0.6;

/** 0 = identical spelling, 1 = nothing alike. Same first letters count for a bit extra. */
export function lookDistance(a: string, b: string): number {
  const x = fold(a);
  const y = fold(b);
  const base = editDistance(x, y) / Math.max(x.length, y.length, 1);
  const samePrefix = x.slice(0, 2) === y.slice(0, 2) ? 0.1 : 0;
  return base - samePrefix;
}

/**
 * Words that look like this one, with their meanings: Claude's list for the card when there is
 * one (real Spanish words like talla/tabla for toalla), topped up with the closest-looking words in the deck.
 */
export function lookalikesFor(card: SpanishCard, sp: SpanishState, n = 3): Context[] {
  const out: Context[] = [];
  const taken = (c: Context) =>
    out.some((o) => fold(o.es) === fold(c.es) || meaningsOverlap(o.en, c.en)) || fold(c.es) === fold(card.word) || meaningsOverlap(c.en, card.en) || sameUse(c.es, card.word);
  for (const c of sp.lookalikes?.[card.id] ?? []) if (out.length < n && !taken(c)) out.push(c);
  // Closest-looking deck words, the same kind first (el tren: el tres? no — la tienda, el tiempo…).
  const hasArticle = (w: string) => /^(el|la|los|las|un|una)\s/i.test(w);
  const deck = allCards(sp)
    .filter((c) => c.id !== card.id)
    .map((c) => ({ c, d: lookDistance(card.word, c.word) }))
    .filter((x) => x.d <= LOOKS_ALIKE)
    .sort((a, b) => a.d + (hasArticle(a.c.word) === hasArticle(card.word) ? 0 : 0.2) - (b.d + (hasArticle(b.c.word) === hasArticle(card.word) ? 0 : 0.2)));
  for (const { c } of deck) {
    if (out.length >= n) break;
    const alike = { es: c.word, en: c.en };
    if (!taken(alike)) out.push(alike);
  }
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

/** What an answer looks like at a glance: a question, a "to …" verb, a "the …" noun, how long. */
const isQuestion = (s: string) => /[¿?]/.test(s);
function shapeScore(a: string, b: string): number {
  const kind = (s: string) => (/^to\s/i.test(s) ? 'verb' : /^(the|a|an|el|la|los|las|un|una)\s/i.test(s) ? 'noun' : 'other');
  const size = (s: string) => Math.min(3, s.trim().split(/\s+/).length);
  return (isQuestion(a) === isQuestion(b) ? 4 : 0) + (kind(a) === kind(b) ? 2 : 0) + (size(a) === size(b) ? 1 : 0);
}

/**
 * Options never give the answer away by their look: if only some are questions, the question
 * marks come off all of them (¿cuánto cuesta? next to la cuenta would be a free pick).
 */
export function evenOut(options: string[]): string[] {
  const mixed = (test: (s: string) => boolean) => {
    const n = options.filter(test).length;
    return n > 0 && n < options.length;
  };
  if (!mixed(isQuestion) && !mixed((s) => /[¡!]/.test(s))) return options;
  return options.map((o) => o.replace(/[¿¡]/g, '').replace(/\s*[?!.]+\s*$/, '').replace(/\s*[?!]\s*/g, ' ').trim());
}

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
  // Wrong answers that look like the right one come first (a question for a question, a verb for
  // a verb), then the same topic. The sort keeps the shuffled order within each.
  const ranked = [...sameCat, ...rest]
    .map((c, i) => ({ c, i, s: shapeScore(get(c) ?? '', correct) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
  const out: string[] = [];
  for (const c of ranked) {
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
  context: Context = { es: card.es, en: card.sentenceEn },
  alikes: Context[] = [],
  toEnglish = true
): Question {
  const hook = card.hook ? ` ${card.hook}` : '';
  let correct: string;
  let others: string[];
  let q: Omit<Question, 'options' | 'answerIndex'>;
  const hl = findHighlight(context.es, card.word);

  if (mode === 'lookalike') {
    // Just the word: the wrong answers are words that look like it, so a vague memory isn't enough.
    const meaning = `${card.word} = ${card.en}${/[.?!]$/.test(card.en) ? '' : '.'}`;
    const others3 = alikes.slice(0, 3);
    const contrast = others3.length ? ` Don’t mix up with: ${others3.map((a) => `${a.es} = ${a.en}`).join(' · ')}.` : '';
    correct = toEnglish ? card.en : card.word;
    others = others3.map((a) => (toEnglish ? a.en : a.es));
    if (others.length < 3) {
      const low = (x: string) => x.toLowerCase().replace(/[¿?¡!.,]/g, '').trim();
      const more = distractors(card, pool, (c) => (toEnglish ? c.en : c.word), 6, rand, correct).filter((d) => !others.some((o) => low(o) === low(d)));
      others.push(...more.slice(0, 3 - others.length));
    }
    // If only some options have an article ("the train" next to "three"), the article would give
    // it away: take articles off all of them.
    const art = toEnglish ? /(^|,\s*)(the|a|an)\s+/gi : /(^|,\s*)(el|la|los|las|un|una)\s+/gi;
    const hasArt = (o: string) => (toEnglish ? /^(the|a|an)\s/i : /^(el|la|los|las|un|una)\s/i).test(o);
    const withArt = [correct, ...others].filter(hasArt).length;
    if (withArt > 0 && withArt < 1 + others.length) {
      correct = correct.replace(art, '$1');
      others = others.map((o) => o.replace(art, '$1'));
    }
    q = {
      card, mode, prompt: toEnglish ? card.word : card.en, promptLang: toEnglish ? 'es' : 'en', highlight: null, support: null,
      question: toEnglish ? 'Just the word: what does it mean?' : 'Just the word: which one is it?', optionsLang: toEnglish ? 'en' : 'es',
      context: { es: '', en: '' },
      explain: `${meaning}${contrast}${hook}`
    };
  } else if (mode === 'cloze' && hl) {
    // Use the form the sentence actually has (with or without article), and match the distractors to it.
    const bare = hl[1].toLowerCase() === stripArticle(card.word).toLowerCase();
    const rest = `${hl[0]} … ${hl[2]}`;
    // A wrong option already in the sentence ("¿Está lejos de ___?" / lejos) is no real choice.
    const form = (c: SpanishCard) => (findHighlight(rest, c.word) ? '' : bare ? stripArticle(c.word) : c.word.replace(PUNCT, ''));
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
  // Look-alikes (from Claude) can differ in shape too: even out the punctuation as a last step.
  const shown = evenOut([correct, ...others]);
  const options = shuffle(shown, rand);
  return { ...q, options, answerIndex: options.indexOf(shown[0]) };
}

export function nextQuestion(sp: SpanishState, now = Date.now(), recent: string | string[] = [], rand: () => number = Math.random, practice = false): Question | null {
  const card = pickCard(sp, now, recent, practice);
  if (!card) return null;
  const p = sp.progress[card.id];
  const alikes = lookalikesFor(card, sp);
  const toEnglish = (p?.seen ?? 0) % 2 === 0;
  // A look-alike check (just the word) when he wasn't sure last time, and as the last step before
  // a word counts as learned.
  // (Not for words that are the same in English, like el taxi: there's nothing to mix up.)
  const sameInEnglish = stripArticle(card.word).toLowerCase() === card.en.replace(/^(the|a|an|to)\s+/i, '').toLowerCase();
  if (p && (p.unsure || (p.box === LEARNED_BOX - 1 && !p.alikeDone && !sameInEnglish))) return buildQuestion(card, 'lookalike', allCards(sp), rand, undefined, alikes, toEnglish);
  // Otherwise a sentence it hasn't been asked with yet (the card's own first). Never a repeat:
  // with no fresh sentence left, it's a word-only question instead.
  const fresh = freshContexts(card, sp);
  if (!fresh.length) return buildQuestion(card, 'lookalike', allCards(sp), rand, undefined, alikes, toEnglish);
  const own = fresh.find((c) => c.es === card.es);
  const context = !p || p.seen === 0 ? own ?? fresh[0] : fresh[0];
  const mode = modeFor(p);
  // A known verb form or question word: fill-in-the-blank against its own family.
  if (mode === 'cloze' && p && p.box >= LEARNED_BOX) {
    const c = contrastQuestion(card, context, sp, rand);
    if (c) return c;
  }
  return buildQuestion(card, mode, allCards(sp), rand, context);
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
export function answer(
  sp: SpanishState,
  cardId: string,
  correct: boolean,
  now = Date.now(),
  hinted = false,
  asked: { mode?: Mode; sentence?: string } = {}
): SpanishState {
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
  // Any answer clears "not sure" (a miss sends the word back to relearn, and the look-alike check
  // comes round again before it's learned). Passing the check counts until the next miss.
  const lookalike = asked.mode === 'lookalike';
  if (correct && ((lookalike && !hinted) || (!lookalike && prev.alikeDone))) next.alikeDone = true;
  const s = asked.sentence ? normSentence(asked.sentence) : '';
  const used = sp.usedSentences ?? [];
  return {
    ...sp,
    progress: { ...sp.progress, [cardId]: next },
    recent: [...sp.recent, correct && !hinted].slice(-30),
    daily: countDay(sp, now),
    usedSentences: s && !used.includes(s) ? [...used, s].slice(-5000) : used
  };
}

/**
 * "Not sure" after a right answer: it doesn't move up yet. It comes back in a couple of minutes
 * as just the word, with look-alike options, and moves up from there if he gets it.
 */
export function markUnsure(sp: SpanishState, cardId: string, before: CardProgress | undefined, now = Date.now()): SpanishState {
  const cur = sp.progress[cardId];
  if (!cur) return sp;
  const box = Math.max(1, before?.box ?? 0);
  return { ...sp, progress: { ...sp.progress, [cardId]: { ...cur, box, due: now + INTERVALS[1], unsure: true, alikeDone: undefined } } };
}

/** Undo "Not sure": put the word back the way the answer left it. */
export function unmarkUnsure(sp: SpanishState, cardId: string, after: CardProgress): SpanishState {
  return { ...sp, progress: { ...sp.progress, [cardId]: after } };
}

// ───────── Confident / Skip ─────────

/** "I'm pretty sure I know this one": counts as learned, and it's checked again in about a week. */
export function markConfident(sp: SpanishState, cardId: string, now = Date.now()): SpanishState {
  const prev = sp.progress[cardId] ?? { box: 0, due: now, seen: 0, correct: 0, last: now };
  const box = Math.min(MAX_BOX, Math.max(CONFIDENT_BOX, prev.box));
  return { ...sp, progress: { ...sp.progress, [cardId]: { ...prev, box, due: now + INTERVALS[box], skipped: undefined } } };
}

/** "Skip": already known or not wanted. Never shown again; `false` brings it back where it was. */
export function setSkipped(sp: SpanishState, cardId: string, skipped = true, now = Date.now(), reason?: 'niche'): SpanishState {
  const prev = sp.progress[cardId] ?? { box: 0, due: now, seen: 0, correct: 0, last: 0 };
  const next = { ...prev, skipped: skipped || undefined, skipReason: skipped ? reason : undefined, due: skipped ? prev.due : Math.min(prev.due, now) };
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
    const check = after.box === LEARNED_BOX - 1 && !after.alikeDone ? ' Next time: just the word, with look-alike choices.' : '';
    return { box: after.box, tone: 'up', text: `Learning: ${steps}. Next ${when}.${check}` };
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
    if (!usesWord(card.es, card.word)) return; // its sentence has to really use it (for highlighting and blanks)
    if ((sp.usedSentences ?? []).includes(normSentence(card.es))) return; // a sentence he's already had
    known.add(card.word.toLowerCase());
    out.push(card);
  });
  return out;
}

/** Extra sentences per card. Keeps only ones that really contain the word and that he hasn't had. */
export function cleanContexts(raw: unknown, sp: SpanishState): Record<string, Context[]> {
  const byWord = new Map(allCards(sp).map((c) => [c.word.toLowerCase(), c]));
  const used = new Set(sp.usedSentences ?? []);
  const recent = (sp.usedSentences ?? []).slice(-SITUATION_WINDOW);
  const out: Record<string, Context[]> = { ...sp.contexts };
  if (!Array.isArray(raw)) return out;
  // Sentences taken in this batch, for any word: no two the same situation.
  const batch: string[] = [];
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
      const n = normSentence(es);
      if (!es || !en || !usesWord(es, card.word) || n === normSentence(card.es) || used.has(n) || list.some((x) => normSentence(x.es) === n)) continue;
      const alike = (other: string) => sameSituation(n, normSentence(other), card.word);
      if (recent.some(alike) || batch.some(alike) || list.some((x) => alike(x.es)) || alike(card.es)) continue;
      batch.push(n);
      list.push({ es, en });
    }
    // Keep the ones not used yet (used ones never come back anyway).
    out[card.id] = list.filter((x) => !used.has(normSentence(x.es))).slice(-8);
  }
  return out;
}

/** Look-alike words from Claude: real words that look like the card's word but mean something else. */
export function cleanLookalikes(raw: unknown, sp: SpanishState): Record<string, Context[]> {
  const byWord = new Map(allCards(sp).map((c) => [c.word.toLowerCase(), c]));
  const out: Record<string, Context[]> = { ...(sp.lookalikes ?? {}) };
  if (!Array.isArray(raw)) return out;
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const card = byWord.get(str(o, 'word', 40).toLowerCase());
    if (!card || !Array.isArray(o.lookalikes)) continue;
    const list: Context[] = [];
    for (const x of o.lookalikes as unknown[]) {
      if (!x || typeof x !== 'object') continue;
      const es = str(x as Record<string, unknown>, 'es', 40);
      const en = str(x as Record<string, unknown>, 'en', 60);
      if (!es || !en || fold(es) === fold(card.word) || meaningsOverlap(en, card.en) || sameUse(es, card.word)) continue;
      if (list.some((l) => fold(l.es) === fold(es) || meaningsOverlap(l.en, en))) continue;
      list.push({ es, en });
    }
    out[card.id] = list.slice(0, 5);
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
