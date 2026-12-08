// Types for the parts of signing.mjs the tests use
export const LOCAL_IDENTITY: string;
export function designatedRequirement(app: string): string | null;
export function permissionsVerdict(
  installed: string | null,
  fresh: string | null,
): 'keep' | 'once' | 'every' | 'downgrade';
