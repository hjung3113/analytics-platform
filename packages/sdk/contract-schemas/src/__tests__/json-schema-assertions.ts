type JsonSchemaNode = Record<string, unknown>;

/** Evaluates the JSON Schema 2020-12 keywords needed by the artifact tests. */
export function matchesJsonSchema(schema: JsonSchemaNode, value: unknown): boolean {
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  if ('const' in schema && value !== schema.const) return false;
  if (schema.not && matchesJsonSchema(schema.not as JsonSchemaNode, value)) return false;
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some(branch => matchesJsonSchema(branch as JsonSchemaNode, value))) return false;
  if (schema.type === 'string') {
    if (typeof value !== 'string') return false;
    if (typeof schema.minLength === 'number' && [...value].length < schema.minLength) return false;
    if (typeof schema.maxLength === 'number' && [...value].length > schema.maxLength) return false;
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern, 'u').test(value)) return false;
  }
  if (schema.type === 'integer' || schema.type === 'number') {
    if (typeof value !== 'number' || (schema.type === 'integer' && !Number.isInteger(value))) return false;
    if (typeof schema.minimum === 'number' && value < schema.minimum) return false;
    if (typeof schema.maximum === 'number' && value > schema.maximum) return false;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return false;
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) return false;
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return false;
    if (schema.uniqueItems === true && new Set(value.map(v => JSON.stringify(v))).size !== value.length) return false;
    if (schema.items && !value.every(item => matchesJsonSchema(schema.items as JsonSchemaNode, item))) return false;
  }
  if (schema.type === 'object') {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (Array.isArray(schema.required) && !schema.required.every(k => Object.hasOwn(record, String(k)))) return false;
    if (schema.propertyNames && !keys.every(k => matchesJsonSchema(schema.propertyNames as JsonSchemaNode, k))) return false;
    const props = (schema.properties ?? {}) as Record<string, JsonSchemaNode>;
    for (const [k, propSchema] of Object.entries(props)) {
      if (Object.hasOwn(record, k) && !matchesJsonSchema(propSchema, record[k])) return false;
    }
    const extraKeys = keys.filter(k => !Object.hasOwn(props, k));
    if (schema.additionalProperties === false && extraKeys.length > 0) return false;
    if (typeof schema.additionalProperties === 'object' && schema.additionalProperties !== null) {
      const addl = schema.additionalProperties as JsonSchemaNode;
      if (!extraKeys.every(k => matchesJsonSchema(addl, record[k]))) return false;
    }
  }
  return true;
}
