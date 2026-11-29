// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { checkUpdate } from '../features/update.js';

const info = (over = {}) => ({
  current: '0.1.4',
  version: '0.1.5',
  notes: '## 変更\n- **Ctrl+P**',
  can_install: true,
  release_page: 'https://github.com/dobachi/megane/releases/latest',
  ...over,
});

beforeEach(() => {
  document.body.innerHTML = '<button id="update" hidden></button>';
});

describe('checkUpdate', () => {
  it('起動時（quiet）は、新しい版があればヘッダーのボタンだけ出す', async () => {
    const msgs = [];
    const r = await checkUpdate({
      invoke: async () => info(),
      status: (m) => msgs.push(m),
      quiet: true,
    });
    expect(r.version).toBe('0.1.5');
    const b = document.getElementById('update');
    expect(b.hidden).toBe(false);
    expect(b.textContent).toBe('新しい版 v0.1.5');
    expect(document.querySelector('.dialog.update')).toBeNull();
    expect(msgs).toEqual([]);
  });

  it('起動時の失敗（オフラインなど）は黙る。手動では知らせる', async () => {
    const msgs = [];
    const fail = async () => {
      throw new Error('offline');
    };
    expect(
      await checkUpdate({ invoke: fail, status: (m) => msgs.push(m), quiet: true }),
    ).toBeNull();
    expect(msgs).toEqual([]);
    await checkUpdate({ invoke: fail, status: (m) => msgs.push(m) });
    expect(msgs[0]).toContain('offline');
  });

  it('手動で確かめると窓を開く。説明は Markdown で、入れられるなら「更新して再起動」', async () => {
    await checkUpdate({ invoke: async () => info(), status: () => {} });
    const dlg = document.querySelector('.dialog.update');
    expect(dlg.querySelector('.md-h2').textContent).toBe('変更');
    expect(dlg.querySelector('strong').textContent).toBe('Ctrl+P');
    expect(dlg.querySelector('button.primary').textContent).toBe('更新して再起動');
  });

  it('入れられない環境（WSL の deb など）では、リリースページへ案内する', async () => {
    await checkUpdate({ invoke: async () => info({ can_install: false }), status: () => {} });
    const dlg = document.querySelector('.dialog.update');
    expect(dlg.querySelector('button.primary').textContent).toBe('リリースページの URL をコピー');
    expect(dlg.textContent).toContain('https://github.com/dobachi/megane/releases/latest');
  });

  it('最新なら、手動のときだけそう知らせ、ボタンは隠す', async () => {
    const msgs = [];
    await checkUpdate({ invoke: async () => null, status: (m) => msgs.push(m) });
    expect(msgs).toEqual(['最新の版を使っている']);
    expect(document.getElementById('update').hidden).toBe(true);
  });
});
