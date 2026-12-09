import { DENSITIES, TEXT_SCALES, THEME_CHOICES, normalizeAppearance } from '@appearance';
import type { AppearanceSettingsConfig, Density, ThemeChoice } from '@appearance';
import { useEffect, useState } from 'react';
import { Section, Row } from '../ui';
import { Choice, RecordStatus, useSettingsRecord } from '../settings-common/record';
import { changeLook, onLook } from './look';

const THEME_LABEL: Record<ThemeChoice, string> = { dark: 'Dark', light: 'Light', system: 'System' };
const DENSITY_LABEL: Record<Density, string> = { compact: 'Compact', comfortable: 'Comfortable', roomy: 'Roomy' };

/** Settings › General › Look, the same record as the extension's: theme, text size, spacing. */
export function LookSection() {
  const { loaded, note, reload } = useSettingsRecord('appearance-settings');
  const [problem, setProblem] = useState<string | null>(null);
  // A look from Chrome or the header's menu: read the shared record again so the choices show it
  useEffect(() => onLook(() => reload()), [reload]);
  const change = (changes: Partial<AppearanceSettingsConfig>) => {
    setProblem(null);
    changeLook(changes)
      .catch((error: Error) => setProblem(error.message))
      .finally(reload);
  };
  return (
    <Section title="Look" hint="The same in this window and in your browser.">
      {problem ? <div className="note note-error">{problem}</div> : null}
      <RecordStatus loaded={loaded} note={note}>
        {value => {
          const look = normalizeAppearance(value);
          return (
            <>
              <Row label="Theme">
                <Choice
                  label="Theme"
                  value={look.theme}
                  options={THEME_CHOICES.map(theme => ({ value: theme, label: THEME_LABEL[theme] }))}
                  onChange={theme => change({ theme })}
                />
              </Row>
              <Row label="Text size">
                <Choice
                  label="Text size"
                  value={String(look.textScale)}
                  options={TEXT_SCALES.map(scale => ({ value: String(scale), label: `${scale}%` }))}
                  onChange={scale => change({ textScale: Number(scale) })}
                />
              </Row>
              <Row label="Spacing">
                <Choice
                  label="Spacing"
                  value={look.density}
                  options={DENSITIES.map(density => ({ value: density, label: DENSITY_LABEL[density] }))}
                  onChange={density => change({ density })}
                />
              </Row>
            </>
          );
        }}
      </RecordStatus>
    </Section>
  );
}
