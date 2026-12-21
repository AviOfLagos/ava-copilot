/**
 * Makes the navigator's action schema smaller before it is sent (issue #133), without changing what an action
 * accepts: the model still reads every action name, parameter, type and description.
 *
 * What goes, inside the actions only (the envelope keeps its titles and descriptions):
 * - the `intent` field's default and description, repeated for every action; the rules say once what it is for
 * - the capitalised `title` of each action and parameter, which only repeats its name
 * - the safe-integer bounds on integers, and `additionalProperties: false`; the action's own zod schema enforces
 *   what an action accepts when it runs
 */
type Node = Record<string, unknown>;

const asNode = (value: unknown): Node | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Node) : undefined;

function slimBranch(branch: unknown): void {
  const node = asNode(branch);
  if (node) slimObject(node);
}

function slimObject(node: Node): void {
  delete node.additionalProperties;
  // The bounds zod puts on every integer, which no action means as a limit
  if (node.minimum === -Number.MAX_SAFE_INTEGER) delete node.minimum;
  if (node.maximum === Number.MAX_SAFE_INTEGER) delete node.maximum;
  const properties = asNode(node.properties);
  if (!properties) return;
  for (const [name, raw] of Object.entries(properties)) {
    const property = asNode(raw);
    if (!property) continue;
    delete property.title;
    if (name === 'intent') {
      delete property.default;
      delete property.description;
    }
    slimObject(property);
    for (const key of ['anyOf', 'oneOf', 'allOf'] as const) {
      const list = property[key];
      if (Array.isArray(list)) for (const branch of list) slimBranch(branch);
    }
    const items = asNode(property.items);
    if (items) slimObject(items);
  }
}

/** Slims every action under `action.items.properties` of a navigator output schema, in place. */
export function slimActionSchemas(schema: Node): Node {
  const actions = asNode(asNode(asNode(asNode(schema.properties)?.action)?.items)?.properties);
  if (!actions) return schema;
  for (const raw of Object.values(actions)) {
    const action = asNode(raw);
    if (!action) continue;
    delete action.title;
    for (const branch of Array.isArray(action.anyOf) ? action.anyOf : []) {
      const node = asNode(branch);
      if (node) slimObject(node);
    }
    if (action.properties) slimObject(action);
  }
  return schema;
}
