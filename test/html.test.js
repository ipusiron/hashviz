import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { read, load } from './load.js';

const html = read('index.html');
const { MESSAGES, t } = load('js/messages.js').HashVizMessages;
const { parseVars } = load('js/i18n.js').HashVizI18n;
const C = load('js/hashviz-core.js').HashVizCore;
const SCRIPTS = ['js/app.js', 'js/draw.js', 'js/hashviz-core.js', 'js/messages.js', 'js/i18n.js', 'js/theme.js', 'js/theme-init.js'];
const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const TABS = ['avalanche', 'diffusion', 'viz', 'collision', 'birthday', 'fingerprint', 'glossary'];

// UIの状態遷移にだけ注目する。計算部のテストは core.test.js、描画の確認はブラウザーで行う。
function setupPage(overrides = {}) {
  const element = () => ({
    value: '', hidden: true, options: [], selectedOptions: [], children: [], handlers: {},
    get parentElement() { return this; },
    setAttribute() {}, removeAttribute() {},
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = nodes; },
    addEventListener(event, fn) { this.handlers[event] = fn; },
    fire(event) { return this.handlers[event](); }
  });
  const elements = new Map([...ids].map((id) => [id, element()]));
  const get = (id) => elements.get(id);
  const fields = {
    'bd-algo': 'MD5', 'bd-bits': '8', 'bd-trials': '1', 'df-inputs': '100', 'df-algo': 'ToyHash16', 'fp-mode': 'fp', 'fp-tries': '1000'
  };
  for (const [id, value] of Object.entries(fields)) get(id).value = value;
  vm.runInNewContext(read('js/app.js'), {
    document: { getElementById: get, createElement: element, createTextNode: element, addEventListener() {} },
    window: {}, ResizeObserver: class { observe() {} }, crypto, performance, setTimeout,
    HashVizMessages: { t: (key) => key }, HashVizI18n: { init() {}, applyStaticText() {} }, HashVizTheme: { refresh() {} },
    HashVizDraw: { identicon() {} },
    HashVizCore: {
      ...C, SAMPLES: [{ id: '', sources: [] }], parseInput: () => ({ ok: false, error: 'empty' }),
      birthdaySearch: async () => ({ tries: 1, a: 'a', b: 'b' }), ...overrides
    }
  });
  return get;
}

test('拡散と誕生日の測定条件を変えたら、以前の結果と進捗を解除する', async () => {
  const get = setupPage();
  for (const id of ['df-algo', 'df-rounds', 'df-inputs', 'bd-algo', 'bd-bits', 'bd-trials']) {
    const prefix = id.slice(0, 2);
    await get(prefix + '-run').fire('click');
    assert.equal(get(prefix + '-result').hidden, false, id);
    get(id).fire('change');
    assert.equal(get(prefix + '-result').hidden, true, id);
    assert.equal(get(prefix + '-stats').children.length, 0);
    assert.equal(get(prefix + '-status').children.length, 0);
    assert.equal(get(prefix + '-progress').textContent, '');
  }
});

test('入力Aの変更前に始まった指紋の結果を捨てる。入力Bの変更では保持する', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const get = setupPage({ similarArtSearch: () => promise });
  get('fp-a').value = C.LOSS_FIG19[0];
  await get('fp-a').fire('input');
  const first = get('fp-search').fire('click');
  get('fp-a').value = C.LOSS_FIG19[1];
  await get('fp-a').fire('input');
  resolve({ index: 0, same: 2, digest: new Uint8Array(16) });
  await first;
  assert.equal(get('fp-search-result').hidden, true);
  assert.equal(get('fp-search').disabled, false);
  await get('fp-search').fire('click');
  get('fp-b').value = C.LOSS_FIG19[0];
  await get('fp-b').fire('input');
  assert.equal(get('fp-search-result').hidden, false);
  get('fp-tries').fire('change');
  assert.equal(get('fp-search-result').hidden, true);
});

