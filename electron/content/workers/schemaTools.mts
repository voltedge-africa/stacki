import { createRequire } from 'node:module';
import { z } from 'astro/zod';

const META = Symbol.for('webstudio.astro.schema-meta');
// This file is copied alone into the project to run there, so it cannot import shared/core/limits.
// A chain of refinements is written by hand, one call per rule; 64 is far past any real one.
const SCHEMA_LIMITS = { effectsDepthMax: 64 };

/** Whether a value has properties to read: a schema, a loader or a definition from the project's code. */
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

function definitionOf(schema: unknown): Record<string, unknown> | undefined {
  if (!isObject(schema)) {
    return undefined;
  }
  const internals = schema['_zod'];
  // Zod 4 keeps the definition under `_zod`; Zod 3 keeps it on the schema.
  const current = isObject(internals) ? internals['def'] : undefined;
  if (isObject(current)) {
    return current;
  }
  const older = schema['_def'];
  return isObject(older) ? older : undefined;
}

// Astro 5 exposes Zod 3; newer versions expose Zod 4. Stubs create these
// schemas themselves, so attaching metadata to the older definition is local
// to introspection and never changes a schema inside the user's dev server.
export function withMetadata(schema: unknown, metadata: Readonly<Record<string, unknown>>): unknown {
  if (!isObject(schema)) {
    throw new Error('Assertion failed: a stub annotates a schema it made');
  }
  const describe = schema['meta'];
  if (typeof describe === 'function') {
    return Reflect.apply(describe, schema, [metadata]);
  }
  const definition = schema['_def'];
  if (!isObject(definition)) {
    throw new Error('Assertion failed: a Zod 3 schema carries its definition');
  }
  Reflect.set(definition, META, { ...metadataOf(definition), ...metadata });
  return schema;
}

function metadataOf(definition: object): object {
  const metadata: unknown = Reflect.get(definition, META);
  return isObject(metadata) ? metadata : {};
}

export function hasCrossFieldChecks(schema: unknown, depth = 0): boolean {
  // The schema is the project's code. Past the bound, answer as if it had checks: the entry is
  // then validated by the schema itself, which is the answer that cannot miss a rule.
  if (depth > SCHEMA_LIMITS.effectsDepthMax) {
    return true;
  }
  const definition = definitionOf(schema);
  if (definition === undefined) {
    return false;
  }
  const checks = definition['checks'];
  if (Array.isArray(checks) && checks.length > 0) {
    return true;
  }
  if (definition['typeName'] === 'ZodEffects') {
    return isRefinement(definition) || hasCrossFieldChecks(definition['schema'], depth + 1);
  }
  return false;
}

function isRefinement(definition: Readonly<Record<string, unknown>>): boolean {
  const effect = definition['effect'];
  return isObject(effect) && effect['type'] === 'refinement';
}

const TRANSFORM_ANNOTATION = { astroTransform: true };

function dateAnnotations(definition: Readonly<Record<string, unknown>> | undefined): object {
  return { astroDate: true, ...(definition?.['coerce'] ? { astroCoerced: true } : {}) };
}

// Preserve file-side values: a transformed schema describes what the file
// stores, while date/image/reference annotations drive the editor's fields.
export function toJsonSchema(schema: unknown): unknown {
  if (typeof z.toJSONSchema === 'function') {
    return z.toJSONSchema(schema, {
      io: 'input',
      unrepresentable: 'any',
      cycles: 'ref',
      reused: 'inline',
      override({ zodSchema, jsonSchema }) {
        const definition = definitionOf(zodSchema);
        const type = definition?.['type'];
        if (type === 'date') {
          Object.assign(jsonSchema, dateAnnotations(definition));
        }
        if (type === 'pipe' || type === 'transform') {
          Object.assign(jsonSchema, TRANSFORM_ANNOTATION);
        }
      },
    });
  }
  // Resolve through Astro's package, whose private dependencies may be in a
  // pnpm store rather than hoisted beside the project's staged runner.
  const projectRequire = createRequire(import.meta.url);
  const astroRequire = createRequire(projectRequire.resolve('astro/package.json'));
  const converter: unknown = astroRequire('zod-to-json-schema');
  const convert = isObject(converter) ? converter['zodToJsonSchema'] : undefined;
  if (typeof convert !== 'function') {
    throw new Error("Astro's zod-to-json-schema has no zodToJsonSchema export.");
  }
  const options = {
    effectStrategy: 'input',
    pipeStrategy: 'input',
    definitionPath: '$defs',
    postProcess(jsonSchema: Record<string, unknown> | undefined, definition: Readonly<Record<string, unknown>>) {
      if (!jsonSchema) {
        return jsonSchema;
      }
      Object.assign(jsonSchema, metadataOf(definition));
      const typeName = definition['typeName'];
      if (typeName === 'ZodDate') {
        Object.assign(jsonSchema, dateAnnotations(definition));
      }
      if (typeName === 'ZodPipeline' || (typeName === 'ZodEffects' && !isRefinement(definition))) {
        Object.assign(jsonSchema, TRANSFORM_ANNOTATION);
      }
      return jsonSchema;
    },
  };
  return Reflect.apply(convert, undefined, [schema, options]);
}
