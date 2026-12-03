import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';

/** Small parts the Twin page's sections share. */

/** One thing at a time: busy while it runs, its failure in plain words, and the page read again after. */
export function useAct(after: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = useCallback(
    async <T,>(run: () => Promise<T>): Promise<T | null> => {
      setError(null);
      setBusy(true);
      try {
        return await run();
      } catch (failure) {
        setError((failure as Error).message);
        return null;
      } finally {
        setBusy(false);
        after();
      }
    },
    [after],
  );
  return { busy, error, act };
}

export function Oops({ children }: { children: ReactNode }) {
  return children ? (
    <div className="note note-error note-wide" role="alert">
      {children}
    </div>
  ) : null;
}

/** A button that deletes: the first click arms it, the second does it. */
export function Armed({
  label,
  again = 'Click again to remove',
  disabled,
  onConfirm,
}: {
  label: string;
  again?: string;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className="ghost danger"
      disabled={disabled}
      onBlur={() => setArmed(false)}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onConfirm();
      }}>
      {armed ? again : label}
    </button>
  );
}
