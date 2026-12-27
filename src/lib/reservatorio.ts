import { BuiltInPowerupCodes, type PluginRem as Rem, type RichTextInterface, type RNPlugin } from '@remnote/plugin-sdk';

export const SETTING_API_URL = 'api-url';
export const SETTING_TOKEN = 'token';
export const SETTING_DESTINO = 'destino';
export const SETTING_AUTO = 'auto-import';
export const SETTING_SMART = 'smart-placement';
export const SETTING_QUESTION = 'show-question';
export const DEFAULT_API_URL = 'https://reservatorio-estudos-28nm.vercel.app';
export const DEFAULT_DESTINO = 'Reservatório';
/** O parâmetro avisa ao app que este plugin conhece `extra_images`. */
const CARDS_PATH = '/api/remnote/cards?imagens_ecd=1';
const SENT_KEY = 'sent-ids';
const DOCUMENTS_KEY = 'document-ids';

export type CardType = 'BASIC_FORWARD' | 'MULTILINE' | 'CLOZE' | 'BACKWARD';

export interface ReservatorioCard {
  id: string;
  card_type: CardType;
  card_front: string;
  card_back: string;
  /** Detalhe extra escrito no app: vira filho(s) "Extra Card Detail" (/ecd). */
  card_extra?: string;
  /** Imagens que o estudante pôs no detalhe extra: caminhos no app. */
  extra_images?: string[];
  /** Prints da questão: caminhos no app, sem prazo de validade. */
  question_images?: string[];
  /** Endereço da questão no site de origem, usado quando não há print. */
  question_url?: string | null;
  /** Texto da questão, usado quando não há print nem endereço. */
  question_text?: string;
  topic: string | null;
  /** Documento fixo (ex.: "Confusões"): o cartão vai direto para ele, sem procurar lugar nos resumos. */
  document?: string | null;
}

export interface Config {
  baseUrl: string;
  token: string;
  destino: string;
}

export async function getConfig(plugin: RNPlugin): Promise<Config> {
  const rawUrl = ((await plugin.settings.getSetting<string>(SETTING_API_URL)) || DEFAULT_API_URL).trim();
  const token = ((await plugin.settings.getSetting<string>(SETTING_TOKEN)) || '').trim();
  const destino = ((await plugin.settings.getSetting<string>(SETTING_DESTINO)) || DEFAULT_DESTINO).trim();
  if (!token) {
    throw new Error('Cole o seu token do Reservatório nas configurações do plugin (Configurações → Plugins).');
  }
  return { baseUrl: rawUrl.replace(/\/+$/, ''), token, destino: destino || DEFAULT_DESTINO };
}

export async function call<T>(config: Config, path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', 'X-Shortcut-Token': config.token, ...(init?.headers ?? {}) },
    });
  } catch {
    throw new Error('Não consegui falar com o Reservatório. Confira a internet e o endereço do app.');
  }
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) throw new Error('Token inválido. Copie de novo em Configurações do Reservatório.');
  if (!response.ok) throw new Error(body?.error || `Erro ${response.status} no Reservatório.`);
  return body as T;
}

/** Cartões aprovados que ainda não foram para o RemNote. */
export async function fetchPendingCards(plugin: RNPlugin): Promise<ReservatorioCard[]> {
  const config = await getConfig(plugin);
  const { cards } = await call<{ cards: ReservatorioCard[] }>(config, CARDS_PATH);
  return cards;
}

// ---------------------------------------------------------------------------
// Texto → Rich Text do RemNote
// ---------------------------------------------------------------------------

function newClozeId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * "PA grave: {{160x110}}" → ["PA grave: ", {cloze "160x110"}]
 * Os trechos ocultos de um mesmo texto dividem o id: somem juntos, num cartão só.
 */
