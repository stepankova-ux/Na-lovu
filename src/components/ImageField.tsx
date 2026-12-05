import { useState } from 'react';
import { uploadImage } from '../services/api';
import { mediaUrl } from '../utils/config';
import { useToast, errorMessage } from './ui';

export function ImageField({ label, value, onChange }: { label: string; value: string | null | undefined; onChange: (v: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const url = mediaUrl(value);
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="row gap-s wrap">
        {url && <img src={url} alt="" className="thumb" />}
        <label className="btn btn-small">
          {busy ? 'Nahrávám…' : value ? 'Změnit obrázek' : 'Nahrát obrázek'}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden disabled={busy}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              setBusy(true);
              try { onChange(await uploadImage(f)); } catch (err) { toast(errorMessage(err), 'error'); } finally { setBusy(false); }
            }} />
        </label>
        {value && <button type="button" className="btn btn-small" onClick={() => onChange(null)}>Odebrat</button>}
      </div>
      <span className="field-hint">PNG, JPEG, WebP nebo GIF, nejvýše 2 MB.</span>
    </div>
  );
}
