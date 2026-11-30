import type { ModelMessage, SystemModelMessage, UserModelMessage } from '@src/background/llm/types';
import {
  assistantMessage,
  getToolCalls,
  imagePart,
  isImagePart,
  isTextPart,
  textPart,
  toolCallMessage,
  toolResultMessage,
  userMessage,
} from '@src/background/llm/messages';
import { MessageHistory, MessageMetadata, STATE_MESSAGE_TYPE } from '@src/background/agent/messages/views';
import type { ManagedMessage } from '@src/background/agent/messages/views';
import { createLogger } from '@src/background/log';
import {
  filterExternalContent,
  wrapUserRequest,
  splitUserTextAndAttachments,
  wrapAttachments,
  USER_REQUEST_TAG_START,
} from '@src/background/agent/messages/utils';

const logger = createLogger('MessageManager');

export class MessageManagerSettings {
  maxInputTokens = 128000;
  estimatedCharactersPerToken = 3;
  imageTokens = 800;
  includeAttributes: string[] = [];
  messageContext?: string;
  sensitiveData?: Record<string, string>;
  availableFilePaths?: string[];

  constructor(
    options: {
      maxInputTokens?: number;
      estimatedCharactersPerToken?: number;
      imageTokens?: number;
      includeAttributes?: string[];
      messageContext?: string;
      sensitiveData?: Record<string, string>;
      availableFilePaths?: string[];
    } = {},
  ) {
    if (options.maxInputTokens !== undefined) this.maxInputTokens = options.maxInputTokens;
    if (options.estimatedCharactersPerToken !== undefined)
      this.estimatedCharactersPerToken = options.estimatedCharactersPerToken;
    if (options.imageTokens !== undefined) this.imageTokens = options.imageTokens;
    if (options.includeAttributes !== undefined) this.includeAttributes = options.includeAttributes;
    if (options.messageContext !== undefined) this.messageContext = options.messageContext;
    if (options.sensitiveData !== undefined) this.sensitiveData = options.sensitiveData;
    if (options.availableFilePaths !== undefined) this.availableFilePaths = options.availableFilePaths;
  }
}

const HISTORY_START_MARKER = '[Your task history memory starts here]';

/** Pictures the user attached to a task (a video as its frames), and the note saying what they are. */
export interface TaskImages {
  images: { mediaType: string; data: string }[];
  note: string;
}

// A message that carries a task from the user, wrapped by wrapUserRequest
function isTaskMessage(message: ModelMessage): boolean {
  if (message.role !== 'user') return false;
  const first = typeof message.content === 'string' ? message.content : message.content.find(isTextPart)?.text;
  return first?.includes(USER_REQUEST_TAG_START) ?? false;
}

/**
 * The task's words, then the note (what the attachments are, and any other content that came with the task, all
 * marked as content only), then the attached pictures as image parts.
 */
function withImages(text: string, media?: TaskImages | null): UserModelMessage {
  if (!media?.images.length && !media?.note) return userMessage(text);
  return userMessage([
    textPart(text),
    textPart(media.note),
    ...media.images.map(image => imagePart(image.data, image.mediaType)),
  ]);
}

const ACTION_RESULT_PREFIX = 'Action result: ';
// A result at or under this stays whole (the one-liners that say what a step did)
const CLEAR_RESULT_ABOVE_CHARS = 600;
const CLEARED_KEEP_CHARS = 160;
// Cleared together once this many characters (about 1,000 tokens) are waiting
const CLEAR_BATCH_CHARS = 4000;

export default class MessageManager {
  private history: MessageHistory;
  private toolId: number;
  private settings: MessageManagerSettings;

  constructor(settings: MessageManagerSettings = new MessageManagerSettings()) {
    this.settings = settings;
    this.history = new MessageHistory();
    this.toolId = 1;
  }

