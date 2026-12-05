import { useEffect } from 'react';
import { HashRouter, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { UiProvider } from './components/ui';
import { TeacherLayout } from './components/TeacherLayout';
import { ForgotPage, LoginPage, RegisterPage, RequireTeacher, ResetPasswordPage } from './features/auth/AuthPages';
import { DashboardPage } from './pages/teacher/DashboardPage';
import { QuestionsPage } from './features/questions/QuestionsPage';
import { CategoriesPage } from './features/categories/CategoriesPage';
import { QuizzesPage } from './features/quizzes/QuizzesPage';
import { QuizEditor } from './features/quizzes/QuizEditor';
import { CompetitionsPage } from './features/competitions/CompetitionsPage';
import { CompetitionDetail, NewCompetition } from './features/competitions/CompetitionDetail';
import { ResultsOverview, StatsPage } from './features/statistics/StatsPage';
import { ProjectionPage } from './features/leaderboard/ProjectionPage';
import { ImportExportPage } from './features/import-export/ImportExportPage';
import { ArchivePage } from './pages/teacher/ArchivePage';
import { SettingsPage } from './pages/teacher/SettingsPage';
import { JoinPage } from './pages/player/JoinPage';
import { PlayerHome } from './pages/player/PlayerHome';
import { PlayPage } from './features/gameplay/PlayPage';
import { ResultPage } from './pages/player/ResultPage';
import { PlayerLeaderboard } from './pages/player/PlayerLeaderboard';
import { PrivacyPage } from './pages/PrivacyPage';
import { LandingPage, NotFound, SetupMissing } from './pages/LandingPage';
import { isConfigured } from './utils/config';

/** Po návratu z e-mailu pro obnovu hesla přejde na formulář nového hesla. */
function RecoveryRedirect() {
  const { recovery } = useAuth();
  const nav = useNavigate();
  useEffect(() => { if (recovery) nav('/ucitel/nove-heslo', { replace: true }); }, [recovery, nav]);
  return null;
}

export function App() {
  if (!isConfigured) return <SetupMissing />;
  return (
    <HashRouter>
      <AuthProvider>
        <UiProvider>
          <RecoveryRedirect />
          <Routes>
            <Route path="/" element={<LandingPage />} />
            <Route path="/pin" element={<JoinPage />} />
            <Route path="/j/:token" element={<JoinPage />} />
            <Route path="/hra/:competitionId" element={<PlayerHome />} />
            <Route path="/hra/:competitionId/pokus/:attemptId" element={<PlayPage />} />
            <Route path="/hra/:competitionId/vysledek/:attemptId" element={<ResultPage />} />
            <Route path="/hra/:competitionId/score" element={<PlayerLeaderboard />} />
            <Route path="/soukromi" element={<PrivacyPage />} />
            <Route path="/ucitel/prihlaseni" element={<LoginPage />} />
            <Route path="/ucitel/registrace" element={<RegisterPage />} />
            <Route path="/ucitel/zapomenute-heslo" element={<ForgotPage />} />
            <Route path="/ucitel/nove-heslo" element={<ResetPasswordPage />} />
            <Route path="/ucitel/souteze/:competitionId/projekce" element={<RequireTeacher><ProjectionPage /></RequireTeacher>} />
            <Route path="/ucitel" element={<RequireTeacher><TeacherLayout /></RequireTeacher>}>
              <Route index element={<DashboardPage />} />
              <Route path="otazky" element={<QuestionsPage />} />
              <Route path="okruhy" element={<CategoriesPage />} />
              <Route path="kvizy" element={<QuizzesPage />} />
              <Route path="kvizy/:quizId" element={<QuizEditor />} />
              <Route path="souteze" element={<CompetitionsPage />} />
              <Route path="souteze/nova" element={<NewCompetition />} />
              <Route path="souteze/:competitionId" element={<CompetitionDetail />} />
              <Route path="souteze/:competitionId/statistiky" element={<StatsPage />} />
              <Route path="vysledky" element={<ResultsOverview />} />
              <Route path="import" element={<ImportExportPage />} />
              <Route path="archiv" element={<ArchivePage />} />
              <Route path="nastaveni" element={<SettingsPage />} />
            </Route>
            <Route path="/index.html" element={<Navigate to="/" replace />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </UiProvider>
      </AuthProvider>
    </HashRouter>
  );
}