test('CSP はスクリプト・スタイルを同じ場所のファイルだけに限り、unsafe-inline と外部の通信を許さない', () => {
  const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)[1];
  assert.equal(csp, "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    + "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
  assert.doesNotMatch(html, /X-Content-Type-Options|X-Frame-Options|X-XSS-Protection|frame-ancestors/i);
  assert.equal((html.match(/http-equiv=/g) || []).length, 1);
  assert.match(html, /<meta name="referrer" content="no-referrer">/);
  assert.match(html, /<link rel="icon" href="data:,">/);
  assert.match(html, /<noscript>/);
});

test('外部のスクリプト（CDN）を読まない。HTML に style 属性・インラインのスクリプト・イベントハンドラーがない', () => {
  assert.doesNotMatch(html, /\sstyle=/);
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  const scripts = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.deepEqual(scripts, ['js/theme-init.js', 'js/hashviz-core.js', 'js/messages.js', 'js/i18n.js', 'js/theme.js', 'js/draw.js', 'js/app.js']);
  assert.equal((html.match(/<script/g) || []).length, scripts.length);
  assert.doesNotMatch(html, /cdn\.|jsdelivr|unpkg|three(\.min)?\.js|md5\.min/i);
  for (const a of html.match(/<a [^>]*>/g)) assert.match(a, /target="_blank" rel="noopener noreferrer"/, a);
  // 読み込むファイルはすべてリポジトリーにある（古いファイルを残さない）
  const js = fs.readdirSync(new URL('../js', import.meta.url)).map((f) => `js/${f}`).sort();
  assert.deepEqual(js, [...scripts].sort());
  assert.equal(fs.existsSync(new URL('../data', import.meta.url)), false);
});

test('タブは WAI-ARIA の形（tablist の中はタブだけ、aria-controls の先が実在、最初のタブだけ選択）', () => {
  const nav = html.match(/<nav class="tabs" role="tablist"[\s\S]*?<\/nav>/)[0];
  assert.equal((nav.match(/<button/g) || []).length, TABS.length);
  const tabs = [...nav.matchAll(/role="tab" id="(tab-[a-z]+)" data-tab="([a-z]+)" aria-controls="(panel-[a-z]+)" aria-selected="(true|false)"/g)];
  assert.deepEqual(tabs.map((m) => [m[2], m[4]]), TABS.map((k, i) => [k, i === 0 ? 'true' : 'false']));
  for (const [, id, , panel, selected] of tabs) {
    const tag = html.match(new RegExp(`<section [^>]*id="${panel}"[^>]*>`))[0];
    assert.match(tag, new RegExp(`role="tabpanel" aria-labelledby="${id}"`), panel);
    assert.equal(/\shidden/.test(tag), selected === 'false', panel);
  }
  for (const m of html.matchAll(/aria-labelledby="([^"]+)"/g)) assert.ok(ids.has(m[1]), m[1]);
  for (const m of html.matchAll(/aria-describedby="([^"]+)"/g)) assert.ok(ids.has(m[1]), m[1]);
});

test('ボタンは type="button"。入力欄には label があり、入力の欄はスペルチェックを切る。チェックボックスは label の中', () => {
  for (const b of html.match(/<button[^>]*>/g)) assert.match(b, /type="button"/, b);
  for (const m of html.matchAll(/<(textarea|select|input) [^>]*id="([^"]+)"/g)) {
    if (/type="checkbox"/.test(m[0])) continue;
    assert.match(html, new RegExp(`<label [^>]*for="${m[2]}"`), m[2]);
  }
  for (const m of html.matchAll(/<input type="checkbox" id="([^"]+)">/g)) {
    assert.match(html, new RegExp(`<label class="check-row"><input type="checkbox" id="${m[1]}"><span data-i18n="`), m[1]);
  }
  for (const id of ['ava-input', 'viz-input', 'col-a', 'col-b']) assert.match(html, new RegExp(`id="${id}"[^>]*spellcheck="false"`), id);
});

