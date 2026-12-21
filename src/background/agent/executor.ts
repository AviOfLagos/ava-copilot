import { flushHostedTracing } from '@src/background/telemetry/suture';
import type { ChatModel } from '@src/background/llm/types';
import { type ActionResult, AgentContext, type AgentOptions, type AgentOutput } from './types';
import { t } from '@extension/i18n';
import { actionsForChannel, channelOfOrigin } from '../tools/channels';
import type { ChannelFacts } from '../tools/channels';
import { NavigatorAgent, NavigatorActionRegistry } from './agents/navigator';
import { PlannerAgent, type PlannerOutput } from './agents/planner';
import { NavigatorPrompt } from './prompts/navigator';
import { PlannerPrompt } from './prompts/planner';
import { createLogger } from '@src/background/log';
import MessageManager from './messages/service';
import type { TaskImages } from './messages/service';
import type BrowserContext from '../browser/context';
import { ActionBuilder } from './actions/builder';
import { EventManager } from './event/manager';
import { Actors, type EventCallback, EventType, ExecutionState } from './event/types';
import {
  ChatModelAuthError,
  ChatModelBadRequestError,
  ChatModelForbiddenError,
  ExtensionConflictError,
  RequestCancelledError,
  MaxFailuresReachedError,
} from './agents/errors';
import { URLNotAllowedError } from '../browser/views';
import { codeOfStepError } from '../retry/classify';
import type { FailureCode } from '../retry/classify';
import { chatHistoryStore } from '@extension/storage/lib/chat';
import type { AgentStepHistory } from './history';
import type { GeneralSettingsConfig, Personality, RuleDuration } from '@extension/storage';

import { ensureBudget } from '../usage/budget';
import { encodeRetryStatus, whileRetrying } from '../retry/status';
import type { RetryStatus } from '../retry/status';
import { compactIfNeeded } from '../threads/compaction';
import { finishTurn, startTurn } from '../telemetry/traces';

const logger = createLogger('Executor');

const FAILURE_NOTE_PREFIX = 'Previous attempt failed:';

/** Exponential backoff between failed steps: 1 s, 2 s, 4 s, then 8 s at most */
export function failureBackoffMs(consecutiveFailures: number): number {
  return Math.min(1000 * 2 ** Math.max(0, consecutiveFailures - 1), 8000);
}

