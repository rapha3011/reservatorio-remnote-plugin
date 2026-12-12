import { renderWidget, usePlugin } from '@remnote/plugin-sdk';
import { useEffect, useState } from 'react';
import { LAST_IMPORT_KEY, type LastImport } from '../lib/placement';
import { ImportedBanner } from '../components/imported_banner';

/** Janela que aparece a cada importação (quando a sugestão de lugar está desligada). */
function Imported() {
  const plugin = usePlugin();
  const [info, setInfo] = useState<LastImport | null>(null);

  useEffect(() => {
    plugin.storage.getSession<LastImport>(LAST_IMPORT_KEY).then((li) => setInfo(li ?? null));
  }, [plugin]);

  return (
    <div style={{ padding: 12, fontSize: 14, lineHeight: 1.35 }}>
      <div style={{ fontWeight: 700, fontSize: 16 }}>Reservatório de Estudos</div>
      {info ? <ImportedBanner info={info} showList /> : <p>Carregando…</p>}
      <button
        style={{ padding: '6px 14px', borderRadius: 6, border: 'none', background: '#059669', color: 'white', fontWeight: 600, cursor: 'pointer' }}
        onClick={() => plugin.widget.closePopup()}
      >
        OK
      </button>
    </div>
  );
}

renderWidget(Imported);
