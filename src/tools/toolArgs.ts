import { z } from "zod";

export function parseToolArgs<T extends z.ZodTypeAny>(
  schema: T,
  rawArgs: unknown,
): z.infer<T> {
  return schema.parse(stripNullishObjectFields(rawArgs));
}

function stripNullishObjectFields(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripNullishObjectFields);
  }

  if (!isPlainObject(value)) {
    return value;
  }

  const normalized: Record<string, unknown> = {};
  for (const [key, fieldValue] of Object.entries(value)) {
    if (fieldValue === null || fieldValue === undefined) {
      continue;
    }
    normalized[key] = stripNullishObjectFields(fieldValue);
  }

  return normalized;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
