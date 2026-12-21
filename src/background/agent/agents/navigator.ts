import { z } from 'zod';
import { BaseAgent, type BaseAgentOptions, type ExtraAgentOptions } from './base';
import { createLogger } from '@src/background/log';
import { ActionResult, type AgentOutput } from '../types';
import type { Action } from '../actions/builder';
import { buildDynamicActionSchema } from '../actions/builder';
import { slimActionSchemas } from '../actions/slim';
import { agentBrainSchema } from '../types';
import { Actors, ExecutionState } from '../event/types';
import {
  ChatModelAuthError,
  ChatModelBadRequestError,
  ChatModelForbiddenError,
  EXTENSION_CONFLICT_ERROR_MESSAGE,
  ExtensionConflictError,
  isAbortedError,
  isAuthenticationError,
  isBadRequestError,
  isExtensionConflictError,
  isForbiddenError,
  LLM_FORBIDDEN_ERROR_MESSAGE,
  RequestCancelledError,
} from './errors';
import { calcBranchPathHashSet } from '@src/background/browser/dom/views';
import { type BrowserState, BrowserStateHistory, URLNotAllowedError } from '@src/background/browser/views';
import { addTitlesToProperties } from '@src/background/utils';
import { jsonSchema, zodSchema } from '@src/background/llm/generate';
import type { FlexibleSchema, JSONSchema7 } from '@src/background/llm/types';
import { AGENT_OUTPUT_TOOL_NAME, userMessage } from '@src/background/llm/messages';
import { type NavigatorOutput, validateNavigatorOutput } from './navigatorOutput';
import { HistoryTreeProcessor } from '@src/background/browser/dom/history/service';
import { AgentStepRecord } from '../history';
import { type DOMHistoryElement } from '@src/background/browser/dom/history/view';
import { carriesOutsideContent, markTainted } from '@src/background/gate/taint';
import { NotActionableError } from '@src/background/control/actionable';
import {
  classifyFailure,
  FailureBreaker,
  failureLine,
  RETRYABLE,
  RETRY_DELAY_MS,
  SAFE_TO_RETRY,
} from '@src/background/control/failures';

const logger = createLogger('NavigatorAgent');

interface ParsedModelOutput {
  current_state?: {
    next_goal?: string;
  };
  action?: (Record<string, unknown> | null)[] | null;
}

export class NavigatorActionRegistry {
  private actions: Record<string, Action> = {};

  constructor(actions: Action[]) {
    for (const action of actions) {
      this.registerAction(action);
    }
  }

  registerAction(action: Action): void {
    this.actions[action.name()] = action;
  }

  unregisterAction(name: string): void {
    delete this.actions[name];
  }

  getAction(name: string): Action | undefined {
    return this.actions[name];
  }

  setupModelOutputSchema(): z.ZodType<NavigatorOutput> {
    const actionSchema = buildDynamicActionSchema(Object.values(this.actions));
    return z.object({
      current_state: agentBrainSchema,
      action: z.array(actionSchema),
    });
  }
}

/**
 * The JSON Schema sent to the model for a navigator output schema.
 * Titles on the properties make some models follow the schema better, especially Haiku.
 */
export function buildNavigatorJsonSchema(schema: z.ZodType): JSONSchema7 {
  const titled = addTitlesToProperties(zodSchema(schema).jsonSchema as Record<string, unknown>);
  return slimActionSchemas(titled) as JSONSchema7;
}

type Node = Record<string, unknown>;
const asNode = (v: unknown): Node | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Node) : undefined;

/** The object branch of a nullable action (`anyOf: [{type: object…}, {type: null}]`), or the node itself */
function objectBranch(node: Node): Node | undefined {
  if (node.type === 'object' || node.properties) return node;
  for (const key of ['anyOf', 'oneOf']) {
    const list = node[key];
    if (Array.isArray(list)) {
      const found = list.map(asNode).find(n => n && (n.type === 'object' || n.properties));
      if (found) return found;
    }
  }
  return undefined;
}

