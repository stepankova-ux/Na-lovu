import { Link } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { useAsync } from '../../hooks/useAsync';
import type { Competition } from '../../types';
import { Badge, Empty, ErrorBox, Spinner } from '../../components/ui';
import { MODE_LABEL, STATUS_LABEL, formatDateTime } from '../../utils/format';

export function effectiveStatus(c: Competition, now = Date.now()): string {
  if (c.status !== 'published') return c.status;
  if (c.closes_at && new Date(c.closes_at).getTime() <= now) return 'ended';
  if (c.opens_at && new Date(c.opens_at).getTime() > now) return 'published';
  if (c.start_mode === 'live' && c.live_state !== 'started') return 'waiting';
  return 'running';
}

export const STATUS_KIND: Record<string, 'neutral' | 'ok' | 'warn' | 'info' | 'error'> = {
  draft: 'neutral', published: 'info', waiting: 'warn', running: 'ok', ended: 'neutral', archived: 'neutral',
};

export function CompetitionsPage({ archived = false }: { archived?: boolean }) {
  const list = useAsync(async () => {
    let q = supabase.from('competitions').select('*').eq('is_test', false).order('created_at', { ascending: false });
    q = archived ? q.eq('status', 'archived') : q.neq('status', 'archived');
    const { data, error } = await q;
    if (error) throw error;
    return data as Competition[];
  }, [archived]);
  return (
    <div>
      <div className="row between wrap">
        <h1>{archived ? 'Archivované soutěže' : 'Moje soutěže'}</h1>
        {!archived && <Link className="btn btn-primary" to="/ucitel/souteze/nova">+ Nová soutěž</Link>}
      </div>
      <p className="muted">Soutěž je konkrétní použití kvízu pro třídu. Po publikaci se uloží neměnná kopie pravidel, otázek a vzhledu.</p>
      {list.loading && !list.data && <Spinner />}
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.data && !list.data.length && <Empty>Žádné soutěže.</Empty>}
      {!!list.data?.length && (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Název</th><th>Třída</th><th>Režim</th><th>Stav</th><th>PIN</th><th>Vytvořeno</th></tr></thead>
            <tbody>
              {list.data.map((c) => {
                const st = effectiveStatus(c);
                return (
                  <tr key={c.id}>
                    <td><Link to={`/ucitel/souteze/${c.id}`}>{c.name}</Link>{c.custom_id && <span className="muted small"> · {c.custom_id}</span>}</td>
                    <td>{c.class_label}</td>
                    <td className="small">{c.snapshot ? MODE_LABEL[c.snapshot.mode] : '–'}</td>
                    <td><Badge kind={STATUS_KIND[st]}>{STATUS_LABEL[st]}</Badge></td>
                    <td className="mono">{c.pin ?? ''}</td>
                    <td className="small">{formatDateTime(c.created_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
