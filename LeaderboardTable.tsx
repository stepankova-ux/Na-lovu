import type { Leaderboard } from '../../types';
import { durationsWithPrecision, formatPercent } from '../../utils/format';

export function LeaderboardTable({ lb, big, highlightMe = true, onRowClick }: {
  lb: Leaderboard; big?: boolean; highlightMe?: boolean; onRowClick?: (attemptId: string) => void;
}) {
  const rows = lb.rows ?? [];
  if (!rows.length) {
    return <p className="empty">{lb.mode === 'survive' ? 'Zatím nikdo nesplnil cíl.' : 'Zatím žádné dokončené pokusy.'}</p>;
  }
  const times = durationsWithPrecision(rows.map((r) => r.real_time_ms));
  return (
    <div className="table-wrap">
      <table className={`lb ${big ? 'lb-big' : ''}`}>
        <thead>
          <tr>
            <th scope="col">Pořadí</th>
            <th scope="col">Hráč</th>
            <th scope="col" className="num">Správně</th>
            <th scope="col" className="num">Chybně</th>
            {lb.mode === 'survive'
              ? <th scope="col" className="num">Skutečný čas</th>
              : null}
            <th scope="col" className="num" title="Správně / vyhodnocené odpovědi">Úspěšnost</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={`${r.place <= 3 ? `medal-${r.place}` : ''} ${highlightMe && r.is_me ? 'me' : ''} ${onRowClick && r.attempt_id ? 'clickable' : ''}`}
              onClick={() => onRowClick && r.attempt_id && onRowClick(r.attempt_id)}>
              <td className="place">{r.place <= 3 ? ['🥇', '🥈', '🥉'][r.place - 1] : ''} {r.place}.</td>
              <td>{r.nickname}{highlightMe && r.is_me ? ' (vy)' : ''}</td>
              <td className="num">{r.correct}</td>
              <td className="num">{r.wrong}</td>
              {lb.mode === 'survive'
                ? <td className="num">{times[i]}</td>
                : null}
              <td className="num">{formatPercent(r.accuracy)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
