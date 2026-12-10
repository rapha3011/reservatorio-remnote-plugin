// Depois do build: gera o PluginZip.zip (formato que o RemNote aceita no "Upload plugin").
// Dentro do repositório do app, também copia o plugin para public/remnote-plugin (servido pela Vercel)
// e monta o pacote da ponte local para Windows (opcional, só para quem usa "Develop from localhost").
import { cpSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

rmSync('PluginZip.zip', { force: true });
execSync('npx bestzip ../PluginZip.zip ./*', { cwd: 'dist', stdio: 'inherit' });
console.log('PluginZip.zip criado (é este arquivo que vai no "Upload plugin" do RemNote).');

const insideApp = existsSync('../public') && existsSync('../package.json');
if (insideApp) {
  const target = '../public/remnote-plugin';
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync('dist', target, { recursive: true });
  if (existsSync('launcher')) {
    rmSync('../public/reservatorio-remnote-plugin.zip', { force: true });
    execSync('npx bestzip ../../public/reservatorio-remnote-plugin.zip ./*', { cwd: 'launcher', stdio: 'inherit' });
  }
  console.log('Cópia em public/remnote-plugin atualizada (ponte local opcional).');
}
