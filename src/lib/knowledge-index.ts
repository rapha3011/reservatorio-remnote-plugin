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

/** Palavras → "radicais" de até 6 letras (tratamento/tratamentos → tratam). */
export function stems(text: string): string[] {
  return normalize(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t))
    .map((t) => t.slice(0, 6));
}

function richToPlain(rich: RichTextInterface | undefined, names: Map<string, string>): string {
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

function hasCloze(rich: RichTextInterface | undefined): boolean {
  return Array.isArray(rich) && rich.some((el) => el && typeof el === 'object' && 'cId' in (el as object));
}

export async function buildIndex(plugin: RNPlugin, excludeRootId?: string | null): Promise<KnowledgeIndex> {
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
        excluded: parent.excluded || id === excludeRootId,
      };
    }
    pathCache.set(id, result);
    return result;
  };

  const nodes: IndexNode[] = [];
  const df = new Map<string, number>();
  for (const rem of all) {
    if (!rem.children?.length) continue;
    if (hasCloze(rem.text)) continue;
    const own = getText(rem._id);
    if (!own || own.length > 70) continue;
    const { path, depth, excluded } = pathOf(rem._id);
    if (excluded || depth > 10) continue;
    const ownStems = new Set(stems(own));
    const pathStems = new Set(stems(path));
    if (ownStems.size === 0) continue;
    for (const s of pathStems) df.set(s, (df.get(s) ?? 0) + 1);
    nodes.push({ id: rem._id, path, own, depth, ownStems, pathStems });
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
  let score = 0;
  for (const [s, weight] of query) {
    const w = (idf.get(s) ?? 0) * weight;
    if (node.ownStems.has(s)) score += 3 * w;
    else if (node.pathStems.has(s)) score += w;
  }
  return score > 0 ? score + 0.05 * node.depth : 0;
}

/** Até `limit` lugares prováveis para um cartão (os melhores + os filhos deles, ex.: "Tratamento"). */
export function findCandidates(
  index: KnowledgeIndex,
  card: { front: string; back: string; topic: string | null },
  limit = 25
): Array<{ id: string; path: string }> {
  const query = new Map<string, number>();
  for (const s of stems(`${card.front} ${card.back}`)) query.set(s, 1);
  for (const s of stems(card.topic ?? '')) if (!query.has(s)) query.set(s, 0.5);

  const scored = index.nodes
    .map((n) => ({ n, score: scoreNode(n, query, index.idf) }))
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
