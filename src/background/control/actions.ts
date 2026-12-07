// The navigator's drag, scroll and dialog actions (#267), shaped like Claude's own browser tools:
// `left_click_drag` → drag_and_drop, `scroll` (a direction and a number of wheel ticks, at an element) → scroll,
// and an answer for a JavaScript dialog → handle_dialog.
import { z } from 'zod';
import type Page from '@src/background/browser/page';
import { ActionResult, type AgentContext } from '@src/background/agent/types';
import type { ActionSchema } from '@src/background/agent/actions/schemas';
import { Actors, ExecutionState } from '@src/background/agent/event/types';
import { wrapUntrustedContent } from '@src/background/agent/messages/utils';
import { reviewAction } from '@src/background/gate/review';
import { classifyLabel } from '@src/background/gate/classify';
import { resolveElement } from './resolve';
import { dragAndDrop, elementByText, scrollWheel, type Direction } from './pointer';
import { NotActionableError } from './actionable';
import { describeDialog, type OpenDialog } from './dialogs';
import type { CommitKind } from '@extension/storage';

export const dragAndDropActionSchema = {
  name: 'drag_and_drop',
  description:
    'Drag an element and drop it on another element (target_index), on the part of the page that shows a text (target_text, for drop zones and columns that have no index), or by an offset in pixels (offset_x, offset_y), with real mouse movement. For moving cards between columns, reordering lists, sliders and drop zones.',
  schema: z.object({
    intent: z.string().default('').describe('purpose of this action'),
    index: z.number().int().describe('index of the element to drag'),
    target_index: z.number().int().nullable().optional().describe('index of the element to drop it on'),
    target_text: z.string().nullable().optional().describe('text or label shown by the place to drop it on'),
    offset_x: z.number().nullable().optional().describe('pixels to move right (negative: left), when no target_index'),
    offset_y: z.number().nullable().optional().describe('pixels to move down (negative: up), when no target_index'),
    commits: z
      .boolean()
      .default(false)
      .describe('true if this drag sends, posts, submits, deletes, publishes, buys or changes permissions'),
  }),
} satisfies ActionSchema;

export const scrollActionSchema = {
  name: 'scroll',
  description:
    'Turn the mouse wheel over an element (index), over the part of the page that shows a text (text, for scroll boxes that have no index), or over the middle of the page: up, down, left or right, by amount wheel ticks of about 100 px. Use it for carousels, boxes that scroll on their own, maps and sideways tables.',
  schema: z.object({
    intent: z.string().default('').describe('purpose of this action'),
    direction: z.enum(['up', 'down', 'left', 'right']).describe('which way to scroll'),
    amount: z.number().int().min(1).max(30).default(3).describe('wheel ticks, about 100 px each'),
    index: z.number().int().nullable().optional().describe('index of the element to scroll over'),
    text: z.string().nullable().optional().describe('text shown inside the part to scroll, when it has no index'),
  }),
} satisfies ActionSchema;

export const handleDialogActionSchema = {
  name: 'handle_dialog',
  description:
    'Answer the JavaScript dialog (alert, confirm or prompt) that is open on the page: accept true for OK, false for Cancel; text is typed into a prompt.',
  schema: z.object({
    intent: z.string().default('').describe('purpose of this action'),
    accept: z.boolean().describe('true for OK, false for Cancel'),
    text: z.string().nullable().optional().describe('text for a prompt dialog'),
  }),
} satisfies ActionSchema;

// The one dialog a click the user approved as a commit opened, and the kind approved: accepting that dialog is
// that commit. Any other dialog, or one that confirms another kind, needs its own approval.
const approvedDialogs = new WeakMap<Page, { seq: number; kind: CommitKind }>();

/** Called by click_element when its click opened a dialog; `approved` is the commit the user approved, if any. */
export function noteDialogFromClick(page: Page, dialog: OpenDialog, approved: CommitKind | null): void {
  if (approved) approvedDialogs.set(page, { seq: dialog.seq, kind: approved });
  else approvedDialogs.delete(page);
}

