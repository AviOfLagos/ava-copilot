import { cleanProductProfile, emptyProductProfile, isEmptyProfile, SHEET_HOLD_MS } from '@extension/storage';
import type { PlacementState, ProductProfile, Workspace, WorkspaceMove } from '@extension/storage';
import {
  MIRROR_GROWTH_DAYS,
  MIRROR_METRICS_MAX,
  MIRROR_MOVES_MAX,
  MIRROR_OFFERS_MAX,
  MIRROR_WORKSPACE_ITEMS_MAX,
  MIRROR_WORKSPACES_MAX,
  workspaceStamp,
} from '@src/shared/lib/protocol/companion';
import type {
  MirrorAudience,
  MirrorGrowth,
  MirrorPlaceItem,
  MirrorProduct,
  MirrorWorkspace,
  WorkspacesChange,
  WorkspacesMirror,
  WorkspacesPushReply,
  WorkspacesPushRequest,
} from '@src/shared/lib/protocol/companion';
import type { MetricAnswer } from '../growth/query';
import type { PlaceDeps } from '../workspaces/place';
import {
  acceptOffer,
  dismissOffer,
  findByName,
  INBOX_UNDO_MS,
  keyOf,
  moveItems,
  RULE_UNDO_MS,
  undoMove,
} from '../workspaces/place';
import { isUnplaced } from '../workspaces/rules';
import type { PlaceItem } from '../workspaces/rules';

/**
 * The extension's workspaces, product profiles and growth numbers in the Ava app (docs/desktop-port.md §3, wave 2):
 * a picture for Ava Brain, and his changes from the app made here with the extension's own code — moves through
 * `moveItems`/`acceptOffer`/`undoMove` (so every write of a workspace also writes who placed it, and an offer never moves
 * what he placed), products through the product store. Plain code; the wiring is in workspaces-wire.ts.
 */

const clip = (text: string, max: number) => text.slice(0, max);

/** A workspace's own fields as the picture carries them; the stamp of a change is made from the same. */
export function workspaceFields(
  workspace: Workspace,
): Pick<MirrorWorkspace, 'name' | 'about' | 'keywords' | 'accounts'> {
  const accounts: MirrorWorkspace['accounts'] = {};
  for (const [platform, value] of Object.entries(workspace.accounts)) {
    if (typeof value === 'string' && value.trim())
      accounts[platform as keyof MirrorWorkspace['accounts']] = clip(value, 200);
  }
  return {
    name: clip(workspace.name, 60),
    about: clip(workspace.about, 4000),
    keywords: workspace.keywords.slice(0, 40).map(word => clip(word, 60)),
    accounts,
  };
}

const ORDER = { task: 0, thread: 1, meeting: 2, kb: 3 } as const;
const shownItem = (item: PlaceItem): MirrorPlaceItem => ({
  ...item.ref,
  id: clip(item.ref.id, 200),
  title: clip(item.title, 200),
  setBy: item.setBy,
});
const byKind = (a: PlaceItem, b: PlaceItem) => ORDER[a.ref.kind] - ORDER[b.ref.kind] || a.title.localeCompare(b.title);

/** Whether the app can show an offer whole (every thing, every id uncut), so his answer is about all of it. */
export const fitsApp = (offer: { items: { id: string }[] }) =>
  offer.items.length <= MIRROR_WORKSPACE_ITEMS_MAX && offer.items.every(item => item.id.length <= 200);

/** Whether the picture carries a workspace's fields uncut, so an edit from the app writes nothing shortened. */
export function fieldsFit(workspace: Workspace): boolean {
  const shown = workspaceFields(workspace);
  return (
    workspace.name.length <= 60 &&
    workspace.about.length <= 4000 &&
    workspace.keywords.length <= 40 &&
    workspace.keywords.every(word => word.length <= 60) &&
    Object.values(workspace.accounts).every(value => !value || value.length <= 200) &&
    Object.keys(shown.accounts).length === Object.values(workspace.accounts).filter(value => value?.trim()).length
  );
}

/** How long a move can still be undone: the same windows as the panel's Undo. */
export const undoWindow = (move: Pick<WorkspaceMove, 'by'>) => (move.by === 'rule' ? RULE_UNDO_MS : INBOX_UNDO_MS);

