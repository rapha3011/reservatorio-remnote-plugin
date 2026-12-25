import { renderWidget, usePlugin } from '@remnote/plugin-sdk';
import { useEffect, useState } from 'react';
import { btn } from '../components/button';
import {
  answerRequest,
  buildCardIndex,
  fetchResetRequests,
  resetCards,
  searchCards,
  suggestCards,
  type CardIndex,
  type CardMatch,
  type ResetRequest,
  type ResetSuggestion,
} from '../lib/card-reset';

const errorText = (error: unknown) => (error instanceof Error ? error.message : 'Não deu certo. Tente de novo.');

function progress(match: CardMatch): string {
  if (match.reviews === 0) return 'Já está no começo: não precisa reiniciar.';
  const times = match.reviews === 1 ? '1 revisão' : `${match.reviews} revisões`;
  const next = match.nextTime ? `, próxima em ${new Date(match.nextTime).toLocaleDateString('pt-BR')}` : '';
  const several = match.cardCount > 1 ? ` Este item tem ${match.cardCount} cartões, e todos voltam ao começo.` : '';
  return `${times}${next}.${several}`;
}

function Match({ match, main, busy, onReset }: { match: CardMatch; main: boolean; busy: boolean; onReset: () => void }) {
  return (
    <div style={{ padding: 8, margin: '6px 0', borderRadius: 6, border: main ? '2px solid #2563eb' : '1px solid rgba(127,127,127,0.35)' }}>
      {match.path && <div style={{ fontSize: 12, opacity: 0.7 }}>📁 {match.path}</div>}
      <div style={{ fontWeight: 600 }}>{match.front}</div>
      {match.back && <div style={{ fontSize: 13, opacity: 0.8 }}>{match.back}</div>}
      <div style={{ fontSize: 12, opacity: 0.7, margin: '4px 0' }}>{progress(match)}</div>
      <button style={main ? btn('#2563eb') : btn('transparent', 'inherit')} disabled={busy} onClick={onReset}>
        {match.reviews > 0 ? 'Reiniciar este cartão' : 'É este: concluir o pedido'}
      </button>
    </div>
  );
}

function Request({ request, index, onDone }: { request: ResetRequest; index: CardIndex; onDone: () => void }) {
  const plugin = usePlugin();
  const [suggestion, setSuggestion] = useState<ResetSuggestion | null>(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<CardMatch[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    suggestCards(plugin, index, request)
      .then(setSuggestion)
      .catch((err) => setError(errorText(err)));
  }, [plugin, index, request]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const reset = (match: CardMatch) =>
    run(async () => {
      await resetCards(plugin, match.remId);
      await answerRequest(plugin, { id: request.id, status: 'done', card: match.front.slice(0, 300) });
      await plugin.app.toast(match.reviews > 0 ? 'Cartão reiniciado. Ele volta para a fila como novo.' : 'Pedido concluído.');
      onDone();
    });
  const none = () =>
    run(async () => {
      await answerRequest(plugin, { id: request.id, status: 'not_found' });
      onDone();
    });
  const search = () => run(async () => setFound(await searchCards(plugin, index, query)));

  const list = (matches: CardMatch[], main = false) =>
    matches.map((m, i) => <Match key={m.remId} match={m} main={main && i === 0} busy={busy} onReset={() => reset(m)} />);

  return (
    <div style={{ padding: '10px 0', borderBottom: '1px solid rgba(127,127,127,0.25)' }}>
      {request.note && <div style={{ fontWeight: 600 }}>Você escreveu: “{request.note}”</div>}
      <div style={{ fontSize: 13, opacity: 0.8 }}>
        Foi em {request.marked}. Era {request.correct}.
      </div>
      {!suggestion && !error && <p>Procurando o cartão…</p>}
      {suggestion && (
        <>
          {suggestion.best.length > 0 ? (
            <>
              {list(suggestion.best, true)}
              {suggestion.reason && <div style={{ fontSize: 13, opacity: 0.75 }}>{suggestion.reason}</div>}
            </>
          ) : (
            <p style={{ color: '#d97706', margin: '6px 0' }}>
              {suggestion.usedAi
                ? 'Não achei um cartão que cobre isto. Nada foi reiniciado.'
                : 'Sem a ajuda da IA agora: estes são só parecidos nas palavras. Confira bem.'}
            </p>
          )}
          {suggestion.others.length > 0 && (
            <details open={!suggestion.usedAi}>
              <summary style={{ cursor: 'pointer', fontSize: 13, margin: '6px 0' }}>Outros parecidos ({suggestion.others.length})</summary>
              {list(suggestion.others)}
            </details>
          )}
        </>
      )}
      <form
        style={{ display: 'flex', gap: 6, margin: '8px 0' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) void search();
        }}
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Procurar outro cartão…"
          style={{ flex: 1, padding: 6, borderRadius: 6, border: '1px solid #9ca3af', background: 'transparent', color: 'inherit' }}
        />
        <button type="submit" style={btn('transparent', 'inherit')} disabled={busy}>
          Procurar
        </button>
      </form>
      {found && (found.length > 0 ? list(found) : <div style={{ fontSize: 13, opacity: 0.7 }}>Nada encontrado.</div>)}
      {error && <div style={{ color: '#dc2626', fontSize: 13, margin: '6px 0' }}>{error}</div>}
      <button style={btn('transparent', 'inherit')} disabled={busy} onClick={none}>
        Nenhum destes: não reiniciar
      </button>
    </div>
  );
}

function Resets() {
  const plugin = usePlugin();
  const [requests, setRequests] = useState<ResetRequest[] | null>(null);
  const [index, setIndex] = useState<CardIndex | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchResetRequests(plugin)
      .then(async (list) => {
        setRequests(list);
        if (list.length > 0) setIndex(await buildCardIndex(plugin));
      })
      .catch((err) => setError(errorText(err)));
  }, [plugin]);

  async function done(id: string) {
    const left = (requests ?? []).filter((r) => r.id !== id);
    setRequests(left);
    if (left.length === 0) await plugin.widget.closePopup();
  }

  return (
    <div style={{ padding: 12, fontSize: 14, lineHeight: 1.35, maxHeight: '95vh', overflowY: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 16 }}>Reiniciar cartão que você esqueceu</div>
        <button style={btn('transparent', 'inherit')} onClick={() => plugin.widget.closePopup()}>
          Depois
        </button>
      </div>
      <p style={{ margin: '6px 0 4px', opacity: 0.75, fontSize: 13 }}>
        Só o cartão escolhido volta ao começo. Os itens embaixo dele não mudam, e as revisões antigas continuam nas estatísticas.
      </p>
      {error && <p style={{ color: '#dc2626' }}>{error}</p>}
      {!error && (requests === null || (requests.length > 0 && !index)) && <p>Lendo seus cartões…</p>}
      {requests?.length === 0 && <p>Nenhum pedido de reinício agora.</p>}
      {index && requests?.map((r) => <Request key={r.id} request={r} index={index} onDone={() => done(r.id)} />)}
    </div>
  );
}

renderWidget(Resets);