  public initTaskMessages(
    systemMessage: SystemModelMessage,
    task: string,
    messageContext?: string,
    media?: TaskImages | null,
  ): void {
    // Add system message
    this.addMessageWithTokens(systemMessage, 'init');

    // Add context message if provided
    if (messageContext && messageContext.length > 0) {
      const contextMessage = userMessage(`Context for the task: ${messageContext}`);
      this.addMessageWithTokens(contextMessage, 'init');
    }

    // Add task instructions
    const taskMessage = MessageManager.taskInstructions(task, media);
    this.addMessageWithTokens(taskMessage, 'init');

    // Add sensitive data info if sensitive data is provided
    if (this.settings.sensitiveData) {
      const info = `Here are placeholders for sensitive data: ${Object.keys(this.settings.sensitiveData)}`;
      const infoMessage = userMessage(`${info}\nTo use them, write <secret>the placeholder name</secret>`);
      this.addMessageWithTokens(infoMessage, 'init');
    }

    // Add example output
    const placeholderMessage = userMessage('Example output:');
    this.addMessageWithTokens(placeholderMessage, 'init');

    const toolCallId = this.nextToolId();
    const exampleToolCall = toolCallMessage({
      toolCallId: String(toolCallId),
      input: {
        current_state: {
          evaluation_previous_goal:
            `Success - I successfully clicked on the 'Apple' link from the Google Search results page, 
              which directed me to the 'Apple' company homepage. This is a good start toward finding 
              the best place to buy a new iPhone as the Apple website often list iPhones for sale.`.trim(),
          memory: `I searched for 'iPhone retailers' on Google. From the Google Search results page, 
              I used the 'click_element' tool to click on a element labelled 'Best Buy' but calling 
              the tool did not direct me to a new page. I then used the 'click_element' tool to click 
              on a element labelled 'Apple' which redirected me to the 'Apple' company homepage. 
              Currently at step 3/15.`.trim(),
          next_goal: `Looking at reported structure of the current page, I can see the item '[127]<h3 iPhone/>' 
              in the content. I think this button will lead to more information and potentially prices 
              for iPhones. I'll click on the link to 'iPhone' at index [127] using the 'click_element' 
              tool and hope to see prices on the next page.`.trim(),
        },
        action: [{ click_element: { index: 127 } }],
      },
    });
    this.addMessageWithTokens(exampleToolCall, 'init');
    this.addToolMessage('Browser started', toolCallId, 'init');

    // Add history start marker
    const historyStartMessage = userMessage(HISTORY_START_MARKER);
    this.addMessageWithTokens(historyStartMessage);

    // Add available file paths if provided
    if (this.settings.availableFilePaths && this.settings.availableFilePaths.length > 0) {
      const filepathsMsg = userMessage(`Here are file paths you can use: ${this.settings.availableFilePaths}`);
      this.addMessageWithTokens(filepathsMsg, 'init');
    }
  }

  public nextToolId(): number {
    const id = this.toolId;
    this.toolId += 1;
    return id;
  }

  /**
   * Createthe task instructions
   * @param task - The raw description of the task
   * @returns A user message containing the task instructions
   */
  private static taskInstructions(task: string, media?: TaskImages | null): UserModelMessage {
    const { userText, attachmentsInner } = splitUserTextAndAttachments(task);

    // Filter and wrap user text
    const cleanedTask = filterExternalContent(userText);
    const content = `Your ultimate task is: """${cleanedTask}""". If you achieved your ultimate task, stop everything and use the done action in the next step to complete the task. If not, continue as usual.`;
    const wrappedUser = wrapUserRequest(content, false);

    // Filter and wrap attachments as untrusted content
    if (attachmentsInner && attachmentsInner.length > 0) {
      const wrappedFiles = wrapAttachments(attachmentsInner);
      return withImages(`${wrappedUser}\n\n${wrappedFiles}`, media);
    }

    return withImages(wrappedUser, media);
  }

  /**
   * Returns the number of messages in the history
   * @returns The number of messages in the history
   */
  public length(): number {
    return this.history.messages.length;
  }

  public totalTokens(): number {
    return this.history.totalTokens;
  }

  public maxInputTokens(): number {
    return this.settings.maxInputTokens;
  }