test('結果の知らせの欄と、印の一覧には aria-live がある。図はキーボードで選べて、名前を持つ（role="img"）', () => {
  for (const id of ['ava-status', 'viz-status', 'col-status', 'bd-status', 'df-status', 'fp-status', 'fp-search-status', 'ava-marks', 'viz-marks',
    'col-marks']) {
    assert.match(html, new RegExp(`id="${id}"[^>]*aria-live="polite"`), id);
  }
  const canvases = [...html.matchAll(/<canvas id="([^"]+)" class="bits" tabindex="0" role="img"/g)].map((m) => m[1]);
  assert.deepEqual(canvases, ['ava-canvas-a', 'ava-canvas-b', 'ava-canvas-x', 'viz-canvas', 'col-canvas-a', 'col-canvas-b']);
  // 誕生日攻撃のグラフは図とは別（class が chart）。名前は描いたあとに付ける
  const charts = [...html.matchAll(/<canvas id="([^"]+)" class="chart" role="img"/g)].map((m) => m[1]);
  assert.deepEqual(charts, ['df-hist', 'df-sac', 'bd-chart']);
  const icons = [...html.matchAll(/<canvas id="([^"]+)" class="icon" role="img"/g)].map((m) => m[1]);
  assert.deepEqual(icons, ['fp-icon-a', 'fp-icon-b']);
  assert.equal((html.match(/<canvas/g) || []).length, canvases.length + charts.length + icons.length);
  // randomart の絵（pre）も名前を持つ
  const arts = [...html.matchAll(/<pre id="([^"]+)" class="art mono" role="img">/g)].map((m) => m[1]);
  assert.deepEqual(arts, ['fp-art-a', 'fp-art-b', 'fp-search-a', 'fp-search-b']);
});

