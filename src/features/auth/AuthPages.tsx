import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { errorMessage } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { publicAppUrl } from '../../utils/config';
import { Spinner } from '../../components/ui';

function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="p-shell light">
      <div className="p-card">
        <Link to="/" className="center-block"><img src="./assets/favicon.svg" alt="Na lovu" width={48} height={48} /></Link>
        <h1 className="center">{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function RequireTeacher({ children }: { children: ReactNode }) {
  const { loading, isTeacher, recovery } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="p-center"><Spinner /></div>;
  if (recovery) return <Navigate to="/ucitel/nove-heslo" replace />;
  if (!isTeacher) return <Navigate to="/ucitel/prihlaseni" replace state={{ from: loc.pathname }} />;
  return <>{children}</>;
}

export function LoginPage() {
  const nav = useNavigate();
  const loc = useLocation();
  const { isTeacher, session } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const from = (loc.state as { from?: string } | null)?.from ?? '/ucitel';
  useEffect(() => { if (isTeacher) nav(from, { replace: true }); }, [isTeacher, nav, from]);
  return (
    <AuthCard title="Přihlášení učitele">
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setErr(null);
        // anonymní relaci žáka nahradíme učitelskou
        if (session?.user.is_anonymous) await supabase.auth.signOut();
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
        setBusy(false);
        if (error) setErr(errorMessage(error));
      }}>
        <label className="field"><span className="field-label">E-mail</span>
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="field"><span className="field-label">Heslo</span>
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        {err && <div className="alert alert-error" role="alert">{err}</div>}
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Přihlašuji…' : 'Přihlásit se'}</button>
      </form>
      <p className="center"><Link to="/ucitel/zapomenute-heslo">Zapomenuté heslo</Link> · <Link to="/ucitel/registrace">Registrace</Link></p>
    </AuthCard>
  );
}

export function RegisterPage() {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  if (done) {
    return (
      <AuthCard title="Ověřte e-mail">
        <p>Na adresu <strong>{email}</strong> jsme poslali odkaz pro ověření. Po kliknutí na odkaz se můžete přihlásit.</p>
        <Link className="btn btn-block" to="/ucitel/prihlaseni">Na přihlášení</Link>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Registrace učitele">
      <form onSubmit={async (e) => {
        e.preventDefault(); setErr(null);
        if (password.length < 8) { setErr('Heslo musí mít alespoň 8 znaků.'); return; }
        if (password !== password2) { setErr('Hesla se neshodují.'); return; }
        setBusy(true);
        const { data: s } = await supabase.auth.getSession();
        if (s.session?.user.is_anonymous) await supabase.auth.signOut();
        const { error } = await supabase.auth.signUp({
          email: email.trim(), password,
          options: { data: { display_name: name.trim() }, emailRedirectTo: publicAppUrl() },
        });
        setBusy(false);
        if (error) setErr(errorMessage(error)); else setDone(true);
      }}>
        <label className="field"><span className="field-label">Zobrazované jméno</span>
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
        <label className="field"><span className="field-label">E-mail</span>
          <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="field"><span className="field-label">Heslo (alespoň 8 znaků)</span>
          <input type="password" required minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        <label className="field"><span className="field-label">Heslo znovu</span>
          <input type="password" required autoComplete="new-password" value={password2} onChange={(e) => setPassword2(e.target.value)} /></label>
        {err && <div className="alert alert-error" role="alert">{err}</div>}
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Registruji…' : 'Vytvořit účet'}</button>
      </form>
      <p className="center small">Registrací souhlasíte se zpracováním e-mailu pro účely přihlášení. <Link to="/soukromi">Více</Link></p>
      <p className="center"><Link to="/ucitel/prihlaseni">Už mám účet</Link></p>
    </AuthCard>
  );
}

export function ForgotPage() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <AuthCard title="Obnova hesla">
      {sent ? <p>Pokud účet existuje, poslali jsme na <strong>{email}</strong> odkaz pro nastavení nového hesla.</p> : (
        <form onSubmit={async (e) => {
          e.preventDefault(); setErr(null);
          const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: publicAppUrl() });
          if (error) setErr(errorMessage(error)); else setSent(true);
        }}>
          <label className="field"><span className="field-label">E-mail</span>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          {err && <div className="alert alert-error">{err}</div>}
          <button className="btn btn-primary btn-block">Poslat odkaz</button>
        </form>
      )}
      <p className="center"><Link to="/ucitel/prihlaseni">Zpět na přihlášení</Link></p>
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  const { clearRecovery, isTeacher } = useAuth();
  const nav = useNavigate();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<string | null>(null);
  if (!isTeacher) return <AuthCard title="Nové heslo"><p>Odkaz vypršel nebo není platný. <Link to="/ucitel/zapomenute-heslo">Požádejte o nový.</Link></p></AuthCard>;
  return (
    <AuthCard title="Nové heslo">
      <form onSubmit={async (e) => {
        e.preventDefault(); setErr(null);
        if (pw.length < 8) { setErr('Heslo musí mít alespoň 8 znaků.'); return; }
        if (pw !== pw2) { setErr('Hesla se neshodují.'); return; }
        const { error } = await supabase.auth.updateUser({ password: pw });
        if (error) { setErr(errorMessage(error)); return; }
        clearRecovery();
        nav('/ucitel', { replace: true });
      }}>
        <label className="field"><span className="field-label">Nové heslo</span>
          <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
        <label className="field"><span className="field-label">Nové heslo znovu</span>
          <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
        {err && <div className="alert alert-error">{err}</div>}
        <button className="btn btn-primary btn-block">Uložit heslo</button>
      </form>
    </AuthCard>
  );
}
