import { DENSITIES, THEME_CHOICES, stepTextScale } from '@appearance';
import type { AppearanceSettingsConfig, Density, ThemeChoice } from '@appearance';

const THEME_LABEL: Record<ThemeChoice, string> = { dark: 'Dark', light: 'Light', system: 'System' };
const DENSITY_LABEL: Record<Density, string> = { compact: 'Compact', comfortable: 'Comfortable', roomy: 'Roomy' };

/** Settings › General › Look: text size, theme and spacing, the same record as the extension's. */
export function LookRows({
  settings,
  onChange,
}: {
  settings: AppearanceSettingsConfig;
  onChange: (changes: Partial<AppearanceSettingsConfig>) => void;
}) {
  const segment = <T extends string>(
    label: string,
    choices: readonly T[],
    names: Record<T, string>,
    value: T,
    pick: (v: T) => void,
  ) => (
    <div className="segmented" role="group" aria-label={label}>
      {choices.map(choice => (
        <button
          key={choice}
          type="button"
          className="segment"
          aria-pressed={value === choice}
          onClick={() => pick(choice)}>
          {names[choice]}
        </button>
      ))}
    </div>
  );
  return (
    <div className="look-rows" role="group" aria-label="Look">
      <div className="look-row">
        <span className="look-name">Text size</span>
        <div className="look">
          <button
            type="button"
            className="icon"
            aria-label="Smaller text"
            onClick={() => onChange({ textScale: stepTextScale(settings.textScale, -1) })}>
            A−
          </button>
          <span className="look-value" aria-live="polite">
            {settings.textScale}%
          </span>
          <button
            type="button"
            className="icon"
            aria-label="Larger text"
            onClick={() => onChange({ textScale: stepTextScale(settings.textScale, 1) })}>
            A+
          </button>
        </div>
      </div>
      <div className="look-row">
        <span className="look-name">Theme</span>
        {segment('Theme', THEME_CHOICES, THEME_LABEL, settings.theme, theme => onChange({ theme }))}
      </div>
      <div className="look-row">
        <span className="look-name">Spacing</span>
        {segment('Spacing', DENSITIES, DENSITY_LABEL, settings.density, density => onChange({ density }))}
      </div>
    </div>
  );
}
