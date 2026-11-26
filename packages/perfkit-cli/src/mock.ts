/** Mock descriptors: what a contract's `data` map holds. Resolution to fixtures happens in fixtures.ts. */

export type GenerateOptions = { items: number; seed?: number };
export type DescribeOptions = { seed?: number };

export type MockSpec =
  | { kind: 'generate'; type: string; options: GenerateOptions }
  | { kind: 'describe'; description: string; options: DescribeOptions };

export const mock = {
  /** Shape comes from a TS type declared in the app (`type User = {...}`); the model writes the generator once. */
  generate(type: string, options: GenerateOptions): MockSpec {
    if (!Number.isInteger(options.items) || options.items < 0) {
      throw new Error(`mock.generate('${type}'): items must be a non-negative integer`);
    }
    return { kind: 'generate', type, options: { seed: 0, ...options } };
  },
  /** Plain words; the model decides count and shape (it sees the app's API contract files). */
  describe(description: string, options: DescribeOptions = {}): MockSpec {
    return { kind: 'describe', description, options: { seed: 0, ...options } };
  },
};
