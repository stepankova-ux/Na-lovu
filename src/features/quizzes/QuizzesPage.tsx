import { Link, useNavigate } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { api, errorMessage } from '../../services/api';
import { useAsync } from '../../hooks/useAsync';
import { Empty, ErrorBox, Spinner, useAction, useConfirm, useToast } from '../../components/ui';
import { MODE_LABEL, formatDateTime } from '../../utils/format';
import type { GameMode } from '../../types';

interface QuizRow { id: string; name: string; mode: GameMode; draw_mode: string; status: string; updated_at: string; description: string }

export function QuizzesPage({ archived = false }: { archived?: boolean }) {
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { run } = useAction();
  const list = useAsync(async () => {
    const { data, error } = await supabase.from('quizzes').select('id, name, mode, draw_mode, status, updated_at, description')
      .eq('status', archived ? 'archived' : 'active').order('updated_at', { ascending: false });
    if (error) throw error;
    return data as QuizRow[];
  }, [archived]);

  async function setStatus(id: string, status: string) {
    const { error } = await supabase.from('quizzes').update({ status }).eq('id', id);
    if (error) toast(errorMessage(error), 'error'); else { toast(status === 'archived' ? 'Kvíz archivován.' : 'Kvíz obnoven.'); void list.reload(); }
  }

  return (
    <div>
      <div className="row between wrap">
        <h1>{archived ? 'Archivované kvízy' : 'Moje kvízy'}</h1>
        {!archived && (
          <div className="row gap-s">
            <label className="btn">Importovat JSON
              <input type="file" accept="application/json,.json" hidden onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = '';
                if (!f) return;
                try {
                  const cfg = JSON.parse(await f.text());
                  delete cfg.id;
                  const base = { ...cfg, name: cfg.name ?? 'Importovaný kvíz' };
                  let id: string;
                  try { id = await api.saveQuiz(base); }
                  catch { id = await api.saveQuiz({ ...base, subject_id: null, category_ids: [], weights: {}, include_ids: [], exclude_ids: [], filters: {}, draw_mode: 'random' }); }
                  toast('Kvíz importován. Zkontrolujte výběr okruhů – ID okruhů z jiného účtu se nepřenesou.', 'info');
                  nav(`/ucitel/kvizy/${id}`);
                } catch (err) { toast(errorMessage(err), 'error'); }
              }} />
            </label>
            <Link className="btn btn-primary" to="/ucitel/kvizy/novy">+ Nový kvíz</Link>
          </div>
        )}
      </div>
      <p className="muted">Kvíz je opakovaně použitelná konfigurace. Ze kvízu vytvoříte soutěž pro konkrétní třídu.</p>
      {list.loading && !list.data && <Spinner />}
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.data && !list.data.length && <Empty>{archived ? 'Archiv je prázdný.' : 'Zatím nemáte žádný kvíz.'}</Empty>}
      <div className="cards">
        {list.data?.map((q) => (
          <div key={q.id} className="card quiz-card">
            <h3><Link to={`/ucitel/kvizy/${q.id}`}>{q.name}</Link></h3>
            <p className="small muted">{MODE_LABEL[q.mode]} · losování {{ random: 'A', balanced: 'B', weighted: 'C' }[q.draw_mode]} · upraveno {formatDateTime(q.updated_at)}</p>
            {q.description && <p className="small">{q.description}</p>}
            <div className="row gap-s wrap">
              {!archived && <Link className="btn btn-small btn-primary" to={`/ucitel/souteze/nova?kviz=${q.id}`}>Vytvořit soutěž</Link>}
              <button className="btn btn-small" onClick={async () => { const id = await run(() => api.duplicateQuiz(q.id), 'Kvíz zkopírován.'); if (id) void list.reload(); }}>Duplikovat</button>
              {!archived && <button className="btn btn-small" onClick={async () => { const c = await run(() => api.testQuiz(q.id)); if (c) nav(`/hra/${c}`); }}>Vyzkoušet</button>}
              <button className="btn btn-small" onClick={() => setStatus(q.id, archived ? 'active' : 'archived')}>{archived ? 'Obnovit' : 'Archivovat'}</button>
              <button className="btn btn-small btn-danger-ghost" onClick={async () => {
                if (!(await confirm({ title: 'Smazat kvíz', danger: true, confirmLabel: 'Smazat', message: `Smazat kvíz „${q.name}“? Existující soutěže zůstanou zachovány díky snapshotu.` }))) return;
                const { error } = await supabase.from('quizzes').delete().eq('id', q.id);
                if (error) toast(errorMessage(error), 'error'); else { toast('Kvíz smazán.'); void list.reload(); }
              }}>Smazat</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
