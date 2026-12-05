import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { supabase } from '../services/supabase';
import { useAuth } from '../hooks/useAuth';

const NAV = [
  { to: '/ucitel', label: 'Přehled', end: true },
  { to: '/ucitel/otazky', label: 'Databáze otázek' },
  { to: '/ucitel/okruhy', label: 'Předměty a okruhy' },
  { to: '/ucitel/kvizy', label: 'Moje kvízy' },
  { to: '/ucitel/souteze', label: 'Moje soutěže' },
  { to: '/ucitel/vysledky', label: 'Výsledky a statistiky' },
  { to: '/ucitel/import', label: 'Import a export' },
  { to: '/ucitel/archiv', label: 'Archiv' },
  { to: '/ucitel/nastaveni', label: 'Nastavení účtu' },
];

export function TeacherLayout() {
  const { displayName } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  return (
    <div className="t-shell">
      <a href="#main" className="skip-link">Přeskočit na obsah</a>
      <header className="t-header">
        <button className="btn-icon t-menu-btn" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>☰</button>
        <NavLink to="/ucitel" className="t-brand"><img src="./assets/favicon.svg" alt="" width={28} height={28} /> Na lovu</NavLink>
        <span className="t-user muted">{displayName}</span>
        <button className="btn btn-small" onClick={async () => { await supabase.auth.signOut(); nav('/ucitel/prihlaseni'); }}>Odhlásit</button>
      </header>
      <div className="t-body">
        <nav className={`t-nav ${open ? 'open' : ''}`} aria-label="Hlavní navigace" onClick={() => setOpen(false)}>
          {NAV.map((n) => <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => (isActive ? 'active' : '')}>{n.label}</NavLink>)}
          <NavLink to="/soukromi">Ochrana údajů</NavLink>
        </nav>
        <main id="main" className="t-main" tabIndex={-1}><Outlet /></main>
      </div>
    </div>
  );
}
