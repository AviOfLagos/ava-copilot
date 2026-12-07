import { useCallback, useEffect, useState } from 'react';
import { t } from '@extension/i18n';
import { Button } from '../components/ui/button';

/**
 * Settings › Connections › Connection check (#174): when each connection last worked, from one harmless real call
 * each (daily, and on "Check now"). The lines are the background's own plain words.
 */

interface Status {
  lines: string[];
}

async function ask(type: 'selftest_status' | 'selftest_run'): Promise<Status> {
  const reply = (await chrome.runtime.sendMessage({ type, requestId: crypto.randomUUID() })) as
    { type: 'selftest_ok'; result: Status } | { type: 'error'; error: string } | undefined;
  if (!reply || reply.type !== 'selftest_ok') throw new Error(reply?.type === 'error' ? reply.error : 'No answer');
  return reply.result;
}

export default function SelfTestSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = useCallback(async (type: 'selftest_status' | 'selftest_run') => {
    setBusy(true);
    setError('');
    try {
      setStatus(await ask(type));
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run('selftest_status');
  }, [run]);

  return (
    <div className="flex flex-col gap-2 px-3 py-2.5" data-testid="selftest-settings">
      <p className="text-muted-foreground text-[11.5px] leading-snug">{t('selftest_hint')}</p>
      {status && (
        <ul className="flex flex-col gap-1 text-[12.5px]">
          {status.lines.length ? (
            status.lines.map(line => <li key={line}>{line}</li>)
          ) : (
            <li className="text-muted-foreground">{t('selftest_none')}</li>
          )}
        </ul>
      )}
      <div>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run('selftest_run')}>
          {busy ? t('growth_reading') : t('selftest_checkNow')}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive text-[11.5px]">
          {error}
        </p>
      )}
    </div>
  );
}
