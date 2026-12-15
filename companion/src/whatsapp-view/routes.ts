import {
  DESKTOP_WHATSAPP_ROUTES,
  desktopWhatsAppCodesRequestSchema,
  desktopWhatsAppFoldersRequestSchema,
  desktopWhatsAppGroupsRequestSchema,
  desktopWhatsAppGuestsRequestSchema,
  desktopWhatsAppOwnerRequestSchema,
} from '@protocol';
import type { z } from 'zod';
import { AppError, fail } from '../errors';
import { json } from '../http/server';
import type { Route } from '../http/server';
import type { WhatsAppService } from '../whatsapp/service';

type WhatsApp = Pick<
  WhatsAppService,
  'status' | 'setOwner' | 'startConnect' | 'send' | 'folders' | 'guestList' | 'joinCodes' | 'groupList' | 'ownAccount'
>;

function parse<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) fail('invalid', 'The request is not valid.');
  return parsed.data;
}

function ask(confirmed: boolean, words: string): void {
  if (!confirmed) fail('forbidden', `${words}: confirm it with a second click.`);
}

export const TEST_MESSAGE = 'Hi, it’s Ava. Message me here and I’ll answer.';

/**
 * WhatsApp settings for the window (auth 'desktop'): what the extension's Settings › Connections › WhatsApp does,
 * on Ava Brain's own WhatsApp service. Reading never fails as a whole: a part that cannot be read yet (WhatsApp still
 * starting) is empty, with a plain sentence in `problems`. Anything that lets someone new reach Ava, or lets Ava
 * send more, needs `confirmed` (his second click in the window), never a model's.
 */
export function whatsappViewRoutes(deps: {
  whatsapp: WhatsApp;
  // The workspaces a group can be put in (the extension's last picture)
  workspaces?: () => { id: string; name: string }[];
}): Route[] {
  const { whatsapp } = deps;
  const part = async <T>(read: () => T[] | Promise<T[]>, problems: string[]): Promise<T[]> => {
    try {
      return await read();
    } catch (error) {
      problems.push(error instanceof AppError ? error.message : 'Ava Brain could not read this part.');
      return [];
    }
  };
  const read = async () => {
    const problems: string[] = [];
    const folders = await part(() => whatsapp.folders({ action: 'list' }), problems);
    const guests = await part(() => whatsapp.guestList({ action: 'list' }), problems);
    const codes = await part(() => whatsapp.joinCodes({ action: 'list' }), problems);
    const groups = await part(() => whatsapp.groupList({ action: 'list' }), problems);
    return json({
      ok: true,
      status: whatsapp.status(),
      folders,
      guests,
      codes,
      groups,
      workspaces: (deps.workspaces?.() ?? []).slice(0, 200).map(({ id, name }) => ({ id, name })),
      ownAccount: whatsapp.ownAccount(),
      problems: [...new Set(problems)].slice(0, 5),
    });
  };
  const route = (path: string, name: string, handler: (body: unknown) => Promise<unknown> | unknown): Route => ({
    method: 'POST',
    path,
    name,
    auth: 'desktop',
    rate: 'desktop',
    async handler({ body }) {
      await handler(body);
      return read();
    },
  });
  return [
    route(DESKTOP_WHATSAPP_ROUTES.read, 'desktop.whatsapp', () => undefined),
    route(DESKTOP_WHATSAPP_ROUTES.owner, 'desktop.whatsapp.owner', body => {
      const request = parse(desktopWhatsAppOwnerRequestSchema, body);
      // A new number is a new chat Ava answers and acts for
      if (request.number) ask(request.confirmed, 'Ava will take instructions from this number');
      whatsapp.setOwner(request.number);
    }),
    route(DESKTOP_WHATSAPP_ROUTES.connect, 'desktop.whatsapp.connect', () => whatsapp.startConnect()),
    route(DESKTOP_WHATSAPP_ROUTES.test, 'desktop.whatsapp.test', () =>
      whatsapp.send({ text: TEST_MESSAGE, kind: 'reply' }),
    ),
    route(DESKTOP_WHATSAPP_ROUTES.folders, 'desktop.whatsapp.folders', body => {
      const request = parse(desktopWhatsAppFoldersRequestSchema, body);
      if (request.action === 'add') ask(request.confirmed, 'Ava may send you files from this folder');
      whatsapp.folders(request);
    }),
    route(DESKTOP_WHATSAPP_ROUTES.guests, 'desktop.whatsapp.guests', body => {
      const request = parse(desktopWhatsAppGuestsRequestSchema, body);
      if (request.action === 'resume') ask(request.confirmed, 'This guest may talk to Ava again');
      whatsapp.guestList(request);
    }),
    route(DESKTOP_WHATSAPP_ROUTES.codes, 'desktop.whatsapp.codes', body => {
      const request = parse(desktopWhatsAppCodesRequestSchema, body);
      if (request.action === 'create') ask(request.confirmed, 'Anyone who sends this code may talk to Ava');
      whatsapp.joinCodes(request);
    }),
    route(DESKTOP_WHATSAPP_ROUTES.groups, 'desktop.whatsapp.groups', async body => {
      const request = parse(desktopWhatsAppGroupsRequestSchema, body);
      if (request.action === 'on') {
        ask(request.confirmed, 'Ava will answer in this group when asked (someone else called Ava calls her too)');
      }
      // More answers an hour is more she sends: a raise needs the second click, a cut does not
      if (request.action === 'limits' && request.repliesPerHour !== undefined) {
        const current = (await whatsapp.groupList({ action: 'list' })).find(group => group.id === request.groupId);
        if (!current || request.repliesPerHour > current.repliesPerHour) {
          ask(request.confirmed, 'Ava may answer more often in this group');
        }
      }
      if (request.action === 'mode' && request.mode === 'answer') {
        ask(request.confirmed, 'Ava will answer anyone in this group');
      }
      // Her answers there may then use what that workspace knows
      if (request.action === 'workspace' && request.workspaceId) {
        ask(request.confirmed, 'Ava may use this workspace’s knowledge when she answers in this group');
      }
      await whatsapp.groupList(request);
    }),
  ];
}
