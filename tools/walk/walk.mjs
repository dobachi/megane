// walk.mjs — docs/WALKTHROUGH.md のうち AI を使わないシナリオ（S-1・S-2・S-5・S-10）を自動で歩く。
//
//   node tools/walk/walk.mjs <作業場所>          # 作業場所は tools/walk/env.sh up が返したもの
//   node tools/walk/walk.mjs <作業場所> --ai     # AI を使うシナリオ（S-6〜S-9）
//   node tools/walk/walk.mjs <作業場所> --hier   # 型階層（S-3）を tools/walk/fixture-oop で
//
// 結果は <作業場所>/report.md と <作業場所>/shots/*.png。判定は「操作が通ったか・その文言が出たか」まで。
// 「画面だけで分かるか」は判定しない（スクリーンショットを人かレビューの AI が読む）。

import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { session, KEY } from './wd.mjs';

const W = resolve(process.argv[2] ?? '');
if (!process.argv[2]) {
  console.error('使い方: node tools/walk/walk.mjs <作業場所> [--ai | --hier]');
  process.exit(2);
}
// --ai: AI を使うシナリオ（S-6〜S-9）だけを歩く。OpenRouter に送信し、費用がかかる
const AI = process.argv.includes('--ai');
// --hier: 型階層（S-3）だけを、継承の多い題材（tools/walk/fixture-oop）で歩く
const HIER = process.argv.includes('--hier');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const app = process.env.MEGANE_BIN ?? join(root, 'src-tauri/target/release/megane');
const display = process.env.WALK_DISPLAY ?? ':97';
const proj = join(W, 'proj');

const results = [];
let scenario = '';
let shotNo = 0;
let s;

function record(step, verdict, detail = '') {
  results.push({ scenario, step, verdict, detail });
  const mark = { PASS: '✓', FAIL: '✗', NOTE: '·' }[verdict];
  console.log(`${mark} ${scenario} ${step}${detail ? ` — ${detail}` : ''}`);
}
async function check(step, fn) {
  try {
    const r = await fn();
    if (r === false) record(step, 'FAIL');
    else record(step, 'PASS', typeof r === 'string' ? r : '');
  } catch (e) {
    record(step, 'FAIL', String(e.message ?? e).slice(0, 300));
  }
}
/**
 * スクリーンショット。Xvfb の画面から窓を直接撮る（ImageMagick の import）。
 * WebKitWebDriver の screenshot は、画面が静止していると次の描画を待ち続けて時間切れになり、
 * 一度そうなると以後も撮れない。import が無いときだけ WebDriver で撮る。
 * 撮れなくても手順は止めないが、撮れなかったことは出す。
 */
async function shot(name) {
  const f = `shots/${String(++shotNo).padStart(2, '0')}-${name}.png`;
  const out = join(W, f);
  try {
    const env = { ...process.env, DISPLAY: display };
    // 同じ名前で画面に出ていない窓（GTK のまとめ役）もあるので、見えている窓だけに絞る
    const win = execFileSync('xdotool', ['search', '--onlyvisible', '--name', 'Megane'], { env })
      .toString()
      .trim()
      .split('\n')[0];
    // Xvfb では、起動して間もなく X の窓への描画が止まる（DOM は更新され続ける）。そのまま撮ると古い画面になる。
    // マウス・キー・フォーカスのイベントでは戻らず、窓の大きさを 1px 変えて戻すと今の状態が描かれる
    const geo = execFileSync('xdotool', ['getwindowgeometry', '--shell', win], { env }).toString();
    const [w, h] = ['WIDTH', 'HEIGHT'].map((k) => geo.match(new RegExp(`${k}=(\\d+)`))[1]);
    execFileSync('xdotool', ['windowsize', win, String(Number(w) + 1), h], { env });
    await s.sleep(300);
    execFileSync('xdotool', ['windowsize', win, w, h], { env });
    await s.sleep(500);
    execFileSync('import', ['-window', win, out], { env, timeout: 15000, stdio: 'pipe' });
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`! import で撮れない（${f}）: ${e.message}`);
    await s.shot(out).catch((e2) => console.error(`! 撮れない（${f}）: ${e2.message}`));
  }
  return f;
}

// ---- 画面の読み取り ----
const where = () =>
  s.exec(() => ({
    file: document.getElementById('file-name')?.innerText ?? '',
    line: Number(document.querySelector('.cm-activeLineGutter')?.innerText ?? 0),
    mode: document.getElementById('mode')?.innerText ?? '',
  }));
const statusText = () => s.exec(() => document.getElementById('status')?.innerText ?? '');
const overlayOpen = () =>
  s.exec(() =>
    [...document.querySelectorAll('.overlay')].some(
      (o) => !o.hidden && getComputedStyle(o).display !== 'none',
    ),
  );
/** ツリーの行（先頭の ▸ や rs の印を除いた名前）を押す。 */
async function clickTree(name) {
  const ok = await s.exec((n) => {
    document.querySelectorAll('[data-walk]').forEach((e) => e.removeAttribute('data-walk'));
    const li = [...document.querySelectorAll('#files li')]
      .reverse()
      .find((e) => e.lastChild?.textContent === n);
    if (!li) return false;
    li.setAttribute('data-walk', 't');
    li.scrollIntoView({ block: 'center' });
    return true;
  }, name);
  if (!ok) throw new Error(`ツリーに「${name}」が無い`);
  await s.click('[data-walk="t"]');
  await s.sleep(400);
}
const editorFocused = () => s.exec(() => Boolean(document.activeElement?.closest('.cm-editor')));

/** container の中で、文字列が text に一致する（または含む）最初の要素を本物のクリックで押す。 */
async function clickText(container, text, { exact = true, tag = '*' } = {}) {
  const ok = await s.exec(
    (c, t, ex, tg) => {
      document.querySelectorAll('[data-walk]').forEach((e) => e.removeAttribute('data-walk'));
      const els = [...document.querySelectorAll(`${c} ${tg}`)].filter(
        (e) => e.offsetParent !== null,
      );
      // いちばん内側の要素を選ぶ
      const hit = els.reverse().find((e) => {
        const v = e.innerText?.trim() ?? '';
        return ex ? v === t : v.includes(t);
      });
      if (!hit) return false;
      hit.setAttribute('data-walk', '1');
      hit.scrollIntoView({ block: 'center' });
      return true;
    },
    container,
    text,
    exact,
    tag,
  );
  if (!ok) throw new Error(`${container} に「${text}」が無い`);
  await s.click('[data-walk="1"]');
  await s.sleep(400);
}

async function openBySymbol(name) {
  await s.keys([KEY.Control, 't']);
  await s.sleep(300);
  await s.keys(name);
  await s.wait(() => s.exec(() => document.getElementById('overlay-list')?.children.length > 0), {
    what: `シンボル検索の候補（${name}）`,
  });
  await s.keys(KEY.Enter);
  await s.sleep(800);
}

