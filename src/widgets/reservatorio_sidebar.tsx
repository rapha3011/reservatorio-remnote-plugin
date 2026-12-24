import { renderWidget, usePlugin } from '@remnote/plugin-sdk';
import { useCallback, useEffect, useState } from 'react';
import { describeResult, fetchPendingCards, type ReservatorioCard } from '../lib/reservatorio';
import { openResets } from '../lib/card-reset';
import { importAndPlace, openReview } from '../lib/placement';

const TYPE_LABEL: Record<string, string> = {
  BASIC_FORWARD: '>>',
  CLOZE: '{{ }}',
  MULTILINE: '>>>',
  BACKWARD: '<<',
};

const box: React.CSSProperties = { padding: 12, fontSize: 14, lineHeight: 1.4 };
const button: React.CSSProperties = {
  width: '100%',
  padding: '8px 12px',
  borderRadius: 8,
  border: 'none',
  background: '#2563eb',
  color: 'white',
  fontWeight: 600,
  cursor: 'pointer',
};
const secondary: React.CSSProperties = { ...button, background: 'transparent', color: 'inherit', border: '1px solid #9ca3af' };

function ReservatorioSidebar() {
  const plugin = usePlugin();
  const [cards, setCards] = useState<ReservatorioCard[] | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setError('');
    try {
      setCards(await fetchPendingCards(plugin));
    } catch (err) {
      setCards(null);
      setError(err instanceof Error ? err.message : 'Erro ao buscar cartões.');
    }
  }, [plugin]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function runImport() {
    setBusy(true);
    setMessage('');
    setError('');
    try {
      const result = await importAndPlace(plugin);
      setMessage(describeResult(result));
      await plugin.app.toast(describeResult(result));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao importar.');
    } finally {
      setBusy(false);
      refresh();
    }
  }

  return (
    <div style={box}>
      <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>Reservatório de Estudos</div>

      {error && <p style={{ color: '#dc2626', margin: '0 0 8px' }}>{error}</p>}
      {message && <p style={{ color: '#059669', margin: '0 0 8px' }}>{message}</p>}

      {cards === null && !error && <p>Carregando…</p>}

      {cards !== null && (
        <>
          <p style={{ margin: '0 0 8px' }}>
            {cards.length === 0
              ? 'Nenhum cartão aprovado esperando.'
              : `${cards.length} cartão(ões) aprovado(s) esperando para entrar no RemNote.`}
          </p>
          {cards.length > 0 && (
            <ul style={{ margin: '0 0 12px', paddingLeft: 0, listStyle: 'none', maxHeight: 260, overflowY: 'auto' }}>
              {cards.slice(0, 30).map((card) => (
                <li key={card.id} style={{ padding: '4px 0', borderBottom: '1px solid rgba(127,127,127,0.2)' }}>
                  <code style={{ opacity: 0.6, marginRight: 6 }}>{TYPE_LABEL[card.card_type] ?? ''}</code>
                  {card.card_front}
                </li>
              ))}
              {cards.length > 30 && <li style={{ opacity: 0.6 }}>…e mais {cards.length - 30}</li>}
            </ul>
          )}
          {cards.length > 0 && (
            <button style={{ ...button, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={runImport}>
              {busy ? 'Criando cartões…' : `Importar ${cards.length} cartão(ões)`}
            </button>
          )}
        </>
      )}

      <div style={{ height: 8 }} />
      <button style={secondary} disabled={busy} onClick={refresh}>
        Atualizar
      </button>
      <div style={{ height: 8 }} />
      <button style={secondary} disabled={busy} onClick={() => openReview(plugin)}>
        Conferir cartões na caixa de entrada
      </button>
      <div style={{ height: 8 }} />
      <button style={secondary} disabled={busy} onClick={() => openResets(plugin)}>
        Reiniciar cartões que esqueci
      </button>
    </div>
  );
}

renderWidget(ReservatorioSidebar);
