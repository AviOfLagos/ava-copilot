/**
 * What's new, for the extension's update checker (src/background/update/check.ts reads version.json.ts, which
 * reads this). The version number itself always comes from the repo's own package.json (see site.ts's VERSION);
 * only these two fields are maintained by hand, and only need updating alongside a real version bump
 * (`pnpm update-version`) — see docs/task.md for the release checklist. CI checks the date against CHANGELOG.md
 * (scripts/check-release-drift.mjs).
 */
export const RELEASE = {
  released: '2026-11-28',
  notes: [
    'Ava can be in WhatsApp groups. Every group starts off; in one you turn on, she answers only when asked.',
    'Ava can make and send pictures on WhatsApp, and send files from folders you share.',
    'Other people can talk to your Ava by texting a join code you make.',
  ],
};
