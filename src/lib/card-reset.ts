import { QueueInteractionScore, type PluginRem as Rem, type RNPlugin } from '@remnote/plugin-sdk';
import { hasCloze, richToPlain, stems } from './knowledge-index';
import { call, getConfig, SETTING_SMART } from './reservatorio';

/** Pedido feito em "Minhas confusões": ele errou algo que já tem num cartão. */
export interface ResetRequest {
  id: string;
  requested_at: string;
  note: string;
  marked: string;
  correct: string;
  rule: string;
}

/** Um Rem que gera cartão, com o que ele precisa ver para decidir. */
export interface CardMatch {
  remId: string;
  path: string;
  front: string;
  back: string;
  cardCount: number;
  /** Revisões desde o último reinício. 0 = já está no começo. */
  reviews: number;
  nextTime: number | null;
}

interface CardEntry {
  remId: string;
  parent: string | null;
  front: string;
  back: string;
  own: Set<string>;
  context: Set<string>;
}

export interface CardIndex {
  entries: CardEntry[];
  idf: Map<string, number>;
  pathOf: (id: string | null) => string;
}

const MAX_CANDIDATES = 25;
/** Quantos parecidos conferir no RemNote até juntar os candidatos (nem todo Rem com texto é cartão). */
const MAX_CHECKED = 240;
const CHECK_BATCH = 40;
const MAX_ITEM_LENGTH = 200;
const DONE_KEY = 'done-resets';

/** Só o que pode ser cartão: tem verso, trecho oculto ou itens embaixo. */
export async function buildCardIndex(plugin: RNPlugin): Promise<CardIndex> {
  const all: Rem[] = await plugin.rem.getAll();
  const raw = new Map(all.map((rem) => [rem._id, rem]));
  const names = new Map(all.map((rem) => [rem._id, richToPlain(rem.text, new Map())]));
  const text = (rem: Rem) => richToPlain(rem.text, names);

  const pathCache = new Map<string, string>();
  const pathOf = (id: string | null, guard = 0): string => {
    if (!id || guard > 12) return '';
    const cached = pathCache.get(id);
    if (cached !== undefined) return cached;
    const rem = raw.get(id);
    if (!rem) return '';
    const above = pathOf(rem.parent, guard + 1);
    const own = text(rem).slice(0, 80) || '…';
    const path = above ? `${above} > ${own}` : own;
    pathCache.set(id, path);
    return path;
  };

  const entries: CardEntry[] = [];
  const df = new Map<string, number>();
  for (const rem of all) {
    const inline = hasCloze(rem.text) || Boolean(rem.backText?.length);
    if (!inline && !rem.children?.length) continue;
    const front = text(rem);
    if (!front) continue;
    // Cartão de lista: o verso são os itens. Textos longos embaixo são a questão, não resposta.
    const back = inline
      ? richToPlain(rem.backText, names)
      : (rem.children ?? [])
          .flatMap((id) => (raw.has(id) ? [text(raw.get(id)!)] : []))
          .filter((t) => t && t.length <= MAX_ITEM_LENGTH)
          .slice(0, 8)
          .join('; ');
    const own = new Set(stems(`${front} ${back}`));
    if (own.size === 0) continue;
    const context = new Set(stems(pathOf(rem.parent)));
    for (const s of new Set([...own, ...context])) df.set(s, (df.get(s) ?? 0) + 1);
    entries.push({ remId: rem._id, parent: rem.parent, front, back, own, context });
  }
  const idf = new Map([...df].map(([s, n]) => [s, Math.log(1 + entries.length / n)]));
  return { entries, idf, pathOf };
}

/** Palavras do pedido com o peso de cada uma: o que ele escreveu vale mais. */
function requestQuery(request: ResetRequest): Map<string, number> {
  const query = new Map<string, number>();
  const want = (source: string, weight: number) => {
    for (const s of stems(source)) query.set(s, Math.max(query.get(s) ?? 0, weight));
  };
  want(request.note, 1.5);
  want(request.correct, 1);
  want(request.marked, 0.7);
  want(request.rule, 0.5);
  return query;
}

function rank(index: CardIndex, query: Map<string, number>): CardEntry[] {
  return index.entries
    .map((entry) => {
      let score = 0;
      for (const [s, weight] of query) {
        const w = (index.idf.get(s) ?? 0) * weight;
        if (entry.own.has(s)) score += w;
        else if (entry.context.has(s)) score += 0.4 * w;
      }
      return { entry, score: score / Math.sqrt(10 + entry.own.size) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ entry }) => entry);
}

type RemCard = Awaited<ReturnType<Rem['getCards']>>[number];
/** Revisões que ainda contam: as de depois do último reinício. */
function activeReviews(card: RemCard): number {
  const history = card.repetitionHistory ?? [];
  const lastReset = history.map((h) => h.score).lastIndexOf(QueueInteractionScore.RESET);
  return history.length - 1 - lastReset;
}

/** Lê os cartões de verdade no RemNote. null = o Rem não gera cartão. */
async function toMatch(plugin: RNPlugin, index: CardIndex, entry: CardEntry): Promise<CardMatch | null> {
  const rem = await plugin.rem.findOne(entry.remId);
  const cards = (await rem?.getCards()) ?? [];
  if (cards.length === 0) return null;
  const times = cards.flatMap((c) => (c.nextRepetitionTime ? [c.nextRepetitionTime] : []));
  return {
    remId: entry.remId,
    path: index.pathOf(entry.parent),
    front: entry.front,
    back: entry.back,
    cardCount: cards.length,
    reviews: Math.max(...cards.map(activeReviews)),
    nextTime: times.length ? Math.min(...times) : null,
  };
}