function failed(context: AgentContext, message: string): ActionResult {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_FAIL, message);
  return new ActionResult({ error: message, includeInMemory: true });
}

function ok(context: AgentContext, message: string): ActionResult {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_OK, message);
  return new ActionResult({ extractedContent: message, includeInMemory: true });
}

export async function dragAndDropAction(
  context: AgentContext,
  input: z.infer<typeof dragAndDropActionSchema.schema>,
): Promise<ActionResult> {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || `Drag element ${input.index}`);
  const page = await context.browserContext.getCurrentPage();
  const dialog = page.openDialog();
  if (dialog) return failed(context, describeDialog(dialog, wrapUntrustedContent));
  const state = await page.getState();
  const seen = (index: number) => context.seenSelectorMap?.get(index) ?? state.selectorMap.get(index);
  const node = seen(input.index);
  if (!node) return failed(context, `There is no element with index ${input.index} on the page now.`);
  const targetNode = input.target_index != null ? seen(input.target_index) : undefined;
  if (input.target_index != null && !targetNode) {
    return failed(context, `There is no element with index ${input.target_index} to drop on.`);
  }
  if (!targetNode && !input.target_text && input.offset_x == null && input.offset_y == null) {
    return failed(context, 'Say where to drop it: target_index, target_text, or offset_x and offset_y.');
  }

  const gone = () => failed(context, 'The element is no longer on the page. Read the page again and pick it anew.');
  const source = await resolveElement(page, node, context.seenSelectorMap);
  const target = targetNode ? await resolveElement(page, targetNode, context.seenSelectorMap) : null;
  const puppeteer = page.puppeteerPage;
  if (!source || (targetNode && !target) || !puppeteer) return gone();
  const sourceHandle = await page.locateElement(source.node);
  const targetHandle = target
    ? await page.locateElement(target.node)
    : input.target_text
      ? await elementByText(puppeteer, input.target_text)
      : null;
  if (!sourceHandle || (target && !targetHandle)) return gone();
  if (input.target_text && !target && !targetHandle) {
    return failed(context, `Nothing on the page shows ${wrapUntrustedContent(input.target_text)} to drop on.`);
  }

  // Every drag passes the gate on what it moves ("Slide to pay"), and on where it lands as the page labels it
  // ("Trash", "Publish"), whichever way the drop was named. A drop whose live label reads as a commit is
  // declared one, so the user is asked.
  const dropLabel = targetHandle ? await targetHandle.evaluate(liveLabel).catch(() => '') : '';
  const declared = input.commits || (dropLabel !== '' && classifyLabel(dropLabel) !== null);
  const reviewSource = await reviewAction(context, page, {
    action: 'click_element',
    args: { ...input, commits: declared, intent: dropLabel ? `${input.intent} (drop on: ${dropLabel})` : input.intent },
    node: source.node,
  });
  if (!reviewSource.proceed) return reviewSource.result;
  if (target) {
    const reviewTarget = await reviewAction(context, page, { action: 'click_element', args: input, node: target.node });
    if (!reviewTarget.proceed) return reviewTarget.result;
  }

  // A drop handler that opens a dialog freezes the page: the drag ends there
  const watch = page.watchDialog();
  try {
    const outcome = await Promise.race([
      dragAndDrop(
        puppeteer,
        sourceHandle,
        targetHandle ? { target: targetHandle } : { offset: { x: input.offset_x ?? 0, y: input.offset_y ?? 0 } },
      ),
      watch.opened.then(opened => ({ dialog: opened })),
    ]);
    const label = wrapUntrustedContent(source.node.getAllTextTillNextClickableElement(2));
    const where = target
      ? `element ${input.target_index}`
      : targetHandle
        ? wrapUntrustedContent(input.target_text ?? '')
        : `(${input.offset_x ?? 0}, ${input.offset_y ?? 0}) px`;
    if ('dialog' in outcome) {
      return ok(
        context,
        `Dropped element ${input.index} ${label} on ${where}.\n${describeDialog(outcome.dialog, wrapUntrustedContent)}`,
      );
    }
    const how = outcome.via === 'html5' ? ' (as HTML5 drag and drop)' : '';
    return ok(context, `Dragged element ${input.index} ${label} to ${where}${how}. Check the page to see it landed.`);
  } catch (error) {
    return failed(context, `Could not drag element ${input.index}: ${messageOf(error)}`);
  } finally {
    watch.stop();
  }
}

