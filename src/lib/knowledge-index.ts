import type { PluginRem as Rem, RichTextInterface, RNPlugin } from '@remnote/plugin-sdk';

/**
 * Mapa dos resumos do usuário no RemNote: só os Rems que têm filhos (pastas, tópicos,
 * subtópicos), com o caminho completo. Usado para achar candidatos de lugar para cada
 * cartão sem mandar a base inteira para a IA.
 */
export interface IndexNode {
  id: string;
  path: string;
  own: string;
  depth: number;
  ownStems: Set<string>;
  pathStems: Set<string>;
  /** Siglas no título ("TVC"). */
  acronyms: string[];
  /** Iniciais do título inteiro ("Trombose venosa cerebral" → tvc). */
  fullInitials: string;
}

export interface KnowledgeIndex {
  nodes: IndexNode[];
  byId: Map<string, IndexNode>;
  childrenOf: Map<string, string[]>;
  idf: Map<string, number>;
  builtAt: number;
}

const STOPWORDS = new Set(
  'de da do das dos e a o as os em na no nas nos para por com que se um uma uns umas ao aos à às ou the of and in on to is são é ser pelo pela pelos pelas mais menos sem sob entre sua seu suas seus'.split(
    ' '
  )
);

export function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

const STEM_LENGTH = 9;

/**
 * Tira plural e vogal final e corta em 9 letras (tratamentos → tratament, cardíaca/cardíaco → cardiac).
 * Cortar antes disso mistura doenças: hipertensão e hipertireoidismo começam com as mesmas 6 letras.
 */
function stem(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) return word;
  return word
    .replace(/(?:oes|aes)$/, 'ao')
    .replace(/([aeou])is$/, '$1l')
    .replace(/([rz])es$/, '$1')
    .replace(/([aeo])s$/, '$1')
    .replace(/(?<=.{3})[aeo]$/, '')
    .slice(0, STEM_LENGTH);
}

function words(text: string): string[] {
  return normalize(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !STOPWORDS.has(t));
}

export function stems(text: string): string[] {
  return words(text)
    .filter((t) => t.length >= 2)
    .map(stem);
}

/** Iniciais de cada sequência de 3 a 6 palavras: "trombose venosa cerebral" → tvc. */
function initials(text: string): Set<string> {
  const letters = words(text)
    .map((w) => w[0])
    .join('');
  const out = new Set<string>();
  for (let size = 3; size <= 6; size += 1) {
    for (let i = 0; i + size <= letters.length; i += 1) out.add(letters.slice(i, i + size));
  }
  return out;
}

/** Siglas escritas em maiúsculas (TVC, ICFEP), já em minúsculas para comparar. */
function acronyms(text: string): string[] {
  return (text.match(/(?<![\p{L}\p{N}])\p{Lu}{3,6}(?![\p{L}\p{N}])/gu) ?? []).map(normalize);
}

/** "Clínica Médica → Cardiologia → IC" (ou com " / " e " > ") → partes, da área ao tema. */
export function topicParts(topic: string | null): string[] {
  return (topic ?? '')
    .split(/→|>|\s\/\s/)
    .map((part) => part.trim())
    .filter(Boolean);
}

