import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useLeaderboard, RankingSelect, RankingHint } from './useLeaderboard';
import { supabase } from '../../services/supabase';
import { useAsync, useInterval } from '../../hooks/useAsync';
import { LeaderboardTable } from './LeaderboardTable';
import { MODE_LABEL } from '../../utils/format';
import { Spinner } from '../../components/ui';
import { QrCode } from '../../components/QrCode';
import { joinUrl } from '../../utils/config';

export function ProjectionPage() {
  const { competitionId = '' } = useParams();
  const [limit, setLimit] = useState(10);
  const lb = useLeaderboard(competitionId);
  const comp = useAsync(async () => {
    const { data, error } = await supabase.from('competitions').select('pin, join_token, require_access_code').eq('id', competitionId).single();
    if (error) throw error;
    return data;
  }, [competitionId]);
  useInterval(() => { if (!lb.loading) void lb.reload(); }, 5000);
  return <div className="projection">
    <div className="row between wrap">
      <h1>🏆 Nejlepší lovci{lb.data?.competition_name ? ` – ${lb.data.competition_name}` : ''}</h1>
      <div className="row gap-s no-print wrap">
        <RankingSelect ranking={lb.ranking} onChange={lb.setRanking} survive={lb.data?.mode === 'survive'} />
        <label>Počet hráčů <select value={limit} onChange={e => setLimit(Number(e.target.value))}>{[5,10,15,20,0].map(n => <option key={n} value={n}>{n || 'Všichni'}</option>)}</select></label>
        <button className="btn" onClick={() => { if (document.fullscreenElement) void document.exitFullscreen(); else void document.documentElement.requestFullscreen?.().catch(() => {}); }}>Celá obrazovka / zpět</button>
        <Link className="btn" to={`/ucitel/souteze/${competitionId}`}>Zavřít</Link>
      </div>
    </div>
    {lb.data && <p className="muted">{lb.data.class_label} · {MODE_LABEL[lb.data.mode]} · aktualizace každých 5 s</p>}
    <RankingHint ranking={lb.ranking} />
    {lb.error && <p role="alert">Aktualizace se nezdařila: {lb.error}</p>}
    <div className="projection-layout">
      <div>{!lb.data ? <Spinner /> : <LeaderboardTable lb={{...lb.data, rows: limit ? lb.data.rows?.filter(r => r.place <= limit) : lb.data.rows}} big highlightMe={false} />}</div>
      {comp.data?.join_token && <aside className="projection-join"><h2>Přidej se do hry!</h2><QrCode value={joinUrl(comp.data.join_token)} size={240}/>{comp.data.pin && <p>PIN: <strong>{comp.data.pin}</strong></p>}{comp.data.require_access_code && <p>Je potřeba také individuální kód.</p>}</aside>}
    </div>
  </div>;
}