/** A parameter's shape where its name alone isn't enough: allowed values (`: a|b`) or list items (`: [{x, y}]`) */
function shapeOf(node: Node | undefined, depth = 0): string {
  if (!node || depth > 1) return '';
  const branches = Array.isArray(node.anyOf) ? (node.anyOf as unknown[]).map(asNode) : [];
  const values = Array.isArray(node.enum) ? node.enum : branches.flatMap(b => (Array.isArray(b?.enum) ? b.enum : []));
  if (values.length) return `: ${values.map(String).join('|')}`;
  const items = asNode(node.items) ?? asNode(branches.find(b => b?.items)?.items);
  const inner = items ? objectBranch(items) : undefined;
  if (inner?.properties) {
    const req = new Set(Array.isArray(inner.required) ? (inner.required as string[]) : []);
    const fields = Object.entries(asNode(inner.properties) ?? {}).map(
      ([k, v]) => `${req.has(k) ? k : `${k}?`}${shapeOf(asNode(v), depth + 1)}`,
    );
    return `: [{${fields.join(', ')}}]`;
  }
  return '';
}

/**
 * A compact list of the navigator's actions for a model in text mode: one line per action with its parameters
 * (`?` marks optional ones) and the first sentence of its description. Undefined when the schema has no actions.
 */
export function describeActionsForText(schema: JSONSchema7): string | undefined {
  const actionProp = asNode(asNode(asNode(schema)?.properties)?.action);
  const items = asNode(actionProp?.items);
  const actions = asNode(items?.properties);
  if (!actions) return undefined;
  const lines: string[] = [];
  for (const [name, raw] of Object.entries(actions)) {
    const node = asNode(raw);
    if (!node) continue;
    const params = objectBranch(node);
    const required = new Set(Array.isArray(params?.required) ? (params.required as string[]) : []);
    const keys = Object.entries(asNode(params?.properties) ?? {}).map(
      ([k, v]) => `${required.has(k) ? k : `${k}?`}${shapeOf(asNode(v))}`,
    );
    const description = String(node.description ?? params?.description ?? '')
      .split(/(?<!\b(?:e\.g|i\.e|etc)\.)(?<=\.)\s/)[0]
      .slice(0, 160);
    lines.push(`- ${name}: {${keys.join(', ')}}${description ? ` ${description}` : ''}`);
  }
  if (!lines.length) return undefined;
  return [
    'Available actions. Each item of "action" is an object with exactly one of these keys, whose value is an object with the listed parameters (? = optional). Use no other action names.',
    ...lines,
  ].join('\n');
}

export interface NavigatorResult {
  done: boolean;
}

export class NavigatorAgent extends BaseAgent<z.ZodType<NavigatorOutput>, NavigatorResult> {
  private actionRegistry: NavigatorActionRegistry;
  private jsonSchema: JSONSchema7;
  private _stateHistory: BrowserStateHistory | null = null;
  // Failures by action and reason in this task (#270): the third identical one tells the model to change course
  private failures = new FailureBreaker();

  constructor(
    actionRegistry: NavigatorActionRegistry,
    options: BaseAgentOptions,
    extraOptions?: Partial<ExtraAgentOptions>,
  ) {
    super(actionRegistry.setupModelOutputSchema(), options, { ...extraOptions, id: 'navigator' });

    this.actionRegistry = actionRegistry;
    // The history records navigator outputs as AgentOutput tool calls; the shared name marks them as its own
    this.structuredToolName = AGENT_OUTPUT_TOOL_NAME;

    this.jsonSchema = buildNavigatorJsonSchema(this.modelOutputSchema);
  }

  /**
   * The full JSON schema (with property titles) is sent to the model, but the reply is only
   * normalized and checked at the envelope level; actions are validated when they run.
   */
  protected getOutputSchema(): FlexibleSchema<this['ModelOutput']> {
    return jsonSchema<this['ModelOutput']>(this.jsonSchema, { validate: validateNavigatorOutput });
  }

  /** In text mode the schema isn't sent, so list every action with its parameters in the instructions */
  protected textModeHint(): string | undefined {
    return describeActionsForText(this.jsonSchema);
  }

