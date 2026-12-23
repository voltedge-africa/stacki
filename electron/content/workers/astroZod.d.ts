// `astro/zod` as the content workers use it. They run inside the user's project against that project's own Astro,
// whichever version it is (Zod 3 or 4), so there is no package here to take types from: this names only what the
// workers call, and leaves every schema `unknown` for them to look into.
declare module 'astro/zod' {
  interface JsonSchemaOptions {
    readonly io: 'input';
    readonly unrepresentable: 'any';
    readonly cycles: 'ref';
    readonly reused: 'inline';
    readonly override: (context: { readonly zodSchema: unknown; readonly jsonSchema: Record<string, unknown> }) => void;
  }

  export const z: {
    readonly string: () => unknown;
    /** Zod 4 only. */
    readonly toJSONSchema?: (schema: unknown, options: JsonSchemaOptions) => unknown;
  };
}
