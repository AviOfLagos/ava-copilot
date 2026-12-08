import type {
  DesktopWorkspacesReply,
  MirrorGrowth,
  MirrorMove,
  MirrorOffer,
  MirrorPlaceItem,
  MirrorProduct,
  MirrorWorkspace,
  ProductFields,
  WorkspacesChange,
} from '@protocol';

/**
 * The words of the Workspaces, Product and Numbers views (docs/desktop-port.md §3, wave 2), the same as the
 * extension's (public/_locales/en) and in its order, so he finds things in the same place in both. Plain functions,
 * tested on their own.
 */

export const STALE_MS = 5 * 60_000;

/** Whether the picture is missing or old, in his words; null when it is current. */
export function freshness(reply: Pick<DesktopWorkspacesReply, 'receivedAt'>, now: number): string | null {
  if (reply.receivedAt === null) {
    return 'Your workspaces are kept by Ava in your browser. Open your browser and they show up here.';
  }
  if (now - reply.receivedAt < STALE_MS) return null;
  const minutes = Math.round((now - reply.receivedAt) / 60_000);
  const when = minutes < 90 ? `${minutes} minutes ago` : `${Math.round(minutes / 60)} hours ago`;
  return `This is how it looked ${when}, when your browser was last open. What you change here is done once your browser opens.`;
}

/** The newest change the browser could not make, while it is recent. */
export function recentFailure(reply: Pick<DesktopWorkspacesReply, 'failed'>, now: number) {
  const last = reply.failed[0];
  return last && now - last.at < 10 * 60_000 ? last : null;
}

/** Whether a change about this thing still waits for the browser. */
export function waiting(reply: Pick<DesktopWorkspacesReply, 'pending'>, test: (change: WorkspacesChange) => boolean) {
  return reply.pending.some(item => test(item.change));
}

// ── Workspaces ───────────────────────────────────────────────────────────────────────────────────────────────

export const WORKSPACES_HINT =
  'The starred workspace is the default: new chats, background runs and routing fall back to it when nothing else decides.';

export const KIND_WORDS: Record<MirrorPlaceItem['kind'], string> = {
  task: 'Task',
  thread: 'Chat',
  meeting: 'Meeting',
  kb: 'Knowledge',
};
const KIND_PLURAL: Record<MirrorPlaceItem['kind'], [string, string]> = {
  task: ['task', 'tasks'],
  thread: ['chat', 'chats'],
  meeting: ['meeting', 'meetings'],
  kb: ['knowledge item', 'knowledge items'],
};

/** "2 tasks · 1 chat", or "Nothing in it yet". */
export function countsLine(counts: MirrorWorkspace['counts']): string {
  const parts = (Object.keys(KIND_PLURAL) as MirrorPlaceItem['kind'][])
    .filter(kind => counts[kind] > 0)
    .map(kind => `${counts[kind]} ${KIND_PLURAL[kind][counts[kind] === 1 ? 0 : 1]}`);
  return parts.length ? parts.join(' · ') : 'Nothing in it yet';
}

/** A workspace's line under its name, as in the extension: what it is, then its accounts and what is in it. */
export function workspaceHint(workspace: MirrorWorkspace): string {
  const accounts = Object.values(workspace.accounts).filter(value => value?.trim()).length;
  return [workspace.about.split('\n')[0], accounts ? `${accounts} accounts` : '', countsLine(workspace.counts)]
    .filter(Boolean)
    .join(' · ');
}

/** Who put a thing where it is. Only his own placing is never moved by Ava. */
export function setByWords(setBy: MirrorPlaceItem['setBy']): string {
  if (setBy === 'avi') return 'placed by you';
  if (setBy === 'rule') return 'placed by a rule';
  if (setBy === 'ava') return 'placed by Ava';
  return '';
}

