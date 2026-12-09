/**
 * One line about the open mic for the app server's log (/api/agent/mic-log) and this browser's console:
 * why it switched off, or what happened to words heard but not yet sent. Never waits, never fails.
 */
export function micLog(line: string) {
  console.info(`[mic] ${line}`);
  if (typeof window === 'undefined') return;
  try {
    void fetch('/api/agent/mic-log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ line }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // Not logged.
  }
}