  async execute(): Promise<AgentOutput<NavigatorResult>> {
    const agentOutput: AgentOutput<NavigatorResult> = {
      id: this.id,
    };

    let cancelled = false;
    let modelOutputString: string | null = null;
    let browserStateHistory: BrowserStateHistory | null = null;
    let actionResults: ActionResult[] = [];

    try {
      this.context.emitEvent(Actors.NAVIGATOR, ExecutionState.STEP_START, 'Navigating...');

      const messageManager = this.context.messageManager;
      // add the browser state message
      await this.addStateMessageToMemory();
      const currentState = await this.context.browserContext.getCachedState();
      browserStateHistory = new BrowserStateHistory(currentState);

      // check if the task is paused or stopped
      if (this.context.paused || this.context.stopped) {
        cancelled = true;
        return agentOutput;
      }

      // call the model to get the actions to take
      const inputMessages = messageManager.getMessages();
      // logger.info('Navigator input message', inputMessages[inputMessages.length - 1]);

      const modelOutput = await this.invoke(inputMessages);

      // check if the task is paused or stopped
      if (this.context.paused || this.context.stopped) {
        cancelled = true;
        return agentOutput;
      }

      const actions: Record<string, unknown>[] = modelOutput.action;
      modelOutputString = JSON.stringify(modelOutput);

      // remove the last state message from memory before adding the model output
      this.removeLastStateMessageFromMemory();
      this.addModelOutputToMemory(modelOutput);

      // take the actions
      actionResults = await this.doMultiAction(actions);
      // logger.info('Action results', JSON.stringify(actionResults, null, 2));

      this.context.actionResults = actionResults;
      // A tool that brought in content from outside (an email, a message, a connector's answer) taints the chat
      if (actionResults.some(carriesOutsideContent)) {
        await markTainted(this.context.taskId, 'tool result', this.context);
      }

      // check if the task is paused or stopped
      if (this.context.paused || this.context.stopped) {
        cancelled = true;
        return agentOutput;
      }
      // emit event
      this.context.emitEvent(Actors.NAVIGATOR, ExecutionState.STEP_OK, 'Navigation done');
      let done = false;
      if (actionResults.length > 0 && actionResults[actionResults.length - 1].isDone) {
        done = true;
      }
      agentOutput.result = { done };
      return agentOutput;
    } catch (error) {
      this.removeLastStateMessageFromMemory();
      const errorMessage = error instanceof Error ? error.message : String(error);
      // Check if this is an authentication error
      if (isAuthenticationError(error)) {
        throw new ChatModelAuthError(errorMessage, error);
      } else if (isBadRequestError(error)) {
        throw new ChatModelBadRequestError(errorMessage, error);
      } else if (isAbortedError(error)) {
        throw new RequestCancelledError(errorMessage);
      } else if (isExtensionConflictError(error)) {
        throw new ExtensionConflictError(EXTENSION_CONFLICT_ERROR_MESSAGE, error);
      } else if (isForbiddenError(error)) {
        throw new ChatModelForbiddenError(LLM_FORBIDDEN_ERROR_MESSAGE, error);
      } else if (error instanceof URLNotAllowedError) {
        throw error;
      }

      const errorString = `Navigation failed: ${errorMessage}`;
      logger.error(errorString);
      this.context.emitEvent(Actors.NAVIGATOR, ExecutionState.STEP_FAIL, errorString);
      agentOutput.error = errorMessage;
      return agentOutput;
    } finally {
      // if the task is cancelled, remove the last state message from memory and emit event
      if (cancelled) {
        this.removeLastStateMessageFromMemory();
        this.context.emitEvent(Actors.NAVIGATOR, ExecutionState.STEP_CANCEL, 'Navigation cancelled');
      }
      if (browserStateHistory) {
        // Create a copy of actionResults to store in history
        const actionResultsCopy = actionResults.map(result => {
          return new ActionResult({
            isDone: result.isDone,
            success: result.success,
            extractedContent: result.extractedContent,
            error: result.error,
            includeInMemory: result.includeInMemory,
            interactedElement: result.interactedElement,
          });
        });

        const history = new AgentStepRecord(modelOutputString, actionResultsCopy, browserStateHistory);
        this.context.history.history.push(history);

        // logger.info('All history', JSON.stringify(this.context.history, null, 2));
      }
    }
  }

  /**
   * Add the state message to the memory
   */
  public async addStateMessageToMemory() {
    if (this.context.stateMessageAdded) {
      return;
    }

    const messageManager = this.context.messageManager;
    // Handle results that should be included in memory
    if (this.context.actionResults.length > 0) {
      let index = 0;
      for (const r of this.context.actionResults) {
        if (r.includeInMemory) {
          if (r.extractedContent) {
            const msg = userMessage(`Action result: ${r.extractedContent}`);
            // logger.info('Adding action result to memory', msg.content);
            messageManager.addMessageWithTokens(msg);
          }
          if (r.error) {
            // Get error text and convert to string
            const errorText = r.error.toString().trim();

            // Get only the last line of the error
            const lastLine = errorText.split('\n').pop() || '';

            const msg = userMessage(`Action error: ${lastLine}`);
            logger.info('Adding action error to memory', msg.content);
            messageManager.addMessageWithTokens(msg);
          }
          // reset this action result to empty, we dont want to add it again in the state message
          // NOTE: in python version, all action results are reset to empty, but in ts version, only those included in memory are reset to empty
          this.context.actionResults[index] = new ActionResult();
        }
        index++;
      }
    }

    const state = await this.prompt.getUserMessage(this.context);
    messageManager.addStateMessage(state);
    this.context.stateMessageAdded = true;
  }