export function offerTitle(offer: MirrorOffer, count = offer.items.length): string {
  return offer.kind === 'wrong'
    ? `${count} may belong in ${offer.workspaceName} instead`
    : `${count} ${count === 1 ? 'thing' : 'things'} with no workspace ${count === 1 ? 'looks' : 'look'} like ${offer.workspaceName}`;
}

const BY_WORDS: Record<MirrorMove['by'], string> = {
  sheet: 'by you',
  offer: 'on your yes',
  rule: 'by a rule',
  voice: 'by voice',
  agent: 'by Ava in a chat',
};

/** "Moved 2 to Harbor by a rule · Undo until 3 Dec". */
export function moveLine(move: MirrorMove): string {
  const things = move.count === 1 ? '1 thing' : `${move.count} things`;
  return `Moved ${things} to ${move.workspaceName} ${BY_WORDS[move.by]}`;
}

export function undoLeft(move: MirrorMove, now: number): string {
  const left = move.undoUntil - now;
  if (left <= 0) return 'too long ago to undo';
  const hours = Math.round(left / 3_600_000);
  return hours >= 48 ? `undo for ${Math.round(hours / 24)} more days` : `undo for ${Math.max(1, hours)} more hours`;
}

/** The keywords as he types them: separated by commas, without blanks. */
export const keywordsFromText = (text: string) =>
  text
    .split(',')
    .map(word => word.trim().slice(0, 60))
    .filter(Boolean);

const sameName = (a: string, b: string) =>
  a.toLowerCase().replace(/[^a-z0-9]+/g, '') === b.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** "There's already a workspace called Harbor" for a name another workspace has, else null. */
export function nameTaken(workspaces: MirrorWorkspace[], id: string, name: string): string | null {
  const clash = workspaces.find(item => item.id !== id && name.trim() && sameName(item.name, name));
  return clash ? `There's already a workspace called ${clash.name}. Pick another name.` : null;
}

export const ACCOUNT_LABELS: { key: keyof MirrorWorkspace['accounts']; label: string; placeholder: string }[] = [
  { key: 'google', label: 'Google', placeholder: 'you@company.com' },
  { key: 'x', label: 'X', placeholder: '@handle' },
  { key: 'linkedin', label: 'LinkedIn', placeholder: 'Your name, or the company page' },
  { key: 'youtube', label: 'YouTube', placeholder: 'Channel name' },
  { key: 'instagram', label: 'Instagram', placeholder: '@handle' },
  { key: 'slack', label: 'Slack', placeholder: 'workspace.slack.com' },
  { key: 'github', label: 'GitHub', placeholder: 'account or org' },
];

// ── Product ──────────────────────────────────────────────────────────────────────────────────────────────────

export const NOT_SET = 'Not set';
export const PRODUCT_HINT =
  'The facts every agent takes about what this workspace sells. A field left empty reads “not set”, and agents say they do not know it.';

const SOCIAL = ['x', 'linkedin', 'youtube', 'instagram', 'reddit'] as const;
type Social = (typeof SOCIAL)[number];
const SOCIAL_LABELS: Record<Social, string> = {
  x: 'X',
  linkedin: 'LinkedIn',
  youtube: 'YouTube',
  instagram: 'Instagram',
  reddit: 'Reddit',
};

export type FieldKind = 'text' | 'long' | 'lines' | 'number' | 'select';
export interface ProductField {
  key: string;
  label: string;
  kind: FieldKind;
  options?: { value: string; label: string }[];
}