export function toRichText(text: string): RichTextInterface {
  const parts: RichTextInterface = [];
  const clozeId = newClozeId();
  const pattern = /\{\{(.+?)\}\}/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(text.slice(last, index));
    parts.push({ i: 'm', text: match[1], cId: clozeId } as RichTextInterface[number]);
    last = index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/** Itens de lista: 1 por linha; linha única com 3+ partes separadas por ";" também vira lista. */
export function listItems(back: string): string[] {
  const lines = back
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•]\s*/, '').trim())
    .filter(Boolean);
  if (lines.length === 1) {
    const parts = lines[0].split(/\s*;\s*/).filter(Boolean);
    if (parts.length >= 3) return parts;
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Criação dos Rems
// ---------------------------------------------------------------------------

export async function findOrCreateDestination(plugin: RNPlugin, name: string): Promise<Rem> {
  const existing = await plugin.rem.findByName([name], null);
  if (existing) return existing;
  const rem = await plugin.rem.createRem();
  if (!rem) throw new Error('O RemNote não deixou criar o Rem de destino.');
  await rem.setText([name]);
  await rem.setIsDocument(true);
  return rem;
}

/** Ids dos documentos fixos já usados, por nome. */
export async function getDocumentIds(plugin: RNPlugin): Promise<Record<string, string>> {
  return (await plugin.storage.getSynced<Record<string, string>>(DOCUMENTS_KEY)) ?? {};
}

/** Acha o documento pelo id guardado (ele pode ter sido movido ou renomeado); senão, pelo nome; senão, cria. */
async function findOrCreateDocument(plugin: RNPlugin, name: string): Promise<Rem> {
  const ids = await getDocumentIds(plugin);
  const known = ids[name] ? await plugin.rem.findOne(ids[name]) : undefined;
  if (known) return known;
  const rem = await findOrCreateDestination(plugin, name);
  await plugin.storage.setSynced(DOCUMENTS_KEY, { ...ids, [name]: rem._id });
  return rem;
}

async function newRem(plugin: RNPlugin, parent: Rem, text: RichTextInterface): Promise<Rem> {
  const rem = await plugin.rem.createRem();
  if (!rem) throw new Error('O RemNote não deixou criar o cartão.');
  try {
    await rem.setText(text);
    await rem.setParent(parent);
  } catch (error) {
    await rem.remove().catch(() => undefined); // não deixa um Rem solto a cada tentativa
    throw error;
  }
  return rem;
}

async function addListChildren(plugin: RNPlugin, rem: Rem, items: string[]) {
  for (const item of items) {
    const child = await newRem(plugin, rem, toRichText(item));
    await child.setIsCardItem(true);
  }
}

/**
 * Cria o cartão igual ao que o RemNote faria com a sintaxe:
 *  BASIC_FORWARD  "Frente >> Verso"
 *  CLOZE          "Texto com {{oculto}}"
 *  MULTILINE      "Frente >>>" + itens
 *  BACKWARD       "Nome << Descrição"  ou  "Nome <<<" + itens
 */
export async function createCardRem(
  plugin: RNPlugin,
  parent: Rem,
  card: ReservatorioCard,
  /** Endereço do app, para montar o link das imagens. */
  baseUrl: string,
  showQuestion: boolean
): Promise<{ rem: Rem; incomplete: boolean }> {
  const rem = await newRem(plugin, parent, toRichText(card.card_front.trim()));
  try {
    await fillCardBody(plugin, rem, card);
  } catch (error) {
    // Cartão pela metade: apaga para a próxima tentativa começar do zero, sem repetir.
    try {
      await rem.remove();
    } catch (removeError) {
      // Não deu para apagar: fica no RemNote e conta como criado, senão viraria outro a cada tentativa.
      console.error('[Reservatório] cartão ficou incompleto', card.id, error, removeError);
      return { rem, incomplete: true };
    }
    throw error;
  }
  try {
    await addExtraCardDetail(plugin, rem, card.card_extra ?? '');
    await addImages(plugin, rem, card.extra_images, baseUrl);
    if (showQuestion) await addQuestion(plugin, rem, card, baseUrl);
  } catch (error) {
    // O cartão em si está pronto; só faltou o detalhe extra.
    console.error('[Reservatório] detalhe extra não entrou', card.id, error);
    return { rem, incomplete: true };
  }
  return { rem, incomplete: false };
}

/** Cada linha do detalhe extra vira um filho com o powerup Extra Card Detail (igual a digitar /ecd). */
async function addExtraCardDetail(plugin: RNPlugin, rem: Rem, extra: string) {
  const lines = extra
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    await addDetail(plugin, rem, toRichText(line));
  }
}

