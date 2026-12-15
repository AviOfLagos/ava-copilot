import type { MirrorOffer, MirrorPlaceItem, MirrorWorkspace, WorkspacesMirror } from '@protocol';

/**
 * Workspace overview and General (direction B, issue #420): plain helpers over the picture the browser sends Ava
 * Brain. Nothing here moves anything; every move is his own click (`item-move`) or his answer to an offer.
 */

export type PlaceKind = MirrorPlaceItem['kind'];
type Ref = { kind: PlaceKind; id: string };

const sameRef = (a: Ref, b: Ref) => a.kind === b.kind && a.id === b.id;

/** One thing in General: where Ava would put it (her offer), if anywhere. */
export interface GeneralRow {
  kind: PlaceKind;
  id: string;
  title: string;
  // Ava's guess, from an offer; never for a thing he placed himself
  guess: { workspaceId: string; workspaceName: string; offerId: string } | null;
}

/**
 * General ("to place"): what sits in no workspace, each with Ava's guess where an offer has one. Things in an offer
 * but past the shown list come too, so a guess is never hidden. Newest offer wins when two guess.
 */
export function generalRows(mirror: Pick<WorkspacesMirror, 'unplaced' | 'offers'>): GeneralRow[] {
  const offers = [...mirror.offers].sort((a, b) => b.createdAt - a.createdAt);
  const guessFor = (item: Ref & { setBy?: MirrorPlaceItem['setBy'] }) => {
    if (item.setBy === 'avi') return null;
    const offer = offers.find(candidate => candidate.items.some(other => sameRef(other, item)));
    return offer ? { workspaceId: offer.workspaceId, workspaceName: offer.workspaceName, offerId: offer.id } : null;
  };
  const rows: GeneralRow[] = mirror.unplaced.map(item => ({
    kind: item.kind,
    id: item.id,
    title: item.title,
    guess: guessFor(item),
  }));
  for (const offer of offers) {
    for (const item of offer.items) {
      if (item.fromWorkspaceId !== null || rows.some(row => sameRef(row, item))) continue;
      rows.push({ kind: item.kind, id: item.id, title: item.title, guess: guessFor(item) });
    }
  }
  return rows;
}

/** How many wait in General, as the rail counts them: what is in no workspace, and Ava's offers. */
export const generalCount = (mirror: Pick<WorkspacesMirror, 'unplacedCount' | 'offers'>) =>
  mirror.unplacedCount + mirror.offers.length;

/** Ava's offers to bring things into this workspace, newest first. */
export function offersFor(mirror: Pick<WorkspacesMirror, 'offers'>, workspaceId: string): MirrorOffer[] {
  return mirror.offers
    .filter(offer => offer.workspaceId === workspaceId && offer.items.length)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** The things of one kind in a workspace, as the browser listed them. */
export const itemsOf = (workspace: MirrorWorkspace, kind: PlaceKind) =>
  workspace.items.filter(item => item.kind === kind);

/** The overview's numbers, in the order the sample shows them. */
export function statsOf(workspace: MirrorWorkspace): { label: string; value: number }[] {
  return [
    { label: workspace.counts.thread === 1 ? 'chat' : 'chats', value: workspace.counts.thread },
    { label: workspace.counts.task === 1 ? 'open task' : 'open tasks', value: workspace.counts.task },
    { label: workspace.counts.meeting === 1 ? 'meeting' : 'meetings', value: workspace.counts.meeting },
    { label: workspace.counts.kb === 1 ? 'source' : 'sources', value: workspace.counts.kb },
  ];
}

/** The workspace he chose in the rail, else the default, else the first. */
export function shownWorkspace(mirror: Pick<WorkspacesMirror, 'workspaces'>, chosen: string | null) {
  return (
    mirror.workspaces.find(item => item.id === chosen) ??
    mirror.workspaces.find(item => item.isDefault) ??
    mirror.workspaces[0] ??
    null
  );
}
