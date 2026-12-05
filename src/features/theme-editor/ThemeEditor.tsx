import { useState } from 'react';
import { supabase } from '../../services/supabase';
import { errorMessage } from '../../services/api';
import { useAuth } from '../../hooks/useAuth';
import { useAsync } from '../../hooks/useAsync';
import type { GameMode, Settings, Theme, ThemeColors } from '../../types';
import { Field, useConfirm, useToast } from '../../components/ui';
import { ImageField } from '../../components/ImageField';
import { DEFAULT_THEME, THEME_TEMPLATES, resolveTheme } from '../../utils/theme';
import { rulesText } from '../../utils/format';
import { GameScreen } from '../gameplay/GameScreen';

const COLOR_LABELS: Record<keyof ThemeColors, string> = {
  background: 'Pozadí', text: 'Text', heading: 'Nadpisy', button: 'Tlačítka', button_text: 'Text tlačítek',
  accent: 'Akcent (časomíra)', correct: 'Správná odpověď', wrong: 'Chybná odpověď',
};

const PREVIEW_Q = {
  text: 'Kdo napsal román Válka s mloky?', image_path: null, seq: 3,
  options: [{ id: 'a', text: 'Karel Čapek' }, { id: 'b', text: 'Jaroslav Hašek' }, { id: 'c', text: 'Vladislav Vančura' }, { id: 'd', text: 'Bohumil Hrabal' }],
};

