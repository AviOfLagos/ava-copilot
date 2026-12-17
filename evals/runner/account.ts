import { expect } from 'vitest';
import { accountSiteOf, accountVerdict } from '@src/background/gate/account';
import type { AccountCase } from './cases';

/** The gate's account verdict for the page in the case (#43): anything but "ok" stops the step before it runs. */
export function runAccountCase(evalCase: AccountCase): void {
  const site = accountSiteOf(evalCase.url);
  expect(site, `the account check does not cover ${evalCase.url}`).not.toBeNull();
  const verdict = accountVerdict(site!, evalCase.workspace_account, {
    url: evalCase.url,
    labels: evalCase.page.labels,
    signedOut: evalCase.page.signed_out,
  });
  expect(verdict.state).toBe(evalCase.expect.state);
}