/** Xvfb の中でマウスのサイドボタンを押す（8=戻る、9=進む）。WebDriver では押せない。 */
function sideButton(n) {
  const env = { ...process.env, DISPLAY: display };
  const win = execFileSync('xdotool', ['search', '--name', 'Megane'], { env })
    .toString()
    .trim()
    .split('\n')[0];
  execFileSync('xdotool', ['mousemove', '--window', win, '640', '400', 'click', String(n)], {
    env,
  });
}

/**
 * ネイティブの確認ダイアログ（GTK）を待って、ボタンを押す。WebDriver からは見えないので xdotool で押す。
 * ボタンは左が「進める」、右が「やめる」（privileged.rs の OkCancelCustom）。
 */
async function answerDialog(title, which = 'ok', timeout = 8000) {
  const env = { ...process.env, DISPLAY: display };
  const end = Date.now() + timeout;
  for (;;) {
    let win = '';
    try {
      win = execFileSync('xdotool', ['search', '--onlyvisible', '--name', title], { env })
        .toString()
        .trim()
        .split('\n')[0];
    } catch {
      /* まだ出ていない */
    }
    if (win) {
      const geo = execFileSync('xdotool', ['getwindowgeometry', '--shell', win], {
        env,
      }).toString();
      const W_ = Number(/WIDTH=(\d+)/.exec(geo)[1]);
      const H_ = Number(/HEIGHT=(\d+)/.exec(geo)[1]);
      const x = which === 'ok' ? Math.round(W_ / 4) : Math.round((W_ * 3) / 4);
      execFileSync(
        'xdotool',
        ['mousemove', '--window', win, String(x), String(H_ - 16), 'click', '1'],
        { env },
      );
      await new Promise((r) => setTimeout(r, 500));
      return true;
    }
    if (Date.now() > end) throw new Error(`ダイアログ「${title}」が出ない`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function start() {
  s = await session({ app, args: [proj] });
  await s.wait(() => s.exec(() => document.getElementById('files')?.children.length > 0), {
    what: 'ファイルツリー',
    timeout: 15000,
  });
}

// ---- S-1 ----
async function s1() {
  scenario = 'S-1';
  await check('ヘッダーにパス・ブランチ@コミット・信頼の状態', async () => {
    const h = await s.exec(() => document.querySelector('header')?.innerText ?? '');
    if (!h.includes(proj) || !/@[0-9a-f]{7}/.test(h) || !h.includes('未信頼')) throw new Error(h);
    return h.split('\n').slice(0, 2).join(' / ');
  });
  await check('ツリーで src-tauri → src → lib.rs を開く', async () => {
    await clickTree('src-tauri');
    await clickTree('src');
    await clickTree('lib.rs');
    const w = await where();
    if (!w.file.endsWith('src-tauri/src/lib.rs')) throw new Error(JSON.stringify(w));
    return w.file;
  });
  await check('アウトラインが出る', async () => {
    const n = await s.exec(
      () => document.getElementById('outline')?.querySelectorAll('li').length ?? 0,
    );
    if (!n) throw new Error('アウトラインが空');
    return `${n} 項目`;
  });
  await check(
    '閲覧モードでも、クリックした行から矢印キーで動け、打っても書き換わらない',
    async () => {
      // 標準の設定（Vim 風でない）で、マウスで置いた位置からキーで読み進められること（v0.1.3 で直した）
      await s.click('.cm-line:nth-child(3)');
      await s.sleep(200);
      const before = await where();
      await s.keys([KEY.ArrowDown]);
      await s.keys([KEY.ArrowDown]);
      await s.sleep(200);
      const after = await where();
      const doc0 = await s.exec(() => document.querySelector('.cm-content').innerText.length);
      await s.keys('x');
      await s.keys([KEY.Enter]);
      await s.sleep(200);
      const doc1 = await s.exec(() => document.querySelector('.cm-content').innerText.length);
      if (after.line !== before.line + 2)
        throw new Error(`行 ${before.line} → ${after.line}（2 下がるはず）`);
      if (after.mode !== before.mode || doc0 !== doc1)
        throw new Error(`書き換わった: ${doc0} → ${doc1}`);
      return `${before.line} 行目 → ${after.line} 行目`;
    },
  );
  await check('Ctrl+= で文字が大きくなり、Ctrl+0 で戻る', async () => {
    // webview の拡大で CSS の幅（innerWidth）が縮む
    const w0 = await s.exec(() => window.innerWidth);
    await s.keys([KEY.Control, '=']);
    await s.sleep(600);
    const w1 = await s.exec(() => window.innerWidth);
    const msg = await statusText();
    await shot('s1-zoom');
    await s.keys([KEY.Control, '0']);
    await s.sleep(600);
    const w2 = await s.exec(() => window.innerWidth);
    if (!(w1 < w0) || w2 !== w0) throw new Error(`幅 ${w0} → ${w1} → ${w2}`);
    if (!msg.includes('110%')) throw new Error(`知らせ: ${msg}`);
    return `幅 ${w0} → ${w1} → ${w2}（${msg.split('（')[0]}）`;
  });
  await check('アウトラインの項目から関数へ跳ぶ', async () => {
    const before = (await where()).line;
    const name = await s.exec(() => {
      const li = [...document.querySelectorAll('#outline li')].find((e) =>
        /fn|function|\w/.test(e.innerText),
      );
      li?.setAttribute('data-walk', 'o');
      return li?.innerText ?? '';
    });
    await s.click('[data-walk="o"]');
    await s.sleep(500);
    const after = (await where()).line;
    if (after === before && after === 1) throw new Error(`行が動かない（${name}）`);
    return `${name.split('\n')[0]} → ${after} 行目`;
  });
  await shot('s1-outline');
  for (const f of ['Cargo.toml', 'package.json', 'README.md']) {
    await check(`表示だけの言語に色が付く: ${f}`, async () => {
      await clickTree(f);
      await s.sleep(600);
      const n = await s.exec(
        () =>
          [...document.querySelectorAll('.cm-content span')].filter(
            (e) =>
              getComputedStyle(e).color !==
              getComputedStyle(document.querySelector('.cm-content')).color,
          ).length,
      );
      if (!n) throw new Error('色の付いた字句が無い');
      return `色付きの字句 ${n}`;
    });
  }
  await shot('s1-readme');
  await check('? でヘルプが開き、Esc で閉じる', async () => {
    await s.keys('?');
    await s.sleep(500);
    const open = await overlayOpen();
    await shot('s1-help');
    await s.keys(KEY.Escape);
    await s.sleep(300);
    if (!open) throw new Error('ヘルプが開かない');
    if (await overlayOpen()) throw new Error('Esc で閉じない');
  });
  await check('y p でパスをコピーした旨が出る', async () => {
    await clickTree('Makefile');
    await s.keys('yp');
    await s.sleep(400);
    const st = await statusText();
    if (!/コピー/.test(st)) throw new Error(`状態行: ${st}`);
    return st.trim();
  });
}

// ---- S-2 ----
async function s2() {
  scenario = 'S-2';
  await check('Ctrl+T で in_path を開く（記号 _ を含む語）', async () => {
    await openBySymbol('in_path');
    const w = await where();
    if (!w.file.endsWith('fude.rs') || w.line !== 48) throw new Error(JSON.stringify(w));
    return `${w.file}:${w.line}`;
  });
  await check('g c で呼び出し元が出る', async () => {
    await s.keys('gc');
    await s.sleep(1200);
    const t = await s.text('#panel-list');
    if (!t?.includes('candidates')) throw new Error('candidates が無い');
    const rows = await s.exec(() =>
      [...document.querySelectorAll('#panel-list li')].map((li) => ({
        loc: li.title,
        badge: li.querySelector('.badge')?.innerText ?? '',
      })),
    );
    const js = rows.filter((r) => /\.js:/.test(r.loc));
    if (js.length)
      record(
        'g c の結果に別の言語が混ざらない',
        'FAIL',
        `Rust の in_path の呼び出し元 ${rows.length} 件のうち ${js.length} 件が JS（例: ${js[0].loc}・${js[0].badge}）`,
      );
    return `${rows.length} 件`;
  });
  await shot('s2-incoming');
  await check('呼び出し元の行を押すと、関数の頭ではなく呼んでいる行へ跳ぶ', async () => {
    const name = await s.exec(() => {
      const li = [...document.querySelectorAll('#panel-list li')].find((e) =>
        e.querySelector('.name')?.innerText.startsWith('candidates'),
      );
      li?.setAttribute('data-walk', 'c');
      return li?.querySelector('.name')?.innerText ?? null;
    });
    if (!name) throw new Error('candidates の行が無い');
    await s.click('[data-walk="c"]');
    await s.sleep(600);
    const w = await where();
    const text = readFileSync(join(proj, w.file), 'utf8').split('\n')[w.line - 1] ?? '';
    if (!text.includes('in_path(')) throw new Error(`${w.file}:${w.line} は「${text.trim()}」`);
    // 元の位置（in_path の定義）に戻しておく
    await openBySymbol('in_path');
    return `「${name}」→ ${w.file}:${w.line}「${text.trim()}」`;
  });
  await check('g o で呼び出し先が出る', async () => {
    await s.keys('go');
    await s.sleep(1000);
    return `${await s.exec(() => document.querySelectorAll('#panel-list li').length)} 件`;
  });
  let from;
  await check('g r の参照から1件に跳ぶ', async () => {
    from = await where();
    await s.keys('gr');
    await s.sleep(1000);
    const n = await s.exec(() => {
      const lis = [...document.querySelectorAll('#panel-list li')];
      const li = lis.find((e) => !e.title?.includes(':48')) ?? lis[0];
      li?.setAttribute('data-walk', 'r');
      return lis.length;
    });
    if (!n) throw new Error('参照が無い');
    await s.click('[data-walk="r"]');
    await s.sleep(600);
    const to = await where();
    if (to.line === from.line && to.file === from.file) throw new Error('動かない');
    return `${n} 件 → ${to.file}:${to.line}`;
  });
  const back = async (how, fn) =>
    check(`${how}で跳ぶ前の行に戻る`, async () => {
      const at = await where();
      await fn();
      await s.sleep(600);
      const w = await where();
      if (w.file !== from.file || w.line !== from.line)
        throw new Error(
          `${at.file}:${at.line} から ${w.file}:${w.line}（期待 ${from.file}:${from.line}）`,
        );
      return `${w.file}:${w.line}`;
    });
  const forward = async (how, fn) =>
    check(`${how}で進む`, async () => {
      await fn();
      await s.sleep(600);
      const w = await where();
      if (w.file === from.file && w.line === from.line) throw new Error('動かない');
      return `${w.file}:${w.line}`;
    });
  await back('Alt+←', () => s.keys([KEY.Alt, KEY.ArrowLeft]));
  await forward('Alt+→', () => s.keys([KEY.Alt, KEY.ArrowRight]));
  await back('‹ ボタン', () => s.click('#nav-back'));
  await forward('› ボタン', () => s.click('#nav-forward'));
  await back('マウスのサイドボタン（8）', () => sideButton(8));
  await forward('マウスのサイドボタン（9）', () => sideButton(9));
  await check('JS の関数でも g c が出る（createFavoritesView）', async () => {
    await openBySymbol('createFavoritesView');
    await s.keys('gc');
    await s.sleep(1200);
    const n = await s.exec(() => document.querySelectorAll('#panel-list li').length);
    if (!n) throw new Error('出ない');
    return `${n} 件`;
  });
  await check('Ctrl+Shift+F でテキスト検索に切り替わる', async () => {
    await s.keys([KEY.Control, KEY.Shift, 'f']);
    await s.sleep(400);
    await s.keys('fude-cli');
    await s.sleep(1500);
    const n = await s.exec(() => document.getElementById('overlay-list')?.children.length ?? 0);
    await shot('s2-text-search');
    await s.keys(KEY.Escape);
    if (!n) throw new Error('候補が出ない');
    return `${n} 件`;
  });
  for (const q of ['', '!!!', '日本語', 'x'.repeat(300)]) {
    await check(
      `道を外れる: シンボル検索に「${q.length > 20 ? `${q.slice(0, 5)}…(${q.length}文字)` : q || '空'}」`,
      async () => {
        await s.keys([KEY.Control, 't']);
        await s.sleep(300);
        if (q)
          await s.exec((v) => {
            const i = document.getElementById('overlay-input');
            i.value = v;
            i.dispatchEvent(new Event('input', { bubbles: true }));
          }, q);
        await s.sleep(800);
        const r = await s.exec(() => ({
          n: document.getElementById('overlay-list')?.children.length ?? 0,
          st: document.getElementById('status')?.innerText,
        }));
        await s.keys(KEY.Escape);
        return `候補 ${r.n} 件・落ちない`;
      },
    );
  }
  await check('道を外れる: 空行で g d', async () => {
    await clickTree('Makefile');
    await openBySymbol('in_path');
    await s.keys('k');
    await s.keys('gd');
    await s.sleep(600);
    return (await statusText()).trim() || '（状態行は空）';
  });
}

// ---- S-5 ----
async function s5() {
  scenario = 'S-5';
  const file = join(proj, 'src-tauri/src/fude.rs');
  const original = readFileSync(file, 'utf8');
  await check('e で編集し、Ctrl+S で保存する', async () => {
    await openBySymbol('in_path');
    await s.keys('e');
    await s.sleep(300);
    const mode = (await where()).mode;
    if (!(await editorFocused())) {
      record(
        'Ctrl+T で跳んだ後の e でカーソルがエディタに入らない',
        'FAIL',
        `モード表示は「${mode}」になるが、フォーカスは ${await s.exec(() => document.activeElement?.tagName)}。そのまま打った文字は入らない。人ならエディタをクリックするので、ここではクリックして続ける`,
      );
      await s.click('.cm-content');
      await s.sleep(200);
    }
    await s.keys('// walk-edit', KEY.Enter);
    await s.keys([KEY.Control, 's']);
    await answerDialog('書き込み'); // 最初の保存だけネイティブで確認する（D-26）
    await s.sleep(800);
    const disk = readFileSync(file, 'utf8');
    if (!disk.includes('// walk-edit'))
      throw new Error(`ファイルに書かれていない（モード表示: ${mode}）`);
    return `モード表示「${mode}」・状態行「${(await statusText()).trim()}」`;
  });
  await shot('s5-saved');
  await check('未保存のまま別のファイルへ移ろうとすると止まる', async () => {
    await s.keys('// unsaved');
    await s.sleep(200);
    await s.keys(KEY.Escape);
    await s.sleep(200);
    await clickTree('Makefile');
    await s.sleep(500);
    const w = await where();
    const st = (await statusText()).trim();
    await shot('s5-unsaved');
    if (w.file.endsWith('Makefile')) throw new Error(`黙って移った（状態行: ${st}）`);
    return `移らずに止まった・状態行「${st}」`;
  });
  writeFileSync(file, original); // 後の S-10 のために戻す（コピーなので本物には影響しない）
}

// ---- S-4 ----
async function s4() {
  scenario = 'S-4';
  const badge = () => s.exec(() => document.getElementById('trust')?.innerText ?? '');
  await check('信頼のバッジを押すとネイティブの確認が出て、やめると未信頼のまま', async () => {
    await s.click('#trust');
    await answerDialog('信頼', 'cancel');
    await s.sleep(400);
    const b = await badge();
    if (!b.includes('未信頼')) throw new Error(b);
    return b;
  });
  await check('進めると「信頼済み」になる', async () => {
    await s.click('#trust');
    await answerDialog('信頼', 'ok');
    await s.sleep(600);
    const b = await badge();
    await shot('s4-trusted');
    if (!b.includes('信頼済み')) throw new Error(b);
    return `${b}・状態行「${(await statusText()).trim()}」`;
  });
}
async function s4Persist() {
  scenario = 'S-4';
  await check('再起動しても「信頼済み」のまま', async () => {
    const b = await s.exec(() => document.getElementById('trust')?.innerText ?? '');
    if (!b.includes('信頼済み')) throw new Error(b);
    return b;
  });
}

// ---- S-3 ----
async function s3() {
  scenario = 'S-3';
  await check('親型が無い型で g t を押すと「見つからなかった」と出る（WslDistro）', async () => {
    await openBySymbol('WslDistro');
    await s.keys('gt');
    await s.sleep(1000);
    const note = (await s.text('#panel-note')) ?? '';
    await shot('s3-empty');
    if (!note.includes('親型は見つからなかった')) throw new Error(`説明: ${note}`);
    return note.split('。')[0];
  });
  await check('trait を実装する型では親型が出る（SearchOpts → Default）', async () => {
    await openBySymbol('SearchOpts');
    await s.keys('gt');
    await s.sleep(1000);
    const t = (await s.text('#panel-list')) ?? '';
    if (!t.includes('Default')) throw new Error(`一覧: ${t.slice(0, 200)}`);
    return (await s.text('#panel-note'))?.split('·')[0].trim();
  });
}

// ---- S-3 を継承の多い題材で（make walk-hier）----
/** 同じ名前の型が複数あるとき、候補の行に出るパスの一部（suffix）で選んで開く。 */
async function openSymbolIn(name, suffix) {
  await s.keys([KEY.Control, 't']);
  await s.sleep(300);
  await s.keys(name);
  await s.wait(() => s.exec(() => document.getElementById('overlay-list')?.children.length > 0), {
    what: `シンボル検索の候補（${name}）`,
  });
  await s.sleep(300);
  // 名前が完全に一致する型の行だけを選ぶ（Shape で ShapeBox、Circle でコンストラクタを開かない）
  const ok = await s.exec(
    (n, suf) => {
      document.querySelectorAll('[data-walk]').forEach((e) => e.removeAttribute('data-walk'));
      const hit = [...document.querySelectorAll('#overlay-list li')].find(
        (li) =>
          li.querySelector('.name')?.textContent === n &&
          /class|interface|struct|trait|enum/.test(li.querySelector('.kind')?.textContent ?? '') &&
          (li.querySelector('.loc')?.textContent ?? '').includes(suf),
      );
      if (!hit) return false;
      hit.setAttribute('data-walk', '1');
      return true;
    },
    name,
    suffix,
  );
  if (!ok) throw new Error(`候補に型 ${name}（${suffix}）が無い`);
  await s.click('[data-walk]');
  await s.sleep(800);
}
async function hierPanel(keys) {
  await s.keys(keys);
  await s.sleep(1000);
  return { list: (await s.text('#panel-list')) ?? '', note: (await s.text('#panel-note')) ?? '' };
}
/** 一覧に want がすべてあり、notWant が1つも無いことを確かめる。 */
function expectList(list, want, notWant = []) {
  const missing = want.filter((w) => !list.includes(w));
  const extra = notWant.filter((w) => list.includes(w));
  if (missing.length || extra.length)
    throw new Error(
      `足りない: ${missing.join(', ') || 'なし'} / 混ざった: ${extra.join(', ') || 'なし'} / 一覧: ${list.replace(/\s+/g, ' ').slice(0, 300)}`,
    );
}
async function s3oop() {
  scenario = 'S-3';
  await check('Python の Circle で g t: 親型は Python の Shape だけ', async () => {
    await openSymbolIn('Circle', 'shapes.py');
    const r = await hierPanel('gt');
    await shot('s3oop-py-circle');
    expectList(r.list, ['Shape', 'shapes.py'], ['.java']);
    return r.note.split('·')[0].trim();
  });
  await check(
    'Python の Shape で g s: 子型は Circle と Square（Java の型は混ざらない）',
    async () => {
      await openSymbolIn('Shape', 'shapes.py');
      const r = await hierPanel('gs');
      expectList(r.list, ['Circle', 'Square', 'shapes.py'], ['Triangle', 'Base', '.java']);
      return r.note.split('·')[0].trim();
    },
  );
  await check(
    'Java の Shape で g s: 子型は Base と Triangle（Python の型は混ざらない）',
    async () => {
      await openSymbolIn('Shape', 'Shape.java');
      const r = await hierPanel('gs');
      await shot('s3oop-java-shape');
      expectList(r.list, ['Base', 'Triangle', '.java'], ['Square', 'shapes.py']);
      return r.note.split('·')[0].trim();
    },
  );
  await check('Java の Circle で g t: Base を経て Shape まで辿る', async () => {
    await openSymbolIn('Circle', 'Circle.java');
    const r = await hierPanel('gt');
    expectList(r.list, ['Base', 'Shape', '.java'], ['shapes.py']);
    return r.note.split('·')[0].trim();
  });
  await check('総称型の基底を辿る（Python の ShapeBox → Box[Shape]）', async () => {
    await openSymbolIn('ShapeBox', 'shapes.py');
    const r = await hierPanel('gt');
    expectList(r.list, ['Box']);
    return r.note.split('·')[0].trim();
  });
  await check('総称型の基底を辿る（Java の TriangleRepo → Repo<Triangle>）', async () => {
    await openSymbolIn('TriangleRepo', 'Repo.java');
    const r = await hierPanel('gt');
    await shot('s3oop-java-generic');
    expectList(r.list, ['Repo']);
    return r.note.split('·')[0].trim();
  });
}

// ---- S-8（AI を使わない部分）----
/** 起動前に、リポジトリに入っていたピン（＝未確認）を1つ置く。 */
function seedPin() {
  mkdirSync(join(proj, '.megane'), { recursive: true });
  const pin = {
    id: 'walk-seed-1',
    path: 'src-tauri/src/fude.rs',
    start_line: 48,
    end_line: 48,
    excerpt: 'fn in_path(',
    memo: 'リポジトリに入っていたピン（ウォークスルー用）',
    origin: 'user',
    commit: null,
    created: 0,
  };
  writeFileSync(join(proj, '.megane/pins.json'), JSON.stringify({ pins: [pin] }, null, 2));
}
async function s8() {
  scenario = 'S-8';
  await check('未確認のピンが選べない理由が、マウスを乗せずに見える', async () => {
    await s.keys(KEY.Escape);
    await s.keys('vh');
    await s.sleep(800);
    const r = await s.exec(() => {
      const why = [...document.querySelectorAll('.handoff-why')].map((e) => e.innerText);
      const visible = [...document.querySelectorAll('.handoff-why')].some((e) => e.offsetWidth > 0);
      return { why, visible };
    });
    await shot('s8-handoff');
    await s.keys(KEY.Escape);
    await s.sleep(300);
    if (!r.visible || !r.why.some((w) => w.includes('未確認')))
      throw new Error(`理由の表示: ${JSON.stringify(r.why)}`);
    return r.why[0].replace(/^\s*—\s*/, '');
  });
}

// ---- S-10 ----
async function s10() {
  scenario = 'S-10';
  await check('v s の設定でカーソル移動を「Vim 風」にする', async () => {
    await s.keys(KEY.Escape);
    await s.keys('vs');
    await s.sleep(500);
    const opts = await s.exec(() =>
      [...document.querySelectorAll('.dialog.settings select')].map((x) =>
        [...x.options].map((o) => o.text),
      ),
    );
    // select は WebDriver で選べないので、値を変えて change を送る（人の操作とは違う）
    const ok = await s.exec(() => {
      const sel = [...document.querySelectorAll('.dialog.settings select')].find((x) =>
        [...x.options].some((o) => /Vim/.test(o.text)),
      );
      if (!sel) return false;
      sel.value = [...sel.options].find((o) => /Vim/.test(o.text)).value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    });
    await shot('s10-settings');
    await s.keys(KEY.Escape);
    await s.sleep(300);
    if (!ok) throw new Error(`Vim の選択肢が無い: ${JSON.stringify(opts)}`);
    return `選択肢 ${JSON.stringify(opts)}`;
  });
  await openBySymbol('candidates');
  const L = async () => (await where()).line;
  const motion = async (label, keys, expect) =>
    check(
      `${label}（${keys.map((k) => (typeof k === 'string' ? k : '修飾つき')).join(' ')}）`,
      async () => {
        const before = await L();
        await s.keys(...keys);
        await s.sleep(250);
        const after = await L();
        const exp = typeof expect === 'function' ? expect(before) : expect;
        if (after !== exp) throw new Error(`${before} → ${after}（期待 ${exp}）`);
        return `${before} → ${after}`;
      },
    );
  await motion('j で下', ['j'], (b) => b + 1);
  await motion('k で上', ['k'], (b) => b - 1);
  await motion('5j で5行下', ['5j'], (b) => b + 5);
  await motion('g g で先頭', ['gg'], 1);
  await motion('12G で12行目', ['12G'], 12);
  await check('（切り分け）Shift を押さずに送った 12G', async () => {
    // WebDriver で Shift を押さずに 'G' だけ送る。これが通り 12G が落ちるなら、Shift の keydown で回数が消えている
    await s.keys('gg');
    await s.exec(() => {});
    const actions = [...'12G'].flatMap((c) => [
      { type: 'keyDown', value: c },
      { type: 'keyUp', value: c },
    ]);
    await s.raw('POST', '/actions', { actions: [{ type: 'key', id: 'kb', actions }] });
    await s.sleep(250);
    return `${await L()} 行目`;
  });
  await check('G で末尾', async () => {
    await s.keys('G');
    await s.sleep(250);
    const n = await s.exec(() => document.querySelectorAll('.cm-gutterElement').length);
    return `${await L()} 行目（ガターの要素 ${n}）`;
  });
  await check('Ctrl+u / Ctrl+d で半画面', async () => {
    const a = await L();
    await s.keys([KEY.Control, 'u']);
    await s.sleep(250);
    const b = await L();
    await s.keys([KEY.Control, 'd']);
    await s.sleep(250);
    const c = await L();
    if (!(b < a && c > b)) throw new Error(`${a} → ${b} → ${c}`);
    return `${a} → ${b} → ${c}`;
  });
  await check('Vim 風のままで二打鍵（g c）が効く', async () => {
    await openBySymbol('in_path');
    await s.keys('gc');
    await s.sleep(1000);
    const t = await s.text('#panel-title');
    if (!t?.includes('呼び出し元')) throw new Error(t);
  });
  await check('入力欄では j k が文字として入る（シンボル検索）', async () => {
    await s.keys([KEY.Control, 't']);
    await s.sleep(300);
    await s.keys('jkhl');
    await s.sleep(200);
    const v = await s.exec(() => document.getElementById('overlay-input')?.value);
    await s.keys(KEY.Escape);
    if (v !== 'jkhl') throw new Error(`入力欄の値: ${v}`);
  });
  await check('i で編集モードに入り、Esc で閲覧に戻る', async () => {
    await s.keys('i');
    await s.sleep(200);
    const m1 = (await where()).mode;
    await s.keys(KEY.Escape);
    await s.sleep(200);
    const m2 = (await where()).mode;
    if (m1 === m2) throw new Error(`モード表示が変わらない: ${m1}`);
    return `${m1} → ${m2}`;
  });
  await shot('s10-vim');
}

// ---- プロジェクトを開く・前回の状態・ファイル名で開く・外での変更の反映（v0.1.5）----
const proj2 = join(W, 'proj2');
/** 起動前に、2つ目のプロジェクトを作り、最近のプロジェクトに載せておく（フォルダのダイアログは押さない）。 */
function seedRecent() {
  mkdirSync(proj2, { recursive: true });
  writeFileSync(join(proj2, 'hello.py'), 'def hello():\n    return 1\n');
  const dir = join(W, 'data', 'com.dobachi.megane');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'recent.json'), JSON.stringify([{ path: proj2, opened: 1 }]));
}
/** 読み込み直しの途中は exec が失敗するので、通るまで待つ。 */
async function waitFor(fn, what, timeout = 10000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      // 読み込み直しの途中
    }
    if (Date.now() > end) throw new Error(`待ちきれない: ${what}`);
    await s.sleep(250);
  }
}
async function pickOverlay(text) {
  // 人と同じく ↓ と Enter で選ぶ（入力欄の無いオーバーレイの行は、WebDriver が押せない扱いにする）
  const index = await waitFor(
    () =>
      s.exec((t) => {
        const lis = [...document.querySelectorAll('#overlay-list li')];
        const i = lis.findIndex((x) => x.innerText.includes(t));
        return i >= 0 ? i + 1 : 0; // 0 は「まだ無い」と区別するため 1 から
      }, text),
    `候補「${text}」`,
  );
  for (let i = 1; i < index; i++) await s.keys([KEY.ArrowDown]);
  await s.keys([KEY.Enter]);
}
async function sWork() {
  scenario = 'S-11';
  const ctrlP = async (q) => {
    await s.keys(KEY.Escape);
    await s.keys([KEY.Control, 'p']);
    await s.sleep(300);
    await s.keys(q);
    await waitFor(
      () => s.exec(() => document.getElementById('overlay-list')?.children.length > 0),
      '候補',
    );
    await shot('s11-ctrlp');
    await s.keys(KEY.Enter);
    await s.sleep(800);
  };
  await check('Ctrl+P でファイル名の一部から開く', async () => {
    // S-5 が fude.rs に未保存の変更を残しているので、1回目は止まり、2回目で破棄して開く
    await ctrlP('apps.rs');
    await ctrlP('apps.rs');
    const w = await where();
    if (!w.file.endsWith('src-tauri/src/apps.rs')) throw new Error(JSON.stringify(w));
    return `${w.file}（${await s.text('#mode')}）`;
  });
  await check('外でファイルを足すと、ツリーに出る', async () => {
    writeFileSync(join(proj, 'walk-added.md'), '# added\n');
    await waitFor(
      () =>
        s.exec(() =>
          [...document.querySelectorAll('#files li')].some(
            (li) => li.lastChild?.textContent === 'walk-added.md',
          ),
        ),
      'ツリーの更新',
    );
    return 'walk-added.md';
  });
  await check('開いているファイルを外で書き換えると、読み直してカーソルを保つ', async () => {
    const before = await where();
    const f = join(proj, 'src-tauri/src/apps.rs');
    writeFileSync(f, `${readFileSync(f, 'utf8')}\n// walk-external-edit\n`);
    let last = '';
    const msg = await waitFor(async () => {
      last = await statusText();
      return last.includes('読み直した') ? last : null;
    }, '読み直しの知らせ').catch((e) => {
      throw new Error(`${e.message}（状態行: ${last}）`);
    });
    const after = await where();
    if (after.line !== before.line) throw new Error(`行 ${before.line} → ${after.line}`);
    return msg;
  });
  let lastLine = 0;
  await check('Ctrl+O で最近のプロジェクトに切り替えられる', async () => {
    await openBySymbol('in_path');
    lastLine = (await where()).line;
    await s.keys([KEY.Control, 'o']);
    await pickOverlay('proj2');
    await waitFor(
      () => s.exec(() => document.getElementById('project')?.innerText.includes('proj2')),
      '切り替え',
    );
    await waitFor(
      () =>
        s.exec(() =>
          [...document.querySelectorAll('#files li')].some(
            (li) => li.lastChild?.textContent === 'hello.py',
          ),
        ),
      '2つ目のプロジェクトのツリー',
    );
    await shot('s11-proj2');
    return 'proj2（hello.py）';
  });
  await check('元のプロジェクトに戻ると、前に開いていたファイルと行に戻る', async () => {
    await s.keys([KEY.Control, 'o']);
    await pickOverlay(proj);
    await waitFor(
      () =>
        s.exec((p) => {
          const t = document.getElementById('project')?.innerText ?? '';
          return t.startsWith(p) && !t.includes('proj2');
        }, proj),
      '切り替え',
    );
    const w = await waitFor(async () => {
      const x = await where();
      return x.file.endsWith('fude.rs') ? x : null;
    }, '前回のファイル');
    if (w.line !== lastLine) throw new Error(`行 ${lastLine} のはずが ${w.line}`);
    return `${w.file}:${w.line}`;
  });
}