  /**
   * Remove the last state message from the memory
   */
  protected async removeLastStateMessageFromMemory() {
    if (!this.context.stateMessageAdded) return;
    const messageManager = this.context.messageManager;
    messageManager.removeLastStateMessage();
    this.context.stateMessageAdded = false;
  }

  private async addModelOutputToMemory(modelOutput: this['ModelOutput']) {
    const messageManager = this.context.messageManager;
    messageManager.addModelOutput(modelOutput);
  }

  private async doMultiAction(actions: Record<string, unknown>[]): Promise<ActionResult[]> {
    try {
      return await this.runActions(actions);
    } finally {
      // The elements shown belong to that one step; a replay or the next step reads its own
      this.context.seenSelectorMap = null;
    }
  }

  /**
   * Runs an action, and once more a moment later when it failed only because the element was not there or not ready
   * yet (#270): the page may still be drawing. Only for actions that cannot do anything twice, and never for a failure
   * that may have gone through.
   */
  private async callWithOneRetry(actionName: string, call: () => Promise<ActionResult>): Promise<ActionResult> {
    try {
      return await call();
    } catch (error) {
      // Retried: a typed "not actionable" failure, and an element not found. A click throws them only before it acts
      // (a commit's failure after its approval is returned, never thrown); typing clears the field first, so a second
      // try ends the same. The action reads the page afresh, so an element the page was still drawing, or had disabled
      // for a moment, is found the second time.
      const reason = classifyFailure(error);
      const retryable = error instanceof NotActionableError || reason === 'element_not_found';
      if (!retryable || !RETRYABLE.has(reason) || !SAFE_TO_RETRY.has(actionName) || this.context.stopped) throw error;
      logger.info('Trying the action once more', actionName, reason);
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
      if (this.context.paused || this.context.stopped) throw error;
      return await call();
    }
  }

  /** A follow-up task in the same chat: failures of the last one no longer count (#270). */
  resetFailures(): void {
    this.failures.reset();
  }

