import type { CSSProperties } from 'react';
import type { Theme, ThemeColors } from '../types';

export const DEFAULT_COLORS: ThemeColors = {
  background: '#0b1530',
  text: '#e8eefc',
  heading: '#f2b705',
  button: '#16295a',
  button_text: '#ffffff',
  accent: '#f2b705',
  correct: '#1f9d55',
  wrong: '#d64545',
};

export const DEFAULT_THEME: Required<Omit<Theme, 'colors'>> & { colors: ThemeColors } = {
  template: 'nocni-studio',
  title: 'Na lovu',
  subtitle: 'Vědomostní souboj s časem',
  intro_text: '',
  instructions: '',
  start_label: 'Začít hru',
  end_text: 'Děkujeme za hru!',
  intro_image: '',
  background_image: '',
  logo: '',
  colors: DEFAULT_COLORS,
  overlay_opacity: 0.55,
  sounds: true,
  animations: true,
};

export const THEME_TEMPLATES: { id: string; name: string; theme: Partial<Theme> }[] = [
  { id: 'nocni-studio', name: 'Noční studio (modrá a zlatá)', theme: { colors: DEFAULT_COLORS } },
  {
    id: 'modry-puls', name: 'Modrý puls',
    theme: { colors: { background: '#050b18', text: '#e6f1ff', heading: '#4da3ff', button: '#0f2647', button_text: '#ffffff', accent: '#4da3ff', correct: '#22a06b', wrong: '#e5484d' } },
  },
  {
    id: 'cerna-zlata', name: 'Černá a zlatá',
    theme: { colors: { background: '#0a0a0a', text: '#f5f0e1', heading: '#d4a017', button: '#1d1d1d', button_text: '#f5f0e1', accent: '#d4a017', correct: '#2e9e5b', wrong: '#cf3f3f' } },
  },
  {
    id: 'vysoky-kontrast', name: 'Vysoký kontrast',
    theme: { colors: { background: '#000000', text: '#ffffff', heading: '#ffff00', button: '#000000', button_text: '#ffffff', accent: '#ffff00', correct: '#00c853', wrong: '#ff1744' }, animations: false },
  },
];

export function resolveTheme(t: Theme | null | undefined) {
  const base = DEFAULT_THEME;
  const src = t ?? {};
  return {
    ...base,
    ...Object.fromEntries(Object.entries(src).filter(([, v]) => v !== undefined && v !== null)),
    colors: { ...base.colors, ...(src.colors ?? {}) },
    overlay_opacity: typeof src.overlay_opacity === 'number' ? src.overlay_opacity : base.overlay_opacity,
  } as typeof DEFAULT_THEME;
}

export function themeStyle(t: ReturnType<typeof resolveTheme>, bgUrl?: string | null): CSSProperties {
  const c = t.colors;
  return {
    ['--g-bg' as string]: c.background,
    ['--g-text' as string]: c.text,
    ['--g-heading' as string]: c.heading,
    ['--g-btn' as string]: c.button,
    ['--g-btn-text' as string]: c.button_text,
    ['--g-accent' as string]: c.accent,
    ['--g-correct' as string]: c.correct,
    ['--g-wrong' as string]: c.wrong,
    ['--g-overlay' as string]: String(t.overlay_opacity),
    backgroundImage: bgUrl ? `url("${bgUrl.replace(/"/g, '%22')}")` : undefined,
  };
}

export function prefersReducedMotion(): boolean {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}