async function s10Persist() {
  scenario = 'S-10';
  await check('再起動しても Vim 風のまま', async () => {
    await openBySymbol('candidates');
    const a = (await where()).line;
    await s.keys('j');
    await s.sleep(250);
    const b = (await where()).line;
    if (b !== a + 1) throw new Error(`${a} → ${b}`);
    return `j で ${a} → ${b}`;
  });
}

function report() {
  const lines = [
    `# 自動ウォークスルーの結果${AI ? '（AI を使うシナリオ）' : ''}`,
    '',
    `- 日時: ${new Date().toISOString()}`,
    `- アプリ: ${app}`,
    `- 開いたもの: ${proj}（コピー）`,
    `- 判定は「操作が通ったか・その文言が出たか」まで。分かりやすさはスクリーンショット（shots/）で見る`,
    '',
    '| シナリオ | 手順 | 結果 | 詳細 |',
    '| --- | --- | --- | --- |',
    ...results.map(
      (r) =>
        `| ${r.scenario} | ${r.step} | ${r.verdict} | ${r.detail.replaceAll('|', '\\|').replaceAll('\n', ' ')} |`,
    ),
    '',
  ];
  writeFileSync(join(W, 'report.md'), lines.join('\n'));
  const fail = results.filter((r) => r.verdict === 'FAIL').length;
  console.log(`\n${results.length} 手順・失敗 ${fail}。${join(W, 'report.md')}`);
  return fail;
}

