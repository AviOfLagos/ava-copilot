import type { LucideIcon, LucideProps } from 'lucide-react';

/**
 * Every icon in the Ava window: Lucide outlines, as in the extension (16px, stroke 2, the text's colour). Pass the
 * Lucide component, e.g. `<Icon icon={Plus} />`; `size={14}` for one inside a small button.
 */
export function Icon({ icon: Glyph, size = 16, className, ...rest }: { icon: LucideIcon } & LucideProps) {
  return (
    <Glyph
      className={className ? `icon-svg ${className}` : 'icon-svg'}
      size={size}
      strokeWidth={2}
      aria-hidden
      {...rest}
    />
  );
}
