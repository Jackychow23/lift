import { useEffect, useState } from 'react';
import { answer, LEARNED_BOX, lessonDue, markConfident, markLesson, markStory, markUnsure, MAX_BOX, nextQuestion, nextStory, setSkipped, stats, unmarkUnsure, wordProgress, type Question, type WordProgress } from '../lib/srs';
import type { Lesson } from '../data/grammar';
import LessonView from './LessonView';
import { useStore } from '../lib/store';
import SpeakButton from './SpeakButton';
import type { CardProgress, SpanishState, Story } from '../lib/types';

// Remembered across rest periods within a session: the last few cards, so they're spread out.
let recentIds: string[] = [];
let cardsSinceStory = 0;

type Item = { kind: 'card'; q: Question } | { kind: 'story'; story: Story } | { kind: 'lesson'; lesson: Lesson };

function pickItem(sp: SpanishState, practice: boolean): Item | null {
  // A short grammar note when it's time for one (pronouns first; question words once he knows a few).
  const lesson = lessonDue(sp);
  if (lesson) return { kind: 'lesson', lesson };
  const story = cardsSinceStory >= 3 ? nextStory(sp) : null;
  if (story) return { kind: 'story', story };
  const q = nextQuestion(sp, Date.now(), recentIds, Math.random, practice);
  return q ? { kind: 'card', q } : null;
}

