// 字で探した時に「押せる部品の一覧」に入っていない要素も拾えるかの試験
// （iframe の中・スクロールする枠の中で見えていない行・role も tabindex も onclick も無い行）
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { NekoBrowserServer } from '../dist/server.js';
import { analyzeDom } from '../dist/dom-analyzer.js';

let browser;
let page;
let server;

// ここから試験用の架空の頁（iframe の中身）を組み立てる処理
// 左の一覧は role=gridcell の押せる部品、右の枠は role も tabindex も onclick も無い素の行
function buildInnerHtml() {
  const rows = [];
  for (let i = 1; i <= 10; i += 1) {
    const num = String(i).padStart(2, '0');
    rows.push(
      `<div class="row" data-name="Sample Flow Row ${num}" style="height:30px">` +
        `<span>Sample Flow Row ${num}</span> <span>Update</span></div>`,
    );
  }
  // 左の一覧と右の枠の両方に同じ名前が出る行（複数件の試験用）
  rows.push(
    '<div class="row" data-name="Sample Flow Gamma" style="height:30px">' +
      '<span>Sample Flow Gamma</span> <span>Update</span></div>',
  );
  // 不可逆の字を含む行
  rows.push(
    '<div class="row" data-name="Sample Flow Beta" style="height:30px">' +
      '<span>Delete Sample Flow Beta</span></div>',
  );
  return (
    '<html><body>' +
    '<h2>Left List</h2>' +
    '<div role="grid" aria-label="Source List">' +
    '<div role="gridcell" id="left-gamma">Sample Flow Gamma</div>' +
    '</div>' +
    '<h2>Target Pane</h2>' +
    '<div id="pane" style="height:100px;overflow:auto;border:1px solid #000">' +
    rows.join('') +
    '</div>' +
    '<div id="selected"></div>' +
    '<script>' +
    // 行の選択は枠への委譲で拾う（行そのものに onclick 属性は付けない）
    'document.getElementById("pane").addEventListener("click", function (e) {' +
    '  var row = e.target.closest(".row"); if (!row) return;' +
    '  document.querySelectorAll(".row.selected").forEach(function (r) { r.classList.remove("selected"); });' +
    '  row.classList.add("selected");' +
    '  document.getElementById("selected").textContent = row.dataset.name;' +
    '});' +
    'document.getElementById("left-gamma").addEventListener("click", function () {' +
    '  document.getElementById("selected").textContent = "LEFT";' +
    '});' +
    '</script>' +
    '</body></html>'
  );
}

// 外側の頁に iframe を置き、その中へ架空の頁を流し込む
async function loadFixture(targetPage) {
  await targetPage.setContent(
    '<button id="outer">Outer Button</button>' +
      '<iframe name="inner" style="width:600px;height:400px"></iframe>',
  );
  const frame = targetPage.frame({ name: 'inner' });
  await frame.setContent(buildInnerHtml());
  return frame;
}

// find_elements の応答 JSON を取り出す
async function find(args) {
  const response = await server.nekoFindElements(args);
  return JSON.parse(response.content[0].text);
}

