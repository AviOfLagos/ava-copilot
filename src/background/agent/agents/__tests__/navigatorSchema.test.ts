import { describe, expect, it } from 'vitest';
import { ActionResult } from '../../types';
import { Action } from '../../actions/builder';
import { clickElementActionSchema, doneActionSchema, goBackActionSchema } from '../../actions/schemas';
import { buildNavigatorJsonSchema, describeActionsForText, NavigatorActionRegistry } from '../navigator';
import { validateNavigatorOutput } from '../navigatorOutput';
import { generateStructured, jsonSchema } from '@src/background/llm/generate';
import { userMessage } from '@src/background/llm/messages';
import { mockChatModel, toolCallResult } from '@src/background/llm/__tests__/mockModel';

type Schema = Record<string, unknown>;

const handler = async () => new ActionResult();

function buildRegistry() {
  return new NavigatorActionRegistry([
    new Action(handler, doneActionSchema),
    new Action(handler, clickElementActionSchema, true),
  ]);
}

function actionProperties(schema: Schema): Record<string, Schema> {
  const action = (schema.properties as Record<string, Schema>).action;
  return (action.items as Schema).properties as Record<string, Schema>;
}

describe('buildNavigatorJsonSchema', () => {
  it('converts the registered actions with nullable anyOf branches, and titles on the envelope only', () => {
    const schema = buildNavigatorJsonSchema(buildRegistry().setupModelOutputSchema()) as Schema;

    expect(schema.required).toEqual(['current_state', 'action']);
    const actions = actionProperties(schema);
    expect(Object.keys(actions)).toEqual(['done', 'click_element']);

    const done = actions.done;
    // An action's and a parameter's title only repeats its name, so it is left out (#133)
    expect(done.title).toBeUndefined();
    expect((schema.properties as Record<string, Schema>).current_state.title).toBe('Current State');
    expect(done.description).toBe(doneActionSchema.description);
    expect(done.anyOf).toContainEqual({ type: 'null' });

    const doneObject = (done.anyOf as Schema[]).find(branch => branch.type === 'object')!;
    expect((doneObject.properties as Record<string, Schema>).text.title).toBeUndefined();

    const json = JSON.stringify(schema);
    expect(json).not.toContain('"nullable"');
    expect(json).not.toContain('"$ref"');
  });

  it('includes actions registered before the schema is built', () => {
    const registry = buildRegistry();
    registry.registerAction(new Action(handler, goBackActionSchema));
    const schema = buildNavigatorJsonSchema(registry.setupModelOutputSchema()) as Schema;
    expect(Object.keys(actionProperties(schema))).toEqual(['done', 'click_element', 'go_back']);
  });

  it('keeps unknown action names when the reply is validated leniently', async () => {
    const schema = jsonSchema(buildNavigatorJsonSchema(buildRegistry().setupModelOutputSchema()), {
      validate: validateNavigatorOutput,
    });
    const reply = {
      current_state: { evaluation_previous_goal: 'ok', memory: 'm', next_goal: 'g' },
      action: [{ fly_to_moon: { speed: 'fast' } }],
    };
    const { chatModel } = mockChatModel(toolCallResult('navigator_output', reply), 'tool');
    const { output } = await generateStructured({
      chatModel,
      messages: [userMessage('state')],
      schema,
      name: 'navigator_output',
    });
    expect(output).toEqual(reply);
  });
});

describe('describeActionsForText', () => {
  it('lists every action with its parameters for a model in text mode', () => {
    const schema = buildNavigatorJsonSchema(buildRegistry().setupModelOutputSchema());
    const text = describeActionsForText(schema)!;
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/exactly one of these keys/);
    const done = lines.find(l => l.startsWith('- done:'))!;
    const click = lines.find(l => l.startsWith('- click_element:'))!;
    expect(done).toBeDefined();
    expect(click).toBeDefined();
    const clickObject = (actionProperties(schema as Schema).click_element.anyOf as Schema[]).find(
      b => b.type === 'object',
    )!;
    for (const key of Object.keys(clickObject.properties as Schema)) expect(click).toContain(key);
  });

  it('shows allowed values and the fields of list items', () => {
    const schema = {
      type: 'object',
      properties: {
        action: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              fill_form: {
                description: 'Fill a form, e.g. a sign-up form. More text.',
                anyOf: [
                  {
                    type: 'object',
                    required: ['fields'],
                    properties: {
                      fields: {
                        type: 'array',
                        items: { type: 'object', required: ['index'], properties: { index: {}, value: {} } },
                      },
                      mode: { enum: ['fast', 'careful'] },
                    },
                  },
                  { type: 'null' },
                ],
              },
            },
          },
        },
      },
    };
    const line = describeActionsForText(schema as never)!.split('\n')[1];
    expect(line).toBe(
      '- fill_form: {fields: [{index, value?}], mode?: fast|careful} Fill a form, e.g. a sign-up form.',
    );
  });

  it('returns undefined for a schema without actions', () => {
    expect(describeActionsForText({ type: 'object', properties: {} })).toBeUndefined();
  });
});
