import type { SystemModelMessage, UserModelMessage } from '@src/background/llm/types';
import { imagePart, textPart, userMessage } from '@src/background/llm/messages';
import type { AgentContext } from '@src/background/agent/types';
import type { DOMElementNode } from '@src/background/browser/dom/views';
import { wrapUntrustedContent } from '../messages/utils';
import { createLogger } from '@src/background/log';
import { reportPageInstructions } from '@src/background/gate/injection';
import { markPageRead } from '@src/background/gate/taint';
import { needsVision } from '@src/background/reader/reader';
import { describeDialog } from '@src/background/control/dialogs';
import { skillSectionFor } from '@src/background/skills/inject';
import { workspaceSectionFor } from '@src/background/workspaces/inject';
import { connectorToolsSectionFor } from '@src/background/integrations/section';
import { teamSectionFor } from '@src/background/agents/team-section';
import { tabsViewFor } from '@src/background/tabs/section';
import { clockLine } from './clock';

const logger = createLogger('BasePrompt');
/**
 * Abstract base class for all prompt types
 */
abstract class BasePrompt {
  /**
   * Returns the system message that defines the AI's role and behavior
   * @returns The system message
   */
  abstract getSystemMessage(): SystemModelMessage;

  /**
   * Returns the user message for the specific prompt type
   * @param context - Optional context data needed for generating the user message
   * @returns The user message
   */
  abstract getUserMessage(context: AgentContext): Promise<UserModelMessage>;

  /**
   * Builds the user message containing the browser state
   * @param context - The agent context
   * @returns The user message with the browser state and an optional screenshot
   */
  // The elements the last state message showed, by index (the navigator acts on these)
  protected lastSelectorMap: Map<number, DOMElementNode> | null = null;

  async buildBrowserStateUserMessage(context: AgentContext): Promise<UserModelMessage> {
    // A page drawn on canvas gets a screenshot even when vision is off, or the model sees nothing of it
    const useVision = context.options.useVision || (await needsVision(context));
    const browserState = await context.browserContext.getState(useVision);
    this.lastSelectorMap = browserState.selectorMap;
    const rawElementsText = browserState.elementTree.clickableElementsToString(context.options.includeAttributes);

    let formattedElementsText = '';
    if (rawElementsText !== '') {
      const scrollInfo = `[Scroll info of current page] window.scrollY: ${browserState.scrollY}, document.body.scrollHeight: ${browserState.scrollHeight}, window.visualViewport.height: ${browserState.visualViewportHeight}, visual viewport height as percentage of scrollable distance: ${Math.round((browserState.visualViewportHeight / (browserState.scrollHeight - browserState.visualViewportHeight)) * 100)}%\n`;
      logger.info(scrollInfo);
      await reportPageInstructions(context, browserState.url, rawElementsText);
      await markPageRead(context.taskId, context);
      const elementsText = wrapUntrustedContent(rawElementsText);
      formattedElementsText = `${scrollInfo}[Start of page]\n${elementsText}\n[End of page]\n`;
      if (browserState.hoverHints) {
        formattedElementsText += `${wrapUntrustedContent(browserState.hoverHints)}\n`;
      }
    } else {
      formattedElementsText = 'empty page';
    }
    if (browserState.dialog) {
      formattedElementsText = `${describeDialog(browserState.dialog, wrapUntrustedContent)}\n${formattedElementsText}`;
    }

    let stepInfoDescription = '';
    if (context.stepInfo) {
      stepInfoDescription = `Current step: ${context.stepInfo.stepNumber + 1}/${context.stepInfo.maxSteps}`;
    }

    // On the user's clock with the zone named; toISOString() was UTC and put Ava an hour behind in Lagos
    stepInfoDescription += `${stepInfoDescription ? '\n' : ''}Current date and time: ${clockLine()}`;

    let actionResultsDescription = '';
    if (context.actionResults.length > 0) {
      for (let i = 0; i < context.actionResults.length; i++) {
        const result = context.actionResults[i];
        if (result.extractedContent) {
          actionResultsDescription += `\nAction result ${i + 1}/${context.actionResults.length}: ${result.extractedContent}`;
        }
        if (result.error) {
          // only use last line of error
          const error = result.error.split('\n').pop();
          actionResultsDescription += `\nAction error ${i + 1}/${context.actionResults.length}: ...${error}`;
        }
      }
    }

    // What happened to the task's tabs between steps (see ThreadManager, a closed tab reopened). Shown until a
    // step that saw it goes through.
    for (const note of context.readNotes()) {
      actionResultsDescription += `\nNotice: ${note}`;
    }
    const skills = await skillSectionFor(context, browserState.url);
    const workspace = await workspaceSectionFor(context);
    const tools = await connectorToolsSectionFor(context);
    const team = await teamSectionFor(context);
    const currentTab = `{id: ${browserState.tabId}, url: ${browserState.url}, title: ${browserState.title}}`;
    // Tabs in the user's other windows are summed up by site instead of listed one by one (find_tab gives ids)
    const tabsView = await tabsViewFor(context, browserState);
    const otherTabs = browserState.tabs
      .filter(tab => tab.id !== browserState.tabId && (tabsView.near?.has(tab.id) ?? true))
      .map(tab => `- {id: ${tab.id}, url: ${tab.url}, title: ${tab.title}}`);
    const stateDescription = `
[Task history memory ends]
[Current state starts here]
The following is one-time information - if you need to remember it write it to memory:
Current tab: ${currentTab}
Other available tabs:
  ${otherTabs.join('\n')}
${tabsView.section}Interactive elements from top layer of the current page inside the viewport:
${formattedElementsText}
${stepInfoDescription}
${actionResultsDescription}
${workspace}${tools}${team}${skills}`;

    if (browserState.screenshot && useVision) {
      return userMessage([textPart(stateDescription), imagePart(browserState.screenshot, 'image/jpeg')]);
    }

    return userMessage(stateDescription);
  }
}

export { BasePrompt };