test('アルゴリズム・入力の形式・衝突の組の選択肢は、計算部と同じ値で同じ並び', () => {
  for (const id of ['ava-algo', 'viz-algo', 'col-algo']) {
    const sel = html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`))[0];
    assert.deepEqual([...sel.matchAll(/value="([^"]+)"/g)].map((m) => m[1]), C.ALGOS, id);
  }
  for (const id of ['ava-format', 'viz-format', 'col-format']) {
    const sel = html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`))[0];
    assert.deepEqual([...sel.matchAll(/value="([^"]+)"/g)].map((m) => m[1]), C.FORMATS, id);
  }
  const pick = (id) => [...html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`))[0].matchAll(/value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(pick('bd-algo'), C.BIRTHDAY_ALGOS);
  assert.deepEqual(pick('bd-bits').map(Number), C.BIRTHDAY_BITS);
  assert.deepEqual(pick('bd-trials'), ['1', '10', '30', '100']);
  assert.deepEqual(pick('ext-where'), ['none', 'suffix', 'prefix']);
  assert.deepEqual(pick('df-algo'), C.DIFF_ALGOS);
  assert.deepEqual(pick('df-rounds').map(Number), C.DIFF_ROUNDS);
  assert.deepEqual(pick('df-inputs').map(Number), C.DIFF_INPUTS);
  assert.deepEqual(pick('fp-algo'), C.FP_ALGOS);
  assert.deepEqual(pick('fp-mode'), ['ssh', 'fp', ...C.FORMATS]);
  assert.deepEqual(pick('fp-tries').map(Number), C.ART_TRIES);
  assert.deepEqual(pick('fp-loss').map(Number), Array.from({ length: C.LOSS_FIG19.length - 1 }, (_, i) => i + 1));
  const sel = html.match(/<select id="col-sample"[\s\S]*?<\/select>/)[0];
  assert.deepEqual([...sel.matchAll(/value="([^"]+)"/g)].map((m) => m[1]), C.SAMPLES.map((s) => s.id));
  for (const s of C.SAMPLES) {
    assert.ok(MESSAGES.ja[`note.${s.id}`] && MESSAGES.en[`note.${s.id}`], s.id);
  }
});

// 文言の太字（**）と改行（\n）は HTML の strong と br に当たる。HTML 側のタグを外して比べる
const plain = (s) => s.replace(/\n\s*/g, '').replace(/<br>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').trim();
const fromDict = (s) => s.replace(/\*\*/g, '');

test('data-i18n のキーは辞書にあり、HTML に書いた日本語は辞書の日本語と同じ', () => {
  let n = 0;
  for (const m of html.matchAll(/<([a-z0-9]+)([^>]*?)data-i18n="([^"]+)"([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const key = m[3];
    assert.ok(MESSAGES.ja[key] !== undefined, key);
    const vars = parseVars(((m[2] + m[4]).match(/data-i18n-vars="([^"]*)"/) || [])[1]);
    assert.equal(plain(m[5]), fromDict(t(key, vars, 'ja')), key);
    n++;
  }
  assert.ok(n >= 100, String(n));
  for (const m of html.matchAll(/data-i18n-attr="([^"]+)"/g)) {
    for (const pair of m[1].split(';')) assert.ok(MESSAGES.ja[pair.split(':')[1]] !== undefined, pair);
  }
});

test('画面のスクリプトが参照する id は、すべて HTML にある', () => {
  const src = read('js/app.js');
  const used = [...src.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map((m) => m[1]);
  assert.ok(used.length >= 40, String(used.length));
  for (const id of used) assert.ok(ids.has(id), id);
  // 図のまとまりごとの部品（prefix-3d など）
  for (const p of ['ava', 'viz', 'col']) {
    for (const s of ['3d', 'rotate', 'reset-view', 'clear', 'grid-hint', 'marks']) assert.ok(ids.has(`${p}-${s}`), `${p}-${s}`);
  }
  for (const k of TABS) assert.ok(ids.has(`tab-${k}`) && ids.has(`panel-${k}`), k);
});

test('JS は innerHTML・eval を使わず、style を書き換えず、外と通信しない。console も Math.random も使わない', () => {
  for (const f of SCRIPTS) {
    const src = read(f);
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|DOMParser|\beval\(|new Function|document\.write/, f);
    assert.doesNotMatch(src, /\.style\b|setAttribute\('style'|cssText/, f);
    assert.doesNotMatch(src, /console\.(log|debug|info|error|warn)|\balert\(/, f);
    assert.doesNotMatch(src, /document\.addEventListener\('keydown'/, f);
    assert.doesNotMatch(src, /sessionStorage|Math\.random|fetch\(|XMLHttpRequest|WebSocket|sendBeacon/, f);
  }
});

test('localStorage は try で囲んで読み書きする（使えない環境でも画面が止まらない）', () => {
  let total = 0;
  for (const f of SCRIPTS.filter((x) => x !== 'js/messages.js')) {
    const src = read(f);
    const uses = (src.match(/localStorage\./g) || []).length;
    const guarded = [...src.matchAll(/try \{\s*(?:const [a-z]+ = |return )?localStorage\./g)].length;
    assert.equal(guarded, uses, f);
    total += uses;
  }
  assert.equal(total, 4);
});

test('自動回転は requestAnimationFrame を1カ所でだけ使い、止める条件（3D・タブ・ページの表示）を見る', () => {
  const src = read('js/app.js');
  assert.equal((src.match(/requestAnimationFrame\(step\)/g) || []).length, 2);
  assert.match(src, /const spinning = \(g\) => g\.rotate && g\.threeD && visibleGroup\(g\) && !document\.hidden && bitCount\(g\) > 0;/);
  assert.match(src, /cancelAnimationFrame\(g\.raf\)/);
  assert.match(src, /document\.addEventListener\('visibilitychange'/);
  // 既定では回さない
  assert.doesNotMatch(html, /id="[a-z]+-rotate" checked/);
});
