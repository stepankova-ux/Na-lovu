import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '../../services/api';
import { ensureSession } from '../../services/supabase';

/** Připojení žáka: PIN (/pin) nebo token z odkazu či QR (/j/:token). Bez e-mailu a registrace. */
export function JoinPage() {
  const { token } = useParams();
  const nav = useNavigate();
  const [pin, setPin] = useState('');
  const [nick, setNick] = useState(() => { try { return localStorage.getItem('na-lovu:nick') ?? ''; } catch { return ''; } });
  const [code, setCode] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setErr(null);
    const c = token ?? pin.replace(/\s/g, '');
    if (!token && !/^\d{6}$/.test(c)) { setErr('PIN má 6 číslic.'); return; }
    if (!nick.trim() && !code.trim()) { setErr('Zadejte jméno nebo přezdívku.'); return; }
    setBusy(true);
    try {
      await ensureSession();
      const r = await api.join(c, nick.trim(), code.trim() || undefined);
      if (r.error) {
        if (/individuální kód/i.test(r.error)) setShowCode(true);
        setErr(r.error);
        return;
      }
      try { localStorage.setItem('na-lovu:nick', nick.trim()); } catch { /* ignorovat */ }
      nav(`/hra/${r.competition_id}`, { replace: true });
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="p-shell">
      <form className="p-card" onSubmit={submit} noValidate>
        <img src="./assets/favicon.svg" alt="" width={56} height={56} className="center-block" />
        <h1 className="center">Na lovu</h1>
        <p className="center muted">{token ? 'Připojení do soutěže' : 'Zadejte PIN soutěže od učitele'}</p>
        {!token && (
          <label className="field">
            <span className="field-label">PIN</span>
            <input className="input-pin" inputMode="numeric" autoComplete="off" maxLength={7} value={pin}
              onChange={(e) => setPin(e.target.value.replace(/[^\d ]/g, ''))} placeholder="123456" autoFocus aria-describedby="pin-hint" />
            <span className="field-hint" id="pin-hint">6 číslic</span>
          </label>
        )}
        <label className="field">
          <span className="field-label">Jméno nebo přezdívka</span>
          <input value={nick} maxLength={30} onChange={(e) => setNick(e.target.value)} autoComplete="nickname" autoFocus={Boolean(token)} />
          <span className="field-hint">Nezadávejte e-mail ani jiné osobní údaje.</span>
        </label>
        {showCode ? (
          <label className="field">
            <span className="field-label">Individuální kód</span>
            <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="off" maxLength={20} />
            <span className="field-hint">Kód vám dal učitel. Umožní pokračovat i z jiného zařízení.</span>
          </label>
        ) : (
          <button type="button" className="btn-link" onClick={() => setShowCode(true)}>Mám individuální kód</button>
        )}
        {err && <div className="alert alert-error" role="alert">{err}</div>}
        <button className="btn btn-primary btn-big btn-block" disabled={busy}>{busy ? 'Připojuji…' : 'Připojit se'}</button>
        <p className="center small"><Link to="/soukromi">Jak nakládáme s údaji</Link></p>
      </form>
    </div>
  );
}