  /**
   * The part of the history a compaction would replace: the steps between the task history marker and
   * the last `keepLast` messages. The user's task messages are never in it. The kept tail never starts
   * with a tool result, so no tool call loses its answer.
   *
   * @returns The index where the kept tail starts and the messages before it, or null when there is nothing to replace
   */
  public compactableMessages(keepLast: number): { cut: number; messages: ModelMessage[] } | null {
    const messages = this.history.messages;
    const marker = messages.findIndex(m => m.message.content === HISTORY_START_MARKER);
    if (marker === -1) {
      return null;
    }
    let cut = Math.max(marker + 1, messages.length - keepLast);
    while (cut < messages.length && messages[cut].message.role === 'tool') {
      cut++;
    }
    const replaced = messages.slice(marker + 1, cut).filter(m => !isTaskMessage(m.message));
    return replaced.length > 0 ? { cut, messages: replaced.map(m => m.message) } : null;
  }

  /**
   * Shortens the long action results of older steps to one line each, before anything is summarised (issue #132):
   * code only, no model call. Only results that are in the history at all (those marked `includeInMemory`) can be
   * here, and short ones are kept whole, as are the last `keepLast` messages and the user's own messages. A result
   * is cleared only once enough of them are waiting to be worth changing the start of the prompt (batching).
   *
   * @returns The characters cleared, 0 when nothing was worth clearing yet
   */
  public clearOldActionResults(keepLast: number): number {
    const messages = this.history.messages;
    const marker = messages.findIndex(m => m.message.content === HISTORY_START_MARKER);
    if (marker === -1) return 0;
    const end = messages.length - keepLast;
    const candidates: { managed: ManagedMessage; text: string }[] = [];
    for (let i = marker + 1; i < end; i++) {
      const managed = messages[i];
      const { role, content } = managed.message;
      if (role === 'user' && typeof content === 'string' && content.startsWith(ACTION_RESULT_PREFIX)) {
        if (content.length > CLEAR_RESULT_ABOVE_CHARS) candidates.push({ managed, text: content });
      }
    }
    const waiting = candidates.reduce((sum, item) => sum + item.text.length - CLEARED_KEEP_CHARS, 0);
    if (waiting < CLEAR_BATCH_CHARS) return 0;
    for (const { managed, text } of candidates) {
      const cleared = userMessage(
        `${text.slice(0, CLEARED_KEEP_CHARS).trimEnd()}… [${text.length - CLEARED_KEEP_CHARS} more characters cleared to save space; look again if you need them]`,
      );
      const tokens = this._countTokens(cleared);
      this.history.totalTokens += tokens - managed.metadata.tokens;
      managed.message = cleared;
      managed.metadata.tokens = tokens;
    }
    return waiting;
  }

  /**
   * Replaces the steps before `cut` (see compactableMessages) with one summary message.
   * The init messages, the marker and the user's task messages stay where they are.
   */
  public compactHistory(summary: string, cut: number): void {
    const messages = this.history.messages;
    const marker = messages.findIndex(m => m.message.content === HISTORY_START_MARKER);
    if (marker === -1 || cut <= marker + 1) {
      return;
    }
    const head = messages.slice(0, marker + 1);
    const tasks = messages.slice(marker + 1, cut).filter(m => isTaskMessage(m.message));
    const tail = messages.slice(cut);

    this.history = new MessageHistory();
    for (const m of [...head, ...tasks]) {
      this.history.addMessage(m.message, m.metadata);
    }
    this.addMessageWithTokens(userMessage(`[Summary of earlier steps in this task]\n${summary}`));
    for (const m of tail) {
      this.history.addMessage(m.message, m.metadata);
    }
  }

  /**
   * Adds a new task to execute, it will be executed based on the history
   * @param newTask - The raw description of the new task
   */
  public addNewTask(newTask: string, media?: TaskImages | null): void {
    const { userText, attachmentsInner } = splitUserTextAndAttachments(newTask);

    // Filter and wrap user text
    const cleanedTask = filterExternalContent(userText);
    const content = `Your new ultimate task is: """${cleanedTask}""". This is a follow-up of the previous tasks. Make sure to take all of the previous context into account and finish your new ultimate task.`;
    const wrappedUser = wrapUserRequest(content, false);

    // Filter and wrap attachments as untrusted content
    let finalContent = wrappedUser;
    if (attachmentsInner && attachmentsInner.length > 0) {
      const wrappedFiles = wrapAttachments(attachmentsInner);
      finalContent = `${wrappedUser}\n\n${wrappedFiles}`;
    }

    const msg = withImages(finalContent, media);
    this.addMessageWithTokens(msg);
  }

