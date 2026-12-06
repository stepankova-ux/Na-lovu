import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { errorMessage } from '../services/api';

export function Spinner({ label = 'Načítám…' }: { label?: string }) {
  return <div className="spinner" role="status" aria-live="polite"><span className="spinner-dot" aria-hidden />{label}</div>;
}

export function ErrorBox({ error, onRetry }: { error: string | null; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="alert alert-error" role="alert">
      <span>{error}</span>
      {onRetry && <button className="btn btn-small" onClick={onRetry}>Zkusit znovu</button>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Modal({ title, children, onClose, wide, footer }: {
  title: string; children: ReactNode; onClose: () => void; wide?: boolean; footer?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    if (!ref.current?.contains(prev)) ref.current?.focus();
    return () => { prev?.focus?.(); };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal ${wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="btn-icon" onClick={onClose} aria-label="Zavřít">✕</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

interface ConfirmOpts { title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; requireText?: string }
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(async () => false);
interface Toast { id: number; text: string; kind: 'ok' | 'error' | 'info' }
const ToastCtx = createContext<(text: string, kind?: Toast['kind']) => void>(() => {});

export function UiProvider({ children }: { children: ReactNode }) {
  const [dlg, setDlg] = useState<(ConfirmOpts & { resolve: (v: boolean) => void }) | null>(null);
  const [typed, setTyped] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => { setTyped(''); setDlg({ ...o, resolve }); }), []);
  const toast = useCallback((text: string, kind: Toast['kind'] = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  const close = (v: boolean) => { dlg?.resolve(v); setDlg(null); };
  return (
    <ConfirmCtx.Provider value={confirm}>
      <ToastCtx.Provider value={toast}>
        {children}
        {dlg && (
          <Modal title={dlg.title} onClose={() => close(false)} footer={
            <>
              <button className="btn" onClick={() => close(false)}>Zrušit</button>
              <button className={`btn ${dlg.danger ? 'btn-danger' : 'btn-primary'}`}
                disabled={Boolean(dlg.requireText) && typed !== dlg.requireText}
                onClick={() => close(true)}>{dlg.confirmLabel ?? 'Potvrdit'}</button>
            </>
          }>
            <div>{dlg.message}</div>
            {dlg.requireText && (
              <label className="field">
                <span>Pro potvrzení napište <strong>{dlg.requireText}</strong></span>
                <input value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
              </label>
            )}
          </Modal>
        )}
        <div className="toasts" aria-live="polite">
          {toasts.map((t) => <div key={t.id} className={`toast toast-${t.kind}`}>{t.text}</div>)}
        </div>
      </ToastCtx.Provider>
    </ConfirmCtx.Provider>
  );
}

export const useConfirm = () => useContext(ConfirmCtx);
export const useToast = () => useContext(ToastCtx);

/** Obálka pro asynchronní akci tlačítka: zabrání dvojkliku, zobrazí chybu. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, okMsg?: string): Promise<T | undefined> => {
    if (busy) return undefined;
    setBusy(true);
    try {
      const r = await fn();
      if (okMsg) toast(okMsg, 'ok');
      return r;
    } catch (e) {
      toast(errorMessage(e), 'error');
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [busy, toast]);
  return { busy, run };
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} className={`tab ${value === t.id ? 'tab-active' : ''}`} onClick={() => onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children, error }: { label: string; hint?: ReactNode; children: ReactNode; error?: string | null }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}

/** Číselné pole s možností „vypnuto“ (null). */
export function NumberField({ label, value, onChange, min = 0, max, nullable, hint, suffix = 's' }: {
  label: string; value: number | null; onChange: (v: number | null) => void; min?: number; max?: number;
  nullable?: boolean; hint?: ReactNode; suffix?: string;
}) {
  const off = value === null;
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="row gap-s">
        {nullable && (
          <label className="check">
            <input type="checkbox" checked={!off} onChange={(e) => onChange(e.target.checked ? Math.max(min, 1) : null)} /> zapnuto
          </label>
        )}
        <input type="number" inputMode="numeric" min={min} max={max} step={1} disabled={off} value={off ? '' : value}
          onChange={(e) => { const n = parseInt(e.target.value, 10); onChange(Number.isFinite(n) ? n : min); }} style={{ maxWidth: 120 }}
          aria-label={label} />
        <span className="muted">{suffix}</span>
      </div>
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}

export function Badge({ children, kind = 'neutral' }: { children: ReactNode; kind?: 'neutral' | 'ok' | 'warn' | 'error' | 'info' }) {
  return <span className={`badge badge-${kind}`}>{children}</span>;
}

export function Warnings({ items }: { items: string[] | undefined | null }) {
  if (!items?.length) return null;
  return <div className="alert alert-warn"><ul>{items.map((w, i) => <li key={i}>{w}</li>)}</ul></div>;
}

export { errorMessage };
