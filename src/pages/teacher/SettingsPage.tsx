import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../services/supabase';
import { api, errorMessage } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { Field, useAction, useConfirm, useToast } from '../../components/ui';
import { downloadJson, fileStamp } from '../../utils/exportFile';

export function SettingsPage() {
  const { session, refreshProfile } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const { busy, run } = useAction();
  const [name, setName] = useState('');
  const [retention, setRetention] = useState(365);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const uid = session!.user.id;

  useEffect(() => {
    supabase.from('profiles').select('display_name, retention_days').eq('id', uid).maybeSingle().then(({ data }) => {
      if (data) { setName(data.display_name); setRetention(data.retention_days); }
    });
  }, [uid]);

  return (
    <div>
      <h1>Nastavení účtu</h1>
      <section className="card">
        <h2>Profil</h2>
        <p className="muted">E-mail: {session!.user.email}</p>
        <Field label="Zobrazované jméno"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></Field>
        <Field label="Doba uchování výsledků ukončených soutěží (dny)" hint="Po uplynutí se soutěž včetně výsledků automaticky smaže (30–3650 dní).">
          <input type="number" min={30} max={3650} value={retention} onChange={(e) => setRetention(Number(e.target.value))} className="w-num" />
        </Field>
        <button className="btn btn-primary" onClick={async () => {
          const { error } = await supabase.from('profiles').update({ display_name: name.trim(), retention_days: Math.min(3650, Math.max(30, retention)) }).eq('id', uid);
          if (error) toast(errorMessage(error), 'error'); else { toast('Uloženo.'); void refreshProfile(); }
        }}>Uložit</button>
      </section>
      <section className="card">
        <h2>Změna hesla</h2>
        <Field label="Nové heslo"><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <Field label="Nové heslo znovu"><input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
        <button className="btn" disabled={busy || pw.length < 8 || pw !== pw2} onClick={() => run(async () => {
          const { error } = await supabase.auth.updateUser({ password: pw });
          if (error) throw error;
          setPw(''); setPw2('');
        }, 'Heslo změněno.')}>Změnit heslo</button>
        {pw && pw.length < 8 && <p className="field-error">Alespoň 8 znaků.</p>}
      </section>
      <section className="card">
        <h2>Export a smazání účtu</h2>
        <p>Export obsahuje všechna vaše data včetně výsledků vašich soutěží (přezdívky žáků, skóre).</p>
        <button className="btn" disabled={busy} onClick={() => run(async () => downloadJson(`na-lovu-ucet_${fileStamp()}.json`, await api.accountExport()), 'Export stažen.')}>Exportovat všechna data</button>
        <hr />
        <p>Smazání účtu nevratně odstraní účet, otázky, kvízy, soutěže i všechny výsledky.</p>
        <button className="btn btn-danger" disabled={busy} onClick={async () => {
          if (!(await confirm({ title: 'Smazat účet', danger: true, requireText: 'SMAZAT ÚČET', confirmLabel: 'Smazat účet navždy',
            message: 'Doporučujeme nejprve stáhnout export. Tuto akci nelze vrátit.' }))) return;
          await run(async () => {
            const { error } = await supabase.functions.invoke('delete-account', { method: 'POST' });
            if (error) throw new Error('Smazání se nezdařilo. Je nasazena Edge Function „delete-account“? ' + errorMessage(error));
            await supabase.auth.signOut();
            nav('/');
          }, 'Účet byl smazán.');
        }}>Smazat účet</button>
      </section>
    </div>
  );
}
