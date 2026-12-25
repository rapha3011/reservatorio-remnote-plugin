import type { RNPlugin } from '@remnote/plugin-sdk';
import { buildIndex, findCandidates, isPlainRem, normalize, stems, topicParts, type KnowledgeIndex } from './knowledge-index';
import {
  call,
  findOrCreateDestination,
  getConfig,
  getDocumentIds,
  importCards,
  placesOf,
  SETTING_SMART,
  type ReservatorioCard,
} from './reservatorio';

const PENDING_KEY = 'pending-placements';
export const LAST_IMPORT_KEY = 'last-import';

/** Resumo da última importação, para o aviso de "deu certo". */
export interface LastImport {
  count: number;
  failed: number;
  incomplete?: number;
  /** Onde entraram, já entre aspas (ex.: "Reservatório" e "Confusões"). */
  destino: string;
  fronts: string[];
  at: number;
}
const EXAMPLES_KEY = 'placement-examples';
// Curto: um tópico recém-criado nos resumos precisa aparecer entre as opções.
const INDEX_MAX_AGE_MS = 5 * 60 * 1000;
const MAX_CANDIDATES = 25;
const MAX_EXAMPLES_STORED = 100;
const MAX_EXAMPLES_SENT = 20;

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
  /** A IA não respondeu (diferente de "não achei lugar"): vale tentar de novo. */
  failed?: boolean;
  createdAt: number;
}

export interface PlacementExample {
  card: string;
  path: string;
  /** Ausentes nos exemplos guardados até a versão 1.4.0. */
  topic?: string | null;
  targetId?: string;
}

let cachedIndex: KnowledgeIndex | null = null;

