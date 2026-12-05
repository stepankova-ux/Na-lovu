import { Link } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { api } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import { useAuth } from '../../hooks/useAuth';
import { Badge, Spinner, useAction } from '../../components/ui';
import type { Competition } from '../../types';
import { STATUS_LABEL } from '../../utils/format';
import { STATUS_KIND, effectiveStatus } from '../../features/competitions/CompetitionsPage';

export function DashboardPage() {
  const { displayName } = useAuth();
  const { busy, run } = useAction();
  const data = useAsync(async () => {
    const count = async (table: string, f?: (q: any) => any) => {
      let q = supabase.from(table).select('id', { count: 'exact', head: true });
      if (f) q = f(q);
      const { count: n } = await q;
      return n ?? 0;
    };
    const [questions, archived, quizzes, comps, recent] = await Promise.all([
      count('questions', (q) => q.eq('status', 'active')),
      count('questions', (q) => q.eq('status', 'archived')),
      count('quizzes', (q) => q.eq('status', 'active')),
      count('competitions', (q) => q.eq('is_test', false).neq('status', 'archived')),
      supabase.from('competitions').select('*').eq('is_test', false).neq('status', 'archived').order('created_at', { ascending: false }).limit(6),
    ]);
    return { questions, archived, quizzes, comps, recent: (recent.data ?? []) as Competition[] };
  }, []);
  const d = data.data;
  return (
    <div>
      <h1>Dobrý den{displayName ? `, ${displayName}` : ''}</h1>
      {!d ? <Spinner /> : (
        <>
          <div className="stat-grid">
            <Link to="/ucitel/otazky" className="stat"><span>{d.questions}</span>aktivních otázek</Link>
            <Link to="/ucitel/kvizy" className="stat"><span>{d.quizzes}</span>kvízů</Link>
            <Link to="/ucitel/souteze" className="stat"><span>{d.comps}</span>soutěží</Link>
            <Link to="/ucitel/archiv" className="stat"><span>{d.archived}</span>archivovaných otázek</Link>
          </div>
          {d.questions === 0 && (
            <div className="card">
              <h2>Začínáme</h2>
              <ol>
                <li>Vytvořte <Link to="/ucitel/okruhy">předmět a okruhy</Link>,</li>
                <li>přidejte <Link to="/ucitel/otazky">otázky</Link> ručně nebo <Link to="/ucitel/import">importem z Excelu</Link>,</li>
                <li>sestavte <Link to="/ucitel/kvizy/novy">kvíz</Link> a z něj <Link to="/ucitel/souteze/nova">soutěž</Link> pro třídu.</li>
              </ol>
              <button className="btn btn-primary" disabled={busy} onClick={async () => {
                const r = await run(() => api.createDemo());
                if (r) void data.reload();
              }}>Vložit ukázkové otázky a kvízy</button>
            </div>
          )}
          <div className="row between"><h2>Poslední soutěže</h2><Link to="/ucitel/souteze/nova" className="btn btn-primary">+ Nová soutěž</Link></div>
          <div className="cards">
            {d.recent.map((c) => {
              const st = effectiveStatus(c);
              return (
                <Link key={c.id} to={`/ucitel/souteze/${c.id}`} className="card quiz-card">
                  <h3>{c.name}</h3>
                  <p className="small muted">{c.class_label}</p>
                  <Badge kind={STATUS_KIND[st]}>{STATUS_LABEL[st]}</Badge> {c.pin && <span className="mono">PIN {c.pin}</span>}
                </Link>
              );
            })}
            {!d.recent.length && <p className="muted">Zatím žádné soutěže.</p>}
          </div>
        </>
      )}
    </div>
  );
}
