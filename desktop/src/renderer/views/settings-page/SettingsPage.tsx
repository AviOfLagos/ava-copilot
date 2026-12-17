import type { AppearanceSettingsConfig } from '@appearance';
import type { ModelStatusReply } from '@protocol';
import type { ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../icons';
import type { BrainView } from '../../../shared/ipc';
import { Ready } from '../../Ready';
import { Settings } from '../../Settings';
import { Startup } from '../../Startup';
import { Updates } from '../../Updates';
import { listSettingsSections, listViews } from '../registry';
import type { SettingsSection } from '../registry';
import { Section } from '../ui';
import { LookRows } from './LookRows';
import { searchPanes, settingsGroups, settingsPanes } from './panes';
import './settings-page.css';

export interface SettingsPageProps {
  pane: string;
  onPane: (id: string) => void;
  look: AppearanceSettingsConfig;
  onLook: (changes: Partial<AppearanceSettingsConfig>) => void;
  brain: BrainView | null;
  model: ModelStatusReply | null;
  onModelChanged: () => void;
  // Settings opens over the app (direction B, #423): the close button and Escape go back to the page under it
  onClose?: () => void;
  // Draws a page that lives in Settings now (shell/places.ts); without it those panes are left out
  renderView?: (id: string) => ReactNode;
}

/** Settings (#348, #423): a search box and a grouped side index, and the chosen part beside it. */
export function SettingsPage({
  pane,
  onPane,
  look,
  onLook,
  brain,
  model,
  onModelChanged,
  onClose,
  renderView,
}: SettingsPageProps) {
  const sections = listSettingsSections();
  // The window draws Keys and Agents itself, and every registered page
  const panes = settingsPanes(sections, renderView ? ['keys', 'agents', ...listViews().map(view => view.id)] : []);
  const shown = panes.some(item => item.id === pane) ? pane : 'general';
  const shownPane = panes.find(item => item.id === shown);
  const section = sections.find(item => item.id === shown);
  const [query, setQuery] = useState('');
  const found = searchPanes(panes, query);
  const searchBox = useRef<HTMLInputElement>(null);
  // Over the app, his keys start in the search box rather than on the page under the sheet
  useEffect(() => {
    if (onClose) searchBox.current?.focus();
  }, [onClose]);
  // ⌘F looks for a setting while Settings is open
  useEffect(() => {
    const find = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f') return;
      event.preventDefault();
      searchBox.current?.focus();
    };
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, []);
  return (
    <div className="settings-layout">
      <nav className="settings-index" aria-label="Settings sections">
        <label className="settings-search">
          <Icon icon={Search} size={14} aria-hidden />
          <input
            ref={searchBox}
            type="search"
            value={query}
            placeholder="Search settings"
            aria-label="Search settings"
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && found.length) {
                event.preventDefault();
                onPane(found[0].id);
              }
              if (event.key === 'Escape' && query) {
                // Escape clears the search first; the next one closes Settings
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
              }
            }}
          />
        </label>
        {query ? (
          found.length ? (
            <div className="settings-group" role="group" aria-label="Found">
              {found.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className="ghost"
                  aria-current={item.id === shown ? 'page' : undefined}
                  onClick={() => onPane(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
          ) : (
            <p className="muted settings-none" role="status">
              No setting called that.
            </p>
          )
        ) : (
          settingsGroups(panes).map(group => (
            <div key={group.title} className="settings-group" role="group" aria-label={group.title}>
              <div className="settings-group-title">{group.title}</div>
              {group.panes.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className="ghost"
                  aria-current={item.id === shown ? 'page' : undefined}
                  onClick={() => onPane(item.id)}>
                  {item.label}
                </button>
              ))}
            </div>
          ))
        )}
      </nav>
      {onClose ? (
        <button
          type="button"
          className="ghost icon settings-close"
          aria-label="Close Settings"
          title="Close Settings (Escape)"
          onClick={onClose}>
          <Icon icon={X} size={16} />
        </button>
      ) : null}
      {/* Keyed, so each part opens at its top */}
      <div key={shown} className="settings-pane">
        {shown === 'general' ? (
          <>
            <div className="settings-stack">
              <Section title="Look" hint="The same in this window and in your browser.">
                <div className="settings-look">
                  <LookRows settings={look} onChange={onLook} />
                </div>
              </Section>
            </div>
            {section ? <section.Component /> : null}
            <div className="card settings-card">
              <Updates />
            </div>
            <div className="card settings-card">
              <Startup />
            </div>
          </>
        ) : shown === 'model' ? (
          <Settings status={model} onChanged={onModelChanged} />
        ) : shown === 'mac' ? (
          <div className="card settings-card">
            <Ready brain={brain} first={false} onSettings={() => onPane('model')} />
          </div>
        ) : shownPane?.page && renderView ? (
          <div className="settings-page-view">
            {shownPane.status ? (
              <p className="note settings-labs-note" role="note">
                {shownPane.status}
              </p>
            ) : null}
            {renderView(shown)}
          </div>
        ) : shown === 'advanced' ? (
          <Advanced sections={sections.filter(item => item.advanced)} />
        ) : section ? (
          <section.Component />
        ) : null}
      </div>
    </div>
  );
}

/** The technical options, closed until he asks: nothing in them is read before that. */
function Advanced({ sections }: { sections: SettingsSection[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="settings-advanced" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Show advanced options</summary>
      <p className="muted">Technical settings and records. Ava works well without changing any of them.</p>
      {open ? sections.map(item => <item.Component key={item.id} />) : null}
    </details>
  );
}
