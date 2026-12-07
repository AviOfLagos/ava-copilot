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

// Pages whose open dialog came from a click the user approved as a commit: accepting it is that commit
const approvedDialogs = new WeakSet<Page>();

/** Called by click_element when its click opened a dialog. */
export function noteDialogFromClick(page: Page, approvedCommit: boolean): void {
  if (approvedCommit) approvedDialogs.add(page);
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

  const source = await resolveElement(page, node);
  const target = targetNode ? await resolveElement(page, targetNode) : null;
  if (!source || (targetNode && !target)) {
    return failed(context, 'The element is no longer on the page. Read the page again and pick it anew.');
  }

  // Dropping on "Trash" or "Delete" deletes: the drop target is reviewed as a click on it would be
  if (target) {
    const review = await reviewAction(context, page, { action: 'click_element', args: input, node: target.node });
    if (!review.proceed) return review.result;
  }

  const puppeteer = page.puppeteerPage;
  const sourceHandle = await page.locateElement(source.node);
  const targetHandle = target
    ? await page.locateElement(target.node)
    : input.target_text && puppeteer
      ? await elementByText(puppeteer, input.target_text)
      : null;
  if (!puppeteer || !sourceHandle || (target && !targetHandle)) {
    return failed(context, 'The element is no longer on the page. Read the page again and pick it anew.');
  }
  if (input.target_text && !target && !targetHandle) {
    return failed(context, `Nothing on the page shows ${wrapUntrustedContent(input.target_text)} to drop on.`);
  }
  // A drop zone named by its text is reviewed by that text, as a click on a control so labelled would be
  if (!target && input.target_text && classifyLabel(input.target_text) !== null) {
    const review = await reviewAction(context, page, { action: 'click_element', args: input, node: source.node });
    if (!review.proceed) return review.result;
  }
  try {
    const result = await dragAndDrop(
      puppeteer,
      sourceHandle,
      targetHandle ? { target: targetHandle } : { offset: { x: input.offset_x ?? 0, y: input.offset_y ?? 0 } },
    );
    const label = wrapUntrustedContent(source.node.getAllTextTillNextClickableElement(2));
    const where = target
      ? `element ${input.target_index}`
      : targetHandle
        ? wrapUntrustedContent(input.target_text ?? '')
        : `(${input.offset_x ?? 0}, ${input.offset_y ?? 0}) px`;
    const how = result.via === 'html5' ? ' (as HTML5 drag and drop)' : '';
    return ok(context, `Dragged element ${input.index} ${label} to ${where}${how}. Check the page to see it landed.`);
  } catch (error) {
    return failed(context, `Could not drag element ${input.index}: ${messageOf(error)}`);
  }
}

export async function scrollAction(
  context: AgentContext,
  input: z.infer<typeof scrollActionSchema.schema>,
): Promise<ActionResult> {
  context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_START, input.intent || `Scroll ${input.direction}`);
  const page = await context.browserContext.getCurrentPage();
  const puppeteer = page.puppeteerPage;
  if (!puppeteer) return failed(context, 'The page cannot be scrolled: it is not connected.');
  let handle = null;
  if (input.index != null) {
    const node = context.seenSelectorMap?.get(input.index) ?? (await page.getState()).selectorMap.get(input.index);
    if (!node) return failed(context, `There is no element with index ${input.index} on the page now.`);
    const resolved = await resolveElement(page, node);
    handle = resolved ? await page.locateElement(resolved.node) : null;
    if (!handle) return failed(context, 'The element is no longer on the page. Read the page again and pick it anew.');
  } else if (input.text) {
    handle = await elementByText(puppeteer, input.text);
    if (!handle) return failed(context, `Nothing on the page shows ${wrapUntrustedContent(input.text)}.`);
  }
  try {
    const { moved } = await scrollWheel(puppeteer, input.direction as Direction, input.amount, handle);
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
  if (input.accept && kind !== null && !approvedDialogs.has(page)) {
    await page.answerDialog(false);
    return failed(
      context,
      `The dialog asked to confirm something that needs the user's approval, so it was cancelled. Click the control that opened it again with commits: true; the user is asked, and then accept the dialog.`,
    );
  }
  approvedDialogs.delete(page);
  await page.answerDialog(input.accept, input.text ?? undefined);
  return ok(context, `Answered the ${open.type} dialog with ${input.accept ? 'OK' : 'Cancel'}.`);
}

function messageOf(error: unknown): string {
  if (error instanceof NotActionableError) return error.detail;
  return error instanceof Error ? error.message : String(error);
}
