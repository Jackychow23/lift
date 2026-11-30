import { useEffect } from 'react';
import Flashcard from '../components/Flashcard';
import { useOnline } from '../lib/hooks';
import { stats, streak, todayCount } from '../lib/srs';
import { useStore } from '../lib/store';

/** Spanish on its own: open it instead of scrolling, answer a few cards, close it. */
export default function Spanish() {
  const { state, topUpSpanish } = useStore();
  const online = useOnline();
  const sp = state.spanish;
  const st = stats(sp);
  const goal = Math.max(1, state.settings.spanishDailyGoal || 20);
  const today = todayCount(sp);
  const days = streak(sp);
  const met = today >= goal;

  // Ask for more words, sentences and stories when online and running low.
  useEffect(() => {
    if (online) void topUpSpanish();
  }, [online, topUpSpanish, st.unseen < 6]);

  return (
    <div className="screen">
      <div className="stack" style={{ gap: 4 }}>
        <h1 className="h1" style={{ fontSize: 34 }}>Español</h1>
        <p className="sub" style={{ margin: 0 }}>
          Level {st.level} · {st.mastered} words known · {st.learning} learning
        </p>
      </div>

      <section className="card stack" aria-label="Today's Spanish">
        <div className="between">
          <span style={{ fontSize: 15, fontWeight: 600 }}>Today</span>
          <span className="num" style={{ fontSize: 15 }}>
            {today} / {goal}
          </span>
        </div>
        <div className="progress">
          <div style={{ width: `${Math.min(100, (today / goal) * 100)}%`, background: met ? 'var(--good)' : 'var(--info)' }} />
        </div>
        <span className="small">
          {met ? 'Goal done for today. Keep going if you like.' : `${goal - today} to go today.`}
          {days > 1 ? ` ${days}-day streak.` : ''}
        </span>
      </section>

      <Flashcard practice />

      <p className="small" style={{ margin: 0, lineHeight: 1.5 }}>
        {st.due} due for review · {st.unseen} new words left
        {!online && st.unseen < 6 ? ' · more words arrive once you’re online' : ''}
      </p>
    </div>
  );
}