// The extension's groups and fields, in its order (src/side-panel/workspaces/ProductFields.tsx)
export const PRODUCT_GROUPS: { title: string; fields: ProductField[] }[] = [
  {
    title: 'The product',
    fields: [
      { key: 'name', label: 'Product name', kind: 'text' },
      { key: 'url', label: 'Site', kind: 'text' },
      { key: 'oneLiner', label: 'In one line', kind: 'long' },
      {
        key: 'stage',
        label: 'Stage',
        kind: 'select',
        options: [
          { value: 'beta', label: 'Beta' },
          { value: 'live', label: 'Live' },
        ],
      },
      { key: 'audience', label: 'Who it is for (one per line, most valuable first)', kind: 'lines' },
      { key: 'problem', label: 'The problem it solves', kind: 'long' },
      { key: 'alternatives', label: 'What people use instead (one per line)', kind: 'lines' },
      { key: 'differentiators', label: 'Why this one (one per line, each one provable)', kind: 'lines' },
      { key: 'pricing', label: 'Pricing, exactly as on the site', kind: 'long' },
      { key: 'never', label: 'Never say or do (one per line)', kind: 'lines' },
    ],
  },
  {
    title: 'Where it lives',
    fields: [
      { key: 'repo', label: 'Repo (owner/name)', kind: 'text' },
      { key: 'adminUrl', label: 'Admin console address', kind: 'text' },
      { key: 'adminAccount', label: 'Admin login', kind: 'text' },
      { key: 'api', label: 'Numbers API address', kind: 'text' },
      {
        key: 'slack',
        label: 'Slack channels with its notifications (one per line: #name, then the channel id if you know it)',
        kind: 'lines',
      },
      ...SOCIAL.map(platform => ({ key: `social_${platform}`, label: SOCIAL_LABELS[platform], kind: 'text' as const })),
    ],
  },
  {
    title: 'Outreach',
    fields: [
      { key: 'emailFrom', label: 'Outreach email comes from', kind: 'text' },
      { key: 'replyTo', label: 'Replies go to', kind: 'text' },
      { key: 'postal', label: 'Postal address for email footers', kind: 'long' },
      {
        key: 'notify',
        label: 'Tell me on',
        kind: 'select',
        options: [
          { value: 'whatsapp', label: 'WhatsApp' },
          { value: 'slack', label: 'Slack' },
          { value: 'both', label: 'Both' },
        ],
      },
    ],
  },
  {
    title: 'Goals and limits',
    fields: [
      { key: 'northStar', label: 'North star metric', kind: 'text' },
      { key: 'weeklyTarget', label: 'Weekly target', kind: 'number' },
      { key: 'budget', label: 'Marketing budget (USD)', kind: 'number' },
      { key: 'betaTesters', label: 'Beta testers a week', kind: 'number' },
      { key: 'betaPlan', label: 'Beta plan', kind: 'text' },
      { key: 'betaDays', label: 'Beta length (days)', kind: 'number' },
    ],
  },
];

export type ProductForm = Record<string, string>;

const shownNumber = (value: number | null | undefined) => (value ? String(value) : '');

/** A product as the form holds it, every field as typed; null (no product yet) gives empty fields. */
export function productToForm(product: MirrorProduct | null): ProductForm {
  const form: ProductForm = {
    name: product?.name ?? '',
    url: product?.url ?? '',
    oneLiner: product?.oneLiner ?? '',
    stage: product?.stage ?? '',
    audience: (product?.audience ?? []).join('\n'),
    problem: product?.problem ?? '',
    alternatives: (product?.alternatives ?? []).join('\n'),
    differentiators: (product?.differentiators ?? []).join('\n'),
    pricing: product?.pricing ?? '',
    never: (product?.never ?? []).join('\n'),
    repo: product?.repo ?? '',
    adminUrl: product?.superAdmin?.url ?? '',
    adminAccount: product?.superAdmin?.account ?? '',
    api: product?.agentApi?.baseUrl ?? '',
    slack: (product?.slackChannels ?? [])
      .map(channel => [channel.name, channel.id].filter(Boolean).join(' '))
      .join('\n'),
    emailFrom: product?.email?.from ?? '',
    replyTo: product?.email?.replyTo ?? '',
    postal: product?.postalAddress ?? '',
    notify: product?.notify ?? '',
    northStar: product?.northStar?.metric ?? '',
    weeklyTarget: shownNumber(product?.northStar?.weeklyTarget),
    budget: product?.budget ? String(product.budget.totalUsd) : '',
    betaTesters: shownNumber(product?.betaRule?.testersPerWeek),
    betaPlan: product?.betaRule?.plan ?? '',
    betaDays: shownNumber(product?.betaRule?.days),
  };
  for (const platform of SOCIAL) form[`social_${platform}`] = product?.social[platform]?.handle ?? '';
  return form;
}