async function firstMatches(plugin: RNPlugin, index: CardIndex, ranked: CardEntry[], limit: number): Promise<CardMatch[]> {
  const found: CardMatch[] = [];
  for (let i = 0; i < Math.min(ranked.length, MAX_CHECKED) && found.length < limit; i += CHECK_BATCH) {
    const batch = await Promise.all(ranked.slice(i, i + CHECK_BATCH).map((entry) => toMatch(plugin, index, entry)));
    found.push(...batch.flatMap((m) => (m ? [m] : [])));
  }
  return found.slice(0, limit);
}

/** Busca pelo que ele digitar. */
export const searchCards = (plugin: RNPlugin, index: CardIndex, text: string, limit = 8): Promise<CardMatch[]> =>
  firstMatches(plugin, index, rank(index, new Map(stems(text).map((s) => [s, 1]))), limit);

export interface ResetSuggestion {
  /** O que a IA reconheceu como o cartão esquecido, do melhor para o pior. */
  best: CardMatch[];
  /** Só parecidos nas palavras. */
  others: CardMatch[];
  reason: string;
  /** false = a IA não respondeu ou está desligada: a lista é só por palavras. */
  usedAi: boolean;
}

export async function suggestCards(plugin: RNPlugin, index: CardIndex, request: ResetRequest): Promise<ResetSuggestion> {
  const found = await firstMatches(plugin, index, rank(index, requestQuery(request)), MAX_CANDIDATES);
  const smart = (await plugin.settings.getSetting<boolean>(SETTING_SMART)) !== false;
  const wordsOnly = { best: [], others: found.slice(0, 5), reason: '', usedAi: false };
  if (!smart || found.length === 0) return { ...wordsOnly, usedAi: smart };
  try {
    const { ids, reason } = await call<{ ids: string[]; reason: string }>(await getConfig(plugin), '/api/remnote/suggest-card', {
      method: 'POST',
      body: JSON.stringify({
        id: request.id,
        candidates: found.map((m) => ({
          id: m.remId,
          text: `${m.path.slice(-250)} > ${m.front.slice(0, 300)}${m.back ? ` → ${m.back.slice(0, 300)}` : ''}`,
        })),
      }),
    });
    const best = ids.flatMap((id) => found.filter((m) => m.remId === id));
    return { best, others: found.filter((m) => !ids.includes(m.remId)).slice(0, 5), reason, usedAi: true };
  } catch (error) {
    console.error('[Reservatório] a IA não reconheceu o cartão', error);
    return wordsOnly;
  }
}

const CONFIRM_TRIES = 5;
const CONFIRM_WAIT_MS = 400;

/**
 * O mesmo que "/reset" no item: só os cartões deste Rem, nunca os dos descendentes.
 * O RemNote acrescenta uma marca de reinício ao histórico; nada é apagado.
 * Repetir não faz mal: cartão já no começo fica como está.
 */
export async function resetCards(plugin: RNPlugin, remId: string): Promise<void> {
  const pending = async () => {
    const rem = await plugin.rem.findOne(remId);
    if (!rem) throw new Error('Este cartão não existe mais no RemNote.');
    // Os cartões de rem.getCards() só servem para leitura: no SDK 0.0.46 eles chamam "rem.updateCardRepetitionStatus",
    // que não existe. Os de plugin.card chamam o endereço certo ("card.").
    const cards = await Promise.all((await rem.getCards()).map((card) => plugin.card.findOne(card._id)));
    return cards.flatMap((card) => (card && activeReviews(card) > 0 ? [card] : []));
  };
  for (const card of await pending()) await card.updateCardRepetitionStatus(QueueInteractionScore.RESET);
  for (let i = 0; i < CONFIRM_TRIES; i += 1) {
    if ((await pending()).length === 0) return;
    await new Promise((resolve) => setTimeout(resolve, CONFIRM_WAIT_MS));
  }
  throw new Error('O RemNote não confirmou o reinício. Abra o cartão e use /reset nele.');
}

interface Answer {
  id: string;
  status: 'done' | 'not_found';
  card?: string;
}
const answersToSend = async (plugin: RNPlugin) => (await plugin.storage.getSynced<Answer[]>(DONE_KEY)) ?? [];

/** Guarda a decisão antes de avisar o app: sem internet, o aviso vai na próxima conferida. */
export async function answerRequest(plugin: RNPlugin, answer: Answer): Promise<void> {
  const others = (await answersToSend(plugin)).filter((a) => a.id !== answer.id);
  await plugin.storage.setSynced(DONE_KEY, [...others, answer]);
  await sendAnswers(plugin).catch((error) => console.error('[Reservatório] aviso de reinício fica para depois', error));
}

async function sendAnswers(plugin: RNPlugin): Promise<void> {
  const answers = await answersToSend(plugin);
  if (answers.length === 0) return;
  const config = await getConfig(plugin);
  for (const answer of answers) {
    await call(config, '/api/remnote/resets', { method: 'POST', body: JSON.stringify(answer) });
    await plugin.storage.setSynced(DONE_KEY, (await answersToSend(plugin)).filter((a) => a.id !== answer.id));
  }
}

/** Pedidos que ainda esperam a decisão dele. */
export async function fetchResetRequests(plugin: RNPlugin): Promise<ResetRequest[]> {
  const { resets } = await call<{ resets: ResetRequest[] }>(await getConfig(plugin), '/api/remnote/resets');
  const answered = new Set((await answersToSend(plugin)).map((a) => a.id));
  await sendAnswers(plugin).catch((error) => console.error('[Reservatório] aviso de reinício fica para depois', error));
  return resets.filter((r) => !answered.has(r.id));
}

export const openResets = (plugin: RNPlugin) => plugin.widget.openPopup('reservatorio_reset');
