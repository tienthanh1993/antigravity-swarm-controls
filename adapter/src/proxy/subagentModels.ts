import { readFileSync } from 'node:fs';
import log from 'electron-log';
import type { CustomModel } from '../proxy';
import { catalogModelSlug, localModelSlug } from './modelCatalog';
import { SubagentRoutingError, type AgentDefaultModelResolver } from './subagentRouting';

const lastSegment = (value: string) => value.slice(value.lastIndexOf('/') + 1);

/** A relay's upstream ID can itself be namespaced, even when its saved provider is "custom". */
function exactBaseMatches(models: CustomModel[], selector: string): CustomModel[] {
  const saved = models.find((model) => model.name === selector);
  if (saved) return [saved];
  const alias = selector.replace(/^models\//, '');
  return models.filter(
    (model) =>
      !model.effortVariantOf &&
      (model.externalModelName === selector ||
        model.externalModelName === alias ||
        `${model.provider}/${model.externalModelName}` === alias),
  );
}

function onlyEnabled(matches: CustomModel[]): CustomModel | undefined {
  return matches.length === 1 && matches[0].enabled !== false ? matches[0] : undefined;
}

/** Match literal IDs first because providers may themselves use @ in model names. */
function exactWorkerMatches(models: CustomModel[], selector: string): CustomModel[] | undefined {
  const literal = exactBaseMatches(models, selector);
  if (literal.length) return literal;
  const split = selector.lastIndexOf('@');
  if (split <= 0) return undefined;
  const bases = exactBaseMatches(models, selector.slice(0, split));
  if (!bases.length) return undefined;
  const base = onlyEnabled(bases);
  const level = selector.slice(split + 1);
  if (!base?.supportedReasoningEfforts?.some((effort) => effort === level)) return [];
  if (base.reasoningEffort === level) return [base];
  return models.filter((model) => model.effortVariantOf === base.name && model.reasoningEffort === level);
}

/** Named custom workers use the IDE's assigned picker ID. Native Swarm selectors pass through. */
export function resolveSwarmWorkerModel(
  models: CustomModel[],
  selector: string,
  pickerId: (savedName: string) => string | undefined,
): string | undefined {
  const matches = exactWorkerMatches(models, selector);
  if (!matches) {
    if (
      selector.includes('/') &&
      !selector.startsWith('models/') &&
      models.some(
        (model) =>
          selector.startsWith(model.provider + '/') ||
          (model.externalModelName?.includes('/') && selector.split('/')[0] === model.externalModelName.split('/')[0]),
      )
    )
      throw new SubagentRoutingError('Unknown model or effort for the selected provider.', 400);
    return undefined;
  }
  const model = onlyEnabled(matches);
  if (!model)
    throw new SubagentRoutingError(
      'The Swarm model selection must identify one enabled model. Use its exact saved name.',
      400,
    );
  const id = pickerId(model.name);
  if (!id) throw new SubagentRoutingError('The selected Swarm model has no native picker entry.', 400);
  return id;
}

/** Snapshot the settings for one generation. Validate a role only when it is needed. */
export function loadAgentModelDefaults(
  filename: string,
  models: CustomModel[],
  pickerId: (savedName: string) => string | undefined,
): AgentDefaultModelResolver | undefined {
  let settings: Record<string, unknown>;
  try {
    settings = JSON.parse(readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Expected an object');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return () => {
      throw new SubagentRoutingError(
        'Could not read agent-models.json. Expected a JSON object of worker model selections.',
        400,
      );
    };
  }
  return (role) => {
    const selector = settings[role];
    if (selector === undefined) return undefined;
    const model = typeof selector === 'string' ? onlyEnabled(exactWorkerMatches(models, selector) ?? []) : undefined;
    if (!model)
      throw new SubagentRoutingError(
        `The ${role} default in agent-models.json must identify one enabled model by saved name, catalog ID or provider/model.`,
        400,
      );
    const selection = role === 'swarm' ? pickerId(model.name) : model.name;
    if (!selection)
      throw new SubagentRoutingError('The swarm default in agent-models.json has no native picker entry.', 400);
    log.info(`[Proxy] Applying configured ${role} default: ${selection}`);
    return selection;
  };
}

/** Resolve saved names first; ambiguous aliases and disabled entries never select another model. */
export function resolveConfiguredSubagentModel(models: CustomModel[], selector: string): CustomModel | undefined {
  const exact = exactWorkerMatches(models, selector);
  if (exact) return onlyEnabled(exact);
  const alias = selector.replace(/^models\//, '');
  // Older clients wrapped a bare alias as models/custom/<alias>.
  if (alias.includes('/') && !/^models\/custom\/[^/]+$/.test(selector)) return undefined;
  // A looser tier is only consulted when every stricter tier found nothing, so a
  // fuzzy match can never make an alias that used to be unique ambiguous.
  const tiers: ((model: CustomModel) => boolean)[] = [
    (model) => catalogModelSlug(model, models) === alias || localModelSlug(model) === alias,
    (model) =>
      model.name === `models/${alias}` ||
      [model.displayName, model.externalModelName].some((name) => name === selector || name === alias),
    (model) =>
      !model.effortVariantOf &&
      [model.name, model.externalModelName].some(
        (name) => typeof name === 'string' && lastSegment(name) === lastSegment(alias),
      ),
  ];
  for (const tier of tiers) {
    const matches = models.filter(tier);
    if (matches.length) return onlyEnabled(matches);
  }
  return undefined;
}
