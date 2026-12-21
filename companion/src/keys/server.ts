/**
 * Ava Keys MCP server (stdio): `ava-brain keys-mcp`. Tools: run_with_secrets, ask_human, switch_account, list_secrets,
 * get_status.
 * Results are JSON text with names, counts and masked output; never a secret value. stdout is the MCP channel,
 * so nothing else here writes to it.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { COMPANION_DEFAULT_PORT } from '@protocol';
import type { ProcessRunner } from '../sandbox/process';
import { switchAccount } from './accounts';
import { askHuman, notifyAvi, validateAsk } from './ask';
import type { KeysBridge } from './bridge';
import { checkAllowed, loadAllowList } from './allow';
import { isAgentOff, logActivity, seeAgent } from './registry';
import { type PathProbe, pickMasker, vaultHasLabel } from './install';
import { runWithSecrets } from './run';
import { getStatus, listSecrets } from './status';

export interface KeysServerDeps {
  runner: ProcessRunner;
  packageDir: string;
  nodePath: string;
  home: string;
  version: string;
  // Where Ava Brain listens, for get_status
  brain?: { host: string; port: number };
  // Overridable in tests
  statusProbe?: (host: string, port: number) => Promise<boolean>;
  // Ava Brain's data folder: its diagnostics ring is read from it for get_status (#177)
  dataDir?: string;
  vaultBin?: string;
  claudePath?: string | null;
  // The app's Keys view through Ava Brain (#61); null: the dialog only
  bridge?: KeysBridge | null;
  now?: () => number;
  // The root-owned masker (#60); overridable in tests
  rootMaskerPath?: string;
  rootProbe?: PathProbe;
  // Does the installed offboard know `vault run --label`? Default: read its installed CLI
  vaultLabel?: () => boolean;
  // The program that started this process (the agent), for the off switch; default: asked of macOS once
  launcher?: string;
}

/** The executable of this process's parent (the agent that started Ava Keys), or '' when macOS will not say. */
export function parentExecutable(pid: number = process.ppid): string {
  try {
    return execFileSync('/bin/ps', ['-o', 'comm=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin' },
      timeout: 5000,
    }).trim();
  } catch {
    return '';
  }
}