/** `fallback`: texto simples, para o caso de o RemNote recusar o primeiro. */
async function addDetail(plugin: RNPlugin, rem: Rem, text: RichTextInterface, fallback?: RichTextInterface) {
  const child = await newRem(plugin, rem, text).catch((error) => {
    if (!fallback) throw error;
    return newRem(plugin, rem, fallback);
  });
  await child.addPowerup(BuiltInPowerupCodes.ExtraCardDetail);
}

/** Cada imagem vira um detalhe extra. */
async function addImages(plugin: RNPlugin, rem: Rem, paths: string[] | undefined, baseUrl: string) {
  for (const path of paths ?? []) {
    const url = `${baseUrl}${path}`;
    await addDetail(plugin, rem, [{ i: 'i', url, ...(await displaySize(url)) }]);
  }
}

const QUESTION_TEXT_MAX = 3000;

/** A questão que deu origem ao cartão: cada print vira um detalhe extra; sem print, vai o link; sem link, o texto. */
async function addQuestion(plugin: RNPlugin, rem: Rem, card: ReservatorioCard, baseUrl: string) {
  const images = card.question_images ?? [];
  await addImages(plugin, rem, images, baseUrl);
  if (images.length > 0) return;
  if (card.question_url) {
    await addDetail(plugin, rem, ['Questão: ', linkTo(card.question_url)], [`Questão: ${card.question_url}`]);
    return;
  }
  const text = (card.question_text ?? '').trim();
  if (text) {
    const short = text.length > QUESTION_TEXT_MAX ? `${text.slice(0, QUESTION_TEXT_MAX).trimEnd()}…` : text;
    await addDetail(plugin, rem, [`Questão: ${short}`]);
  }
}

/**
 * Link clicável. O campo é "iUrl": falta nos tipos do SDK 0.0.46, e o "url" que está lá o RemNote ignora.
 * O texto é o próprio endereço: se um dia o link deixar de funcionar, ainda dá para copiar.
 */
function linkTo(url: string): RichTextInterface[number] {
  return { i: 'm', iUrl: url, text: url } as RichTextInterface[number];
}

const IMAGE_MAX_WIDTH = 600;
const IMAGE_MAX_HEIGHT = 800;
const IMAGE_TIMEOUT_MS = 10_000;

/** Tamanho que cabe no cartão sem distorcer. Sem conseguir medir, deixa o RemNote decidir. */
function displaySize(url: string): Promise<{ width?: number; height?: number }> {
  if (typeof Image === 'undefined') return Promise.resolve({});
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({}), IMAGE_TIMEOUT_MS);
    const image = new Image();
    image.onload = () => {
      clearTimeout(timer);
      const { naturalWidth: w, naturalHeight: h } = image;
      const scale = Math.min(1, IMAGE_MAX_WIDTH / w, IMAGE_MAX_HEIGHT / h);
      resolve(w && h ? { width: Math.round(w * scale), height: Math.round(h * scale) } : {});
    };
    image.onerror = () => {
      clearTimeout(timer);
      resolve({});
    };
    image.src = url;
  });
}

async function fillCardBody(plugin: RNPlugin, rem: Rem, card: ReservatorioCard): Promise<void> {
  const back = card.card_back.trim();

  switch (card.card_type) {
    case 'CLOZE':
      return;
    case 'MULTILINE': {
      await addListChildren(plugin, rem, listItems(back));
      await rem.setPracticeDirection('forward');
      return;
    }
    case 'BACKWARD': {
      const items = listItems(back);
      if (items.length <= 1) {
        await rem.setBackText(toRichText(items[0] ?? ''));
      } else {
        await addListChildren(plugin, rem, items);
      }
      await rem.setPracticeDirection('backward');
      return;
    }
    default: {
      await rem.setBackText(toRichText(back));
      await rem.setPracticeDirection('forward');
      return;
    }
  }
}

