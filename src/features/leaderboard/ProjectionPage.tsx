import { Link, useParams } from 'react-router-dom';
import { api } from '../../services/api';
import { useAsync, useInterval } from '../../hooks/useAsync';
import { LeaderboardTable } from './LeaderboardTable';
import { MODE_LABEL } from '../../utils/format';
import { Spinner } from '../../components/ui';

/** Režim promítání SCORE na interaktivní tabuli nebo projektoru. */
export function ProjectionPage() {
  const { competitionId = '' } = useParams();
  const lb = useAsync(() => api.leaderboard(competitionId), [competitionId]);
  useInterval(() => { void lb.reload(); }, 5000);
  return (
    <div className="projection">
      <div className="row between">
        <h1>SCORE{lb.data?.competition_name ? ` – ${lb.data.competition_name}` : ''}</h1>
        <div className="row gap-s no-print">
          <button className="btn" onClick={() => document.documentElement.requestFullscreen?.()}>Celá obrazovka</button>
          <Link className="btn" to={`/ucitel/souteze/${competitionId}`}>Zavřít</Link>
        </div>
      </div>
      {lb.data && <p className="muted">{lb.data.class_label} · {MODE_LABEL[lb.data.mode]} · aktualizuje se každých 5 s</p>}
      {!lb.data ? <Spinner /> : <LeaderboardTable lb={lb.data} big highlightMe={false} />}
    </div>
  );
}