export function richToPlain(rich: RichTextInterface | undefined, names: Map<string, string>): string {
  if (!rich) return '';
  let out = '';
  for (const el of rich as unknown[]) {
    if (typeof el === 'string') out += el;
    else if (el && typeof el === 'object') {
      const e = el as { i?: string; text?: string; _id?: string };
      if (e.i === 'm' && e.text) out += e.text;
      else if (e.i === 'q' && e._id) out += names.get(e._id) ?? '';
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

// Tipo comum (nem conceito nem descritor). Conceitos têm verso e também servem de tópico.
const DEFAULT_REM_TYPE = 0;
export const isPlainRem = (rem: Rem) => (rem.type ?? DEFAULT_REM_TYPE) === DEFAULT_REM_TYPE;

/** O Rem é um flashcard? Cartões têm filhos (/ecd), mas não são lugar para guardar outros. */
function isFlashcard(rem: Rem): boolean {
  return hasCloze(rem.text) || (Boolean(rem.backText?.length) && isPlainRem(rem));
}

export function hasCloze(rich: RichTextInterface | undefined): boolean {
  return Array.isArray(rich) && rich.some((el) => el && typeof el === 'object' && 'cId' in (el as object));
}

export async function buildIndex(plugin: RNPlugin, excludeRootIds: string[] = []): Promise<KnowledgeIndex> {
  const all: Rem[] = await plugin.rem.getAll();
  const raw = new Map<string, Rem>();
  const names = new Map<string, string>();
  for (const rem of all) raw.set(rem._id, rem);
  // 1ª passada: nomes simples (para resolver referências [[ ]] no texto)
  for (const rem of all) {
    const plain = (rem.text ?? []).filter((el) => typeof el === 'string').join('');
    names.set(rem._id, plain.trim());
  }
  const textOf = new Map<string, string>();
  const getText = (id: string) => {
    let t = textOf.get(id);
    if (t === undefined) {
      t = richToPlain(raw.get(id)?.text, names).slice(0, 80);
      textOf.set(id, t);
    }
    return t;
  };

  const pathCache = new Map<string, { path: string; depth: number; excluded: boolean }>();
  const pathOf = (id: string, guard = 0): { path: string; depth: number; excluded: boolean } => {
    const cached = pathCache.get(id);
    if (cached) return cached;
    const rem = raw.get(id);
    let result: { path: string; depth: number; excluded: boolean };
    if (!rem || guard > 12) result = { path: '', depth: 0, excluded: false };
    else {
      const parent = rem.parent ? pathOf(rem.parent, guard + 1) : { path: '', depth: 0, excluded: false };
      const own = getText(id) || '…';
      result = {
        path: parent.path ? `${parent.path} > ${own}` : own,
        depth: parent.depth + 1,
        excluded: parent.excluded || excludeRootIds.includes(id),
      };
    }
    pathCache.set(id, result);
    return result;
  };

  const nodes: IndexNode[] = [];
  const df = new Map<string, number>();
  for (const rem of all) {
    if (!rem.children?.length) continue;
    if (isFlashcard(rem)) continue;
    const own = getText(rem._id);
    if (!own || own.length > 70) continue;
    const { path, depth, excluded } = pathOf(rem._id);
    if (excluded || depth > 10) continue;
    const ownStems = new Set(stems(own));
    const pathStems = new Set(stems(path));
    if (ownStems.size === 0) continue;
    for (const s of pathStems) df.set(s, (df.get(s) ?? 0) + 1);
    const fullInitials = words(own)
      .map((w) => w[0])
      .join('');
    nodes.push({ id: rem._id, path, own, depth, ownStems, pathStems, acronyms: acronyms(own), fullInitials });
    if (nodes.length >= 30000) break;
  }

  const idf = new Map<string, number>();
  for (const [s, n] of df) idf.set(s, Math.log(1 + nodes.length / n));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const childrenOf = new Map<string, string[]>();
  for (const n of nodes) {
    const parent = raw.get(n.id)?.parent;
    if (parent && byId.has(parent)) {
      const list = childrenOf.get(parent) ?? [];
      list.push(n.id);
      childrenOf.set(parent, list);
    }
  }
  return { nodes, byId, childrenOf, idf, builtAt: Date.now() };
}

function scoreNode(node: IndexNode, query: Map<string, number>, idf: Map<string, number>): number {
  let own = 0;
  let ownHits = 0;
  let above = 0;
  for (const [s, weight] of query) {
    const w = (idf.get(s) ?? 0) * weight;
    if (node.ownStems.has(s)) {
      own += 3 * w;
      ownHits += 1;
    } else if (node.pathStems.has(s)) above += w;
  }
  // Título "Cefaleia" vale mais que uma frase comprida que só cita cefaleia.
  const score = above + own * (0.5 + (0.5 * ownHits) / node.ownStems.size);
  return score > 0 ? score + 0.05 * node.depth : 0;
}

/** Até `limit` lugares prováveis para um cartão (os melhores + os filhos deles, ex.: "Tratamento"). */
export function findCandidates(
  index: KnowledgeIndex,
  card: { front: string; back: string; topic: string | null },
  limit = 25,
  /** Lugares onde cartões parecidos já foram guardados: entram sempre, na frente. */
  knownIds: string[] = []
): Array<{ id: string; path: string }> {
  const text = `${card.front} ${card.back}`;
  const parts = topicParts(card.topic);
  const query = new Map<string, number>();
  const want = (list: string[], weight: number) => {
    for (const s of list) query.set(s, Math.max(query.get(s) ?? 0, weight));
  };
  want(stems(text), 1);
  // O tema diz de que doença é o cartão; a grande área só desempata.
  parts.forEach((part, i) => want(stems(part), i === parts.length - 1 ? 1 : 0.3));

  // "TVC" no cartão acha "Trombose venosa cerebral" nos resumos, e o contrário.
  const cardAcronyms = acronyms(text);
  const cardInitials = new Set([text, ...parts].flatMap((t) => [...initials(t)]));
  const acronymBonus = Math.log(1 + index.nodes.length) * 3;
  const matchesAcronym = (n: IndexNode) =>
    cardAcronyms.some((a) => a === n.fullInitials) || n.acronyms.some((a) => cardInitials.has(a));

  const scored = index.nodes
    .map((n) => ({ n, score: scoreNode(n, query, index.idf) + (matchesAcronym(n) ? acronymBonus : 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  const picked: IndexNode[] = [];
  const seen = new Set<string>();
  const add = (n: IndexNode | undefined) => {
    if (n && !seen.has(n.id) && picked.length < limit) {
      seen.add(n.id);
      picked.push(n);
    }
  };
  for (const id of knownIds) add(index.byId.get(id));
  for (const { n } of scored.slice(0, 12)) add(n);
  for (const { n } of scored.slice(0, 5)) for (const child of index.childrenOf.get(n.id) ?? []) add(index.byId.get(child));
  for (const { n } of scored.slice(12)) add(n);
  return picked.map((n) => ({ id: n.id, path: n.path }));
}

/** Busca de pasta pelo nome (caixa "Mudar local"): todas as palavras digitadas precisam aparecer (início de palavra basta). */
export function searchPlaces(index: KnowledgeIndex, text: string, limit = 8): Array<{ id: string; path: string }> {
  const q = stems(text);
  if (q.length === 0) return [];
  const norm = normalize(text.trim());
  const has = (set: Set<string>, s: string) => {
    if (set.has(s)) return true;
    for (const x of set) if (x.startsWith(s)) return true;
    return false;
  };
  const out: Array<{ n: IndexNode; score: number }> = [];
  for (const n of index.nodes) {
    let score = 0;
    let ok = true;
    for (const s of q) {
      if (has(n.ownStems, s)) score += 3;
      else if (has(n.pathStems, s)) score += 1;
      else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (normalize(n.own) === norm) score += 5;
    out.push({ n, score: score - n.depth * 0.01 });
  }
  return out
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ n }) => ({ id: n.id, path: n.path }));
}