  /**
   * Adds a plan message to the history
   * @param plan - The raw description of the plan
   * @param position - The position to add the plan
   */
  public addPlan(plan?: string, position?: number): void {
    if (plan) {
      const cleanedPlan = filterExternalContent(plan, false);
      const msg = assistantMessage(`<plan>${cleanedPlan}</plan>`);
      this.addMessageWithTokens(msg, null, position);
    }
  }

  /**
   * Adds a state message to the history
   * @param stateMessage - The user message containing the state
   */
  public addStateMessage(stateMessage: UserModelMessage): void {
    this.addMessageWithTokens(stateMessage, STATE_MESSAGE_TYPE);
  }

  /**
   * Adds a model output message to the history
   * @param modelOutput - The model output
   */
  public addModelOutput(modelOutput: Record<string, unknown>): void {
    const toolCallId = this.nextToolId();
    const msg = toolCallMessage({ toolCallId: String(toolCallId), input: modelOutput, text: 'tool call' });
    this.addMessageWithTokens(msg);

    // Need a placeholder for the tool response here to avoid errors sometimes
    // NOTE: in browser-use, it uses an empty string
    this.addToolMessage('tool call response', toolCallId);
  }

  /**
   * Removes the last state message from the history
   */
  public removeLastStateMessage(): boolean {
    return this.history.removeLastStateMessage();
  }

  public getMessages(): ModelMessage[] {
    const messages = this.history.messages
      .filter(m => {
        if (!m.message) {
          console.error(`[MessageManager] Filtering out message with undefined message property:`, m);
          return false;
        }
        return true;
      })
      .map(m => m.message);

    let totalInputTokens = 0;
    logger.debug(`Messages in history: ${this.history.messages.length}:`);

    for (const m of this.history.messages) {
      totalInputTokens += m.metadata.tokens;
      if (m.message) {
        logger.debug(`${m.message.role} - Token count: ${m.metadata.tokens}`);
      } else {
        console.error(`[MessageManager] Found message with undefined message property:`, m);
        logger.debug(`Message with undefined message property - Token count: ${m.metadata.tokens}`);
      }
    }

    logger.debug(`Total input tokens: ${totalInputTokens}`);
    return messages;
  }

  /**
   * Adds a message to the history with the token count metadata
   * @param message - The message to add
   * @param messageType - The type of the message (optional)
   * @param position - The optional position to add the message, if not provided, the message will be added to the end of the history
   */
  public addMessageWithTokens(message: ModelMessage, messageType?: string | null, position?: number): void {
    let filteredMessage = message;
    // filter out sensitive data if provided
    if (this.settings.sensitiveData) {
      filteredMessage = this._filterSensitiveData(message);
    }

    const tokenCount = this._countTokens(filteredMessage);
    const metadata: MessageMetadata = new MessageMetadata(tokenCount, messageType);
    this.history.addMessage(filteredMessage, metadata, position);
  }

  /**
   * Filters out sensitive data from the message
   * @param message - The message to filter
   * @returns A copy of the message with sensitive values replaced by placeholders
   */
  private _filterSensitiveData(message: ModelMessage): ModelMessage {
    const replaceSensitive = (value: string): string => {
      let filteredValue = value;
      if (!this.settings.sensitiveData) return filteredValue;

      for (const [key, val] of Object.entries(this.settings.sensitiveData)) {
        // Skip empty values to match Python behavior
        if (!val) continue;
        filteredValue = filteredValue.replace(val, `<secret>${key}</secret>`);
      }
      return filteredValue;
    };

    if (typeof message.content === 'string') {
      return { ...message, content: replaceSensitive(message.content) } as ModelMessage;
    }
    const content = message.content.map(part =>
      isTextPart(part) ? { ...part, text: replaceSensitive(part.text) } : part,
    );
    return { ...message, content } as ModelMessage;
  }