/** A number as typed, or null when the field is empty or does not hold one. */
export function numberFromText(text: string): number | null {
  const value = Number(text.trim());
  return text.trim() !== '' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** The number fields that hold something that is not a number, by label. */
export function badNumbers(form: ProductForm): string[] {
  return PRODUCT_GROUPS.flatMap(group => group.fields)
    .filter(field => field.kind === 'number' && form[field.key]?.trim() && numberFromText(form[field.key]) === null)
    .map(field => field.label);
}

const lines = (text: string) =>
  text
    .split('\n')
    .map(row => row.trim())
    .filter(Boolean)
    .slice(0, 12)
    .map(row => row.slice(0, 200));
const cut = (text: string, max: number) => text.trim().slice(0, max);

/**
 * The form as the product's fields. What is only half there (a north star with no target) is sent as typed: the
 * browser's own clean-up stores it as "not set", never with a made-up value. What was spent stays the browser's.
 */
export function productFromForm(form: ProductForm, before: MirrorProduct | null): ProductFields {
  const social: ProductFields['social'] = {};
  for (const platform of SOCIAL) {
    const handle = cut(form[`social_${platform}`] ?? '', 200);
    if (handle) social[platform] = { handle, account: before?.social[platform]?.account ?? '' };
  }
  const budget = numberFromText(form.budget ?? '');
  const testers = numberFromText(form.betaTesters ?? '') ?? 0;
  const days = numberFromText(form.betaDays ?? '') ?? 0;
  const plan = cut(form.betaPlan ?? '', 40);
  const metric = cut(form.northStar ?? '', 200);
  const target = numberFromText(form.weeklyTarget ?? '') ?? 0;
  return {
    name: cut(form.name ?? '', 80),
    url: cut(form.url ?? '', 200),
    oneLiner: cut(form.oneLiner ?? '', 300),
    audience: lines(form.audience ?? ''),
    problem: cut(form.problem ?? '', 600),
    alternatives: lines(form.alternatives ?? ''),
    differentiators: lines(form.differentiators ?? ''),
    pricing: cut(form.pricing ?? '', 600),
    stage: form.stage === 'beta' || form.stage === 'live' ? form.stage : null,
    repo: cut(form.repo ?? '', 120),
    superAdmin: form.adminUrl?.trim()
      ? { url: cut(form.adminUrl, 200), account: cut(form.adminAccount ?? '', 200) }
      : null,
    slackChannels: lines(form.slack ?? '').map(row => {
      const [name = '', id = ''] = row.split(/\s+/);
      const channel = /^[CGD][A-Z0-9]{6,}$/.test(name) && !id ? { name: '', id: name } : { name, id };
      return { name: channel.name.slice(0, 80), id: channel.id.slice(0, 40) };
    }),
    agentApi: form.api?.trim() ? { kind: 'suture-agent-v1', baseUrl: cut(form.api, 300) } : null,
    social,
    email: form.emailFrom?.trim()
      ? { from: cut(form.emailFrom, 200), replyTo: cut(form.replyTo ?? '', 200), via: 'nexmail' }
      : null,
    postalAddress: cut(form.postal ?? '', 300),
    notify: form.notify === 'whatsapp' || form.notify === 'slack' || form.notify === 'both' ? form.notify : null,
    northStar: metric || target ? { metric, weeklyTarget: target } : null,
    budget: budget === null ? null : { totalUsd: budget, spentUsd: before?.budget?.spentUsd ?? 0 },
    betaRule: testers || days || plan ? { testersPerWeek: testers, days, plan } : null,
    never: lines(form.never ?? ''),
  };
}

/** A field as read: its words, the option's name, or "Not set". */
export function shownField(field: ProductField, form: ProductForm): string {
  const value = (form[field.key] ?? '').trim();
  if (!value) return NOT_SET;
  if (field.kind === 'select') return field.options?.find(option => option.value === value)?.label ?? NOT_SET;
  if (field.kind === 'lines') return value.split('\n').filter(Boolean).join('; ');
  return value;
}

/** What is left of the budget, as the ledger counts it (read only here). */
export function budgetLine(product: MirrorProduct | null): string | null {
  if (!product?.budget) return null;
  const usd = (value: number) => `$${value.toFixed(2)}`;
  const left = Math.max(0, product.budget.totalUsd - product.budget.spentUsd);
  return `${usd(product.budget.spentUsd)} spent of ${usd(product.budget.totalUsd)}, ${usd(left)} left`;
}

export function confirmWords(before: MirrorProduct | null, after: ProductFields): string {
  const parts = [];
  if (after.budget && after.budget.totalUsd > (before?.budget?.totalUsd ?? 0)) {
    parts.push(`the marketing budget becomes $${after.budget.totalUsd}`);
  }
  if (after.betaRule)
    parts.push(`the beta rule becomes ${after.betaRule.testersPerWeek} a week for ${after.betaRule.days} days`);
  return `This lets agents spend or offer more: ${parts.join(', and ')}. Confirm?`;
}

// ── Numbers ──────────────────────────────────────────────────────────────────────────────────────────────────

export const GROWTH_HINT =
  'Ava reads this product’s numbers from its own API, by code, every two hours. A number that could not be read shows as “no reading”, never as 0.';
export const NO_READING = 'no reading';

const clock = (at: number) =>
  new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** The product source's state, in the extension's words. */
export function growthStatus(growth: MirrorGrowth): string {
  if (!growth.hasApi) return 'No numbers API address is set for this product.';
  const product = growth.sources.find(item => item.source === 'product');
  if (!product) return 'Not read yet.';
  if (product.status === 'not_connected') return `Not connected: ${product.reasonText}`;
  if (product.reason) return `Connected, but one number could not be read: ${product.reasonText}`;
  return `Connected. Last read ${product.lastOkAt ? clock(product.lastOkAt) : ''}.`;
}

/** True when not one number was ever read: the table would be a wall of "no reading", so it is left out. */
export function neverRead(growth: MirrorGrowth): boolean {
  return growth.metrics.every(metric => metric.total === null && metric.days.every(day => day.value === null));
}

/** The token line, or null when the status line above already says the token is missing (no saying it twice). */
export function tokenHint(growth: MirrorGrowth): string | null {
  const product = growth.sources.find(item => item.source === 'product');
  // Only when that line already says where to paste it; otherwise the instruction stays
  if (!growth.hasToken && product?.status === 'not_connected' && /paste/i.test(product.reasonText)) return null;
  return tokenLine(growth);
}

export function tokenLine(growth: MirrorGrowth): string {
  return growth.hasToken
    ? 'API token: saved in the browser’s vault. It never leaves the browser.'
    : 'No API token saved: paste it in the browser, Workspaces › this workspace › Numbers.';
}

/** "signups" as "Signups", "active_orgs" as "Active orgs". */
export const metricName = (metric: string) => {
  const words = metric.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** A day's number, or "no reading" (never 0), with why when it is known. */
export function dayValue(day: MirrorGrowth['metrics'][number]['days'][number]): { text: string; why: string } {
  if (day.value !== null)
    return { text: Number.isInteger(day.value) ? String(day.value) : day.value.toFixed(2), why: '' };
  return {
    text: NO_READING,
    why: [day.reasonText, day.detail].filter(Boolean).join(' ') || 'Nothing has read this day.',
  };
}

export function totalLine(metric: MirrorGrowth['metrics'][number]): string {
  return metric.total === null ? NO_READING : String(metric.total);
}