export async function getIndex(plugin: RNPlugin, force = false): Promise<KnowledgeIndex> {
  if (!force && cachedIndex && Date.now() - cachedIndex.builtAt < INDEX_MAX_AGE_MS) return cachedIndex;
  const config = await getConfig(plugin);
  const inbox = await findOrCreateDestination(plugin, config.destino);
  // Documentos fixos ("Confusões") também não são lugar para os outros cartões.
  const documents = Object.values(await getDocumentIds(plugin));
  cachedIndex = await buildIndex(plugin, [inbox._id, ...documents]);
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

/** Guarda onde você colocou um cartão (confirmando ou corrigindo): vira exemplo para os próximos. */
export async function rememberPlacement(
  plugin: RNPlugin,
  item: Pick<PendingPlacement, 'front' | 'topic'>,
  place: { id: string; path: string }
): Promise<void> {
  const list = await getExamples(plugin);
  list.push({ card: item.front.slice(0, 200), path: place.path.slice(0, 400), topic: item.topic, targetId: place.id });
  await plugin.storage.setSynced(EXAMPLES_KEY, list.slice(-MAX_EXAMPLES_STORED));
}

const leafOf = (topic: string | null | undefined) => normalize(topicParts(topic ?? null).pop() ?? '');

/** Os exemplos mais parecidos com o cartão primeiro; entre iguais, os mais recentes. */
export function relevantExamples(
  examples: PlacementExample[],
  card: { front: string; topic: string | null }
): { sent: PlacementExample[]; knownIds: string[] } {
  const wanted = new Set(stems(`${card.front} ${topicParts(card.topic).pop() ?? ''}`));
  const leaf = leafOf(card.topic);
  const sameTopic = (ex: PlacementExample) => leaf !== '' && leafOf(ex.topic) === leaf;
  const score = (ex: PlacementExample) =>
    new Set(stems(`${ex.card} ${ex.path}`).filter((s) => wanted.has(s))).size + (sameTopic(ex) ? 5 : 0);
  const sent = [...examples]
    .reverse()
    .map((ex) => ({ ex, score: score(ex) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_EXAMPLES_SENT)
    .map(({ ex }) => ex);
  const knownIds = [...new Set(sent.filter(sameTopic).flatMap((ex) => (ex.targetId ? [ex.targetId] : [])))].slice(0, 5);
  return { sent, knownIds };
}

/** Tira da lista o que tem filhos mas não é tópico: cartões de lista e peças internas do RemNote. */
async function isPlace(plugin: RNPlugin, id: string): Promise<boolean> {
  try {
    const rem = await plugin.rem.findOne(id);
    if (!rem) return false;
    if ((await rem.isPowerup()) || (await rem.isPowerupProperty()) || (await rem.isSlot())) return false;
    if (!isPlainRem(rem)) return true;
    const [first] = await rem.getChildrenRem();
    return !(first && (await first.isCardItem()));
  } catch {
    return true; // sem conseguir conferir, deixa a escolha para você
  }
}

async function suggestOne(
  plugin: RNPlugin,
  index: KnowledgeIndex,
  card: Pick<ReservatorioCard, 'card_front' | 'card_back' | 'topic'>,
  examples: PlacementExample[]
): Promise<Suggestion | null> {
  const { sent, knownIds } = relevantExamples(examples, { front: card.card_front, topic: card.topic });
  const found = findCandidates(
    index,
    { front: card.card_front, back: card.card_back, topic: card.topic },
    MAX_CANDIDATES + 15,
    knownIds
  );
  const usable = await Promise.all(found.map((c) => isPlace(plugin, c.id)));
  const candidates = found.filter((_, i) => usable[i]).slice(0, MAX_CANDIDATES);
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
      candidates: candidates.map((c) => ({ id: c.id, path: c.path.slice(-600) })),
      examples: sent.map(({ card: text, path }) => ({ card: text, path })),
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
    let failed = !index;
    if (index) {
      try {
        suggestion = await suggestOne(plugin, index, card, examples);
      } catch (error) {
        failed = true;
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
      ...(failed ? { failed } : {}),
      createdAt: Date.now(),
    });
  }
  await setPending(plugin, pending);
  return created.length;
}

/** Pede de novo o lugar dos cartões em que a IA não respondeu. Devolve a lista atualizada. */
export async function retryFailed(plugin: RNPlugin): Promise<PendingPlacement[]> {
  const waiting = (await getPending(plugin)).filter((p) => p.failed);
  if (waiting.length === 0) return getPending(plugin);
  const index = await getIndex(plugin);
  const examples = await getExamples(plugin);
  const answers = new Map<string, Suggestion | null>();
  for (const item of waiting) {
    try {
      const card = { card_front: item.front, card_back: item.back, topic: item.topic };
      answers.set(item.remId, await suggestOne(plugin, index, card, examples));
    } catch (error) {
      console.error('[Reservatório] a IA continua sem responder', item.cardId, error);
      break; // os outros também falhariam
    }
  }
  // Relê a lista: você pode ter resolvido algum cartão enquanto a IA pensava.
  const list = (await getPending(plugin)).map((p) =>
    answers.has(p.remId) ? { ...p, suggestion: answers.get(p.remId) ?? null, failed: false } : p
  );
  await setPending(plugin, list);
  return list;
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

/** Move o cartão para o lugar escolhido (criando o tópico novo, se for o caso) e devolve o id do lugar. */
export async function moveCard(
  plugin: RNPlugin,
  item: PendingPlacement,
  target: { id: string } | { newTopic: string; parentId: string | null }
): Promise<string | null> {
  const rem = await plugin.rem.findOne(item.remId);
  if (!rem) return null; // apagado à mão: só sai da lista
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
      if (normalize(text).trim() === normalize(target.newTopic).trim()) topic = child;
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
  return targetId;
}

/** Aceita a sugestão e aprende com ela. */
export async function confirmSuggestion(plugin: RNPlugin, item: PendingPlacement): Promise<void> {
  const s = item.suggestion;
  if (s?.targetId) {
    const id = await moveCard(plugin, item, { id: s.targetId });
    if (id && s.targetPath) await rememberPlacement(plugin, item, { id, path: s.targetPath });
  } else if (s?.newTopic) {
    const id = await moveCard(plugin, item, { newTopic: s.newTopic.name, parentId: s.newTopic.parentId });
    if (id) await rememberPlacement(plugin, item, { id, path: `${s.newTopic.parentPath ?? ''} > ${s.newTopic.name}` });
  }
}

/** Nome do tema usado para separar os cartões que ficam na caixa de entrada. */
export function inboxTopic(item: Pick<PendingPlacement, 'topic'>): string | null {
  return topicParts(item.topic).pop() ?? null;
}

/** Deixa na caixa de entrada, dentro do tema dele, em vez de solto numa lista única. */
export async function keepInInbox(plugin: RNPlugin, item: PendingPlacement): Promise<void> {
  const topic = inboxTopic(item);
  if (!topic) return;
  const { destino } = await getConfig(plugin);
  const inbox = await findOrCreateDestination(plugin, destino);
  await moveCard(plugin, item, { newTopic: topic, parentId: inbox._id });
}

/** Importa os aprovados e, se a sugestão por IA estiver ligada, abre a janela de conferência. */
export async function importAndPlace(plugin: RNPlugin) {
  const result = await importCards(plugin);
  if (result.createdCards.length === 0) return result;
  const summary: LastImport = {
    count: result.created,
    failed: result.failed,
    incomplete: result.incomplete,
    destino: placesOf(result),
    fronts: result.createdCards.map((c) => c.card.card_front.slice(0, 120)),
    at: Date.now(),
  };
  await plugin.storage.setSession(LAST_IMPORT_KEY, summary);
  const smart = (await plugin.settings.getSetting<boolean>(SETTING_SMART)) !== false;
  const toPlace = result.createdCards.filter(({ card }) => !card.document);
  if (smart && toPlace.length > 0) {
    await queueSuggestions(plugin, toPlace);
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
