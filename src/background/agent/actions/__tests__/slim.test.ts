import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zodSchema } from 'ai';
import { buildDynamicActionSchema, Action } from '../builder';
import { clickElementActionSchema, doneActionSchema, scrollToPercentActionSchema } from '../schemas';
import { slimActionSchemas } from '../slim';
import { addTitlesToProperties } from '../../../utils';

const sent = () => {
  const actions = [doneActionSchema, clickElementActionSchema, scrollToPercentActionSchema].map(
    schema => new Action(async () => ({}) as never, schema),
  );
  const output = z.object({
    current_state: z.object({ memory: z.string() }),
    action: z.array(buildDynamicActionSchema(actions)),
  });
  const titled = addTitlesToProperties(zodSchema(output).jsonSchema as Record<string, unknown>);
  return { titled: JSON.stringify(titled), slim: slimActionSchemas(JSON.parse(JSON.stringify(titled))) };
};

describe('slimActionSchemas', () => {
  it('drops the repeated intent text, the titles and the integer bounds inside actions', () => {
    const { slim } = sent();
    const text = JSON.stringify(slim);
    expect(text).not.toContain('purpose of this action');
    expect(text).not.toContain('9007199254740991');
    expect(text).not.toContain('"title":"Index"');
    expect(text).toContain('"title":"Current State"');
  });

  it('keeps every action, parameter and description', () => {
    const { slim } = sent();
    const click = (slim as never as { properties: { action: { items: { properties: Record<string, never> } } } })
      .properties.action.items.properties.click_element as {
      description: string;
      anyOf: { properties?: Record<string, { description?: string }> }[];
    };
    expect(click.description).toBe('Click element by index');
    expect(Object.keys(click.anyOf[0].properties!)).toEqual(['intent', 'index', 'xpath', 'commits']);
    expect(click.anyOf[0].properties!.index.description).toBe('index of the element');
    expect(click.anyOf[0].properties!.commits.description).toContain('sends, posts');
  });

  it('is smaller, and the actions still accept what they did', () => {
    const { titled, slim } = sent();
    expect(JSON.stringify(slim).length).toBeLessThan(titled.length * 0.85);
    expect(clickElementActionSchema.schema.parse({ index: 3 })).toMatchObject({ index: 3, intent: '' });
  });

  it('gives the same text every time', () => {
    expect(JSON.stringify(sent().slim)).toBe(JSON.stringify(sent().slim));
  });
});