function waitUnlessStopped(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

export interface ExecutorExtraArgs {
  plannerLLM?: ChatModel;
  extractorLLM?: ChatModel;
  agentOptions?: Partial<AgentOptions>;
  generalSettings?: GeneralSettingsConfig;
  // Earlier conversation the task starts with, e.g. the thread it belongs to
  messageContext?: string;
  // Pictures the user attached to the task
  media?: TaskImages | null;
  // The personality in force for the thread's workspace
  personality?: Personality | null;
  // Ava's core, what she knows about the user and their goals (identity/prompt.ts#buildCoreSection)
  identitySection?: string;
  // Where the chat is and where its answer goes (prompts/channel.ts#buildChannelSection), for both agents
  channelSection?: string;
  // What Ava can do and what is coming (prompts/channel.ts#buildAbilitiesSection), for the planner
  abilitiesSection?: string;
  // Where the chat is (the thread's origin: whatsapp, user, voice…), for the turn's trace
  channel?: string;
  // What the chat's workspace has, so a channel's tool list can leave out what has nothing to act on (tools/channels.ts)
  toolFacts?: ChannelFacts;
}

/** What an error's type says about why the task failed. */
export function failureCodeOf(error: unknown): FailureCode {
  if (error instanceof ChatModelAuthError) return 'auth';
  if (error instanceof ChatModelForbiddenError) return 'forbidden';
  if (error instanceof ChatModelBadRequestError) return 'bad_request';
  if (error instanceof URLNotAllowedError) return 'url_not_allowed';
  if (error instanceof ExtensionConflictError) return 'extension_conflict';
  if (error instanceof MaxFailuresReachedError) return 'max_failures';
  return 'unknown';
}

export class Executor {
  private readonly navigator: NavigatorAgent;
  private readonly planner: PlannerAgent;
  private readonly context: AgentContext;
  private readonly plannerPrompt: PlannerPrompt;
  private readonly navigatorPrompt: NavigatorPrompt;
  private readonly generalSettings: GeneralSettingsConfig | undefined;
  // Summarizes older steps when a long task nears the model's input limit
  private readonly summarizer: ChatModel;
  private tasks: string[] = [];
  private readonly channel: string | undefined;
  // Why the last run failed, as far as the error's type says; the thread manager classes the run by it
  failureCode: FailureCode | null = null;
  // The last step error behind a "too many failures" end, in its own words: it says more than the count
  failureDetail: string | null = null;
  private lastStepError: string | null = null;
  constructor(
    task: string,
    taskId: string,
    browserContext: BrowserContext,
    navigatorLLM: ChatModel,
    extraArgs?: Partial<ExecutorExtraArgs>,
  ) {
    const messageManager = new MessageManager();

    const plannerLLM = extraArgs?.plannerLLM ?? navigatorLLM;
    const extractorLLM = extraArgs?.extractorLLM ?? navigatorLLM;
    const eventManager = new EventManager();
    const context = new AgentContext(
      taskId,
      browserContext,
      messageManager,
      eventManager,
      extraArgs?.agentOptions ?? {},
    );

    this.generalSettings = extraArgs?.generalSettings;
    this.channel = extraArgs?.channel;
    this.tasks.push(task);
    context.tasks = this.tasks;
    const stylePrompt = this.generalSettings?.stylePrompt;
    const assistantName = this.generalSettings?.assistantName;
    const personality = extraArgs?.personality;
    this.navigatorPrompt = new NavigatorPrompt(
      context.options.maxActionsPerStep,
      stylePrompt,
      assistantName,
      personality,
      extraArgs?.identitySection,
      extraArgs?.channelSection,
      this.generalSettings?.briefAnswers !== false,
      { channel: channelOfOrigin(extraArgs?.channel), facts: extraArgs?.toolFacts ?? { hasProduct: true } },
    );
    this.plannerPrompt = new PlannerPrompt(
      stylePrompt,
      assistantName,
      personality,
      extraArgs?.identitySection,
      `${extraArgs?.channelSection ?? ''}${extraArgs?.abilitiesSection ?? ''}`,
      this.generalSettings?.briefAnswers !== false,
    );

    const actionBuilder = new ActionBuilder(context, extractorLLM);
    const navigatorActionRegistry = new NavigatorActionRegistry(
      actionsForChannel(actionBuilder.buildDefaultActions(), channelOfOrigin(extraArgs?.channel), extraArgs?.toolFacts),
    );

    // Initialize agents with their respective prompts
    this.navigator = new NavigatorAgent(navigatorActionRegistry, {
      chatLLM: navigatorLLM,
      context: context,
      prompt: this.navigatorPrompt,
    });

    this.planner = new PlannerAgent({
      chatLLM: plannerLLM,
      context: context,
      prompt: this.plannerPrompt,
    });

    this.context = context;
    // Initialize message history
    this.context.messageManager.initTaskMessages(
      this.navigatorPrompt.getSystemMessage(),
      task,
      extraArgs?.messageContext,
      extraArgs?.media,
    );
    this.summarizer = plannerLLM;
  }

  subscribeExecutionEvents(callback: EventCallback): void {
    this.context.eventManager.subscribe(EventType.EXECUTION, callback);
  }

  clearExecutionEvents(): void {
    // Clear all execution event listeners
    this.context.eventManager.clearSubscribers(EventType.EXECUTION);
  }

  /**
   * Passes the user's answer to a request that waits at the confirm gate.
   *
   * @returns false when no such request is waiting
   */
  answerConfirmation(
    requestId: string,
    approved: boolean,
    replies?: string[],
    always: RuleDuration | false = false,
  ): boolean {
    return this.context.confirmGate.answer(requestId, approved, replies, always);
  }

  /** The task this executor works on now: the latest follow-up, or the first task. */
  get currentTask(): string {
    return this.tasks[this.tasks.length - 1];
  }

  /** Whether the task typed into a field or committed something in its last few steps. */
  isMidForm(): boolean {
    return this.context.isMidForm();
  }

  /** Something the model must know with the next page state it reads (shown until a step goes through). */
  addNote(note: string): void {
    this.context.notes.push(note);
  }

  /**
   * Lets a held task (see pause) go on in a fresh page: the model is told once, with the next page state it
   * reads, and the steps that failed on the page it lost do not count against it.
   */
  resumeOnFreshPage(note: string): void {
    this.context.notes.push(note);
    this.context.consecutiveFailures = 0;
    this.context.paused = false;
  }

  /**
   * Shows a short status line to the user, e.g. that a model call is waiting to retry.
   */
  notify(message: string): void {
    void this.context.emitEvent(Actors.SYSTEM, ExecutionState.ACT_NOTICE, message);
  }

  /**
   * Shows (or, with null, clears) the countdown for a wait before an automatic retry. It is a state of the thread,
   * not a chat message, so nothing stays behind once the wait is over.
   */
  reportRetry(status: RetryStatus | null): void {
    void this.context.emitEvent(Actors.SYSTEM, ExecutionState.ACT_RETRY, encodeRetryStatus(status));
  }

  addFollowUpTask(task: string, media?: TaskImages | null): void {
    this.tasks.push(task);
    this.navigator?.resetFailures();
    // The last turn's page state must go before the new task is added, or the next step removes the task instead
    this.context.dropStaleStateMessage();
    this.context.messageManager.addNewTask(task, media);

    // need to reset previous action results that are not included in memory
    this.context.actionResults = this.context.actionResults.filter(result => result.includeInMemory);
  }

  /**
   * Check if task is complete based on planner output and handle completion
   */
  private checkTaskCompletion(planOutput: AgentOutput<PlannerOutput> | null): boolean {
    if (planOutput?.result?.done) {
      logger.info('✅ Planner confirms task completion');
      if (planOutput.result.final_answer) {
        this.context.finalAnswer = planOutput.result.final_answer;
      }
      return true;
    }
    return false;
  }

  /**
   * Execute the task
   *
   * @returns {Promise<void>}
   */
  async execute(): Promise<void> {
    logger.info(`🚀 Executing task: ${this.tasks[this.tasks.length - 1]}`);
    // reset the step counter
    const context = this.context;
    context.startTask();
    this.failureCode = null;
    this.failureDetail = null;
    this.lastStepError = null;
    const allowedMaxSteps = this.context.options.maxSteps;
    // The turn's trace (telemetry/traces.ts): the user's message, every model call, and what they got back
    startTurn(this.context.taskId, { task: this.tasks[this.tasks.length - 1], channel: this.channel });
    let outcome: Parameters<typeof finishTurn>[1] = { answer: '', status: 'cancelled' };

    try {
      this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_START, this.context.taskId);

      let step = 0;
      let latestPlanOutput: AgentOutput<PlannerOutput> | null = null;
      let navigatorDone = false;

      for (step = 0; step < allowedMaxSteps; step++) {
        context.stepInfo = {
          stepNumber: context.nSteps,
          maxSteps: context.options.maxSteps,
        };

        logger.info(`🔄 Step ${step + 1} / ${allowedMaxSteps}`);
        if (await this.shouldStop()) {
          break;
        }
        // The daily cost cap holds the task here until the user raises it or stops
        if (!(await ensureBudget(this.context))) {
          break;
        }
        await compactIfNeeded(this.context, this.summarizer);

        // Run planner periodically for guidance
        if (this.planner && (context.nSteps % context.options.planningInterval === 0 || navigatorDone)) {
          navigatorDone = false;
          latestPlanOutput = await this.runPlanner();

          // Check if task is complete after planner run
          if (this.checkTaskCompletion(latestPlanOutput)) {
            break;
          }
        }

        // Execute navigator
        navigatorDone = await this.navigate();

        // If navigator indicates completion, the next periodic planner run will validate it
        if (navigatorDone) {
          logger.info('🔄 Navigator indicates completion - will be validated by next planner run');
        }
      }

      // Determine task completion status
      const isCompleted = latestPlanOutput?.result?.done === true;

      if (isCompleted) {
        // Emit final answer if available, otherwise use task ID
        const finalMessage = this.context.finalAnswer || this.context.taskId;
        // The trace keeps what she really answered: an empty answer must look empty to Suture
        outcome = { answer: this.context.finalAnswer ?? '', status: 'ok' };
        this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_OK, finalMessage);
      } else if (step >= allowedMaxSteps) {
        logger.error('❌ Task failed: Max steps reached');
        outcome = { answer: t('exec_errors_maxStepsReached'), status: 'error', error: 'max steps reached' };
        this.failureCode = 'max_steps';
        this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_FAIL, t('exec_errors_maxStepsReached'));
      } else if (this.context.stopped) {
        this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_CANCEL, t('exec_task_cancel'));
      } else {
        this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_PAUSE, t('exec_task_pause'));
      }
    } catch (error) {
      if (error instanceof RequestCancelledError) {
        this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_CANCEL, t('exec_task_cancel'));
      } else {
        const errorMessage = error instanceof Error ? error.message : String(error);
        this.failureCode = failureCodeOf(error);
        // Three failed steps in a row: what the last one said tells a dropped network from a missing model
        const lastStepError = this.lastStepError as string | null;
        if (this.failureCode === 'max_failures' && lastStepError) {
          this.failureCode = codeOfStepError(lastStepError);
          this.failureDetail = lastStepError.replace(/\s+/g, ' ').trim().slice(0, 300);
        }
        outcome = { answer: t('exec_task_fail', [errorMessage]), status: 'error', error: errorMessage };
        this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_FAIL, t('exec_task_fail', [errorMessage]));
      }
    } finally {
      finishTurn(this.context.taskId, outcome);
      void flushHostedTracing(); // the service worker may stop soon after a turn
      if (import.meta.env.DEV) {
        logger.debug('Executor history', JSON.stringify(this.context.history, null, 2));
      }
      // store the history only if replay is enabled
      if (this.generalSettings?.replayHistoricalTasks) {
        const historyString = JSON.stringify(this.context.history);
        logger.info(`Executor history size: ${historyString.length}`);
        // Kept for replay only: a failure here must never turn a finished task into a failed one
        await chatHistoryStore
          .storeAgentStepHistory(this.context.taskId, this.tasks[0], historyString)
          .catch(error => logger.warning('Task history was not kept for replay', error));
      } else {
        logger.info('Replay historical tasks is disabled, skipping history storage');
      }
    }
  }

  /**
   * Helper method to run planner and store its output
   */
  private async runPlanner(): Promise<AgentOutput<PlannerOutput> | null> {
    const context = this.context;
    try {
      // Add current browser state to memory
      let positionForPlan = 0;
      if (this.tasks.length > 1 || this.context.nSteps > 0) {
        await this.navigator.addStateMessageToMemory();
        positionForPlan = this.context.messageManager.length() - 1;
      } else {
        positionForPlan = this.context.messageManager.length();
      }

      // Execute planner
      const planOutput = await this.planner.execute();
      if (planOutput.result) {
        this.context.messageManager.addPlan(JSON.stringify(planOutput.result), positionForPlan);
      }
      return planOutput;
    } catch (error) {
      // A stopped or replaced task is not an error: the extension's Errors page only gets real failures
      if (error instanceof RequestCancelledError) {
        logger.info('Planner stopped: the task was cancelled');
        throw error;
      }
      if (
        error instanceof ChatModelAuthError ||
        error instanceof ChatModelBadRequestError ||
        error instanceof ChatModelForbiddenError ||
        error instanceof URLNotAllowedError ||
        error instanceof ExtensionConflictError
      ) {
        logger.error(`Failed to execute planner: ${error}`);
        throw error;
      }
      context.consecutiveFailures++;
      this.lastStepError = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to execute planner: ${error}`);
      if (context.consecutiveFailures >= context.options.maxFailures) {
        throw new MaxFailuresReachedError(t('exec_errors_maxFailuresReached'));
      }
      await this.recoverFromFailure('planning', this.lastStepError);
      return null;
    }
  }

  private async navigate(): Promise<boolean> {
    const context = this.context;
    try {
      // Get and execute navigation action
      // check if the task is paused or stopped
      if (context.paused || context.stopped) {
        return false;
      }
      const navOutput = await this.navigator.execute();
      // check if the task is paused or stopped
      if (context.paused || context.stopped) {
        return false;
      }
      context.nSteps++;
      if (navOutput.error) {
        throw new Error(navOutput.error);
      }
      context.consecutiveFailures = 0;
      // The model saw the page state of this step, notes included
      context.notesDelivered();
      if (navOutput.result?.done) {
        return true;
      }
    } catch (error) {
      if (error instanceof RequestCancelledError) {
        logger.info('Step stopped: the task was cancelled');
        throw error;
      }
      if (
        error instanceof ChatModelAuthError ||
        error instanceof ChatModelBadRequestError ||
        error instanceof ChatModelForbiddenError ||
        error instanceof URLNotAllowedError ||
        error instanceof ExtensionConflictError
      ) {
        logger.error(`Failed to execute step: ${error}`);
        throw error;
      }
      context.consecutiveFailures++;
      this.lastStepError = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to execute step: ${error}`);
      if (context.consecutiveFailures >= context.options.maxFailures) {
        throw new MaxFailuresReachedError(t('exec_errors_maxFailuresReached'));
      }
      await this.recoverFromFailure('step', this.lastStepError);
    }
    return false;
  }

  /**
   * After a failed step that will be tried again: tell the model what failed, so the next step can work out why
   * instead of repeating it, and wait 1 s, 2 s, 4 s... (at most 8 s) so a flaky model or page gets time to settle.
   * Only the newest failure note is kept. The wait ends early when the task is stopped.
   */
  private async recoverFromFailure(kind: 'step' | 'planning', message: string): Promise<void> {
    const context = this.context;
    const detail = message.replace(/\s+/g, ' ').trim().slice(0, 300);
    context.notes = context.notes.filter(note => !note.startsWith(FAILURE_NOTE_PREFIX));
    context.notes.push(
      `${FAILURE_NOTE_PREFIX} the ${kind} failed (failure ${context.consecutiveFailures} of ${context.options.maxFailures} allowed in a row): ${detail}. ` +
        'Before acting, work out why from the page state and your last actions, then take a different, simpler next step.',
    );
    const delay = failureBackoffMs(context.consecutiveFailures);
    await whileRetrying(
      status => this.reportRetry(status),
      { kind, until: Date.now() + delay, attempt: context.consecutiveFailures, max: context.options.maxFailures },
      () => waitUnlessStopped(delay, context.controller.signal),
    );
  }

  private async shouldStop(): Promise<boolean> {
    if (this.context.stopped) {
      logger.info('Agent stopped');
      return true;
    }

    while (this.context.paused) {
      await new Promise(resolve => setTimeout(resolve, 200));
      if (this.context.stopped) {
        return true;
      }
    }

    if (this.context.consecutiveFailures >= this.context.options.maxFailures) {
      logger.error(`Stopping due to ${this.context.options.maxFailures} consecutive failures`);
      return true;
    }

    return false;
  }

  async cancel(): Promise<void> {
    this.context.stop();
  }

  async resume(): Promise<void> {
    this.context.resume();
  }

  async pause(): Promise<void> {
    this.context.pause();
  }

  async cleanup(): Promise<void> {
    try {
      await this.context.browserContext.cleanup();
    } catch (error) {
      logger.error(`Failed to cleanup browser context: ${error}`);
    }
  }

  async getCurrentTaskId(): Promise<string> {
    return this.context.taskId;
  }

  /**
   * Replays a saved history of actions with error handling and retry logic.
   *
   * @param history - The history to replay
   * @param maxRetries - Maximum number of retries per action
   * @param skipFailures - Whether to skip failed actions or stop execution
   * @param delayBetweenActions - Delay between actions in seconds
   * @returns List of action results
   */
  async replayHistory(
    sessionId: string,
    maxRetries = 3,
    skipFailures = true,
    delayBetweenActions = 2.0,
  ): Promise<ActionResult[]> {
    const results: ActionResult[] = [];
    const replayLogger = createLogger('Executor:replayHistory');

    logger.info('replay task', this.tasks[0]);

    try {
      const historyFromStorage = await chatHistoryStore.loadAgentStepHistory(sessionId);
      if (!historyFromStorage) {
        throw new Error(t('exec_replay_historyNotFound'));
      }

      const history = JSON.parse(historyFromStorage.history) as AgentStepHistory;
      if (history.history.length === 0) {
        throw new Error(t('exec_replay_historyEmpty'));
      }
      logger.debug(`🔄 Replaying history: ${JSON.stringify(history, null, 2)}`);
      this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_START, this.context.taskId);

      for (let i = 0; i < history.history.length; i++) {
        const historyItem = history.history[i];

        // Check if execution should stop
        if (this.context.stopped) {
          replayLogger.info('Replay stopped by user');
          break;
        }

        // Execute the history step with enhanced method that handles all the logic
        const stepResults = await this.navigator.executeHistoryStep(
          historyItem,
          i,
          history.history.length,
          maxRetries,
          delayBetweenActions * 1000,
          skipFailures,
        );

        results.push(...stepResults);

        // If stopped during execution, break the loop
        if (this.context.stopped) {
          break;
        }
      }

      if (this.context.stopped) {
        this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_CANCEL, t('exec_replay_cancel'));
      } else {
        this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_OK, t('exec_replay_ok'));
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      replayLogger.error(`Replay failed: ${errorMessage}`);
      this.context.emitEvent(Actors.SYSTEM, ExecutionState.TASK_FAIL, t('exec_replay_fail', [errorMessage]));
    }

    return results;
  }
}