  private async runActions(actions: Record<string, unknown>[]): Promise<ActionResult[]> {
    const results: ActionResult[] = [];
    let errCount = 0;
    logger.info('Actions', actions);

    const browserContext = this.context.browserContext;
    const browserState = await browserContext.getState(this.context.options.useVision);
    const cachedPathHashes = await calcBranchPathHashSet(browserState);

    await browserContext.removeHighlight();

    for (const [i, action] of actions.entries()) {
      const actionName = Object.keys(action)[0];
      const actionArgs = action[actionName];
      try {
        // check if the task is paused or stopped
        if (this.context.paused || this.context.stopped) {
          return results;
        }

        const actionInstance = this.actionRegistry.getAction(actionName);
        if (actionInstance === undefined) {
          throw new Error(`Action ${actionName} not exists`);
        }

        // A dialog an earlier action opened freezes the page: nothing else runs until it is answered
        if (i > 0 && actionName !== 'handle_dialog' && (await browserContext.getCurrentPage()).openDialog()) {
          results.push(
            new ActionResult({
              extractedContent: `A dialog opened after action ${i} / ${actions.length}: answer it with handle_dialog first`,
              includeInMemory: true,
            }),
          );
          break;
        }

        const indexArg = actionInstance.getIndexArg(actionArgs);
        if (i > 0 && indexArg !== null) {
          const newState = await browserContext.getState(this.context.options.useVision);
          const newPathHashes = await calcBranchPathHashSet(newState);
          // next action requires index but there are new elements on the page
          if (!newPathHashes.isSubsetOf(cachedPathHashes)) {
            const msg = `Something new appeared after action ${i} / ${actions.length}`;
            logger.info(msg);
            results.push(
              new ActionResult({
                extractedContent: msg,
                includeInMemory: true,
              }),
            );
            break;
          }
        }

        const result = await this.callWithOneRetry(actionName, () => actionInstance.call(actionArgs));
        if (result === undefined) {
          throw new Error(`Action ${actionName} returned undefined`);
        }

        // if the action has an index argument, record the interacted element to the result
        if (indexArg !== null) {
          const domElement = browserState.selectorMap.get(indexArg);
          if (domElement) {
            const interactedElement = HistoryTreeProcessor.convertDomElementToHistoryElement(domElement);
            result.interactedElement = interactedElement;
            logger.info('Interacted element', interactedElement);
            logger.info('Result', result);
          }
        }
        if (result.error) {
          // A failure the action returned instead of throwing gets its reason and count too (#270)
          const reason = classifyFailure(result.error);
          result.error = failureLine(reason, result.error, this.failures.record(actionName, reason));
        } else this.failures.succeeded(actionName);
        results.push(result);

        // check if the task is paused or stopped
        if (this.context.paused || this.context.stopped) {
          return results;
        }
        // TODO: wait for 1 second for now, need to optimize this to avoid unnecessary waiting
        await new Promise(resolve => setTimeout(resolve, 1000));
      } catch (error) {
        if (error instanceof URLNotAllowedError) {
          throw error;
        }
        const errorMessage = error instanceof Error ? error.message : String(error);
        // The page changed under the step (a stale index, a closed menu): the model sees it and tries again, so this is
        // not an extension error
        logger.info(
          'doAction error',
          actionName,
          JSON.stringify(actionArgs, null, 2),
          JSON.stringify(errorMessage, null, 2),
        );
        // unexpected error, emit event
        this.context.emitEvent(Actors.NAVIGATOR, ExecutionState.ACT_FAIL, errorMessage);
        errCount++;
        if (errCount > 3) {
          throw new Error('Too many errors in actions');
        }
        // The model gets the reason and what it means, and is told to stop after the same failure three times (#270)
        const reason = classifyFailure(error);
        const count = this.failures.record(actionName, reason);
        results.push(
          new ActionResult({
            error: failureLine(reason, errorMessage, count),
            isDone: false,
            includeInMemory: true,
          }),
        );
      }
    }
    return results;
  }

  /**
   * Parse and validate model output from history item
   */
  private parseHistoryModelOutput(historyItem: AgentStepRecord): {
    parsedOutput: ParsedModelOutput;
    goal: string;
    actionsToReplay: (Record<string, unknown> | null)[] | null;
  } {
    if (!historyItem.modelOutput) {
      throw new Error('No model output found in history item');
    }

    let parsedOutput: ParsedModelOutput;
    try {
      parsedOutput = JSON.parse(historyItem.modelOutput) as ParsedModelOutput;
    } catch (error) {
      throw new Error(`Could not parse modelOutput: ${error}`);
    }

    // logger.info('Parsed output', JSON.stringify(parsedOutput, null, 2));

    const goal = parsedOutput?.current_state?.next_goal || '';
    const actionsToReplay = parsedOutput?.action;

    // Validate that there are actions to replay
    if (
      !parsedOutput || // No model output string at all
      !actionsToReplay || // 'action' field is missing or null after parsing
      (Array.isArray(actionsToReplay) && actionsToReplay.length === 0) || // 'action' is an empty array
      (Array.isArray(actionsToReplay) && actionsToReplay.length === 1 && actionsToReplay[0] === null) // 'action' is [null]
    ) {
      throw new Error('No action to replay');
    }

    return { parsedOutput, goal, actionsToReplay };
  }

  /**
   * Execute actions from history with element index updates
   */
  private async executeHistoryActions(
    parsedOutput: ParsedModelOutput,
    historyItem: AgentStepRecord,
    delay: number,
  ): Promise<ActionResult[]> {
    // A replay re-indexes its actions against the page now, not against a state message
    this.context.seenSelectorMap = null;
    const state = await this.context.browserContext.getState(this.context.options.useVision);
    if (!state) {
      throw new Error('Invalid browser state');
    }

    const updatedActions: (Record<string, unknown> | null)[] = [];
    for (let i = 0; i < parsedOutput.action!.length; i++) {
      const result = historyItem.result[i];
      if (!result) {
        break;
      }
      const interactedElement = result.interactedElement;
      const currentAction = parsedOutput.action![i];

      // Skip null actions
      if (currentAction === null) {
        updatedActions.push(null);
        continue;
      }

      // If there's no interacted element, just use the action as is
      if (!interactedElement) {
        updatedActions.push(currentAction);
        continue;
      }

      const updatedAction = await this.updateActionIndices(interactedElement, currentAction, state);
      updatedActions.push(updatedAction);

      if (updatedAction === null) {
        throw new Error(`Could not find matching element ${i} in current page`);
      }
    }

    logger.debug('updatedActions', updatedActions);

    // Filter out null values and cast to the expected type
    const validActions = updatedActions.filter((action): action is Record<string, unknown> => action !== null);
    const result = await this.doMultiAction(validActions);

    // Wait for the specified delay
    await new Promise(resolve => setTimeout(resolve, delay));
    return result;
  }

