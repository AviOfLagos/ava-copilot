/**
 * Help › Report a problem, as the extension's (src/side-panel/feedback/url.ts): GitHub's issue forms with the app's
 * version filled in. Nothing is sent from the app; the link opens in his browser and he submits it there.
 */
export const ISSUES_URL = 'https://github.com/AviOfLagos/ava-copilot/issues/new';

/** "Ava app 0.3.1 (Ava Brain 0.3.1)", or without Ava Brain's when it is not answering. */
export const appVersionLine = (app: string, brain: string | null) =>
  brain && brain !== app ? `Ava app ${app} (Ava Brain ${brain})` : `Ava app ${app}`;

/** The issue form's address with its fields filled in (GitHub reads them by each field's id). */
export function issueUrl(kind: 'bug' | 'idea', fields: { version: string }): string {
  const params = new URLSearchParams(
    kind === 'bug'
      ? { template: 'bug_report.yml', version: fields.version, browser: 'Ava app on macOS' }
      : { template: 'feature_request.yml' },
  );
  return `${ISSUES_URL}?${params}`;
}