export function ThemeEditor({ value, onChange, mode, settings, onExhaust }: {
  value: Theme; onChange: (t: Theme) => void; mode: GameMode; settings: Settings; onExhaust: 'end' | 'cycle';
}) {
  const { session } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const [device, setDevice] = useState<'mobile' | 'pc'>('pc');
  const [previewPhase, setPreviewPhase] = useState<'question' | 'feedback'>('question');
  const saved = useAsync(async () => {
    const { data, error } = await supabase.from('quiz_themes').select('*').order('name');
    if (error) throw error;
    return data as { id: string; name: string; config: Theme }[];
  }, []);
  const r = resolveTheme(value);
  const set = (patch: Partial<Theme>) => onChange({ ...value, ...patch });
  const setColor = (k: keyof ThemeColors, v: string) => onChange({ ...value, colors: { ...(value.colors ?? {}), [k]: v } });

  return (
    <div className="theme-editor">
      <div className="theme-form">
        <div className="row gap-s wrap">
          <select aria-label="Šablona" value="" onChange={(e) => {
            const tpl = THEME_TEMPLATES.find((x) => x.id === e.target.value);
            const own = saved.data?.find((x) => x.id === e.target.value);
            if (tpl) onChange({ ...value, ...tpl.theme, template: tpl.id, colors: { ...DEFAULT_THEME.colors, ...tpl.theme.colors } });
            if (own) onChange({ ...own.config });
          }}>
            <option value="">Použít šablonu…</option>
            <optgroup label="Vestavěné">{THEME_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
            {!!saved.data?.length && <optgroup label="Moje šablony">{saved.data.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
          </select>
          <button type="button" className="btn btn-small" onClick={async () => {
            const name = window.prompt('Název šablony vzhledu');
            if (!name?.trim()) return;
            const { error } = await supabase.from('quiz_themes').insert({ owner_id: session!.user.id, name: name.trim(), config: value });
            if (error) toast(errorMessage(error), 'error'); else { toast('Šablona uložena.'); void saved.reload(); }
          }}>Uložit jako šablonu</button>
          <button type="button" className="btn btn-small" onClick={async () => {
            if (await confirm({ title: 'Obnovit výchozí vzhled', message: 'Všechna nastavení vzhledu tohoto kvízu se vrátí na výchozí hodnoty.' })) onChange({});
          }}>Obnovit výchozí vzhled</button>
        </div>
        <Field label="Název hry"><input value={value.title ?? ''} placeholder={DEFAULT_THEME.title} onChange={(e) => set({ title: e.target.value })} maxLength={100} /></Field>
        <Field label="Podnadpis"><input value={value.subtitle ?? ''} placeholder={DEFAULT_THEME.subtitle} onChange={(e) => set({ subtitle: e.target.value })} maxLength={200} /></Field>
        <Field label="Úvodní text"><textarea rows={2} value={value.intro_text ?? ''} onChange={(e) => set({ intro_text: e.target.value })} maxLength={2000} /></Field>
        <Field label="Doplňující instrukce" hint="Skutečná pravidla se zobrazí vždy automaticky a nelze je skrýt.">
          <textarea rows={2} value={value.instructions ?? ''} onChange={(e) => set({ instructions: e.target.value })} maxLength={2000} />
        </Field>
        <Field label="Text startovacího tlačítka"><input value={value.start_label ?? ''} placeholder={DEFAULT_THEME.start_label} onChange={(e) => set({ start_label: e.target.value })} maxLength={40} /></Field>
        <Field label="Závěrečný text"><input value={value.end_text ?? ''} placeholder={DEFAULT_THEME.end_text} onChange={(e) => set({ end_text: e.target.value })} maxLength={300} /></Field>
        <ImageField label="Úvodní obrázek" value={value.intro_image} onChange={(v) => set({ intro_image: v ?? '' })} />
        <ImageField label="Obrázek pozadí" value={value.background_image} onChange={(v) => set({ background_image: v ?? '' })} />
        <ImageField label="Logo" value={value.logo} onChange={(v) => set({ logo: v ?? '' })} />
        <div className="color-grid">
          {(Object.keys(COLOR_LABELS) as (keyof ThemeColors)[]).map((k) => (
            <label key={k} className="color-field">
              <input type="color" value={r.colors[k]} onChange={(e) => setColor(k, e.target.value)} />
              <span>{COLOR_LABELS[k]}</span>
            </label>
          ))}
        </div>
        <Field label={`Průhlednost překryvu pozadí: ${Math.round(r.overlay_opacity * 100)} %`}>
          <input type="range" min={0} max={0.95} step={0.05} value={r.overlay_opacity} onChange={(e) => set({ overlay_opacity: Number(e.target.value) })} />
        </Field>
        <label className="check"><input type="checkbox" checked={r.sounds} onChange={(e) => set({ sounds: e.target.checked })} /> Zvuky (hráč je může vypnout)</label>
        <label className="check"><input type="checkbox" checked={r.animations} onChange={(e) => set({ animations: e.target.checked })} /> Animace (respektuje nastavení „omezit pohyb“)</label>
      </div>

      <div className="theme-preview">
        <div className="row gap-s wrap">
          <button type="button" className={`btn btn-small ${device === 'pc' ? 'btn-primary' : ''}`} onClick={() => setDevice('pc')}>Počítač</button>
          <button type="button" className={`btn btn-small ${device === 'mobile' ? 'btn-primary' : ''}`} onClick={() => setDevice('mobile')}>Mobil</button>
          <button type="button" className="btn btn-small" onClick={() => setPreviewPhase(previewPhase === 'question' ? 'feedback' : 'question')}>
            {previewPhase === 'question' ? 'Ukázat zpětnou vazbu' : 'Ukázat otázku'}
          </button>
        </div>
        <div className={`device device-${device}`}>
          <GameScreen preview theme={r} mode={mode} phase={previewPhase} remainingMs={settings.initial_time_s * 1000 - 7400}
            correct={2} wrong={1} target={settings.target_correct} question={PREVIEW_Q}
            selectedId={previewPhase === 'feedback' ? 'b' : null} correctId={previewPhase === 'feedback' ? 'a' : null}
            isCorrect={false} deltaMs={previewPhase === 'feedback' ? -settings.penalty_s * 1000 : null} />
        </div>
        <div className="card small">
          <strong>Pravidla zobrazená hráčům</strong>
          <ul>{rulesText(mode, settings, onExhaust).map((x, i) => <li key={i}>{x}</li>)}</ul>
        </div>
      </div>
    </div>
  );
}