/** `practice` = the Spanish tab (vs. a card during a rest): a few more new words at a time. */
export default function Flashcard({ practice = false }: { practice?: boolean }) {
  const { state, update, topUpSpanish } = useStore();
  const [item, setItem] = useState<Item | null>(() => pickItem(state.spanish, practice));
  const [picked, setPicked] = useState<number | null>(null);
  const [hinted, setHinted] = useState(false);
  const [showEn, setShowEn] = useState(false);
  const [prog, setProg] = useState<WordProgress | null>(null);
  /** For "Not sure": how the word stood before and after the answer (so it can be undone). */
  const [was, setWas] = useState<{ before: CardProgress | undefined; after: CardProgress; prog: WordProgress } | null>(null);
  const [unsure, setUnsure] = useState(false);
  const st = stats(state.spanish);

  if (!item) return null;
  const answered = picked !== null;

  const next = (sp: SpanishState = state.spanish) => {
    setPicked(null);
    setHinted(false);
    setShowEn(false);
    setProg(null);
    setWas(null);
    setUnsure(false);
    setItem(pickItem(sp, practice));
  };

  /** Confident / Skip on the card just answered, then straight on to the next card. */
  const settle = (how: (sp: SpanishState) => SpanishState) => {
    update((cur) => ({ ...cur, spanish: how(cur.spanish) }));
    next(how(state.spanish));
  };

  const header = (label: string) => (
    <div className="between">
      <span className="label" style={{ color: 'var(--info)' }}>{label}</span>
      {!practice && <span className="small">{st.learning} learning · {st.due} due</span>}
    </div>
  );

  const options = (opts: string[], right: number, lang: 'es' | 'en', onPick: (i: number) => void) => (
    <div className="stack">
      {opts.map((o, i) => {
        const cls = answered && i === right ? 'opt right' : answered && i === picked ? 'opt wrong' : 'opt';
        return (
          <button key={i} type="button" className={cls} onClick={() => !answered && onPick(i)} lang={lang} aria-disabled={answered}>
            <span>{o}</span>
            {answered && i === right && <span className="tag">Correct</span>}
            {answered && i === picked && i !== right && <span className="tag">Your pick</span>}
          </button>
        );
      })}
    </div>
  );

  const nextBtn = (
    <button type="button" className="btn" style={{ alignSelf: 'flex-start', borderColor: 'var(--info)', color: 'var(--info)', background: 'none' }} onClick={() => next()}>
      Next card
    </button>
  );

  if (item.kind === 'lesson') {
    const l = item.lesson;
    return (
      <section className="flash" aria-label="Grammar note">
        {header('Grammar note')}
        <p className="sub" style={{ margin: 0, fontWeight: 600 }}>{l.title}</p>
        <LessonView lesson={l} />
        <p className="small" style={{ margin: 0 }}>You can read it again any time on the Spanish tab.</p>
        <button
          type="button"
          className="btn"
          style={{ alignSelf: 'flex-start', borderColor: 'var(--info)', color: 'var(--info)', background: 'none' }}
          onClick={() => settle((sp) => markLesson(sp, l.id))}
        >
          Got it
        </button>
      </section>
    );
  }

  if (item.kind === 'story') {
    const s = item.story;
    const pick = (i: number) => {
      setPicked(i);
      cardsSinceStory = 0;
      update((cur) => ({ ...cur, spanish: markStory(cur.spanish, s.id, i === s.answerIndex) }));
    };
    return (
      <section className="flash" aria-label="Spanish mini-story">
        {header('Mini-story')}
        <div className="prompt-row">
          <p className="body" lang="es" style={{ fontSize: 19, lineHeight: 1.5, flex: 1 }}>{s.es}</p>
          <SpeakButton text={s.es} />
        </div>
        {s.gloss.length > 0 && (
          <p className="small" style={{ margin: 0 }}>
            New: {s.gloss.map((g) => `${g.es} = ${g.en}`).join(' · ')}
          </p>
        )}
        {(showEn || answered) ? (
          <p className="body" style={{ fontSize: 14, color: 'var(--text-2)' }}>{s.en}</p>
        ) : (
          <button type="button" className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setShowEn(true)}>Show English</button>
        )}
        <p className="sub">{s.question}</p>
        {options(s.options, s.answerIndex, 'en', pick)}
        {answered && nextBtn}
      </section>
    );
  }

  const q = item.q;
  const pick = (i: number) => {
    setPicked(i);
    recentIds = [...recentIds.filter((x) => x !== q.card.id), q.card.id].slice(-5);
    cardsSinceStory += 1;
    const now = Date.now();
    const right = i === q.answerIndex;
    const before = state.spanish.progress[q.card.id];
    // The sentence is marked used, so it never comes back for any word.
    const asked = { mode: q.mode, sentence: q.context.es };
    const after = answer(state.spanish, q.card.id, right, now, hinted, asked).progress[q.card.id];
    const p = wordProgress(before, after, right, now, hinted);
    setProg(p);
    setWas({ before, after, prog: p });
    update((cur) => ({ ...cur, spanish: answer(cur.spanish, q.card.id, right, now, hinted, asked) }));
    // Ask Claude for more sentences / look-alikes when words are running dry (it waits 10 min between asks).
    void topUpSpanish();
  };

  /** "Not sure" (one tap, tap again to undo): don't move it up yet; quick word-only check in a couple of minutes. */
  const toggleUnsure = () => {
    if (!was) return;
    if (unsure) {
      update((cur) => ({ ...cur, spanish: unmarkUnsure(cur.spanish, q.card.id, was.after) }));
      setProg(was.prog);
      setUnsure(false);
      return;
    }
    const now = Date.now();
    update((cur) => ({ ...cur, spanish: markUnsure(cur.spanish, q.card.id, was.before, now) }));
    const box = Math.max(1, was.before?.box ?? 0);
    setProg({ box, tone: 'same', text: 'Not sure, so it stays at this step. It comes back in a couple of minutes as just the word, with look-alike choices.' });
    setUnsure(true);
  };
  const right = picked === q.answerIndex;

  return (
    <section className="flash" aria-label="Spanish flashcard">
      {header(`Español · Level ${st.level}`)}
      <div className="prompt-row">
        <p className="prompt" lang={q.promptLang}>
          {q.highlight ? (
            <>
              {q.highlight[0]}
              {q.mode === 'cloze' && !answered ? <span className="blank" aria-label="blank">_____</span> : <mark>{q.highlight[1]}</mark>}
              {q.highlight[2]}
            </>
          ) : (
            q.prompt
          )}
        </p>
        {/* Hearing a fill-in-the-blank sentence would give the answer away, so only after answering. */}
        {q.promptLang === 'es' && (q.mode !== 'cloze' || answered) && <SpeakButton text={q.prompt} />}
      </div>
      {q.support && <p className="small" style={{ margin: 0, fontSize: 14 }}>{q.support}</p>}
      <p className="sub">{q.question}</p>
      {options(q.options, q.answerIndex, q.optionsLang, pick)}
      {!answered && q.card.hook && !hinted && (
        <button type="button" className="btn ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setHinted(true)}>Hint</button>
      )}
      {!answered && hinted && <p className="small" style={{ margin: 0, color: 'var(--accent-soft-ink)' }}>Hint: {q.card.hook}</p>}
      {answered && (
        <div className="stack">
          <p className="body" style={{ color: 'var(--text-2)', fontSize: 14 }}>{q.explain}</p>
          {prog && <WordMeter prog={prog} />}
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            <SpeakButton text={q.card.word} label={q.card.word} />
            {q.promptLang !== 'es' && q.context.es && <SpeakButton text={q.context.es} label="Sentence" />}
          </div>
          {nextBtn}
          <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
            {right && (
              <button type="button" className={unsure ? 'btn armed' : 'btn ghost'} aria-pressed={unsure} onClick={toggleUnsure}>
                {unsure ? 'Not sure ✓ (tap to undo)' : 'Not sure'}
              </button>
            )}
            <ConfirmButton
              key={`c-${q.card.id}`}
              label="Confident"
              confirmLabel="Tap again: check it in a week"
              onConfirm={() => settle((sp) => markConfident(sp, q.card.id))}
            />
            <ConfirmButton
              key={`s-${q.card.id}`}
              label="Skip"
              confirmLabel="Tap again: never show it"
              onConfirm={() => settle((sp) => setSkipped(sp, q.card.id))}
            />
          </div>
        </div>
      )}
    </section>
  );
}

