import { Link } from 'react-router-dom';

export function LandingPage() {
  return (
    <div className="landing">
      <div className="landing-inner">
        <img src="./assets/favicon.svg" alt="" width={84} height={84} />
        <h1>Na lovu</h1>
        <p>Vědomostní souboj s časem pro třídy</p>
        <div className="landing-actions">
          <Link to="/pin" className="game-start">Jsem žák – zadat PIN</Link>
          <Link to="/ucitel" className="game-start secondary">Jsem učitel</Link>
        </div>
        <p className="small"><Link to="/soukromi">Ochrana údajů</Link></p>
      </div>
    </div>
  );
}

export function SetupMissing() {
  return (
    <div className="p-shell light">
      <div className="p-card p-wide prose">
        <h1>Aplikace není nastavena</h1>
        <p>Chybí proměnné <code>VITE_SUPABASE_URL</code> a <code>VITE_SUPABASE_PUBLISHABLE_KEY</code>.
          Zkopírujte soubor <code>.env.example</code> na <code>.env</code>, doplňte údaje ze Supabase a aplikaci znovu sestavte
          (<code>npm run build</code>). Při nasazení přes GitHub Actions/Netlify/Vercel je nastavte v proměnných prostředí. Podrobnosti v README.</p>
      </div>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="p-shell light"><div className="p-card"><h1>Stránka nenalezena</h1><Link className="btn btn-block" to="/">Na úvod</Link></div></div>
  );
}
