// chat.js — AI と相談する画面（C-13, FR-10/12/36/39）。
// 文字はすべて el()（textContent）で描く（NFR-16）。AI の回答も HTML として解釈しない。

import { el } from '../core/dom.js';
import { segment, sourceList, provenanceLabel, usageText, pickModel } from '../core/citeview.js';
import { markCitations } from '../core/markdown.js';
import { renderMarkdown } from './mdview.js';
import { diagramFigure } from './diagram.js';

const MODEL_KEY = 'megane.model';
const PREFERRED = [
  'anthropic/claude-sonnet-4.5',
  'anthropic/claude-sonnet-4',
  'openai/gpt-4o-mini',
];

export function createChat({
  root,
  invoke,
  listen,
  openLocation,
  editorContext,
  status,
  addPin,
  openHandoff,
  openSendLog,
}) {
  const d = document;
  const log = el(d, 'div', { class: 'chat-log' });
  const input = el(d, 'textarea', { class: 'chat-input' });
  input.placeholder = '質問する（選択範囲とカーソル位置は自動で添付）  Ctrl+Enter で送信';
  input.setAttribute('aria-label', 'AI への質問');
  const send = el(d, 'button', { class: 'primary' }, ['送信']);
  const model = el(d, 'select', { class: 'chat-model' });
  model.setAttribute('aria-label', 'モデル');
  const reset = el(d, 'button', {}, ['新しい会話']);
  const handoff = el(d, 'button', {}, ['依頼文']);
  handoff.title = '開発用 AI への依頼文を作る（v h）';
  handoff.addEventListener('click', () => openHandoff());
  const sendlog = el(d, 'button', {}, ['送信ログ']);
  sendlog.title = 'OpenRouter に送った中身を見る（v l）';
  sendlog.addEventListener('click', () => openSendLog?.());
  const meta = el(d, 'span', { class: 'muted chat-meta' });
  const head = el(d, 'div', { class: 'chat-head' }, [
    el(d, 'span', { class: 'panel-title' }, ['AI と相談']),
    meta,
    model,
    handoff,
    sendlog,
    reset,
  ]);
  const foot = el(d, 'div', { class: 'chat-foot' }, [input, send]);
  root.replaceChildren(head, log, foot);

  let busy = false;
  let current = null; // 応答中の表示 { body, tools }

  const scroll = () => (log.scrollTop = log.scrollHeight);

  function setBusy(b) {
    busy = b;
    send.disabled = b;
    send.textContent = b ? '応答中…' : '送信';
  }

  function keyForm(storageNote) {
    const k = el(d, 'input', { class: 'chat-key' });
    k.type = 'password';
    k.placeholder = 'OpenRouter の API キー';
    k.setAttribute('aria-label', 'OpenRouter の API キー');
    const save = el(d, 'button', { class: 'primary' }, ['保存']);
    save.addEventListener('click', async () => {
      try {
        const where = await invoke('ai_set_key', { key: k.value });
        k.value = '';
        status(
          where === 'keyring'
            ? 'API キーを OS の鍵ストアに保存した'
            : 'API キーをファイル（~/.config/megane/openrouter_key、本人のみ読める）に保存した',
        );
        await refresh();
      } catch (e) {
        status(`API キーを保存できない: ${e?.message ?? e}`, true);
      }
    });
    return el(d, 'div', { class: 'chat-setup' }, [
      el(d, 'p', {}, [
        'AI と相談するには OpenRouter の API キーが要る。キーはこのアプリの外に出さず、画面にも返さない。',
      ]),
      ...(storageNote ? [el(d, 'p', { class: 'muted' }, [storageNote])] : []),
      el(d, 'div', { class: 'row' }, [k, save]),
    ]);
  }

  async function loadModels() {
    try {
      const list = await invoke('ai_models');
      list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      let saved = null;
      try {
        saved = localStorage.getItem(MODEL_KEY);
      } catch {
        saved = null;
      }
      const chosen = pickModel(list, saved, PREFERRED);
      model.replaceChildren(
        ...list.map((m) => {
          const o = el(d, 'option', {}, [String(m.id)]);
          o.value = m.id;
          o.selected = m.id === chosen;
          return o;
        }),
      );
    } catch (e) {
      status(`モデルの一覧を取れない: ${e?.message ?? e}`, true);
    }
  }

  async function refresh() {
    const s = await invoke('ai_status').catch(() => null);
    if (!s?.has_key) {
      log.replaceChildren(keyForm());
      foot.hidden = true;
      model.hidden = true;
      return;
    }
    foot.hidden = false;
    model.hidden = false;
    meta.textContent = s.storage === 'file' ? '（キーはファイルに保管）' : '';
    if (!model.options.length) await loadModels();
    if (!log.childElementCount) {
      log.append(
        el(d, 'p', { class: 'muted' }, [
          'AI は道具で確かめてから答える。回答中の位置には「出どころ」の印が付く。✓ は道具が本文を返した範囲で、主張の正しさは保証しない。',
        ]),
      );
    }
  }

  function citeButton(c) {
    const p = provenanceLabel(c.provenance);
    const b = el(d, 'button', { class: `cite ${c.provenance}` }, [`${p.mark} ${c.text}`]);
    b.title = p.text;
    b.addEventListener('click', () => openLocation({ path: c.path, line: c.start_line, col: 1 }));
    return b;
  }

  /** 引用をピンにする（利用者の操作なので確認済みになる）。 */
  function pinButton(c) {
    const b = el(d, 'button', { class: 'cite-pin' }, ['📌']);
    b.title = `${c.text} をピンにする`;
    b.setAttribute('aria-label', b.title);
    b.addEventListener('click', () => addPin(c.path, c.start_line, c.end_line));
    return b;
  }

  function renderAnswer(r) {
    const body = current.body;
    // Markdown として描く。引用は目印に置き換えてから解析し、描くときに引用ボタンへ戻す
    const { text, cites } = markCitations(segment(r.answer, r.citations));
    // 図（```mermaid）は応答の終わりにだけ描く（途中で描くと、書きかけのコードで失敗を繰り返す）
    body.replaceChildren(
      ...renderMarkdown(d, text, {
        cites,
        citeNode: citeButton,
        diagram: (_lang, code) => diagramFigure(d, code),
      }),
    );
    const sources = sourceList(r.citations);
    if (sources.length) {
      current.box.append(
        el(d, 'div', { class: 'sources' }, [
          el(d, 'span', { class: 'muted' }, ['出典 ']),
          ...sources.flatMap((c) => [citeButton(c), pinButton(c)]),
        ]),
      );
    }
    const notes = [usageText(r.usage), r.stopped ?? ''].filter(Boolean).join(' · ');
    if (notes) current.box.append(el(d, 'div', { class: 'muted small' }, [notes]));
  }

  async function submit() {
    const text = input.value.trim();
    if (!text || busy) return;
    try {
      localStorage.setItem(MODEL_KEY, model.value);
    } catch {
      // 保存できなくても送る
    }
    log.append(el(d, 'div', { class: 'msg user' }, [text]));
    const tools = el(d, 'ul', { class: 'tool-log' });
    const body = el(d, 'div', { class: 'answer' });
    const box = el(d, 'div', { class: 'msg ai' }, [tools, body]);
    log.append(box);
    current = { box, body, tools, raw: '' };
    input.value = '';
    setBusy(true);
    scroll();
    try {
      await invoke('ai_send', { text, model: model.value, editor: editorContext() });
    } catch (e) {
      body.textContent = `送れなかった: ${e?.message ?? e}`;
      setBusy(false);
    }
  }

  listen('ai-event', (ev) => {
    if (!current) return;
    const e = ev.payload;
    if (e.type === 'text') {
      // 応答の途中も Markdown で描く（引用ボタンは応答の終わりに付く）
      current.raw += e.delta;
      current.body.replaceChildren(...renderMarkdown(d, current.raw));
    }
    if (e.type === 'tool_start')
      current.tools.append(
        el(d, 'li', { class: 'running' }, [`▸ ${e.name} ${JSON.stringify(e.arguments)}`]),
      );
    // 送信除外など、利用者に知らせること（AI には送っていない）
    if (e.type === 'notice')
      current.tools.append(el(d, 'li', { class: 'notice' }, [`🔒 ${e.text}`]));
    if (e.type === 'tool_end') {
      // 実行中の行に結果を書く（間に知らせの行が入ることがあるので、最後の行とは限らない）
      const li = [...current.tools.querySelectorAll('li.running')].pop();
      if (li) {
        li.className = e.ok ? 'ok' : 'ng';
        li.append(el(d, 'span', { class: 'muted' }, [` → ${e.summary}`]));
      }
    }
    scroll();
  });
  listen('ai-done', (ev) => {
    if (current) renderAnswer(ev.payload);
    setBusy(false);
    scroll();
  });
  listen('ai-error', (ev) => {
    if (current)
      current.body.append(
        el(d, 'div', { class: 'error' }, [`失敗: ${ev.payload?.code} — ${ev.payload?.message}`]),
      );
    setBusy(false);
  });

  send.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      submit();
    }
  });
  reset.addEventListener('click', async () => {
    try {
      await invoke('ai_reset');
      log.replaceChildren();
      await refresh();
    } catch (e) {
      status(`${e?.message ?? e}`, true);
    }
  });

  refresh();
  return { focus: () => input.focus(), refresh };
}