/** Two taps to act: the first one arms it (and says what will happen), the second does it. Disarms after 4 s. */
function ConfirmButton({ label, confirmLabel, onConfirm }: { label: string; confirmLabel: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);
  return (
    <button
      type="button"
      className={armed ? 'btn armed' : 'btn ghost'}
      aria-live="polite"
      onClick={() => (armed ? onConfirm() : setArmed(true))}
    >
      {armed ? confirmLabel : label}
    </button>
  );
}

/** Where this word stands: two learning steps, then learned and getting stronger. */
function WordMeter({ prog }: { prog: WordProgress }) {
  const color = (b: number) =>
    b > prog.box ? 'var(--raised)' : prog.box >= LEARNED_BOX ? 'var(--good)' : prog.tone === 'reset' ? 'var(--bad)' : 'var(--info)';
  const label = prog.box >= LEARNED_BOX ? `Learned, strength ${prog.box - LEARNED_BOX + 1} of ${MAX_BOX - LEARNED_BOX + 1}` : `Learning, step ${prog.box} of ${LEARNED_BOX - 1}`;
  return (
    <div className="word-meter" role="status" aria-label={`${label}. ${prog.text}`}>
      <div className="word-meter-bar" aria-hidden="true">
        {Array.from({ length: MAX_BOX }, (_, k) => k + 1).map((b) => (
          <span key={b} className={b === LEARNED_BOX ? 'gap' : undefined} style={{ background: color(b) }} />
        ))}
      </div>
      <span className="small" style={{ color: prog.tone === 'learned' ? 'var(--good-ink)' : prog.tone === 'reset' ? 'var(--bad-ink)' : 'var(--text-2)' }}>
        {prog.text}
      </span>
    </div>
  );
}
