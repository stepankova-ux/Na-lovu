import { useState } from 'react';
import { Tabs } from '../../components/ui';
import { QuizzesPage } from '../../features/quizzes/QuizzesPage';
import { CompetitionsPage } from '../../features/competitions/CompetitionsPage';
import { Link } from 'react-router-dom';

export function ArchivePage() {
  const [tab, setTab] = useState<'q' | 'quiz' | 'comp'>('comp');
  return (
    <div>
      <h1>Archiv</h1>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'comp', label: 'Soutěže' }, { id: 'quiz', label: 'Kvízy' }, { id: 'q', label: 'Otázky' }]} />
      {tab === 'comp' && <CompetitionsPage archived />}
      {tab === 'quiz' && <QuizzesPage archived />}
      {tab === 'q' && <p>Archivované otázky najdete v <Link to="/ucitel/otazky">Databázi otázek</Link> s filtrem „Archivované“. Archivované otázky se nepoužijí v nových soutěžích.</p>}
    </div>
  );
}
