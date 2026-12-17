// The record types the shared workflow engine uses from @extension/storage (types, plus the pure skill readers below;
// nothing of the extension's storage runs on the Mac). Aliased in tsconfig.json, vitest and the build.
export type {
  RunRecord,
  RunStatus,
  RunStep,
  RunStepStatus,
  WorkflowRecord,
} from '../../../src/storage/lib/workflows/types';
// The skill readers the extension's link fetcher (src/background/skills/fetch.ts) uses: pure code, shared so Ava Brain
// reads a skill link exactly as the browser does (docs/skills.md)
export { candidateFromFiles, classifyFile, unzipSkillFiles } from '../../../src/storage/lib/skills/external';
export type { SkillCandidate, SkillSourceFile } from '../../../src/storage/lib/skills/external';
export type { SkillOriginKind } from '../../../src/storage/lib/skills/parse';
