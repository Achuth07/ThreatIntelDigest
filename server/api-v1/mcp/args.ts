// The arguments of an MCP tool, written once as JSON Schema: sent to clients in tools/list and used
// to check what they send back. Only the keywords the tools use are supported.

export interface ArgSchema {
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array';
  description: string;
  enum?: readonly string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  items?: Omit<ArgSchema, 'description'>;
  default?: unknown;
}

export interface ArgsSchema { type: 'object'; properties: Record<string, ArgSchema>; required?: string[]; additionalProperties: false }

const typeOf = (value: unknown) => (Array.isArray(value) ? 'array' : typeof value);

function check(name: string, schema: Omit<ArgSchema, 'description'>, value: unknown): string | null {
  const wanted = schema.type === 'integer' ? 'number' : schema.type;
  if (typeOf(value) !== wanted) return `${name} must be ${schema.type === 'integer' || schema.type === 'array' ? 'an' : 'a'} ${schema.type}.`;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || (schema.type === 'integer' && !Number.isInteger(value))) return `${name} must be a whole number.`;
    if (schema.minimum !== undefined && value < schema.minimum) return `${name} must be at least ${schema.minimum}.`;
    if (schema.maximum !== undefined && value > schema.maximum) return `${name} must be at most ${schema.maximum}.`;
  }
  if (typeof value === 'string') {
    if (value.trim().length < (schema.minLength ?? 1)) return `${name} must have at least ${schema.minLength ?? 1} characters.`;
    if (schema.maxLength !== undefined && value.length > schema.maxLength) return `${name} must have at most ${schema.maxLength} characters.`;
    if (schema.enum && !schema.enum.includes(value)) return `${name} must be one of: ${schema.enum.join(', ')}.`;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return `${name} is not in the expected format.`;
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0)) return `${name} needs at least ${schema.minItems}.`;
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return `${name} can have at most ${schema.maxItems}.`;
    for (const item of value) {
      const problem = check(`Each of ${name}`, schema.items!, item);
      if (problem) return problem;
    }
  }
  return null;
}

/** The arguments with defaults filled in, or a message that tells the model what to correct. */
export function checkArgs(schema: ArgsSchema, input: unknown): { args: Record<string, any> } | { error: string } {
  if (input === undefined || input === null) input = {};
  if (typeOf(input) !== 'object') return { error: 'The arguments must be an object.' };
  const args: Record<string, any> = {};
  for (const [name, value] of Object.entries(input as object)) {
    if (!Object.hasOwn(schema.properties, name)) return { error: `Unknown argument "${name.slice(0, 50)}". Use: ${Object.keys(schema.properties).join(', ')}.` };
    if (value === null) continue; // Some models send null for an argument they leave out.
    const problem = check(name, schema.properties[name], value);
    if (problem) return { error: problem };
    args[name] = typeof value === 'string' ? value.trim() : value;
  }
  for (const name of schema.required ?? []) if (args[name] === undefined) return { error: `${name} is required.` };
  for (const [name, { default: fallback }] of Object.entries(schema.properties)) if (args[name] === undefined && fallback !== undefined) args[name] = fallback;
  return { args };
}