/** The MCP client's own name (e.g. "claude-code"), cleaned for the approval prompt. */
export function agentName(raw: string | undefined): string {
  const name = (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  return name || 'an-agent';
}

const text = (value: unknown, isError = false) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

export function createKeysServer(deps: KeysServerDeps): McpServer {
  const server = new McpServer({ name: 'ava-keys', version: deps.version });
  const agent = () => agentName(server.server.getClientVersion()?.name);
  const now = deps.now ?? Date.now;
  const launcher = deps.launcher ?? parentExecutable();
  // Every call: the agent is seen, and refused when Avi switched it off in the Keys view
  const refusal = (): string | null => {
    const name = agent();
    try {
      seeAgent(deps.home, name, now(), launcher || undefined);
    } catch {
      // Not being able to note it never stops a call; the off switch is read below
    }
    return isAgentOff(deps.home, name, launcher || undefined)
      ? `Avi switched ${name} off in Ava Keys. Ask him to switch it on again in the Ava app's Keys view.`
      : null;
  };
  // One line in Ava Keys' own log: names and outcome, never a value or a command line
  const record = (tool: string, outcome: string, what: string, names?: string[]) => {
    try {
      logActivity(deps.home, { at: now(), agent: agent(), tool, outcome, what, names });
    } catch {
      // The log is for Avi to read; a full disk never stops the work
    }
  };

  server.registerTool(
    'run_with_secrets',
    {
      title: 'Run a command with secrets from Avi’s vault',
      description:
        'Runs one command (argv, no shell) with the secrets of a vault project/env in its environment. Avi approves every call with ' +
        'Touch ID; the prompt shows your name, the purpose, the project/env and the exact command. Output comes back with every ' +
        'secret value replaced by «NAME». You never receive a value. Keep purpose and command short: offboard refuses an approval ' +
        'prompt over 200 characters, so keep arguments short too. Reference secrets inside the command by reading them ' +
        'from the environment in your program, not by passing them as arguments.',
      inputSchema: {
        project: z.string().min(1).max(40).describe('Vault project, e.g. go-solar-me'),
        env: z.string().min(1).max(30).describe('Vault env label, e.g. local'),
        only: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe('Only these secret names (default: all of project/env)'),
        command: z.string().min(1).describe('Program name on PATH or absolute path, e.g. pnpm or /usr/bin/printenv'),
        args: z.array(z.string()).max(20).optional().describe('Arguments, one per item'),
        cwd: z.string().optional().describe('Absolute folder to run in (default: home)'),
        purpose: z
          .string()
          .min(3)
          .max(48)
          .describe(
            'Why, in a few words, plain characters (no quotes or backslashes). Shown to Avi in the Touch ID prompt.',
          ),
        timeout_seconds: z
          .number()
          .int()
          .min(10)
          .max(1800)
          .optional()
          .describe('Includes the time Avi takes to approve (default 600)'),
      },
    },
    async input => {
      const off = refusal();
      if (off) return text({ approved: false, ran: false, message: off }, true);
      const what = `${input.project}/${input.env}: ${input.purpose}`;
      const runId = `run_${randomUUID()}`;
      await deps.bridge?.event({ id: runId, agent: agent(), tool: 'run_with_secrets', label: what, state: 'waiting' });
      const finish = async (state: 'ok' | 'denied' | 'failed') => {
        record('run_with_secrets', state, what, input.only);
        await deps.bridge?.event({ id: runId, agent: agent(), tool: 'run_with_secrets', label: what, state });
      };
      try {
        const masker = pickMasker({
          packageDir: deps.packageDir,
          nodePath: deps.nodePath,
          home: deps.home,
          rootPath: deps.rootMaskerPath,
          probe: deps.rootProbe,
        });
        if ('refuse' in masker) {
          await finish('failed');
          return text({ approved: false, ran: false, message: masker.refuse }, true);
        }
        const result = await runWithSecrets(
          {
            project: input.project,
            env: input.env,
            only: input.only,
            command: input.command,
            args: input.args,
            cwd: input.cwd,
            purpose: input.purpose,
            agent: agent(),
            timeoutSeconds: input.timeout_seconds,
          },
          {
            runner: deps.runner,
            maskPath: masker.path,
            expectedMaskHash: masker.hash,
            home: deps.home,
            label: (deps.vaultLabel ?? vaultHasLabel)(),
            checkRun: run => checkAllowed(loadAllowList(deps.home), run),
          },
        );
        await finish(!result.approved ? 'denied' : result.ran ? 'ok' : 'failed');
        return text(result, !result.approved);
      } catch (error) {
        await finish('failed');
        return text({ approved: false, ran: false, message: (error as Error).message }, true);
      }
    },
  );

  server.registerTool(
    'ask_human',
    {
      title: 'Ask Avi to do something by hand',
      description:
        'Shows Avi numbered steps (a macOS notification and a dialog) and waits until he presses Done or I can’t. Use it for ' +
        'what only he can do: 2FA codes, CAPTCHAs, payments, a sign-in. One action per step, plain words, no jargon. Never ask ' +
        'him to paste or type a secret anywhere you can read it.',
      inputSchema: {
        purpose: z.string().min(3).max(120).describe('What this is for, one sentence'),
        steps: z
          .array(
            z.object({
              text: z.string().min(1).max(140).describe('One action, e.g. "Click the green Continue button"'),
              target: z
                .string()
                .max(200)
                .optional()
                .describe('What a pointer should point at (later versions); optional'),
            }),
          )
          .min(1)
          .max(10),
        timeout_seconds: z.number().int().min(15).max(1800).optional().describe('How long to wait (default 600)'),
      },
    },
    async input => {
      const off = refusal();
      if (off) return text({ answer: 'error', message: off }, true);
      try {
        const ask = { purpose: input.purpose, steps: input.steps, agent: agent() };
        const invalid = validateAsk(ask);
        if (invalid) throw new Error(invalid);
        const timeoutSeconds = input.timeout_seconds ?? 600;
        const started = now();
        // In the app's Keys view when it is open: the window raises its own alert the moment the ask arrives (who
        // asks, what for, its click opens Ava Keys, read aloud when he is away). `ask` only comes back once he has
        // answered, so a notification raised here would come after the fact. Otherwise the dialog.
        const shown = deps.bridge ? await deps.bridge.ask({ ...ask, timeoutSeconds }) : null;
        // Handed back (Ava Brain or the window went away): the dialog, for the time left
        const left = Math.max(15, timeoutSeconds - Math.round((now() - started) / 1000));
        const result = shown ?? (await askHuman({ ...ask, timeoutSeconds: left }, deps.runner));
        record('ask_human', result.answer, input.purpose);
        return text(result);
      } catch (error) {
        return text({ answer: 'error', message: (error as Error).message }, true);
      }
    },
  );

  server.registerTool(
    'switch_account',
    {
      title: 'Read or switch the gh or vercel account',
      description:
        'Reads the account a CLI is signed in as, or switches it and verifies. gh: switches gh auth and the global git commit ' +
        'identity together (gh-switch); with `repo` it picks the right account for that repo, also aligns Vercel (reported under `vercel`), and checks the commit email that repo uses. vercel: ' +
        'activates a saved Vercel login (vercel-switch). Omit account and repo to only read the current one. Names only, never ' +
        'tokens. Avi gets a notification when an account changes. An account that is not signed in comes back unswitched: ' +
        'then use ask_human to have Avi sign in.',
      inputSchema: {
        tool: z.enum(['gh', 'vercel']),
        account: z
          .string()
          .min(1)
          .max(39)
          .optional()
          .describe('Exact account name (gh login, or saved Vercel login name)'),
        repo: z.string().optional().describe('Absolute repo folder: switch to the account that repo needs'),
        purpose: z.string().min(3).max(120).describe('Why, in a few words (shown in the notification)'),
      },
    },
    async input => {
      const off = refusal();
      if (off) return text({ verified: false, message: off }, true);
      try {
        const result = await switchAccount(
          { tool: input.tool, account: input.account, repo: input.repo, purpose: input.purpose, agent: agent() },
          { runner: deps.runner, home: deps.home, notify: (title, body) => notifyAvi(title, body, deps.runner) },
        );
        record(
          'switch_account',
          result.verified ? 'ok' : 'failed',
          `${input.tool}${input.account ? ` → ${input.account}` : ''}: ${input.purpose}`,
        );
        return text(result, !result.verified);
      } catch (error) {
        record('switch_account', 'failed', `${input.tool}: ${input.purpose}`);
        return text({ verified: false, message: (error as Error).message }, true);
      }
    },
  );

  server.registerTool(
    'list_secrets',
    {
      title: 'List the secret names in Avi’s vault',
      description:
        'Lists the vault’s projects, envs and secret NAMES (never values), e.g. { "go-solar-me": { "local": ["DATABASE_URL"] } }. ' +
        'No prompt for Avi. Use it to find the project, env and names to give run_with_secrets.',
      inputSchema: {},
    },
    async () => {
      const off = refusal();
      if (off) return text({ projects: {}, message: off }, true);
      try {
        const result = await listSecrets({ runner: deps.runner, home: deps.home, vaultBin: deps.vaultBin });
        record('list_secrets', result.message ? 'failed' : 'ok', 'names only');
        return text(result, Boolean(result.message));
      } catch (error) {
        return text({ projects: {}, message: (error as Error).message }, true);
      }
    },
  );

  server.registerTool(
    'get_status',
    {
      title: 'Is Ava Keys ready?',
      description:
        'Says whether Ava Brain is running, the vault is installed (root-owned), which masker runs (root-owned or ~/.ava-keys) and ' +
        'whether it is current, whether the prompt shows who asked on its own line, whether an allow-list is on, which ' +
        'coding agents have Ava Keys registered, and what failed quietly in Ava Brain (connector tools cut off, notices not ' +
        'sent, parts that did not start). Booleans, counts and names only.',
      inputSchema: {},
    },
    async () => {
      const off = refusal();
      if (off) return text({ message: off }, true);
      try {
        return text(
          await getStatus({
            runner: deps.runner,
            packageDir: deps.packageDir,
            nodePath: deps.nodePath,
            home: deps.home,
            brain: deps.brain ?? { host: '127.0.0.1', port: COMPANION_DEFAULT_PORT },
            probe: deps.statusProbe,
            vaultBin: deps.vaultBin,
            claudePath: deps.claudePath,
            dataDir: deps.dataDir,
            rootMaskerPath: deps.rootMaskerPath,
            rootProbe: deps.rootProbe,
            vaultLabel: deps.vaultLabel,
          }),
        );
      } catch (error) {
        return text({ message: (error as Error).message }, true);
      }
    },
  );

  return server;
}

export async function serveKeys(deps: KeysServerDeps): Promise<void> {
  const server = createKeysServer(deps);
  await server.connect(new StdioServerTransport());
}
