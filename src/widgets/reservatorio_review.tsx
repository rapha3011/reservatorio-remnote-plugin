import { renderWidget, usePlugin } from '@remnote/plugin-sdk';
import { useEffect, useState } from 'react';
import { searchPlaces, type KnowledgeIndex } from '../lib/knowledge-index';
import {
  confirmSuggestion,
  getIndex,
  getPending,
  inboxTopic,
  keepInInbox,
  LAST_IMPORT_KEY,
  moveCard,
  rememberPlacement,
  retryFailed,
  setPending,
  type LastImport,
  type PendingPlacement,
} from '../lib/placement';
import { ImportedBanner } from '../components/imported_banner';

const CONF_LABEL = { high: 'certeza alta', medium: 'provável', low: 'chute' } as const;
const CONF_COLOR = { high: '#059669', medium: '#d97706', low: '#dc2626' } as const;

const btn = (bg: string, color = 'white'): React.CSSProperties => ({
  padding: '6px 10px',
  borderRadius: 6,
  border: bg === 'transparent' ? '1px solid #9ca3af' : 'none',
  background: bg,
  color,
  fontWeight: 600,
  fontSize: 13,
  cursor: 'pointer',
});

function Item({
  item,
  index,
  onDone,
}: {
  item: PendingPlacement;
  index: KnowledgeIndex | null;
  onDone: (remove: boolean) => void;
}) {
  const plugin = usePlugin();
  const [changing, setChanging] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const s = item.suggestion;
  const topic = inboxTopic(item);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
      onDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao mover.');
    } finally {
      setBusy(false);
    }
  }

  const confirm = () => run(() => confirmSuggestion(plugin, item));
  const keep = () => run(() => keepInInbox(plugin, item));

  const pick = (place: { id: string; path: string }) =>
    run(async () => {
      await moveCard(plugin, item, { id: place.id });
      await rememberPlacement(plugin, item, place);
    });

  const results = index && query.trim().length >= 2 ? searchPlaces(index, query) : [];
  const where = s?.targetPath
    ? s.targetPath
    : s?.newTopic?.parentId
      ? `${s.newTopic.parentPath ?? '?'} > ${s.newTopic.name} (tópico novo)`
      : null;

  return (
    <div style={{ padding: '10px 0', borderBottom: '1px solid rgba(127,127,127,0.25)' }}>
      <div style={{ fontWeight: 600 }}>{item.front}</div>
      {item.back && <div style={{ opacity: 0.7, fontSize: 13, whiteSpace: 'pre-line' }}>{item.back}</div>}
      <div style={{ margin: '6px 0', fontSize: 13 }}>
        {where ? (
          <>
            📁 {where}{' '}
            {s && <span style={{ color: CONF_COLOR[s.confidence], fontWeight: 600 }}>({CONF_LABEL[s.confidence]})</span>}
            {s?.reason && <div style={{ opacity: 0.7 }}>{s.reason}</div>}
          </>
        ) : item.failed ? (
          <span style={{ color: '#d97706' }}>A IA não respondeu agora. Use &quot;Pedir de novo&quot; no alto ou escolha em &quot;Mudar local&quot;.</span>
        ) : (
          <span style={{ opacity: 0.7 }}>Não achei um bom lugar. Escolha em &quot;Mudar local&quot; ou deixe na caixa.</span>
        )}
      </div>
      {error && <div style={{ color: '#dc2626', fontSize: 13 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {where && (
          <button style={btn('#2563eb')} disabled={busy} onClick={confirm}>
            Confirmar
          </button>
        )}
        <button style={btn('transparent', 'inherit')} disabled={busy} onClick={() => setChanging(!changing)}>
          Mudar local
        </button>
        <button style={btn('transparent', 'inherit')} disabled={busy} onClick={keep}>
          {topic ? `Deixar na caixa, em "${topic}"` : 'Deixar na caixa'}
        </button>
      </div>
      {changing && (
        <div style={{ marginTop: 8 }}>
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={index ? 'Digite o nome da pasta ou tópico…' : 'Carregando seus resumos…'}
            style={{ width: '100%', padding: 6, borderRadius: 6, border: '1px solid #9ca3af', background: 'transparent', color: 'inherit' }}
          />
          {results.map((place) => (
            <div
              key={place.id}
              onClick={() => !busy && pick(place)}
              style={{ padding: '5px 4px', cursor: 'pointer', fontSize: 13, borderBottom: '1px solid rgba(127,127,127,0.15)' }}
            >
              📁 {place.path}
            </div>
          ))}
          {index && query.trim().length >= 2 && results.length === 0 && (
            <div style={{ fontSize: 13, opacity: 0.7, padding: 4 }}>Nada encontrado.</div>
          )}
        </div>
      )}
    </div>
  );
}

const isSure = (i: PendingPlacement) =>
  i.suggestion?.confidence === 'high' && Boolean(i.suggestion.targetId || i.suggestion.newTopic?.parentId);

function Review() {
  const plugin = usePlugin();
  const [items, setItems] = useState<PendingPlacement[] | null>(null);
  const [index, setIndex] = useState<KnowledgeIndex | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastImport, setLastImport] = useState<LastImport | null>(null);

  useEffect(() => {
    getPending(plugin).then(setItems);
    plugin.storage.getSession<LastImport>(LAST_IMPORT_KEY).then((li) => {
      if (li && Date.now() - li.at < 10 * 60 * 1000) setLastImport(li);
    });
    getIndex(plugin).then(setIndex).catch(() => setIndex(null));
  }, [plugin]);

  async function removeItem(remId: string) {
    const list = (await getPending(plugin)).filter((p) => p.remId !== remId);
    await setPending(plugin, list);
    setItems(list);
    if (list.length === 0) await plugin.widget.closePopup();
  }

  async function confirmAllHigh() {
    if (!items) return;
    setBusy(true);
    for (const item of items.filter((i) => isSure(i))) {
      try {
        await confirmSuggestion(plugin, item);
        await removeItem(item.remId);
      } catch (error) {
        console.error('[Reservatório] falha ao mover', error);
      }
    }
    setBusy(false);
  }

  async function askAgain() {
    setBusy(true);
    try {
      setItems(await retryFailed(plugin));
    } catch (error) {
      console.error('[Reservatório] falha ao pedir de novo', error);
    }
    setBusy(false);
  }

  const highCount = items?.filter(isSure).length ?? 0;
  const failedCount = items?.filter((i) => i.failed).length ?? 0;

  return (
    <div style={{ padding: 12, fontSize: 14, lineHeight: 1.35, maxHeight: '95vh', overflowY: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 16 }}>Cartões novos do Reservatório</div>
        <button style={btn('transparent', 'inherit')} onClick={() => plugin.widget.closePopup()}>
          Fechar
        </button>
      </div>
      {lastImport && <ImportedBanner info={lastImport} />}
      <p style={{ margin: '6px 0 4px', opacity: 0.75, fontSize: 13 }}>
        Confira onde cada cartão vai ficar nos seus resumos. Enquanto não confirmar, eles ficam na caixa de entrada.
      </p>
      {items === null && <p>Carregando…</p>}
      {items?.length === 0 && <p>Nada para conferir agora.</p>}
      {failedCount > 0 && (
        <button style={{ ...btn('#d97706'), margin: '6px 6px 6px 0' }} disabled={busy} onClick={askAgain}>
          {busy ? 'Aguarde…' : `Pedir de novo à IA (${failedCount})`}
        </button>
      )}
      {highCount > 1 && (
        <button style={{ ...btn('#059669'), margin: '6px 0' }} disabled={busy} onClick={confirmAllHigh}>
          Confirmar todos com certeza alta ({highCount})
        </button>
      )}
      {items?.map((item) => (
        <Item key={item.remId} item={item} index={index} onDone={(remove) => remove && removeItem(item.remId)} />
      ))}
    </div>
  );
}

renderWidget(Review);
