import type { LastImport } from '../lib/placement';

/** Faixa verde de "deu certo", usada no aviso de importação e na janela de conferência. */
export function ImportedBanner({ info, showList = false }: { info: LastImport; showList?: boolean }) {
  const hora = new Date(info.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return (
    <div
      style={{
        margin: '8px 0',
        padding: '8px 10px',
        borderRadius: 8,
        background: 'rgba(5,150,105,0.12)',
        border: '1px solid #059669',
      }}
    >
      <div style={{ fontWeight: 700, color: '#059669' }}>
        ✅ {info.count} {info.count === 1 ? 'cartão importado' : 'cartões importados'} às {hora}
      </div>
      <div style={{ fontSize: 13, opacity: 0.8 }}>Entraram na caixa de entrada "{info.destino}".</div>
      {info.failed > 0 && (
        <div style={{ fontSize: 13, color: '#dc2626', marginTop: 4 }}>
          ⚠️ {info.failed} não {info.failed === 1 ? 'entrou' : 'entraram'}. Continuam no Reservatório e vou tentar de novo.
        </div>
      )}
      {(info.incomplete ?? 0) > 0 && (
        <div style={{ fontSize: 13, color: '#dc2626', marginTop: 4 }}>
          ⚠️ {info.incomplete} {info.incomplete === 1 ? 'entrou incompleto' : 'entraram incompletos'}. Confira o verso e o detalhe extra.
        </div>
      )}
      {showList && (
        <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13 }}>
          {info.fronts.map((f, i) => (
            <li key={i}>{f}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
