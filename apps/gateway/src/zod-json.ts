import type { ZodTypeAny } from "zod";

/** Minimal zod → JSON Schema (draft 2020-12 subset) for MCP `tools/list` inputSchema. */
export function zodToJsonSchema(schema: ZodTypeAny, seen = new Set<ZodTypeAny>()): Record<string, unknown> {
  const description = (schema as { description?: string }).description;
  const out = zodToJsonSchemaInner(schema, seen);
  return description ? { ...out, description } : out;
}

function zodToJsonSchemaInner(schema: ZodTypeAny, seen = new Set<ZodTypeAny>()): Record<string, unknown> {
  const def = schema._def as Record<string, unknown>;
  const typeName = def.typeName as string;
  const withDesc = (out: Record<string, unknown>) => out;
  switch (typeName) {
    case "ZodAny":
    case "ZodUnknown":
      return {};
    case "ZodString": {
      const checks = (def.checks || []) as Array<{ kind: string; value?: unknown }>;
      const out: Record<string, unknown> = { type: "string" };
      for (const c of checks) {
        if (c.kind === "min") out.minLength = c.value;
        if (c.kind === "max") out.maxLength = c.value;
        if (c.kind === "url") out.format = "uri";
        if (c.kind === "regex") out.pattern = String(c.value);
      }
      return out;
    }
    case "ZodNumber": {
      const checks = (def.checks || []) as Array<{ kind: string; value?: unknown }>;
      const out: Record<string, unknown> = { type: "number" };
      let int = false;
      for (const c of checks) {
        if (c.kind === "int") int = true;
        if (c.kind === "min") out.minimum = c.value;
        if (c.kind === "max") out.maximum = c.value;
      }
      if (int) out.type = "integer";
      return out;
    }
    case "ZodBoolean": return withDesc({ type: "boolean" });
    case "ZodLiteral": return { type: typeof def.value === "number" ? "number" : "string", const: def.value };
    case "ZodEnum": return withDesc({ type: "string", enum: (def.values as unknown[]).map(String) });
    case "ZodNativeEnum": return { type: "string", enum: Object.values(def.values as Record<string, unknown>) };
    case "ZodArray": return { type: "array", items: zodToJsonSchema(def.type as ZodTypeAny, seen), ...(typeof def.minLength === "object" && def.minLength ? { minItems: (def.minLength as { value: number }).value } : {}), ...(typeof def.maxLength === "object" && def.maxLength ? { maxItems: (def.maxLength as { value: number }).value } : {}) };
    case "ZodObject": {
      const shape = ((def.shape as (() => Record<string, ZodTypeAny>) | undefined)?.() || {}) as Record<string, ZodTypeAny>;
      const properties: Record<string, unknown> = {}; const required: string[] = [];
      for (const [k, v] of Object.entries(shape)) {
        properties[k] = zodToJsonSchema(v, seen);
        const vdef = v._def as Record<string, unknown>;
        if (vdef.typeName !== "ZodOptional" && vdef.typeName !== "ZodDefault") required.push(k);
      }
      const catchall = def.catchall as ZodTypeAny | undefined;
      const open = def.unknownKeys === "passthrough" || (catchall && catchall._def.typeName === "ZodUnknown");
      return withDesc({ type: "object", properties, ...(required.length ? { required } : {}), ...(open ? { additionalProperties: true } : {}) });
    }
    case "ZodOptional": return zodToJsonSchema(def.innerType as ZodTypeAny, seen);
    case "ZodNullable": {
      const inner = zodToJsonSchema(def.innerType as ZodTypeAny, seen);
      return { anyOf: [inner, { type: "null" }] };
    }
    case "ZodDefault": {
      const inner = zodToJsonSchema(def.innerType as ZodTypeAny, seen);
      const value = typeof def.defaultValue === "function" ? (def.defaultValue as () => unknown)() : def.defaultValue;
      return value === undefined ? inner : { ...inner, default: value };
    }
    case "ZodIntersection": {
      // z.object({...}).and(other): MCP clients need the merged object shape, not an opaque {type:"object"}
      const left = zodToJsonSchema(def.left as ZodTypeAny, seen), right = zodToJsonSchema(def.right as ZodTypeAny, seen);
      if (left.type === "object" && right.type === "object") {
        const req = (v: unknown): string[] => (Array.isArray(v) ? (v as string[]) : []);
        const props = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
        return withDesc({ ...left, ...right, type: "object", properties: { ...props(left.properties), ...props(right.properties) }, required: [...new Set([...req(left.required), ...req(right.required)])] });
      }
      return withDesc({ allOf: [left, right] });
    }
    case "ZodUnion": {
      const options = (def.options as ZodTypeAny[]).map((o) => zodToJsonSchema(o, seen));
      return withDesc({ anyOf: options });
    }
    case "ZodRecord": return withDesc({ type: "object", additionalProperties: zodToJsonSchema(def.valueType as ZodTypeAny, seen) });
    default: return { type: "object" };
  }
}

/** Apply defaults & strip unknown keys while validating (zod `.parse` already applies defaults). */
export function applyDescription(schema: Record<string, unknown>, descriptions: Record<string, string>): Record<string, unknown> {
  const props = (schema.properties || {}) as Record<string, Record<string, unknown>>;
  for (const [k, d] of Object.entries(descriptions)) if (props[k]) props[k].description = d;
  return schema;
}