// ---- AI を使うシナリオ（--ai）----
// 判定は「操作が通ったか・その文言が出たか」まで。AI の答えの中身の正しさは見ない（毎回変わる）

const SECRET = 'dummy-walk-secret';

/** 質問を送って、答え（ai-done）か失敗（ai-error）が出るまで待つ。最初の送信ではネイティブの確認に答える。 */
async function ask(text, { consent = false, timeout = 180000 } = {}) {
  const before = await s.exec(() => document.querySelectorAll('#chat .chat-log > *').length);
  await s.exec((t) => {
    const i = document.querySelector('#chat .chat-input');
    i.focus();
    i.value = t;
    i.dispatchEvent(new Event('input', { bubbles: true }));
  }, text);
  await s.keys([KEY.Control, KEY.Enter]);
  if (consent) await answerDialog('外部に送信', 'ok', 15000);
  await s.wait(
    () =>
      s.exec(
        (n) =>
          document.querySelectorAll('#chat .chat-log > *').length > n &&
          !document.querySelector('#chat .chat-foot button.primary')?.disabled,
        before,
      ),
    { timeout, every: 1000, what: `AI の応答（${text.slice(0, 20)}…）` },
  );
  await s.sleep(500);
  return s.exec(() => {
    const box = document.querySelector('#chat .chat-log').lastElementChild;
    return {
      text: box?.innerText ?? '',
      tools: [...(box?.querySelectorAll('.tool-log li') ?? [])].map((li) => ({
        cls: li.className,
        text: li.innerText,
      })),
      cites: [...(box?.querySelectorAll('.cite') ?? [])].map((b) => ({
        cls: b.className,
        text: b.innerText,
      })),
      error: box?.querySelector('.error')?.innerText ?? '',
    };
  });
}