describe('字で探す: 押せる部品の一覧に無い要素', () => {
  before(async () => {
    browser = await chromium.launch({ headless: true });
  });

  after(async () => {
    await browser?.close();
  });

  beforeEach(async () => {
    page = await browser.newPage();
    server = new NekoBrowserServer();
    server.currentPage = page;
  });

  afterEach(async () => {
    await page?.close();
  });

  test('iframe の中のスクロール外の素の行を字で1個に決め、arm から click で選べる', async () => {
    const frame = await loadFixture(page);

    // 7 行目は枠の外（スクロールしないと見えない）にある事を先に確かめる
    const before = await frame.evaluate(() => {
      const pane = document.getElementById('pane');
      const row = document.querySelector('[data-name="Sample Flow Row 07"]');
      return { scrollTop: pane.scrollTop, rowTop: row.offsetTop - pane.offsetTop, paneHeight: pane.clientHeight };
    });
    assert.equal(before.scrollTop, 0);
    assert.ok(before.rowTop >= before.paneHeight, '7 行目が最初は枠の外にあること');

    const body = await find({ text: 'Sample Flow Row 07' });
    assert.equal(body.count, 1);
    const hit = body.elements[0];
    assert.equal(hit.textMatched, true);
    assert.equal(hit.tag, 'span');
    assert.equal(hit.text, 'Sample Flow Row 07');
    assert.ok(hit.frame !== undefined, 'iframe の中の要素であること');
    assert.equal(hit.container, 'Target Pane');
    assert.ok(hit.rect && typeof hit.rect.x === 'number');

    const armed = await server.nekoArmDestructive({ text: 'Sample Flow Row 07' });
    assert.doesNotMatch(armed.content[0].text, /^Error:/);
    const token = JSON.parse(armed.content[0].text).token;
    const clicked = await server.nekoClickTarget({ text: 'Sample Flow Row 07', confirmation_token: token });
    assert.match(clicked.content[0].text, /Clicked unique target/);

    // 頁の側の状態で、7 行目が選ばれ、枠が送られた事を確かめる
    const after = await frame.evaluate(() => ({
      selected: document.getElementById('selected').textContent,
      selectedRows: Array.from(document.querySelectorAll('.row.selected')).map((r) => r.dataset.name),
      scrollTop: document.getElementById('pane').scrollTop,
    }));
    assert.equal(after.selected, 'Sample Flow Row 07');
    assert.deepEqual(after.selectedRows, ['Sample Flow Row 07']);
    assert.ok(after.scrollTop > 0, '枠ごと送られていること');
  });

  test('字なし・空の字の呼び出しは結果も index の振り方も変わらない', async () => {
    await loadFixture(page);
    const noText = await find({});
    const emptyText = await find({ text: '   ' });
    assert.deepEqual(emptyText, noText);
    assert.equal(noText.elements.some((e) => e.textMatched || e.container || e.rect), false);

    // 字ありの呼び出しでも、押せる部品の index は字なしと同じに振られる
    const plain = await analyzeDom(page);
    const withText = await analyzeDom(page, undefined, { textQuery: 'sample flow' });
    const interactiveOnly = withText.elements
      .filter((e) => !e.textMatched)
      .map(({ container, rect, ...rest }) => rest);
    assert.deepEqual(interactiveOnly, plain.elements);
    // 字で拾った物は 10000 番から振る
    const extras = withText.elements.filter((e) => e.textMatched);
    assert.ok(extras.length > 0);
    assert.ok(extras.every((e) => e.index >= 10000));

    // get_state も字で拾った物を含まない
    const state = JSON.parse((await server.nekoGetState({})).content[0].text);
    assert.equal(state.interactive_elements.some((e) => e.textMatched), false);
  });

  test('0 件のときは見つからない', async () => {
    await loadFixture(page);
    const body = await find({ text: 'Nonexistent Sample Zeta' });
    assert.equal(body.count, 0);
    const response = await server.nekoClickTarget({ text: 'Nonexistent Sample Zeta' });
    assert.match(response.content[0].text, /Target not found/);
  });

  test('左の一覧と右の枠の両方に同じ字がある時は複数件で止め、container で絞れる', async () => {
    const frame = await loadFixture(page);
    const body = await find({ text: 'Sample Flow Gamma' });
    assert.equal(body.count, 2);
    const left = body.elements.find((e) => !e.textMatched);
    const right = body.elements.find((e) => e.textMatched);
    assert.equal(left.role, 'gridcell');
    assert.equal(left.container, 'Source List');
    assert.equal(right.container, 'Target Pane');

    // 字だけでは 1 個に決まらないので arm が止まる
    const ambiguous = await server.nekoArmDestructive({ text: 'Sample Flow Gamma' });
    assert.match(ambiguous.content[0].text, /Target is ambiguous: 2 elements matched/);

    // container で右の枠に絞ってから押す
    const narrowed = await find({ text: 'Sample Flow Gamma', container: 'target pane' });
    assert.equal(narrowed.count, 1);
    const armed = await server.nekoArmDestructive({ text: 'Sample Flow Gamma', container: 'Target Pane' });
    const token = JSON.parse(armed.content[0].text).token;
    const clicked = await server.nekoClickTarget({
      text: 'Sample Flow Gamma',
      container: 'Target Pane',
      confirmation_token: token,
    });
    assert.match(clicked.content[0].text, /Clicked unique target/);
    assert.equal(await frame.evaluate(() => document.getElementById('selected').textContent), 'Sample Flow Gamma');

    // mcp_index と字の組み合わせでも絞れる
    const again = await find({ text: 'Sample Flow Gamma' });
    const leftIndex = again.elements.find((e) => !e.textMatched).index;
    const armedLeft = await server.nekoArmDestructive({ text: 'Sample Flow Gamma', mcp_index: leftIndex });
    const leftToken = JSON.parse(armedLeft.content[0].text).token;
    const clickedLeft = await server.nekoClickTarget({
      text: 'Sample Flow Gamma',
      mcp_index: leftIndex,
      confirmation_token: leftToken,
    });
    assert.match(clickedLeft.content[0].text, /Clicked unique target/);
    assert.equal(await frame.evaluate(() => document.getElementById('selected').textContent), 'LEFT');
  });

  test('container は字の条件なしでは使えない', async () => {
    await loadFixture(page);
    const response = await server.nekoArmDestructive({ role: 'gridcell', container: 'Source List' });
    assert.match(response.content[0].text, /container requires text/);
    const found = await server.nekoFindElements({ role: 'gridcell', container: 'Source List' });
    assert.match(found.content[0].text, /^Error: container requires text/);
  });

  test('字で拾った行にも不可逆判定が同じ規則で掛かる', async () => {
    await loadFixture(page);
    const body = await find({ text: 'Sample Flow Beta' });
    assert.equal(body.count, 1);
    assert.equal(body.elements[0].textMatched, true);
    assert.equal(body.elements[0].irreversible, true);

    // 生の neko_click は arm なしでは止まる（Power Platform 外の頁でも不可逆の警告が出る）
    const response = await server.nekoClick({ index: body.elements[0].index });
    assert.match(response.content[0].text, /不可逆操作の可能性があります/);

    // 不可逆の字を含まない行は不可逆にならない
    const safe = await find({ text: 'Sample Flow Row 03' });
    assert.equal(safe.elements[0].irreversible, undefined);
  });

  test('字で拾う物は 100 件で切り、切った事と総数を返す（メインフレーム）', async () => {
    const items = Array.from({ length: 120 }, (_, i) => `<div>Sample Item ${i}</div>`).join('');
    await page.setContent(`<button>Sample Item Button</button>${items}`);
    const body = await find({ text: 'sample item' });
    const extras = body.elements.filter((e) => e.textMatched);
    assert.equal(extras.length, 100);
    assert.equal(body.count, 101);
    assert.equal(body.text_match_truncated, true);
    assert.equal(body.text_match_total, 120);
    assert.ok(extras.every((e) => e.frame === undefined));
    // 押せる部品の打ち切り表示は字で拾った物に左右されない
    assert.equal(body.truncated, undefined);
  });

  test('Power Platform の頁では字で拾った物の本文と container を伏せる（絞り込みは効く）', async () => {
    // 架空の Power Platform の URL を route で返す（外へは出ない）
    await page.route('https://make.powerautomate.com/**', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: buildInnerHtml() }),
    );
    await page.goto('https://make.powerautomate.com/sample');
    const body = await find({ text: 'Sample Flow Gamma' });
    assert.equal(body.count, 2);
    const right = body.elements.find((e) => e.textMatched);
    const left = body.elements.find((e) => !e.textMatched);
    assert.equal(right.text, '<redacted: text match>');
    assert.equal(right.container, '<redacted>');
    assert.equal(left.container, '<redacted>');

    // 伏せていても container の条件は内部の値で効く
    const narrowed = await find({ text: 'Sample Flow Gamma', container: 'Target Pane' });
    assert.equal(narrowed.count, 1);
    assert.equal(narrowed.elements[0].textMatched, true);
  });
});
