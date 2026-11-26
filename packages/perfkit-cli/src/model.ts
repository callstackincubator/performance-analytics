import { pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { projectRoot } from './project.ts';

/**
 * Model calls outside a test step: the config's own `agents.default.model` (an AI SDK model),
 * imported straight from e2e.config.ts. Same auth as `agent.act` (`e2e login ...`), nothing extra to configure.
 */
export async function configModel(root = projectRoot()): Promise<{ model: any; label: string }> {
  const path = ['e2e.config.ts', 'e2e.config.mts'].map((n) => join(root, n)).find(existsSync);
  if (!path) throw new Error(`no e2e.config.ts under ${root}`);
  const mod = await import(pathToFileURL(path).href);
  const config = mod.default ?? mod;
  const entry = config.agents?.default;
  const model = entry?.judge ?? entry?.model;
  if (!model) throw new Error('e2e.config.ts has no agents.default.model; perfkit-cli mocks need it to generate fixtures');
  return { model, label: `${model.provider ?? 'model'}:${model.modelId ?? '?'}` };
}

export async function askModel(prompt: string, system: string, root?: string): Promise<{ text: string; label: string }> {
  const { model, label } = await configModel(root);
  // `ai` is an optional peer: only fixture generation needs it, so contracts with cached fixtures run without it.
  const { generateText } = await import('ai').catch(() => {
    throw new Error("generating a fixture needs the 'ai' package (npm i -D ai); reusing cached fixtures does not");
  });
  const result = await generateText({ model, system, prompt, providerOptions: { openai: { store: false } } });
  return { text: result.text, label };
}