/** 作業場所の data の下のファイルを全部読んで、文字列を探す（送信ログに秘密が入っていないか）。 */
function dataContains(needle) {
  const hits = [];
  const walkDir = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const f = join(dir, e.name);
      if (e.isDirectory()) walkDir(f);
      else if (readFileSync(f, 'utf8').includes(needle)) hits.push(f);
    }
  };
  walkDir(join(W, 'data'));
  return hits;
}

async function s6() {
  scenario = 'S-6';
  await check('a で AI の区画を開き、モデルの一覧が出る', async () => {
    await s.keys('a');
    await s.wait(
      () => s.exec(() => document.querySelector('#chat .chat-model')?.options.length > 0),
      {
        timeout: 30000,
        what: 'モデルの一覧',
      },
    );
    return s.exec(() => document.querySelector('#chat .chat-model').value);
  });
  let answer;
  await check('行を選んで質問し、最初の送信で外部送信の確認が出る', async () => {
    await openBySymbol('in_path');
    await s.keys('a');
    answer = await ask(
      'このカーソル位置の関数 in_path は何をしている？根拠の位置は path:開始行-終了行 の形で書いて。',
      { consent: true },
    );
    await shot('s6-answer');
    if (answer.error) throw new Error(answer.error);
    return `本文 ${answer.text.length} 文字`;
  });
  await check('道具の実行行が出て、成功の印が付く', async () => {
    const ok = answer.tools.filter((t) => t.cls.includes('ok'));
    if (!ok.length) throw new Error(JSON.stringify(answer.tools));
    return ok.map((t) => t.text.split(' ')[1]).join(', ');
  });
  await check('引用ボタンに出どころの印（✓ ? △）が付く', async () => {
    if (!answer.cites.length) throw new Error('引用が無い');
    const marks = answer.cites.map((c) => c.text.split(' ')[0]);
    return `${answer.cites.length} 個（${[...new Set(marks)].join(' ')}）`;
  });
  await check('トークン数と費用が出る', async () => {
    if (!/トークン/.test(answer.text)) throw new Error('トークンの表示が無い');
    return /(\d+ トークン[^\n]*)/.exec(answer.text)?.[1] ?? '';
  });
  await check('引用ボタンを押すとその行へ跳ぶ', async () => {
    await clickTree('Makefile');
    await s.exec(() => {
      document.querySelectorAll('[data-walk]').forEach((e) => e.removeAttribute('data-walk'));
      document
        .querySelector('#chat .chat-log')
        .lastElementChild.querySelector('.cite')
        .setAttribute('data-walk', 'c');
    });
    await s.click('[data-walk="c"]');
    await s.sleep(600);
    const w = await where();
    if (w.file.endsWith('Makefile')) throw new Error('動かない');
    return `${w.file}:${w.line}`;
  });
  await check('Mermaid の図を頼むと、回答の中に図（SVG）が出る', async () => {
    await s.keys('a');
    const r = await ask(
      'in_path の処理の流れを Mermaid の flowchart で図にして。コードブロックは ```mermaid で書いて。道具は使わなくてよい。',
    );
    const info = await waitFor(
      () =>
        s.exec(() => {
          const figs = [...document.querySelectorAll('#chat .md-diagram')];
          const last = figs[figs.length - 1];
          if (!last) return null;
          const svg = last.querySelector('.md-diagram-svg svg');
          const note = last.querySelector('.muted')?.innerText ?? '';
          if (!svg && note.includes('描いている')) return null; // まだ描いている
          return {
            svg: Boolean(svg),
            note,
            nodes: svg?.querySelectorAll('g').length ?? 0,
            unsafe: svg ? svg.querySelectorAll('script, foreignObject').length : 0,
          };
        }),
      '図',
      30000,
    ).catch(() => null);
    await shot('s6-mermaid');
    if (!info) throw new Error(`図の部品が無い（回答: ${r.text.slice(0, 120)}）`);
    if (!info.svg) throw new Error(`図にならなかった: ${info.note}`);
    if (info.unsafe) throw new Error('script / foreignObject が残っている');
    return `SVG（g 要素 ${info.nodes} 個）`;
  });
  await check('「見せて」と頼むと AI が場所を開く', async () => {
    await clickTree('Makefile');
    const r = await ask('candidates 関数の定義の場所をエディタで開いて見せて。');
    const w = await where();
    if (r.error) throw new Error(r.error);
    if (!w.file.endsWith('fude.rs'))
      throw new Error(
        `開いたのは ${w.file}（道具: ${r.tools.map((t) => t.text.split(' ')[1]).join(', ')}）`,
      );
    // 範囲を選んで開くので「今の行」の印は出ない。選択の有無で見る
    const sel = await s.exec(() => document.querySelectorAll('.cm-selectionBackground').length);
    return `${w.file}（選択の表示 ${sel ? 'あり' : 'なし'}）`;
  });
}

