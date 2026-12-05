import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrCode({ value, size = 240, label }: { value: string; size?: number; label?: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    QRCode.toDataURL(value, { width: size * 2, margin: 1, errorCorrectionLevel: 'M' }).then(setUrl).catch(() => setUrl(''));
  }, [value, size]);
  if (!url) return null;
  return <img src={url} width={size} height={size} alt={label ?? `QR kód: ${value}`} className="qr" />;
}

export async function downloadQr(value: string, filename: string) {
  const url = await QRCode.toDataURL(value, { width: 1024, margin: 2, errorCorrectionLevel: 'M' });
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}
