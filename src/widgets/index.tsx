import { declareIndexPlugin, type ReactRNPlugin, WidgetLocation } from '@remnote/plugin-sdk';
import {
  DEFAULT_API_URL,
  DEFAULT_DESTINO,
  describeResult,
  SETTING_API_URL,
  SETTING_AUTO,
  SETTING_DESTINO,
  SETTING_QUESTION,
  SETTING_SMART,
  SETTING_TOKEN,
} from '../lib/reservatorio';
import { getPending, importAndPlace, openReview } from '../lib/placement';

async function onActivate(plugin: ReactRNPlugin) {
  await plugin.settings.registerStringSetting({
    id: SETTING_TOKEN,
    title: 'Token do Reservatório',
    description: 'Copie em Reservatório → Configurações → Plugin do RemNote → "Copiar token".',
    defaultValue: '',
  });

  await plugin.settings.registerStringSetting({
    id: SETTING_DESTINO,
    title: 'Caixa de entrada (documento)',
    description: 'Documento (no nível mais alto) onde os cartões chegam antes de irem para o lugar certo. Se não existir, é criado.',
    defaultValue: DEFAULT_DESTINO,
  });

  await plugin.settings.registerBooleanSetting({
    id: SETTING_AUTO,
    title: 'Importar automaticamente',
    description: 'Com o RemNote aberto, os cartões aprovados no Reservatório entram sozinhos (confere a cada 20 segundos).',
    defaultValue: true,
  });

  await plugin.settings.registerBooleanSetting({
    id: SETTING_SMART,
    title: 'Sugerir o lugar certo nos meus resumos',
    description: 'A IA procura nos seus documentos o tópico mais adequado para cada cartão e pede sua confirmação.',
    defaultValue: true,
  });

  await plugin.settings.registerBooleanSetting({
    id: SETTING_QUESTION,
    title: 'Mostrar a questão no verso do cartão',
    description: 'Ao virar o cartão, mostra a imagem (ou o texto) da questão que deu origem a ele, como Extra Card Detail.',
    defaultValue: true,
  });

  await plugin.app.registerCommand({
    id: 'reservatorio-conferir',
    name: 'Reservatório: conferir onde ficam os cartões novos',
    action: async () => {
      if ((await getPending(plugin)).length === 0) {
        await plugin.app.toast('Reservatório: nenhum cartão esperando para conferir.');
        return;
      }
      await openReview(plugin);
    },
  });

  await plugin.app.registerWidget('reservatorio_review', WidgetLocation.Popup, {
    dimensions: { height: 'auto', width: 680 },
  });

  await plugin.app.registerWidget('reservatorio_imported', WidgetLocation.Popup, {
    dimensions: { height: 'auto', width: 420 },
  });

  await plugin.settings.registerStringSetting({
    id: SETTING_API_URL,
    title: 'Endereço do Reservatório',
    description: 'Só mude se o app mudar de endereço.',
    defaultValue: DEFAULT_API_URL,
  });

  await plugin.app.registerCommand({
    id: 'reservatorio-importar',
    name: 'Reservatório: importar flashcards aprovados',
    action: async () => {
      try {
        await plugin.app.toast('Buscando cartões no Reservatório…');
        const result = await importAndPlace(plugin);
        await plugin.app.toast(describeResult(result));
      } catch (error) {
        await plugin.app.toast(error instanceof Error ? error.message : 'Erro ao importar.');
      }
    },
  });

  await plugin.app.registerWidget('reservatorio_sidebar', WidgetLocation.RightSidebar, {
    dimensions: { height: 'auto', width: '100%' },
    widgetTabTitle: 'Reservatório',
  });

  // Importação automática: confere de tempos em tempos e cria o que tiver sido aprovado.
  autoTimer = setInterval(() => autoImport(plugin), AUTO_INTERVAL_MS);
  setTimeout(async () => {
    await openReview(plugin).catch(() => undefined); // cartões que ficaram para conferir da última vez
    autoImport(plugin);
  }, 5000);
}

const AUTO_INTERVAL_MS = 20_000;
let autoTimer: ReturnType<typeof setInterval> | undefined;
let running = false;
let lastError = '';

async function autoImport(plugin: ReactRNPlugin) {
  if (running) return;
  const enabled = await plugin.settings.getSetting<boolean>(SETTING_AUTO);
  const token = await plugin.settings.getSetting<string>(SETTING_TOKEN);
  if (enabled === false) return;
  if (!token?.trim()) {
    const message = 'cole o seu token nas configurações do plugin (Configurações → Plugins → Reservatório de Estudos).';
    if (message !== lastError) {
      lastError = message;
      await plugin.app.toast(`Reservatório: ${message}`);
    }
    return;
  }
  running = true;
  try {
    const result = await importAndPlace(plugin);
    lastError = '';
    if (result.created > 0 || result.failed > 0) await plugin.app.toast(describeResult(result));
  } catch (error) {
    // Mostra cada erro diferente só uma vez, para não encher a tela de avisos.
    const message = error instanceof Error ? error.message : 'Erro ao importar.';
    if (message !== lastError) {
      lastError = message;
      await plugin.app.toast(`Reservatório: ${message}`);
    }
  } finally {
    running = false;
  }
}

async function onDeactivate(_: ReactRNPlugin) {
  if (autoTimer) clearInterval(autoTimer);
}

declareIndexPlugin(onActivate, onDeactivate);