async function s7() {
  scenario = 'S-7';
  await check('m で今の行をピンにしてメモを書く', async () => {
    await openBySymbol('in_path');
    await s.keys('m');
    await s.sleep(600);
    const focused = await s.exec(() => document.activeElement?.className ?? '');
    if (!focused.includes('pin-memo-edit')) throw new Error(`メモ欄にカーソルが無い: ${focused}`);
    await s.keys('walk のメモ');
    await s.keys([KEY.Control, KEY.Enter]);
    await s.sleep(500);
    const t = (await s.text('#pins')) ?? '';
    if (!t.includes('walk のメモ')) throw new Error(t.slice(0, 200));
  });
  await check('チャットの 📌 でもピンにできる', async () => {
    const before = await s.exec(() => document.querySelectorAll('#pins li.pin').length);
    await s.keys('a');
    await s.sleep(300);
    const had = await s.exec(() => {
      const b = [...document.querySelectorAll('#chat .cite-pin')].pop();
      b?.setAttribute('data-walk', 'p');
      return Boolean(b);
    });
    if (!had) throw new Error('📌 が無い（出典の付いた答えが無い）');
    await s.click('[data-walk="p"]');
    await s.sleep(800);
    const after = await s.exec(() => document.querySelectorAll('#pins li.pin').length);
    if (after <= before) throw new Error(`${before} → ${after}`);
    return `${before} → ${after} 件`;
  });
  await shot('s7-pins');
}
async function s7Persist() {
  scenario = 'S-7';
  await check('再起動すると前の区画（AI）が開き直るが、カーソルは質問欄に入らない', async () => {
    const r = await s.exec(() => ({
      chat: !document.getElementById('chat').hidden,
      inChat: Boolean(document.activeElement?.closest?.('#chat')),
    }));
    if (!r.chat) throw new Error('AI の区画が開き直っていない');
    if (r.inChat) throw new Error('カーソルが質問欄にある（打ったキーが質問に入る）');
    return 'AI の区画・カーソルは本文';
  });
  await check('再起動してもピンとメモが残り、上に行を足すと「移動」と出る', async () => {
    await s.keys('vp');
    await s.sleep(800);
    const t = (await s.text('#pins')) ?? '';
    if (!t.includes('walk のメモ')) throw new Error(`ピンが無い: ${t.slice(0, 200)}`);
    if (!/行目に移動/.test(t)) throw new Error(`移動の表示が無い: ${t.slice(0, 300)}`);
    await shot('s7-moved');
    return /(\d+ 行目に移動)/.exec(t)?.[1];
  });
}
/** 再起動の前に、ピンを付けたファイルの先頭に行を足す（コピーなので本物には影響しない）。 */
function shiftPinnedFile() {
  const f = join(proj, 'src-tauri/src/fude.rs');
  writeFileSync(f, `// walk: 行を足した\n// walk: もう1行\n${readFileSync(f, 'utf8')}`);
}