export interface ImportResult {
  created: number;
  skipped: number;
  destino: string;
  failed: number;
  /** Entraram no RemNote, mas falta uma parte (ex.: o detalhe extra). */
  incomplete: number;
  /** Cartões criados nesta rodada (para sugerir o lugar certo depois). */
  createdCards: Array<{ remId: string; card: ReservatorioCard }>;
}

/** Busca os cartões aprovados, cria os Rems e marca no Reservatório como enviados. */
export async function importCards(plugin: RNPlugin): Promise<ImportResult> {
  const config = await getConfig(plugin);
  const { cards } = await call<{ cards: ReservatorioCard[] }>(config, CARDS_PATH);

  // Proteção contra duplicar: cartões que já criamos mas o app não marcou (ex.: internet caiu).
  const alreadySent = new Set((await plugin.storage.getSynced<string[]>(SENT_KEY)) ?? []);
  const toCreate = cards.filter((c) => !alreadySent.has(c.id));
  const skippedIds = cards.filter((c) => alreadySent.has(c.id)).map((c) => c.id);

  if (cards.length === 0) return { created: 0, skipped: 0, failed: 0, incomplete: 0, destino: config.destino, createdCards: [] };

  // Cada destino é aberto uma vez só, e a caixa de entrada só se algum cartão for para ela.
  const parents = new Map<string | null, Promise<Rem>>();
  const parentFor = (document: string | null) => {
    let parent = parents.get(document);
    if (!parent) {
      parent = document ? findOrCreateDocument(plugin, document) : findOrCreateDestination(plugin, config.destino);
      parents.set(document, parent);
    }
    return parent;
  };
  const showQuestion = (await plugin.settings.getSetting<boolean>(SETTING_QUESTION)) !== false;
  const createdIds: string[] = [];
  const createdCards: ImportResult['createdCards'] = [];
  let failed = 0;
  let incomplete = 0;
  for (const card of toCreate) {
    try {
      const { rem, incomplete: missingPart } = await createCardRem(
        plugin,
        await parentFor(card.document || null),
        card,
        config.baseUrl,
        showQuestion
      );
      if (missingPart) incomplete += 1;
      createdIds.push(card.id);
      createdCards.push({ remId: rem._id, card });
      alreadySent.add(card.id);
      await plugin.storage.setSynced(SENT_KEY, [...alreadySent].slice(-2000));
    } catch (error) {
      console.error('[Reservatório] falha ao criar cartão', card.id, error);
      failed += 1;
    }
  }

  const toMark = [...createdIds, ...skippedIds];
  for (let i = 0; i < toMark.length; i += 200) {
    await call(config, '/api/remnote/mark-sent', {
      method: 'POST',
      body: JSON.stringify({ ids: toMark.slice(i, i + 200) }),
    });
  }

  return { created: createdIds.length, skipped: skippedIds.length, failed, incomplete, destino: config.destino, createdCards };
}

/** Onde os cartões desta rodada entraram: "Reservatório" e "Confusões". */
export function placesOf(result: Pick<ImportResult, 'destino' | 'createdCards'>): string {
  const places = new Set(result.createdCards.map(({ card }) => card.document || result.destino));
  return [...(places.size ? places : [result.destino])].map((name) => `"${name}"`).join(' e ');
}

export function describeResult(result: ImportResult): string {
  if (result.created === 0 && result.skipped === 0 && result.failed === 0) {
    return 'Nenhum cartão aprovado esperando no Reservatório.';
  }
  const parts = [`${result.created} cartão(ões) criado(s) em ${placesOf(result)}.`];
  if (result.failed) parts.push(`${result.failed} falharam (continuam no Reservatório).`);
  if (result.incomplete) parts.push(`${result.incomplete} incompleto(s): confira o verso e o detalhe extra.`);
  return parts.join(' ');
}