/** A product as the picture carries it: the stored shape, cleaned, never a token (none is in it). */
export function shownProduct(profile: ProductProfile): MirrorProduct {
  return cleanProductProfile(profile);
}

export interface WorkspacesInputs {
  workspaces: Workspace[];
  defaultId: string | null;
  items: PlaceItem[];
  placement: PlacementState;
  products: Record<string, ProductProfile>;
  growth: MirrorGrowth[];
  // The audience builder's picture per workspace (audience/app.ts)
  audience?: MirrorAudience[];
  now: number;
}

export function buildWorkspacesMirror(inputs: WorkspacesInputs): WorkspacesMirror {
  const { workspaces, items, placement, now } = inputs;
  const known = workspaces.slice(0, MIRROR_WORKSPACES_MAX);
  const ids = new Set(known.map(item => item.id));
  const unplaced = items.filter(item => isUnplaced(item, workspaces)).sort(byKind);
  return {
    workspaces: known.map(workspace => {
      const inside = items.filter(item => item.workspaceId === workspace.id).sort(byKind);
      const count = (kind: keyof typeof ORDER) => inside.filter(item => item.ref.kind === kind).length;
      return {
        id: workspace.id,
        ...workspaceFields(workspace),
        isDefault: inputs.defaultId === workspace.id,
        counts: { task: count('task'), thread: count('thread'), meeting: count('meeting'), kb: count('kb') },
        items: inside.slice(0, MIRROR_WORKSPACE_ITEMS_MAX).map(shownItem),
      };
    }),
    unplaced: unplaced.slice(0, MIRROR_WORKSPACE_ITEMS_MAX).map(shownItem),
    unplacedCount: unplaced.length,
    offers: placement.offers
      .filter(offer => offer.status === 'open' && ids.has(offer.workspaceId))
      // A sheet from voice shows for its hold only, as in the panel
      .filter(offer => offer.kind !== 'sheet' || now - offer.createdAt < SHEET_HOLD_MS)
      // Answering declines what is not ticked: an offer the app cannot show whole is answered in the browser only
      .filter(offer => fitsApp(offer))
      .slice(-MIRROR_OFFERS_MAX)
      .reverse()
      .map(offer => ({
        id: offer.id,
        kind: offer.kind,
        workspaceId: offer.workspaceId,
        workspaceName: clip(offer.workspaceName, 60),
        items: offer.items.slice(0, MIRROR_WORKSPACE_ITEMS_MAX).map(item => ({
          kind: item.kind,
          id: clip(item.id, 200),
          title: clip(item.title, 200),
          fromWorkspaceId: item.fromWorkspaceId ? clip(item.fromWorkspaceId, 80) : null,
        })),
        createdAt: offer.createdAt,
      })),
    moves: placement.moves
      .filter(move => move.undoneAt === null && move.items.length > 0 && now - move.at < undoWindow(move))
      .slice(-MIRROR_MOVES_MAX)
      .reverse()
      .map(move => ({
        id: move.id,
        by: move.by,
        workspaceName: clip(move.workspaceName, 60),
        count: move.items.length,
        at: move.at,
        undoUntil: move.at + undoWindow(move),
      })),
    products: Object.values(inputs.products)
      .filter(profile => ids.has(profile.workspaceId))
      .map(shownProduct),
    growth: inputs.growth.filter(item => ids.has(item.workspaceId)).slice(0, MIRROR_WORKSPACES_MAX),
    audience: (inputs.audience ?? []).filter(item => ids.has(item.workspaceId)).slice(0, MIRROR_WORKSPACES_MAX),
    updatedAt: now,
  };
}

/** One metric's last days as the app shows them: a day not read is null with why, never 0. */
export function shownMetric(
  answer: Pick<MetricAnswer, 'metric' | 'total' | 'byDay'>,
  source: MirrorGrowth['metrics'][number]['source'],
  reasonText: (reason: NonNullable<MetricAnswer['byDay'][number]['reason']>) => string,
): MirrorGrowth['metrics'][number] {
  return {
    metric: clip(answer.metric, 60),
    source,
    total: answer.total,
    days: answer.byDay.slice(-MIRROR_GROWTH_DAYS).map(day => ({
      date: day.date,
      value: day.value,
      reason: day.value === null ? day.reason : null,
      reasonText: day.value === null && day.reason ? clip(reasonText(day.reason), 400) : '',
      detail: day.value === null && day.detail ? clip(day.detail, 300) : null,
    })),
  };
}
export const GROWTH_METRICS_MAX = MIRROR_METRICS_MAX;

