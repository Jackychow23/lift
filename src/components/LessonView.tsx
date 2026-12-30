import type { Lesson } from '../data/grammar';

/** A grammar note: short paragraphs, two-column tables, and tips. */
export default function LessonView({ lesson }: { lesson: Lesson }) {
  return (
    <div className="stack" style={{ gap: 12 }}>
      {lesson.blocks.map((b, i) => {
        if ('rows' in b)
          return (
            <div key={i} className="stack" style={{ gap: 4 }}>
              {b.caption && <span className="label">{b.caption}</span>}
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 15 }}>
                <tbody>
                  {b.rows.map(([es, en], j) => (
                    <tr key={j} style={{ borderTop: j ? '1px solid var(--line, rgba(127,127,127,.2))' : undefined }}>
                      <td lang="es" style={{ padding: '6px 10px 6px 0', fontWeight: 600, verticalAlign: 'top', whiteSpace: 'nowrap' }}>{es}</td>
                      <td style={{ padding: '6px 0', color: 'var(--text-2)' }}>{en}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        if ('tip' in b)
          return (
            <p key={i} className="body" style={{ margin: 0, fontSize: 15, borderLeft: '3px solid var(--info)', paddingLeft: 10 }}>
              {b.tip}
            </p>
          );
        return (
          <p key={i} className="body" style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>
            {b.p}
          </p>
        );
      })}
    </div>
  );
}