  /**
   * Counts the tokens in the message
   * @param message - The message to count the tokens
   * @returns The number of tokens in the message
   */
  private _countTokens(message: ModelMessage): number {
    let tokens = 0;

    if (typeof message.content === 'string') {
      tokens += this._countTextTokens(message.content);
      return tokens;
    }

    for (const part of message.content) {
      if (isImagePart(part)) {
        tokens += this.settings.imageTokens;
      } else if (isTextPart(part)) {
        tokens += this._countTextTokens(part.text);
      } else if (part.type === 'tool-result' && part.output.type === 'text') {
        tokens += this._countTextTokens(part.output.value);
      }
    }
    const toolCalls = getToolCalls(message);
    if (toolCalls.length > 0) {
      tokens += this._countTextTokens(JSON.stringify(toolCalls));
    }

    return tokens;
  }

  /**
   * Counts the tokens in the text
   * Rough estimate, no tokenizer provided for now
   * @param text - The text to count the tokens
   * @returns The number of tokens in the text
   */
  private _countTextTokens(text: string): number {
    return Math.floor(text.length / this.settings.estimatedCharactersPerToken);
  }

  /**
   * Cuts the last message if the total tokens exceed the max input tokens
   *
   * Get current message list, potentially trimmed to max tokens
   */
  public cutMessages(): void {
    let diff = this.history.totalTokens - this.settings.maxInputTokens;
    if (diff <= 0) return;

    const lastMsg = this.history.messages[this.history.messages.length - 1];

    // if list with image remove image
    if (lastMsg.message.role === 'user' && Array.isArray(lastMsg.message.content)) {
      let text = '';
      for (const part of lastMsg.message.content) {
        if (isImagePart(part)) {
          diff -= this.settings.imageTokens;
          lastMsg.metadata.tokens -= this.settings.imageTokens;
          this.history.totalTokens -= this.settings.imageTokens;
          logger.debug(
            `Removed image with ${this.settings.imageTokens} tokens - total tokens now: ${this.history.totalTokens}/${this.settings.maxInputTokens}`,
          );
        } else if (isTextPart(part)) {
          text += part.text;
        }
      }
      lastMsg.message = userMessage(text);
    }

    if (diff <= 0) return;

    // if still over, remove text from state message proportionally to the number of tokens needed with buffer
    // Calculate the proportion of content to remove
    const proportionToRemove = diff / lastMsg.metadata.tokens;
    if (proportionToRemove > 0.99) {
      throw new Error(
        `Max token limit reached - history is too long - reduce the system prompt or task. proportion_to_remove: ${proportionToRemove}`,
      );
    }
    logger.debug(
      `Removing ${(proportionToRemove * 100).toFixed(2)}% of the last message (${(proportionToRemove * lastMsg.metadata.tokens).toFixed(2)} / ${lastMsg.metadata.tokens.toFixed(2)} tokens)`,
    );

    const content = lastMsg.message.content as string;
    const charactersToRemove = Math.floor(content.length * proportionToRemove);
    const newContent = content.slice(0, -charactersToRemove);

    // remove tokens and old long message, keeping what kind of message it was
    const messageType = lastMsg.metadata.message_type;
    this.history.removeMessage(-1);

    // new message with updated content
    const msg = userMessage(newContent);
    this.addMessageWithTokens(msg, messageType);

    const finalMsg = this.history.messages[this.history.messages.length - 1];
    logger.debug(
      `Added message with ${finalMsg.metadata.tokens} tokens - total tokens now: ${this.history.totalTokens}/${this.settings.maxInputTokens} - total messages: ${this.history.messages.length}`,
    );
  }

  /**
   * Adds a tool message to the history
   * @param content - The content of the tool message
   * @param toolCallId - The tool call id of the tool message, if not provided, a new tool call id will be generated
   * @param messageType - The type of the tool message
   */
  public addToolMessage(content: string, toolCallId?: number, messageType?: string | null): void {
    const id = toolCallId ?? this.nextToolId();
    const msg = toolResultMessage({ toolCallId: String(id), content });
    this.addMessageWithTokens(msg, messageType);
  }
}
