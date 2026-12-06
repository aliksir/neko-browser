// neko_reload の ignore_cache（キャッシュを使わずに読み直す）の試験
// 手元に小さな http サーバーを立て、頁が読む js に Cache-Control: max-age を付けて1度読ませる。
// そのあと js の中身を変え、ふつうの reload では古い中身のまま、ignore_cache: true では新しい中身になる事を確かめる。
// 書き方は tests/agent-browser-ext.test.mjs を踏襲する（server.currentPage に頁を直接入れて private メソッドを呼ぶ）
import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { NekoBrowserServer } from '../dist/server.js';

let browser;
let page;
let server;
let httpServer;
let baseUrl;
// ここから試験用の状態（js の中身の版・js が配られた回数・js の返事を遅らせる時間）
let bundleVersion = 'v1';
let bundleHits = 0;
let bundleDelayMs = 0;

// 頁の中に入った js の版を読む（js が読まれていなければ null）
async function readVersion(targetPage) {
  return targetPage.evaluate(() => window.__bundleVersion ?? null);
}

// performance の資源の一覧に bundle.js が入っているかを見る（入っていれば転送の大きさも返す）
async function readBundleEntry(targetPage) {
  return targetPage.evaluate(() => {
    const entry = performance
      .getEntriesByType('resource')
      .find((e) => e.name.endsWith('/bundle.js'));
    return entry ? { name: entry.name, transferSize: entry.transferSize } : null;
  });
}

describe('neko_reload の ignore_cache', () => {
  before(async () => {
    browser = await chromium.launch({ headless: true });

    // 試験専用の手元の http サーバー（127.0.0.1 だけで待ち受ける。外への通信はしない）
    httpServer = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/page') {
        // 頁そのものは毎回取り直させる（中身の差は js の側だけで作るため）
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end('<html><body><h1>reload test</h1><script src="/bundle.js"></script></body></html>');
      } else if (url.pathname === '/bundle.js') {
        // js は1時間キャッシュしてよいと伝える（SharePoint の bundle と同じく、ふつうの読み直しでは取り直されない形）
        bundleHits += 1;
        const body = `window.__bundleVersion = ${JSON.stringify(bundleVersion)};`;
        const send = () => {
          res.writeHead(200, {
            'Content-Type': 'application/javascript',
            'Cache-Control': 'public, max-age=3600',
          });
          res.end(body);
        };
        // 読み込みの終わりを待っているかを確かめる試験では返事を遅らせる
        if (bundleDelayMs > 0) setTimeout(send, bundleDelayMs);
        else send();
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      }
    });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${httpServer.address().port}`;
  });

  after(async () => {
    await browser?.close();
    await new Promise((resolve) => httpServer.close(resolve));
  });

  beforeEach(async () => {
    // 試験ごとに状態を戻し、新しい頁（＝新しいキャッシュ）で始める
    bundleVersion = 'v1';
    bundleHits = 0;
    bundleDelayMs = 0;
    const context = await browser.newContext();
    page = await context.newPage();
    server = new NekoBrowserServer();
    server.currentPage = page;
  });

  afterEach(async () => {
    await page?.context().close();
  });

  // 1度読ませて v1 をキャッシュに入れ、そのあと js の中身を v2 に変える
  async function loadThenChangeBundle() {
    await page.goto(`${baseUrl}/page`);
    assert.equal(await readVersion(page), 'v1');
    assert.equal(bundleHits, 1);
    bundleVersion = 'v2';
  }

  test('前提: ふつうの reload（既定）では js がキャッシュから読まれ、古い中身のまま', async () => {
    await loadThenChangeBundle();
    const response = await server.nekoReload({});
    assert.match(response.content[0].text, /^Reloaded\. Current URL: /);
    assert.equal(await readVersion(page), 'v1');
    assert.equal(bundleHits, 1, 'ふつうの reload で js が取り直された（キャッシュの前提が崩れている）');
  });

  test('ignore_cache: false を明示しても既定と同じ（古い中身のまま）', async () => {
    await loadThenChangeBundle();
    await server.nekoReload({ ignore_cache: false });
    assert.equal(await readVersion(page), 'v1');
    assert.equal(bundleHits, 1);
  });

  test('ignore_cache: true では js を取り直し、新しい中身になる', async () => {
    await loadThenChangeBundle();
    const response = await server.nekoReload({ ignore_cache: true });
    assert.match(response.content[0].text, /^Reloaded/);
    assert.match(response.content[0].text, new RegExp(`${baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/page`));
    assert.equal(await readVersion(page), 'v2');
    assert.equal(bundleHits, 2);
    // performance の資源の名前でも、bundle.js がネットワークから取られた事を見る
    const entry = await readBundleEntry(page);
    assert.ok(entry, 'performance の資源に bundle.js が無い');
    assert.ok(entry.transferSize > 0, `bundle.js の転送の大きさが 0（キャッシュから読まれた）: ${entry.transferSize}`);
  });

  test('ignore_cache: true は読み込みの終わり（既定 load）を待ってから返る', async () => {
    await loadThenChangeBundle();
    // js の返事を遅らせても、返った時点で新しい中身が入っている事
    bundleDelayMs = 800;
    await server.nekoReload({ ignore_cache: true });
    assert.equal(await readVersion(page), 'v2');
  });

  test('ignore_cache: true と wait_until: domcontentloaded の組み合わせでも新しい中身になる', async () => {
    await loadThenChangeBundle();
    // bundle.js は頁の解析を止める script なので、domcontentloaded の時点で読み終わっている
    bundleDelayMs = 500;
    const response = await server.nekoReload({ ignore_cache: true, wait_until: 'domcontentloaded' });
    assert.match(response.content[0].text, /^Reloaded/);
    assert.equal(await readVersion(page), 'v2');
  });

  test('ignore_cache: true のあと、ふつうの reload をしても新しい中身のまま（キャッシュも新しくなる）', async () => {
    await loadThenChangeBundle();
    await server.nekoReload({ ignore_cache: true });
    assert.equal(await readVersion(page), 'v2');
    await server.nekoReload({});
    assert.equal(await readVersion(page), 'v2');
  });
});