export interface WorkspacesSyncState {
  sentHash: string | null;
  sentAt: number;
  ack: string[];
  failed: { id: string; message: string }[];
}
export const DEFAULT_WORKSPACES_SYNC_STATE: WorkspacesSyncState = { sentHash: null, sentAt: 0, ack: [], failed: [] };

// Reading every chat's first words is not free: twice a minute at most, at once after a change from the app
export const WORKSPACES_READ_MS = 30_000;
export const WORKSPACES_RESEND_MS = 120_000;

export interface WorkspacesApplyDeps {
  place: PlaceDeps;
  setDefault: (id: string | null) => Promise<void>;
  products: {
    get: (workspaceId: string) => Promise<ProductProfile | undefined>;
    save: (profile: ProductProfile) => Promise<unknown>;
    remove: (workspaceId: string) => Promise<void>;
  };
  // "Read now": the same as the panel's button
  readNow: (workspaceId: string) => Promise<void>;
  // The audience builder's changes (audience/app.ts); missing in a build without it
  audience?: (change: Extract<WorkspacesChange, { kind: `audience-${string}` }>) => Promise<void>;
}

/**
 * Makes his change from the app the way the panel would, or throws a plain sentence. Every move is his own click
 * (`setBy: 'avi'`), and only if the thing is still where he saw it; an offer he accepts never moves what he placed.
 */
export async function applyWorkspacesChange(deps: WorkspacesApplyDeps, change: WorkspacesChange): Promise<void> {
  const list = await deps.place.workspaces.list();
  const workspaceOf = (id: string) => {
    const found = list.find(item => item.id === id);
    if (!found) throw new Error('That workspace is gone.');
    return found;
  };
  switch (change.kind) {
    case 'workspace-edit': {
      const current = workspaceOf(change.id);
      if (!fieldsFit(current)) {
        throw new Error(`“${current.name}” has words or accounts too long for the app: change it in the browser.`);
      }
      if (workspaceStamp(workspaceFields(current)) !== change.base) {
        throw new Error(`“${current.name}” changed in the browser while you edited it. Look again.`);
      }
      const clash = findByName(
        list.filter(item => item.id !== change.id),
        change.name,
      );
      if (clash) throw new Error(`There's already a workspace called ${clash.name}. Pick another name.`);
      await deps.place.workspaces.save({
        ...current,
        name: change.name,
        about: change.about,
        keywords: change.keywords,
        accounts: change.accounts,
      });
      return;
    }
    case 'workspace-default':
      if (change.id) workspaceOf(change.id);
      await deps.setDefault(change.id);
      return;
    case 'item-move': {
      const workspace = workspaceOf(change.to);
      const { skipped } = await moveItems(deps.place, {
        refs: [change.ref],
        workspace,
        by: 'sheet',
        setBy: 'avi',
        expectFrom: new Map([[keyOf(change.ref), change.from]]),
      });
      if (skipped) throw new Error('It moved in the browser since you looked. Look again.');
      return;
    }
    case 'offer-accept': {
      const offer = await deps.place.placement.getOffer(change.offerId);
      // What is not ticked is declined for good: only an offer he saw whole is answered here
      if (offer && !fitsApp(offer))
        throw new Error('This offer is longer than the app shows: answer it in the browser.');
      await acceptOffer(deps.place, change.offerId, change.refs);
      return;
    }
    case 'offer-dismiss': {
      const offer = await deps.place.placement.getOffer(change.offerId);
      if (!offer || offer.status !== 'open') return;
      await dismissOffer(deps.place, change.offerId);
      return;
    }
    case 'move-undo': {
      const move = await deps.place.placement.getMove(change.moveId);
      if (!move) throw new Error('That move is no longer on record.');
      const result = await undoMove(deps.place, change.moveId, undoWindow(move));
      if (!result.ok && result.reason !== 'already') {
        throw new Error(
          result.reason === 'late' ? 'That is too long ago to undo here.' : 'That move is no longer on record.',
        );
      }
      return;
    }
    case 'product-save': {
      const workspace = workspaceOf(change.workspaceId);
      const current = await deps.products.get(workspace.id);
      if ((current?.updatedAt ?? 0) !== change.base) {
        throw new Error('The product changed in the browser while you edited it. Look again.');
      }
      const profile: ProductProfile = {
        ...emptyProductProfile(workspace),
        ...change.profile,
        workspaceId: workspace.id,
        name: change.profile.name.trim() || workspace.name,
        // What was spent is the ledger's, never the app's
        budget: change.profile.budget
          ? { totalUsd: change.profile.budget.totalUsd, spentUsd: current?.budget?.spentUsd ?? 0 }
          : null,
        updatedAt: current?.updatedAt ?? 0,
      };
      // A product with nothing in it is no product, as in the panel
      if (isEmptyProfile({ ...profile, name: '' })) {
        if (current) await deps.products.remove(workspace.id);
        return;
      }
      await deps.products.save(profile);
      return;
    }
    case 'audience-settings':
    case 'audience-profile':
    case 'audience-answer':
    case 'audience-stop':
    case 'audience-start':
    case 'audience-style-reset':
    case 'audience-dne':
    case 'audience-add':
    case 'audience-handoff': {
      workspaceOf(change.workspaceId);
      if (!deps.audience) throw new Error('This browser’s Ava Copilot cannot do that yet. Update it.');
      await deps.audience(change);
      return;
    }
    case 'growth-read': {
      workspaceOf(change.workspaceId);
      if (!(await deps.products.get(change.workspaceId))?.agentApi?.baseUrl) {
        throw new Error('No numbers API address is set for this product.');
      }
      await deps.readNow(change.workspaceId);
      return;
    }
  }
}

