// app.js — 画面の組み立て。ロジックは core/ の純粋なモジュールに置き、ここは配線だけにする。

import { callTool } from './core/tools.js';
import { fileItem } from './core/dom.js';

function tauriInvoke() {
  const invoke = window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') return null;
  return invoke;
}

function setStatus(text, isError = false) {
  const status = document.getElementById('status');
  status.textContent = text;
  status.classList.toggle('error', isError);
}

async function start() {
  const invoke = tauriInvoke();
  if (!invoke) {
    setStatus('Tauri の外で開かれているため、道具を呼べない', true);
    return;
  }
  const root = await invoke('project_root').catch(() => null);
  document.getElementById('project').textContent = root ?? '（プロジェクト未選択）';

  const res = await callTool(invoke, 'list_files', { limit: 500 });
  if (!res.ok) {
    setStatus(`list_files: ${res.error.code} — ${res.error.message}`, true);
    return;
  }
  const list = document.getElementById('files');
  list.replaceChildren(...res.value.items.map((item) => fileItem(document, item)));
  const more = res.value.next_cursor ? '（続きあり）' : '';
  setStatus(`${res.value.total} ファイル${more}`);
  // 起動時間の計測（H-08）。計測時以外は Rust 側で何もしない
  invoke('mark_ready').catch(() => {});
}

window.addEventListener('DOMContentLoaded', start);