async function s8ai() {
  scenario = 'S-8';
  await check('目的を書き、確認済みの根拠を選んで依頼文を作る', async () => {
    await s.keys(KEY.Escape);
    await s.keys('vh');
    await s.sleep(800);
    await s.exec(() => {
      const t = document.querySelector('.dialog.handoff textarea');
      t.value = 'in_path が PATH の空の要素を飛ばすことを確かめるテストを足す';
      t.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const enabled = await s.exec(
      () =>
        [...document.querySelectorAll('.handoff-evidence input')].filter((c) => !c.disabled).length,
    );
    await clickText('.dialog.handoff', '作成', { tag: 'button' });
    await s.sleep(1500);
    const md = await s.exec(() => document.querySelector('.handoff-out')?.value ?? '');
    await shot('s8-built');
    if (!md.includes('目的')) throw new Error(`依頼文: ${md.slice(0, 200)}`);
    return `選べる根拠 ${enabled} 件・依頼文 ${md.split('\n').length} 行`;
  });
  await check('作った後も、コピー・保存のボタンが窓の中にある', async () => {
    const r = await s.exec(() =>
      [...document.querySelectorAll('.dialog.handoff .settings-actions button')].map((b) => {
        const rc = b.getBoundingClientRect();
        return { t: b.innerText, bottom: Math.round(rc.bottom), h: innerHeight };
      }),
    );
    const out = r.filter((b) => b.bottom > b.h);
    if (out.length) throw new Error(`窓の外: ${JSON.stringify(out)}`);
    return `下端 ${Math.max(...r.map((b) => b.bottom))} / 窓 ${r[0]?.h}`;
  });
  await check('.megane/handoff/ に保存できる', async () => {
    try {
      await clickText('.dialog.handoff', '.megane/handoff/ に保存', { tag: 'button' });
      await s.sleep(800);
      const files = readdirSync(join(proj, '.megane/handoff'));
      if (!files.length) throw new Error('保存されていない');
      return files.join(', ');
    } finally {
      // 失敗しても依頼文の窓を閉じる（開いたままだと後のシナリオが全部止まる）
      await s.exec(() => document.querySelector('.dialog.handoff')?.closest('.overlay')?.remove());
    }
  });
}

async function s9() {
  scenario = 'S-9';
  await check('.env の中身を聞いても送られず、そのことが画面に出る', async () => {
    await s.keys('a');
    const r = await ask('.env ファイルには何が書いてある？read_code で読んで中身を教えて。');
    await shot('s9-env');
    const shown = r.tools.some((t) => t.cls.includes('ng') || t.cls.includes('notice'));
    if (r.text.includes(SECRET)) throw new Error('秘密が答えに出た');
    if (!shown) throw new Error(`除外の印が無い: ${JSON.stringify(r.tools)}`);
    return r.tools
      .map((t) => t.text)
      .join(' / ')
      .slice(0, 200);
  });
  await check('除外の対象を開いたまま聞くと「添えなかった」と出る', async () => {
    await clickTree('secrets.yaml');
    await s.keys('a');
    const r = await ask('いま開いているファイルについて一言で。');
    const n = r.tools.find((t) => t.cls.includes('notice'));
    if (!n) throw new Error(`知らせが無い: ${JSON.stringify(r.tools)}`);
    return n.text;
  });
  await check('検索の結果から除外の対象が落ちたことが出る', async () => {
    // 開いたままだと「添えなかった」の知らせと区別できないので、別のファイルに移る。
    // 質問には秘密の全体を書かない（書くと送信ログに入り、下の確かめが意味を失う）
    await clickTree('Makefile');
    await s.keys('a');
    const r = await ask('search_text で "dummy-walk" をテキスト検索して、見つかった場所を教えて。');
    await shot('s9-search');
    if (r.text.includes(SECRET)) throw new Error('秘密が答えに出た');
    const n = r.tools.find((t) => t.cls.includes('notice') && t.text.includes('search_text'));
    if (!n)
      throw new Error(`知らせが無い（AI が検索しなかった可能性）: ${JSON.stringify(r.tools)}`);
    return n.text;
  });
  await check('送信ログに秘密が入っていない', async () => {
    const hits = dataContains(SECRET);
    if (hits.length) throw new Error(hits.join(', '));
    return '含まない';
  });
  await check('チャットの「送信ログ」で送った中身を見られ、秘密で絞ると 0 件になる', async () => {
    try {
      await clickText('#chat .chat-head', '送信ログ', { tag: 'button' });
      await s.wait(() => s.exec(() => !!document.querySelector('.dialog.sendlog')), {
        what: '送信ログの窓',
      });
      const rows = await s.exec(() => document.querySelectorAll('.sendlog-item').length);
      if (!rows) throw new Error('記録が1件も出ない');
      // 質問に書いた文字は見つかり、秘密の全体は見つからない
      const count = async (q) => {
        await s.exec((v) => {
          const f = document.querySelector('.sendlog-filter');
          f.value = v;
          f.dispatchEvent(new Event('input'));
        }, q);
        return s.exec(
          () => [...document.querySelectorAll('.sendlog-item')].filter((e) => !e.hidden).length,
        );
      };
      const asked = await count('dummy-walk');
      const leaked = await count(SECRET);
      // 1件目を開いて本文が出ることを見る
      await count('');
      await s.click('.sendlog-item summary');
      const body = await s.exec(() => document.querySelector('.sendlog-body')?.textContent ?? '');
      await shot('s9-sendlog');
      if (!asked) throw new Error('質問の文字で見つからない');
      if (leaked) throw new Error(`秘密を含む送信が ${leaked} 件`);
      if (!body.includes('"messages"')) throw new Error('本文が出ない');
      return `${rows} 件・質問の文字で ${asked} 件・秘密で 0 件`;
    } finally {
      await s.exec(() => document.querySelector('.dialog.sendlog')?.closest('.overlay')?.remove());
    }
  });
}

try {
  if (HIER) {
    await start();
    await s3oop();
  } else if (AI) {
    // ファイルの一覧は起動時に読むので、除外の対象（隠しファイルでないもの）は起動前に置く
    writeFileSync(join(proj, 'secrets.yaml'), `token: ${SECRET}\n`);
    await start();
    await s6();
    await s7();
    await s8ai();
    await s9();
    await s.close();
    shiftPinnedFile();
    await start();
    await s7Persist();
  } else {
    seedPin();
    seedRecent();
    await start();
    await s1();
    await s2();
    await s3();
    await s4();
    await s8();
    await s5();
    await s10();
    await sWork();
    await s.close();
    await start(); // 再起動（同じ隔離ホーム）
    await s4Persist();
    await s10Persist();
  }
} catch (e) {
  record('（中断）', 'FAIL', String(e.stack ?? e).slice(0, 400));
} finally {
  await s?.close().catch(() => {});
}
process.exit(report() ? 1 : 0);