export interface WorkspacesSyncDeps {
  read: () => Promise<WorkspacesMirror>;
  push: (request: WorkspacesPushRequest) => Promise<WorkspacesPushReply>;
  apply: (change: WorkspacesChange) => Promise<void>;
  getState: () => Promise<WorkspacesSyncState>;
  setState: (state: WorkspacesSyncState) => Promise<void>;
  now: () => number;
}

const hashOf = (mirror: WorkspacesMirror) => JSON.stringify({ ...mirror, updatedAt: 0 });

export class WorkspacesSync {
  private readAt = 0;
  private dirty = true;
  private last: WorkspacesMirror | null = null;
  // A tick still reading or making a change: the next one waits, so nothing is made twice
  private running = false;

  constructor(private readonly deps: WorkspacesSyncDeps) {}

  /** The picture is read again on the next tick (something changed here). */
  markDirty(): void {
    this.dirty = true;
  }

  /** One paired tick: send the picture when it changed (or two minutes passed), and make his changes from the app. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.once();
    } finally {
      this.running = false;
    }
  }

  private async once(): Promise<void> {
    const now = this.deps.now();
    const state = { ...DEFAULT_WORKSPACES_SYNC_STATE, ...(await this.deps.getState()) };
    if (this.dirty || !this.last || now - this.readAt >= WORKSPACES_READ_MS) {
      this.last = await this.deps.read();
      this.readAt = now;
      this.dirty = false;
    }
    const hash = hashOf(this.last);
    const send = hash !== state.sentHash || now - state.sentAt >= WORKSPACES_RESEND_MS;
    const reply = await this.deps.push({ mirror: send ? this.last : null, ack: state.ack, failed: state.failed });
    const next: WorkspacesSyncState = {
      sentHash: send ? hash : state.sentHash,
      sentAt: send ? now : state.sentAt,
      ack: [],
      failed: [],
    };
    await this.deps.setState(next);
    for (const queued of reply.changes) {
      try {
        await this.deps.apply(queued.change);
        next.ack.push(queued.id);
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : 'The browser could not make it.';
        next.failed.push({ id: queued.id, message: message.slice(0, 300) });
      }
      this.dirty = true;
      // Kept at once: a worker stopped before the next one would otherwise make it again and call it failed
      await this.deps.setState(next);
    }
  }
}
