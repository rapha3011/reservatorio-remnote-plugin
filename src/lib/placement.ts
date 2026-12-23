import type { RNPlugin } from '@remnote/plugin-sdk';
import { buildIndex, findCandidates, type KnowledgeIndex } from './knowledge-index';
import { call, findOrCreateDestination, getConfig, importCards, SETTING_SMART, type ReservatorioCard } from './reservatorio';

const PENDING_KEY = 'pending-placements';
export const LAST_IMPORT_KEY = 'last-import';

/** Resumo da última importação, para o aviso de "deu certo". */
export interface LastImport {
  count: number;
  failed: number;
  incomplete?: number;
  destino: string;
  fronts: string[];
  at: number;
}
const EXAMPLES_KEY = 'placement-examples';
const INDEX_MAX_AGE_MS = 30 * 60 * 1000;

export interface Suggestion {
  targetId: string | null;
  targetPath: string | null;
  confidence: 'high' | 'medium' | 'low';
  newTopic: { name: string; parentId: string | null; parentPath: string | null } | null;
  reason: string;
}

/** Cartão na caixa de entrada esperando você confirmar o lugar. */
export interface PendingPlacement {
  remId: string;
  cardId: string;
  front: string;
  back: string;
  topic: string | null;
  suggestion: Suggestion | null;
  createdAt: number;
}

export interface PlacementExample {
  card: string;
  path: string;
}

let cachedIndex: KnowledgeIndex | null = null;

export async function getIndex(plugin: RNPlugin, force = false): Promise<KnowledgeIndex> {
  if (!force && cachedIndex && Date.now() - cachedIndex.builtAt < INDEX_MAX_AGE_MS) return cachedIndex;
  const config = await getConfig(plugin);
  const inbox = await findOrCreateDestination(plugin, config.destino);
  cachedIndex = await buildIndex(plugin, inbox._id);
  return cachedIndex;
}

export async function getPending(plugin: RNPlugin): Promise<PendingPlacement[]> {
  return (await plugin.storage.getSynced<PendingPlacement[]>(PENDING_KEY)) ?? [];
}

export async function setPending(plugin: RNPlugin, list: PendingPlacement[]): Promise<void> {
  await plugin.storage.setSynced(PENDING_KEY, list.slice(-300));
}

export async function getExamples(plugin: RNPlugin): Promise<PlacementExample[]> {
  return (await plugin.storage.getSynced<PlacementExample[]>(EXAMPLES_KEY)) ?? [];
}

/** Guarda onde você colocou um cartão quando corrigiu a sugestão: vira exemplo para a IA. */
export async function rememberCorrection(plugin: RNPlugin, front: string, path: string): Promise<void> {
  const list = await getExamples(plugin);
  list.push({ card: front.slice(0, 200), path: path.slice(0, 400) });
  await plugin.storage.setSynced(EXAMPLES_KEY, list.slice(-20));
}

async function suggestOne(
  plugin: RNPlugin,
  index: KnowledgeIndex,
  card: ReservatorioCard,
  examples: PlacementExample[]
): Promise<Suggestion | null> {
  const candidates = findCandidates(index, { front: card.card_front, back: card.card_back, topic: card.topic });
  if (candidates.length === 0) return null;
  const config = await getConfig(plugin);
  const result = await call<{
    target_id: string | null;
    confidence: Suggestion['confidence'];
    new_topic: { name: string; parent_id: string | null } | null;
    reason: string;
  }>(config, '/api/remnote/suggest-location', {
    method: 'POST',
    body: JSON.stringify({
      card: { front: card.card_front.slice(0, 2000), back: card.card_back.slice(0, 4000), topic: card.topic },
      candidates,
      examples,
    }),
  });
  const pathOf = (id: string | null) => (id ? index.byId.get(id)?.path ?? null : null);
  return {
    targetId: result.target_id,
    targetPath: pathOf(result.target_id),
    confidence: result.confidence,
    newTopic: result.new_topic
      ? { name: result.new_topic.name, parentId: result.new_topic.parent_id, parentPath: pathOf(result.new_topic.parent_id) }
      : null,
    reason: result.reason,
  };
}

