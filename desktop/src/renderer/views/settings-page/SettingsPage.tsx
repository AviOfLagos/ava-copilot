import type { AppearanceSettingsConfig } from '@appearance';
import type { ModelStatusReply } from '@protocol';
import { useState } from 'react';
import type { BrainView } from '../../../shared/ipc';
import { Ready } from '../../Ready';
import { Settings } from '../../Settings';
import { Startup } from '../../Startup';
import { Updates } from '../../Updates';
import { listSettingsSections } from '../registry';
import type { SettingsSection } from '../registry';
import { Section } from '../ui';
import { LookRows } from './LookRows';
import { settingsPanes } from './panes';
import './settings-page.css';

export interface SettingsPageProps {
  pane: string;
  onPane: (id: string) => void;
  look: AppearanceSettingsConfig;
  onLook: (changes: Partial<AppearanceSettingsConfig>) => void;
  brain: BrainView | null;
  model: ModelStatusReply | null;
  onModelChanged: () => void;
}

/** Settings (#348): a side index, and the chosen part beside it. */
export function SettingsPage({ pane, onPane, look, onLook, brain, model, onModelChanged }: SettingsPageProps) {
  const sections = listSettingsSections();
  const panes = settingsPanes(sections);
  const shown = panes.some(item => item.id === pane) ? pane : 'general';
  const section = sections.find(item => item.id === shown);
  return (
    <div className="settings-layout">
      <nav className="settings-index" aria-label="Settings sections">
        {panes.map(item => (
          <button
            key={item.id}
            type="button"
            className="ghost"
            aria-current={item.id === shown ? 'page' : undefined}
            onClick={() => onPane(item.id)}>
            {item.label}
          </button>
        ))}
      </nav>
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
