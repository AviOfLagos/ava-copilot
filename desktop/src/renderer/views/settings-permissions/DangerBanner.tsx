import { useEffect, useState } from 'react';
import { DESKTOP_PERMISSIONS_ROUTES, permissionsReadReplySchema } from '@protocol';
import { requestId } from '../../chat/useChats';
import { callView } from '../ui';
import { AUTO_BANNER } from './text';

// How often the banner checks the mode: Settings may change it in this window or another
const EVERY_MS = 15_000;

/**
 * On every screen while a mode that skips asks is on (Auto-accept): he always sees it, and one click turns it off.
 * The banner only reads the mode and sets it back to Ask first; turning a mode on is Settings' confirm alone.
 */
export function DangerBanner() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    const read = () =>
      void callView(DESKTOP_PERMISSIONS_ROUTES.read, {}, permissionsReadReplySchema)
        .then(view => live && setOn(view.mode === 'auto'))
        .catch(() => undefined);
    read();
    const timer = setInterval(read, EVERY_MS);
    // Settings tells the window at once when he changes the mode there
    window.addEventListener('ava-permissions-changed', read);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('ava-permissions-changed', read);
    };
  }, []);
  if (!on) return null;
  return (
    <div className="note note-error restart-banner danger-banner" role="status">
      <span>
        <strong>{AUTO_BANNER}</strong>
      </span>
      <button
        type="button"
        onClick={() =>
          void callView(
            DESKTOP_PERMISSIONS_ROUTES.mode,
            { requestId: requestId(), mode: 'ask' },
            permissionsReadReplySchema,
          )
            .then(view => {
              setOn(view.mode === 'auto');
              window.dispatchEvent(new Event('ava-permissions-changed'));
            })
            .catch(() => undefined)
        }>
        Turn off
      </button>
    </div>
  );
}