/** In the page: what an element is labelled as, for the gate. Self-contained. */
function liveLabel(el: Element): string {
  return `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('title') ?? ''} ${(el as HTMLElement).innerText ?? ''}`
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

export async function scrollAction(
  context: AgentContext,
  input: z.infer<typeof scrollActionSchema.schema>,
): Promise<ActionResult> {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || `Scroll ${input.direction}`);
  const page = await context.browserContext.getCurrentPage();
  const dialog = page.openDialog();
  if (dialog) return failed(context, describeDialog(dialog, wrapUntrustedContent));
  const puppeteer = page.puppeteerPage;
  if (!puppeteer) return failed(context, 'The page cannot be scrolled: it is not connected.');
  let handle = null;
  if (input.index != null) {
    const node = context.seenSelectorMap?.get(input.index) ?? (await page.getState()).selectorMap.get(input.index);
    if (!node) return failed(context, `There is no element with index ${input.index} on the page now.`);
    const resolved = await resolveElement(page, node, context.seenSelectorMap);
    handle = resolved ? await page.locateElement(resolved.node) : null;
    if (!handle) return failed(context, 'The element is no longer on the page. Read the page again and pick it anew.');
  } else if (input.text) {
    handle = await elementByText(puppeteer, input.text);
    if (!handle) return failed(context, `Nothing on the page shows ${wrapUntrustedContent(input.text)}.`);
  }
  const watch = page.watchDialog();
  try {
    const outcome = await Promise.race([
      scrollWheel(puppeteer, input.direction as Direction, input.amount, handle),
      watch.opened.then(opened => ({ dialog: opened })),
    ]);
    if ('dialog' in outcome) return ok(context, describeDialog(outcome.dialog, wrapUntrustedContent));
    const { moved } = outcome;
    const over =
      input.index != null
        ? ` over element ${input.index}`
        : input.text
          ? ` over ${wrapUntrustedContent(input.text)}`
          : '';
    return moved
      ? ok(context, `Scrolled ${input.direction} by ${input.amount} ticks${over}.`)
      : ok(
          context,
          `Nothing moved scrolling ${input.direction}${over}: it is already at the end that way, or it does not scroll.`,
        );
  } catch (error) {
    return failed(context, `Could not scroll: ${messageOf(error)}`);
  } finally {
    watch.stop();
  }
}

export async function handleDialogAction(
  context: AgentContext,
  input: z.infer<typeof handleDialogActionSchema.schema>,
): Promise<ActionResult> {
  const page = await context.browserContext.getCurrentPage();
  const open = page.openDialog();
  if (!open) return failed(context, 'No dialog is open on the page.');
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || (input.accept ? 'OK' : 'Cancel'));

  // "Delete this item?" with OK is the delete itself. Unless the click that opened it was approved as such, it is
  // cancelled, and the agent is told to click again saying it commits, so the user is asked first.
  const kind = open.type === 'alert' ? null : classifyLabel(open.message);
  const grant = approvedDialogs.get(page);
  approvedDialogs.delete(page);
  const granted = grant !== undefined && grant.seq === open.seq && grant.kind === kind;
  if (input.accept && kind !== null && !granted) {
    await page.answerDialog(false);
    return failed(
      context,
      `The dialog asked to confirm something that needs the user's approval, so it was cancelled. Click the control that opened it again with commits: true; the user is asked, and then accept the dialog.`,
    );
  }
  await page.answerDialog(input.accept, input.text ?? undefined);
  return ok(context, `Answered the ${open.type} dialog with ${input.accept ? 'OK' : 'Cancel'}.`);
}

function messageOf(error: unknown): string {
  if (error instanceof NotActionableError) return error.detail;
  return error instanceof Error ? error.message : String(error);
}
