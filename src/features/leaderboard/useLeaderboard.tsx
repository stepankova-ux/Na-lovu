import { useState } from 'react';
import { useAsync } from '../../hooks/useAsync';
import { api } from '../../services/api';

export type Ranking = 'original' | 'accuracy';
export function useLeaderboard(id: string) {
  const [ranking, chooseRanking] = useState<Ranking>('original');
  const normal = useAsync(() => api.leaderboard(id), [id]);
  const accuracy = useAsync(() => api.accuracyLeaderboard(id), [id]);
  const lb = ranking === 'original' ? normal : accuracy;
  const setRanking = (value: Ranking) => { chooseRanking(value); void (value === 'original' ? normal.reload() : accuracy.reload()); };
  return { ...lb, ranking, setRanking };
}
export function RankingSelect({ ranking, onChange, survive }: { ranking: Ranking; onChange: (x: Ranking) => void; survive?: boolean }) {
  return <label className="row gap-s wrap">Řadit podle
    <select aria-label="Řazení žebříčku" value={ranking} onChange={e => onChange(e.target.value as Ranking)}>
      <option value="original">{survive ? 'Skutečného času (původní)' : 'Počtu správných odpovědí (původní)'}</option>
      <option value="accuracy">Procentuální úspěšnosti</option>
    </select>
  </label>;
}
export function RankingHint({ranking}: {ranking: Ranking}) {
  return ranking === 'accuracy' ? <p className="small muted">Nejvyšší úspěšnost z platných pokusů hráče (zaokrouhlená na desetinu procenta); při shodě rozhoduje více správných, poté méně chybných. Jde o alternativní přehled, původní pořadí výsledku se nemění.</p> : null;
}
