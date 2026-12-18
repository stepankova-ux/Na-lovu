import { Link, useParams } from 'react-router-dom';
import { useLeaderboard, RankingSelect, RankingHint } from '../../features/leaderboard/useLeaderboard';
import { useInterval } from '../../hooks/useAsync';
import { Spinner, ErrorBox } from '../../components/ui';
import { LeaderboardTable } from '../../features/leaderboard/LeaderboardTable';
import { MODE_LABEL } from '../../utils/format';

export function PlayerLeaderboard() {
  const { competitionId = '' } = useParams();
  const lb = useLeaderboard(competitionId);
  useInterval(() => { void lb.reload(); }, 10000);
  return (
    <div className="p-shell">
      <div className="p-card p-wide">
        <h1>SCORE</h1>
        {lb.loading && !lb.data && <Spinner />}
        <ErrorBox error={lb.error} onRetry={lb.reload} />
        {lb.data && !lb.data.visible && <p className="alert alert-info">{lb.data.message}</p>}
        {lb.data?.visible && (
          <>
            <p className="muted">{lb.data.competition_name}{lb.data.class_label ? ` · ${lb.data.class_label}` : ''} · {MODE_LABEL[lb.data.mode]}</p>
            <RankingSelect ranking={lb.ranking} onChange={lb.setRanking} survive={lb.data.mode === 'survive'} />
            <RankingHint ranking={lb.ranking} />
            <LeaderboardTable lb={lb.data} />
          </>
        )}
        <Link to={`/hra/${competitionId}`} className="btn btn-block">Zpět</Link>
      </div>
    </div>
  );
}
