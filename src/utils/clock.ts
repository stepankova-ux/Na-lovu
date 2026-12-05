/**
 * Odhad posunu mezi hodinami serveru a klienta. Klient čas pouze zobrazuje,
 * rozhoduje vždy server. Posun se počítá z odpovědi s korekcí na polovinu RTT.
 */
let offsetMs = 0;
let bestRtt = Infinity;

export function updateOffset(serverNowIso: string, sentAt: number, receivedAt: number) {
  const rtt = receivedAt - sentAt;
  const server = new Date(serverNowIso).getTime();
  const estimate = server + rtt / 2 - receivedAt;
  // preferujeme měření s nejkratší odezvou, ale pomalu se přizpůsobujeme
  if (rtt <= bestRtt * 1.5 || !Number.isFinite(bestRtt)) {
    bestRtt = Math.min(bestRtt, rtt);
    offsetMs = Number.isFinite(offsetMs) && offsetMs !== 0 ? offsetMs * 0.5 + estimate * 0.5 : estimate;
  }
}

export function serverNow(): number {
  return Date.now() + offsetMs;
}

export function msUntil(iso: string | null | undefined): number {
  if (!iso) return Infinity;
  return new Date(iso).getTime() - serverNow();
}
