import { BookOpen } from 'lucide-react';
import { DESKTOP_KNOWLEDGE_ROUTES, desktopKnowledgeItemReplySchema, desktopKnowledgeListReplySchema } from '@protocol';
import { useEffect, useState } from 'react';
import type { ViewProps } from '../registry';
import { Empty, Status, useView } from '../ui';
import { fromWords, webLink } from './sections-text';
import { MoveTo, WsPage, WsPane, useSettledSearch, useShownWorkspace } from './WsSection';

// The start of an item's text in the pane: the whole of a long one stays in Knowledge
const PANE_CHARS = 2400;

/** Knowledge inside a workspace (#422): the notes, pages and files kept here, and the one he opens. */
export function WorkspaceKnowledgeView({ active, go, workspace: chosen = null }: ViewProps) {
  const shown = useShownWorkspace(active, chosen);
  const search = useSettledSearch();
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => setOpenId(null), [shown.id]);
  const items = useView(DESKTOP_KNOWLEDGE_ROUTES.list, desktopKnowledgeListReplySchema, {
    active: active && shown.id !== null,
    everyMs: 30_000,
    body: { query: search.query, workspace: shown.id },
  });
  return (
    <WsPage
      title="Knowledge"
      current="ws-knowledge"
      go={go}
      shown={shown}
      search={{ ...search, placeholder: 'Search this knowledge' }}
      pane={
        openId && shown.workspace ? (
          <KnowledgePane
            key={openId}
            id={openId}
            active={active}
            here={shown.workspace.id}
            workspaces={shown.workspaces}
            onClose={() => setOpenId(null)}
            onMoved={() => {
              setOpenId(null);
              items.reload();
            }}
          />
        ) : null
      }>
      <Status loaded={items.loaded}>
        {data =>
          data.items.length === 0 ? (
            <Empty
              icon={BookOpen}
              title={search.query ? `Nothing here says “${search.query}”` : 'No knowledge in this workspace yet'}>
              Notes, pages and files from this workspace’s chats and meetings show up here. Move one here from any other
              workspace.
            </Empty>
          ) : (
            <>
              {data.matched > data.items.length ? (
                <p className="muted">
                  {data.items.length} of {data.matched}: search to find the rest.
                </p>
              ) : null}
              <ul className="wsp-rows" aria-label="Knowledge">
                {data.items.map(item => (
                  <li key={item.id} className={item.id === openId ? 'wsp-on' : undefined}>
                    <button
                      type="button"
                      aria-expanded={item.id === openId}
                      onClick={() => setOpenId(item.id === openId ? null : item.id)}>
                      <span className="wsp-row-title">{item.title}</span>
                      <span className="muted wsp-row-meta">
                        {fromWords(item.from)}
                        {item.date ? ` · ${item.date}` : ''}
                      </span>
                      {item.snippet ? <span className="muted wsp-row-snippet">{item.snippet}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )
        }
      </Status>
    </WsPage>
  );
}

function KnowledgePane(props: {
  id: string;
  active: boolean;
  here: string;
  workspaces: readonly { id: string; name: string }[];
  onClose: () => void;
  onMoved: () => void;
}) {
  const { id, active, here, workspaces, onClose, onMoved } = props;
  const { loaded } = useView(DESKTOP_KNOWLEDGE_ROUTES.item, desktopKnowledgeItemReplySchema, { active, body: { id } });
  return (
    <WsPane title={loaded.state === 'ok' ? loaded.data.item.title : 'Knowledge'} onClose={onClose}>
      <Status loaded={loaded}>
        {({ item }) => (
          <>
            <p className="muted">
              {fromWords(item.from)}
              {item.date ? ` · ${item.date}` : ''}
            </p>
            {item.url ? (
              <p className="muted wsp-none">
                {webLink(item.url) ? (
                  <a href={webLink(item.url) ?? undefined} target="_blank" rel="noreferrer">
                    {item.url}
                  </a>
                ) : (
                  item.url
                )}
              </p>
            ) : null}
            <p className="wsp-text">
              {item.text.length > PANE_CHARS ? `${item.text.slice(0, PANE_CHARS)}…` : item.text}
            </p>
            <div className="wsp-actions">
              <MoveTo
                kind="knowledge"
                id={item.id}
                title={item.title}
                here={here}
                workspaces={workspaces}
                onMoved={onMoved}
              />
            </div>
          </>
        )}
      </Status>
    </WsPane>
  );
}