  async executeHistoryStep(
    historyItem: AgentStepRecord,
    stepIndex: number,
    totalSteps: number,
    maxRetries = 3,
    delay = 1000,
    skipFailures = true,
  ): Promise<ActionResult[]> {
    const replayLogger = createLogger('NavigatorAgent:executeHistoryStep');
    const results: ActionResult[] = [];

    // Parse and validate model output
    let parsedData: {
      parsedOutput: ParsedModelOutput;
      goal: string;
      actionsToReplay: (Record<string, unknown> | null)[] | null;
    };
    try {
      parsedData = this.parseHistoryModelOutput(historyItem);
    } catch (error) {
      const errorMsg = `Step ${stepIndex + 1}: ${error instanceof Error ? error.message : String(error)}`;
      replayLogger.warning(errorMsg);
      return [
        new ActionResult({
          error: errorMsg,
          includeInMemory: false,
        }),
      ];
    }

    const { parsedOutput, goal, actionsToReplay } = parsedData;
    replayLogger.info(`Replaying step ${stepIndex + 1}/${totalSteps}: goal: ${goal}`);
    replayLogger.debug(`🔄 Replaying actions:`, actionsToReplay);

    // Try to execute the step with retries
    let retryCount = 0;
    let success = false;

    while (retryCount < maxRetries && !success) {
      try {
        // Check if execution should stop
        if (this.context.stopped) {
          replayLogger.info('Replay stopped by user');
          break;
        }

        // Execute the history actions
        const stepResults = await this.executeHistoryActions(parsedOutput, historyItem, delay);
        results.push(...stepResults);
        success = true;
      } catch (error) {
        retryCount++;
        const errorMessage = error instanceof Error ? error.message : String(error);

        if (retryCount >= maxRetries) {
          const failMsg = `Step ${stepIndex + 1} failed after ${maxRetries} attempts: ${errorMessage}`;
          replayLogger.error(failMsg);

          results.push(
            new ActionResult({
              error: failMsg,
              includeInMemory: true,
            }),
          );

          if (!skipFailures) {
            throw new Error(failMsg);
          }
        } else {
          replayLogger.warning(`Step ${stepIndex + 1} failed (attempt ${retryCount}/${maxRetries}), retrying...`);
          // Wait before retrying
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }

    return results;
  }

  async updateActionIndices(
    historicalElement: DOMHistoryElement,
    action: Record<string, unknown>,
    currentState: BrowserState,
  ): Promise<Record<string, unknown> | null> {
    // If no historical element or no element tree in current state, return the action unchanged
    if (!historicalElement || !currentState.elementTree) {
      return action;
    }

    // Find the current element in the tree based on the historical element
    const currentElement = await HistoryTreeProcessor.findHistoryElementInTree(
      historicalElement,
      currentState.elementTree,
    );

    // If no current element found or it doesn't have a highlight index, return null
    if (!currentElement || currentElement.highlightIndex === null) {
      return null;
    }

    // Get action name and args
    const actionName = Object.keys(action)[0];
    const actionArgs = action[actionName] as Record<string, unknown>;

    // Get the action instance to access the index
    const actionInstance = this.actionRegistry.getAction(actionName);
    if (!actionInstance) {
      return action;
    }

    // Get the index argument from the action
    const oldIndex = actionInstance.getIndexArg(actionArgs);

    // If the index has changed, update it
    if (oldIndex !== null && oldIndex !== currentElement.highlightIndex) {
      // Create a new action object with the updated index
      const updatedAction: Record<string, unknown> = { [actionName]: { ...actionArgs } };

      // Update the index in the action arguments
      actionInstance.setIndexArg(updatedAction[actionName] as Record<string, unknown>, currentElement.highlightIndex);

      logger.info(`Element moved in DOM, updated index from ${oldIndex} to ${currentElement.highlightIndex}`);
      return updatedAction;
    }

    return action;
  }
}
