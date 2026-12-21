// Types for brain-prune.mjs, for its tests
export const UNUSED_PACKAGES: string[];
export function pruneBrainModules(modules: string): { bytes: number; paths: string[] };