/** Sugere o lugar de cada cartão recém-criado e coloca na lista de "para confirmar". */
export async function queueSuggestions(
  plugin: RNPlugin,
  created: Array<{ remId: string; card: ReservatorioCard }>
): Promise<number> {
  if (created.length === 0) return 0;
  let index: KnowledgeIndex | null = null;
  try {
    index = await getIndex(plugin);
  } catch (error) {
    console.error('[Reservatório] não consegui montar o mapa dos resumos', error);
  }
  const examples = await getExamples(plugin);
  const pending = await getPending(plugin);
  for (const { remId, card } of created) {
    let suggestion: Suggestion | null = null;
    if (index) {
      try {
        suggestion = await suggestOne(plugin, index, card, examples);
      } catch (error) {
        console.error('[Reservatório] falha ao sugerir lugar', card.id, error);
      }
    }
    pending.push({
      remId,
      cardId: card.id,
      front: card.card_front,
      back: card.card_back,
      topic: card.topic,
      suggestion,
      createdAt: Date.now(),
    });
  }
  await setPending(plugin, pending);
  return created.length;
}

/**
 * Texto simples de um Rem sem usar plugin.richText.toString: essa função do RemNote recusa
 * alguns textos (ex.: com referências ou formatação especial) e dava "Invalid input".
 */
function plainText(rich: unknown): string {
  if (!Array.isArray(rich)) return '';
  return rich
    .map((el) => (typeof el === 'string' ? el : el && typeof el === 'object' && 'text' in el ? String((el as { text?: unknown }).text ?? '') : ''))
    .join('');
}

/** Move o cartão para o lugar escolhido (criando o tópico novo, se for o caso). */
export async function moveCard(
  plugin: RNPlugin,
  item: PendingPlacement,
  target: { id: string } | { newTopic: string; parentId: string | null }
): Promise<boolean> {
  const rem = await plugin.rem.findOne(item.remId);
  if (!rem) return false; // apagado à mão: só sai da lista
  let targetId: string;
  if ('id' in target) {
    targetId = target.id;
  } else {
    const parent = target.parentId ? await plugin.rem.findOne(target.parentId) : undefined;
    if (!parent) throw new Error('Não achei o lugar onde criar o tópico novo.');
    const children = await parent.getChildrenRem();
    let topic = undefined;
    for (const child of children) {
      const text = plainText(child.text);
      if (text.trim().toLowerCase() === target.newTopic.trim().toLowerCase()) topic = child;
    }
    if (!topic) {
      topic = await plugin.rem.createRem();
      if (!topic) throw new Error('O RemNote não deixou criar o tópico.');
      await topic.setText([target.newTopic]);
      await topic.setParent(parent);
    }
    targetId = topic._id;
  }
  await rem.setParent(targetId);
  return true;
}

/** Importa os aprovados e, se a sugestão por IA estiver ligada, abre a janela de conferência. */
export async function importAndPlace(plugin: RNPlugin) {
  const result = await importCards(plugin);
  if (result.createdCards.length === 0) return result;
  const summary: LastImport = {
    count: result.created,
    failed: result.failed,
    incomplete: result.incomplete,
    destino: result.destino,
    fronts: result.createdCards.map((c) => c.card.card_front.slice(0, 120)),
    at: Date.now(),
  };
  await plugin.storage.setSession(LAST_IMPORT_KEY, summary);
  const smart = (await plugin.settings.getSetting<boolean>(SETTING_SMART)) !== false;
  if (smart) {
    await queueSuggestions(plugin, result.createdCards);
    await openReview(plugin); // a janela de conferência já mostra o aviso de "importado"
  } else {
    await plugin.widget.openPopup('reservatorio_imported').catch(() => undefined);
  }
  return result;
}

export async function openReview(plugin: RNPlugin) {
  const count = (await getPending(plugin)).length;
  if (count === 0) return;
  try {
    await plugin.widget.openPopup('reservatorio_review');
  } catch (error) {
    console.error('[Reservatório] não consegui abrir a janela', error);
    await plugin.app.toast(
      `Reservatório: ${count} cartão(ões) para conferir. Abra com Ctrl+K → "Reservatório: conferir".`
    );
  }
}
