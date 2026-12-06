/**
 * DOM解析エンジン
 * page.evaluate() でブラウザ内 JS を実行し、インタラクティブ要素に
 * data-mcp-index 属性を付与して要素情報と状態を返す。
 * iframe を含む全フレームを走査し、フレームをまたいだ通しインデックスで採番する。
 */
/** data-mcp-index 属性名 */
const MCP_INDEX_ATTR = 'data-mcp-index';
// 1回の解析で取得する要素数の上限（全フレーム合計に適用）
// PA Studio等の複雑なSPAでは右パネル要素が200超になるため300に拡大
export const DEFAULT_MAX_ELEMENTS = 300;
// 字で拾った要素の index の振り始め。押せる部品の index（0 から）と重ならず、
// find_elements（上限 300）と click_target（上限 1000）で同じ番号になるよう固定値にする
export const TEXT_MATCH_INDEX_BASE = 10000;
// 字で拾う要素の上限（全フレーム合計）。短い検索語で頁全体の字が返るのを防ぐ
export const MAX_TEXT_MATCHES = 100;
// 不可逆操作パターン（jev-browser MIT 由来の思想、コード非移植）
// ここから2群に分けた判定の定義（2026-10-22、猫会議 S-20261004-10 由来）
// 「実行」「execute」は「実行履歴」「実行結果を見る」のようなナビゲーション用リンクにも
// 含まれ、ただの画面遷移まで不可逆と判定されて neko_click が止まっていた。
// そこでこの2語だけは「実際に遷移するリンク」では判定せず、それ以外の要素では従来どおり判定する
// （div[onclick]・role=menuitem・option 等の「実行」は不可逆のまま残す。玄人猫レビュー F-402 の安全側案）。
// ※ analyzeDom 内のインライン版（ブラウザコンテキスト側）も同じ規則にしてある。片方だけ直さないこと
// 常時判定する群: 要素の種類に関係なく一致したら不可逆とする
const IRREVERSIBLE_PATTERNS = [
    // 送信系
    /submit|send|送信|発注|place\s*order|注文|apply|申請/i,
    // 削除系
    /delete|remove|削除|drop|unsubscribe|退会|解約/i,
    // 決済系
    /purchase|buy|checkout|pay|購入|支払|決済/i,
    // 確定系（execute / 実行 は下の「リンク除外」群へ移した）
    /confirm|finalize|approve|確定|承認/i,
];
// リンク除外で判定する群: 実際に遷移するリンク以外の全要素で一致したら不可逆とする
const NON_LINK_IRREVERSIBLE_PATTERNS = [
    // 実行系（「実行履歴」等のリンク文言に頻出するため、遷移リンクだけ外す）
    /execute|実行/i,
];
// 遷移先とみなす href の書き出し（http(s):// / ルート相対 / 相対 / ページ内アンカー）。
// javascript: は遷移ではなくスクリプト実行なので含めない（不可逆判定に残す）。
// 「#」単独・「#!」単独も含めない。旧来の業務システムは a href="#" onclick を実行ボタンに使うため
// （「#section」のように # の後に1文字以上あるものはページ内移動として遷移扱い）
const NAVIGATING_HREF_RE = /^(?:https?:\/\/|\/|\.\/|\.\.\/|#(?!!?$))/i;
// 要素が実際に遷移するリンクかどうかを判定する（リンク除外群を外すかの分岐に使う）
// a 要素で href が遷移先の形、または role=link / role=tab のとき遷移リンクとみなす
function isNavigatingLink(el) {
    const tag = (el.tag || '').toLowerCase();
    const role = (el.role || '').trim().toLowerCase();
    const href = (el.href || '').trim();
    if (tag === 'a' && NAVIGATING_HREF_RE.test(href))
        return true;
    return role === 'link' || role === 'tab';
}
/**
 * 要素テキストが不可逆操作のパターンに一致するか判定（サーバ側で使用）
 * element を渡さない場合は要素の種類が分からないため、安全側に倒してリンク除外群も判定する
 */
export function isIrreversibleAction(text, ariaLabel, element) {
    const target = [text, ariaLabel || ''].join(' ');
    // 常時判定群に一致したら要素の種類に関係なく不可逆
    if (IRREVERSIBLE_PATTERNS.some(p => p.test(target)))
        return true;
    // リンク除外群は、遷移リンクと判明した要素でだけ判定しない（要素不明は安全側で判定する）
    if (element !== undefined && isNavigatingLink(element))
        return false;
    return NON_LINK_IRREVERSIBLE_PATTERNS.some(p => p.test(target));
}
/**
 * 単一フレームの古い data-mcp-index 属性を消去する。
 * detached frame（走査中にDOMから切り離された iframe）は evaluate がエラーになるため
 * try-catch でスキップし、console.error で警告のみ出す。
 */
async function clearFrameIndexAttributes(frame) {
    try {
        await frame.evaluate((attr) => {
            const elements = document.querySelectorAll(`[${attr}]`);
            for (const el of Array.from(elements)) {
                el.removeAttribute(attr);
            }
        }, MCP_INDEX_ATTR);
    }
    catch (err) {
        console.error(`[dom-analyzer] clearIndexAttributes: detached frame をスキップしました (${frame.url()}): ${err}`);
    }
}
/**
 * DOM内の古い data-mcp-index 属性を全フレームから全消去する。
 * navigate 後や get_state 再呼び出し前に実行する。
 */
export async function clearIndexAttributes(page) {
    // 全フレーム（メインフレーム + iframe）を対象にする
    for (const frame of page.frames()) {
        await clearFrameIndexAttributes(frame);
    }
}
/**
 * 単一フレーム内のインタラクティブ要素を解析し、data-mcp-index を付与する。
 * index はフレームをまたいだ通し番号にするため startIndex から採番する。
 *
 * @param frame - 解析対象の Playwright Frame
 * @param startIndex - このフレームの最初の要素に割り当てるインデックス
 * @param maxCount - このフレームで取得できる要素数の上限（全フレーム合計の残り枠）
 */
async function analyzeFrameElements(frame, startIndex, maxCount) {
    return frame.evaluate(({ attr, start, max, }) => {
        /** 要素が非表示かどうかを判定 */
        function isHidden(el) {
            const style = window.getComputedStyle(el);
            if (style.display === 'none')
                return true;
            if (style.visibility === 'hidden')
                return true;
            // offsetParent が null の場合は非表示（fixed 要素は除外しない）
            if (el.offsetParent === null) {
                if (style.position !== 'fixed')
                    return true;
            }
            return false;
        }
        /** 要素が viewport 内にあるかどうかを判定 */
        function isInViewport(el) {
            const rect = el.getBoundingClientRect();
            return (rect.bottom > 0 &&
                rect.right > 0 &&
                rect.top < window.innerHeight &&
                rect.left < window.innerWidth);
        }
        /** テキストを 100 文字に切り詰める */
        function truncate(text, limit = 100) {
            const trimmed = text.trim().replace(/\s+/g, ' ');
            return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
        }
        // インタラクティブ要素のセレクタ（Fluent UI / ARIA対応拡張）
        const selector = [
            'a',
            'button',
            'input',
            'select',
            'textarea',
            '[role="button"]',
            '[role="checkbox"]',
            '[role="radio"]',
            '[role="textbox"]',
            '[role="searchbox"]',
            '[role="combobox"]',
            '[role="listbox"]',
            '[role="option"]',
            '[role="switch"]',
            '[role="slider"]',
            '[role="menuitem"]',
            '[role="menuitemcheckbox"]',
            '[role="menuitemradio"]',
            '[role="tab"]',
            '[role="treeitem"]',
            '[role="link"]',
            '[role="spinbutton"]',
            '[role="gridcell"]',
            '[onclick]',
            '[tabindex]',
            '[contenteditable="true"]',
            // neko_drag(機能7)の対象にするため、role/tabindexを持たない素のdraggable要素も拾う
            '[draggable="true"]',
            // Fluent UI v8 固有セレクタ（Power Apps Studio 等の Microsoft 製品向け）
            '[data-is-focusable="true"]',
            '[data-automationid]',
        ].join(', ');
        const all = Array.from(document.querySelectorAll(selector));
        // 非表示を除外
        const visible = all.filter((el) => !isHidden(el));
        // viewport 内を優先して max まで絞り込む（max は全フレーム合計の残り枠）
        const inViewport = [];
        const outViewport = [];
        for (const el of visible) {
            if (isInViewport(el)) {
                inViewport.push(el);
            }
            else {
                outViewport.push(el);
            }
        }
        const selected = [...inViewport, ...outViewport].slice(0, max);
        // インデックス付与 & 情報収集（フレームをまたいだ通し番号にする）
        const elements = selected.map((el, i) => {
            const index = start + i;
            el.setAttribute(attr, String(index));
            const htmlEl = el;
            const inputEl = el;
            const aEl = el;
            const tag = el.tagName.toLowerCase();
            // テキスト: textContent → aria-label → title の順で取得
            // 空白だけのtextContentより、利用者向けのaria-label/titleを優先する
            const contentText = htmlEl.textContent?.trim() ?? '';
            const rawText = contentText ||
                htmlEl.getAttribute('aria-label') ||
                htmlEl.getAttribute('title') ||
                '';
            const text = truncate(rawText);
            const info = { index, tag, text };
            // Power PlatformのFluent UI要素を絞り込めるよう識別属性を保持する
            const role = htmlEl.getAttribute('role');
            const automationId = htmlEl.getAttribute('data-automationid');
            if (role !== null)
                info.role = role;
            if (automationId !== null)
                info.automationId = automationId;
            // id属性（css/id条件検索用。空文字は入れない）
            const idAttr = htmlEl.getAttribute('id');
            if (idAttr)
                info.id = idAttr;
            // placeholder（input/textarea）
            const placeholder = htmlEl.getAttribute('placeholder');
            if (placeholder !== null)
                info.placeholder = placeholder;
            // href（a タグ）
            if (tag === 'a') {
                const href = aEl.getAttribute('href');
                if (href !== null)
                    info.href = href;
            }
            // type（input タグ）
            if (tag === 'input') {
                info.type = inputEl.type || 'text';
                info.value = inputEl.value;
                if (inputEl.type === 'checkbox' || inputEl.type === 'radio') {
                    info.checked = inputEl.checked;
                }
            }
            else if (tag === 'select' || tag === 'textarea') {
                info.value = el.value;
            }
            // disabled
            const disabled = htmlEl.disabled;
            if (disabled)
                info.disabled = true;
            // contenteditable
            if (htmlEl.isContentEditable)
                info.isContentEditable = true;
            // 不可逆操作パターン検出（jev-browser MIT 由来の思想）
            // ブラウザコンテキスト内で実行するため、パターンをインライン定義する
            // ここから2群に分けた判定（2026-10-22、猫会議 S-20261004-10 由来）
            // 「実行」「execute」は「実行履歴」「実行結果を見る」のようなナビゲーション用リンクにも
            // 含まれ、ただの画面遷移まで不可逆と判定されて neko_click が止まっていた。
            // そこでこの2語だけは「実際に遷移するリンク」では判定せず、それ以外の要素では従来どおり判定する
            // （div[onclick]・role=menuitem・option 等の「実行」は不可逆のまま残す。玄人猫レビュー F-402 の安全側案）。
            // ※ ファイル先頭の共有関数 isIrreversibleAction も同じ規則にしてある。片方だけ直さないこと
            // 常時判定する群: 要素の種類に関係なく一致したら不可逆とする
            const irreversiblePatterns = [
                /submit|send|送信|発注|place\s*order|注文|apply|申請/i,
                /delete|remove|削除|drop|unsubscribe|退会|解約/i,
                /purchase|buy|checkout|pay|購入|支払|決済/i,
                /confirm|finalize|approve|確定|承認/i,
            ];
            // リンク除外で判定する群: 実際に遷移するリンク以外の全要素で一致したら不可逆とする
            const nonLinkIrreversiblePatterns = [/execute|実行/i];
            // 遷移リンクの判定: a 要素で href（生の属性値）が http(s):// / / / ./ / ../ / # で始まる、
            // または role=link / role=tab。javascript: はスクリプト実行なので遷移扱いにしない。
            // 「#」単独・「#!」単独も遷移扱いにしない。旧来の業務システムは a href="#" onclick を実行ボタンに使うため
            // （「#section」のように # の後に1文字以上あるものはページ内移動として遷移扱い）
            const roleLower = (role || '').trim().toLowerCase();
            const rawHref = tag === 'a' ? (aEl.getAttribute('href') || '').trim() : '';
            const isNavigatingLink = (tag === 'a' && /^(?:https?:\/\/|\/|\.\/|\.\.\/|#(?!!?$))/i.test(rawHref)) ||
                roleLower === 'link' ||
                roleLower === 'tab';
            const ariaLabel = htmlEl.getAttribute('aria-label') || '';
            const checkTarget = [text, ariaLabel].join(' ');
            if (irreversiblePatterns.some(p => p.test(checkTarget)) ||
                (!isNavigatingLink && nonLinkIrreversiblePatterns.some(p => p.test(checkTarget)))) {
                info.irreversible = true;
            }
            return info;
        });
        return {
            elements,
            // 打ち切りの有無を呼び出し元で判定するため、絞り込み前の件数も返す
            total: visible.length,
            page: {
                width: document.documentElement.scrollWidth,
                height: document.documentElement.scrollHeight,
            },
            scroll: {
                x: window.scrollX,
                y: window.scrollY,
            },
        };
    }, { attr: MCP_INDEX_ATTR, start: startIndex, max: maxCount });
}
/**
 * 単一フレーム内で、押せる部品の一覧に無い要素を字で拾い、data-mcp-index を付与する。
 * analyzeFrameElements の後に呼ぶ（付与済みの data-mcp-index を見て、押せる部品の中の要素を除くため）。
 * あわせて、字が合った押せる部品（annotateIndices）に container と rect を添える情報を返す。
 *
 * @param frame - 解析対象の Playwright Frame
 * @param startIndex - このフレームで最初に拾った要素に割り当てるインデックス
 * @param maxCount - このフレームで拾える要素数の上限（全フレーム合計の残り枠）
 * @param query - 小文字化・前後空白除去済みの検索語（空でないこと）
 * @param annotateIndices - このフレームにある、字が合った押せる部品の index
 */
async function analyzeFrameTextMatches(frame, startIndex, maxCount, query, annotateIndices) {
    return frame.evaluate(({ attr, start, max, q, annotate, }) => {
        /** 要素が非表示かどうかを判定（analyzeFrameElements の isHidden と同一ロジック） */
        function isHidden(el) {
            const style = window.getComputedStyle(el);
            if (style.display === 'none')
                return true;
            if (style.visibility === 'hidden')
                return true;
            if (el.offsetParent === null) {
                if (style.position !== 'fixed')
                    return true;
            }
            return false;
        }
        /** テキストを limit 文字に切り詰める（空白正規化込み。analyzeFrameElements と同じ規則） */
        function truncate(text, limit = 100) {
            const trimmed = text.trim().replace(/\s+/g, ' ');
            return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
        }
        /** 位置の矩形を四捨五入して返す（スクロールする枠の外の行は枠の外の座標になる） */
        function rectOf(el) {
            const r = el.getBoundingClientRect();
            return {
                x: Math.round(r.x),
                y: Math.round(r.y),
                width: Math.round(r.width),
                height: Math.round(r.height),
            };
        }
        // 祖先をたどり、aria-label / aria-labelledby、無ければその祖先の中で要素より前にある一番近い見出しの字を返す
        // （左の一覧と右の枠に同じ名前が出た時に、呼ぶ側がどちらの枠かを見分けて絞るため）
        const headingSelector = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
        function containerLabel(el) {
            for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
                const label = a.getAttribute('aria-label');
                if (label && label.trim())
                    return truncate(label, 80);
                const labelledBy = a.getAttribute('aria-labelledby');
                if (labelledBy) {
                    const joined = labelledBy
                        .split(/\s+/)
                        .map((id) => document.getElementById(id)?.textContent ?? '')
                        .join(' ');
                    if (joined.trim())
                        return truncate(joined, 80);
                }
                // この祖先の中の見出しのうち、要素より前にあり要素を含まない物の最後（一番近い物）
                const headings = Array.from(a.querySelectorAll(headingSelector)).filter((h) => !h.contains(el) &&
                    (h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 &&
                    !isHidden(h));
                const nearest = headings[headings.length - 1];
                if (nearest) {
                    const text = truncate(nearest.textContent ?? '', 80);
                    if (text)
                        return text;
                }
            }
            return undefined;
        }
        // ここから字が合った押せる部品へ添える情報の収集（index は analyzeFrameElements が付与済み）
        const annotations = [];
        for (const index of annotate) {
            const el = document.querySelector(`[${attr}="${index}"]`);
            if (!el)
                continue;
            const container = containerLabel(el);
            annotations.push({ index, ...(container !== undefined ? { container } : {}), rect: rectOf(el) });
        }
        // ここから押せる部品の一覧に無い要素を字で拾う処理
        const root = document.body;
        const extras = [];
        if (!root)
            return { annotations, extras, total: 0 };
        // 字を持たない・画面に出ない要素は対象外にする
        const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT']);
        // 正規化した字が検索語を含むかを要素ごとに一度だけ計算する（子の判定で何度も呼ぶため）
        const memo = new Map();
        function contains(el) {
            const cached = memo.get(el);
            if (cached !== undefined)
                return cached;
            const result = !skipTags.has(el.tagName.toUpperCase()) &&
                (el.textContent ?? '').replace(/\s+/g, ' ').trim().toLocaleLowerCase().includes(q);
            memo.set(el, result);
            return result;
        }
        // 頁の字全体に検索語が無ければ走査しない（大きな頁での負荷を抑える）
        if (!contains(root))
            return { annotations, extras, total: 0 };
        const matched = [];
        for (const el of Array.from(root.querySelectorAll('*'))) {
            if (!contains(el))
                continue;
            // 一番内側だけを拾う: 子要素のどれかが検索語を含むなら、その子の側で拾う
            if (Array.from(el.children).some((child) => contains(child)))
                continue;
            // 押せる部品（index 付与済み）の中にある字は、その部品の側で既に拾えているので重ねない
            if (el.closest(`[${attr}]`))
                continue;
            if (isHidden(el))
                continue;
            matched.push(el);
        }
        // index 付与 & 情報収集（押せる部品と同じ形。不可逆判定は呼び出し元で共有関数を使う）
        matched.slice(0, max).forEach((el, i) => {
            const index = start + i;
            el.setAttribute(attr, String(index));
            const htmlEl = el;
            const tag = el.tagName.toLowerCase();
            const info = {
                index,
                tag,
                text: truncate(htmlEl.textContent ?? ''),
                rect: rectOf(el),
            };
            const role = el.getAttribute('role');
            if (role !== null)
                info.role = role;
            const idAttr = el.getAttribute('id');
            if (idAttr)
                info.id = idAttr;
            if (tag === 'a') {
                const href = el.getAttribute('href');
                if (href !== null)
                    info.href = href;
            }
            const ariaLabel = el.getAttribute('aria-label');
            if (ariaLabel)
                info.ariaLabel = ariaLabel;
            const container = containerLabel(el);
            if (container !== undefined)
                info.container = container;
            extras.push(info);
        });
        return { annotations, extras, total: matched.length };
    }, { attr: MCP_INDEX_ATTR, start: startIndex, max: maxCount, q: query, annotate: annotateIndices });
}
/**
 * インタラクティブ要素を解析し、連番インデックスを付与して DomAnalysisResult を返す。
 * iframe を含む全フレームを走査し、フレームをまたいだ通しインデックスで採番する。
 *
 * 処理順:
 * 1. 全フレームの古い data-mcp-index を全消去
 * 2. page.frames() で全フレームを列挙し、順に解析（通しindex採番のため並列化しない）
 * 3. 各フレームで非表示要素を除外し、viewport 内要素を優先して残り枠まで絞り込み
 * 4. 各要素に data-mcp-index="N"（フレームをまたいだ通し番号）を付与
 * 5. 要素情報（frame プロパティ含む）・viewport・scroll を収集して返却
 *
 * 6. options.textQuery が空でない時だけ、押せる部品の一覧に無い要素を字で拾い、
 *    TEXT_MATCH_INDEX_BASE 以降の index を付けて末尾に足す（押せる部品の index は字なしと同じ）
 *
 * @param page - Playwright Page オブジェクト
 * @param maxElements - 取得する要素数の上限（全フレーム合計、デフォルト DEFAULT_MAX_ELEMENTS）
 * @param options - 字で探す時の追加条件（省略時は従来と同じ結果）
 * @returns DomAnalysisResult
 */
export async function analyzeDom(page, maxElements = DEFAULT_MAX_ELEMENTS, options = {}) {
    // 古い属性を先に消去してから再付与する（全フレーム対応版を先に呼ぶ）
    await clearIndexAttributes(page);
    const url = page.url();
    const title = await page.title();
    // ビューポートサイズ（Playwright API から取得。viewport: null 設定時は
    // viewportSize() が null を返すため、ブラウザ内 JS で実サイズを取得する）
    const viewportSize = page.viewportSize();
    let viewport;
    if (viewportSize) {
        viewport = { width: viewportSize.width, height: viewportSize.height };
    }
    else {
        const jsSize = await page.evaluate(() => ({
            width: window.innerWidth,
            height: window.innerHeight,
        }));
        viewport = { width: jsSize.width, height: jsSize.height };
    }
    const mainFrame = page.mainFrame();
    const allElements = [];
    let pageInfo;
    let scrollInfo;
    let index = 0;
    // 打ち切り前の候補の総数（全フレーム合計）
    let totalCandidates = 0;
    // フレームをまたいだ通しindex採番のため、Promise.allSettled ではなく順次実行する
    for (const frame of page.frames()) {
        // 上限に達した後のフレームも、候補の総数を数えるために走査を続ける。
        // 残り枠 0 で呼ぶため index の付与は行われない（採番・返す要素は従来と同じ）
        // detached frame（走査中にDOMから切り離された iframe）は evaluate 前にスキップする
        if (frame.isDetached()) {
            console.error(`[dom-analyzer] analyzeDom: detached frame をスキップしました (${frame.url()})`);
            continue;
        }
        const isMainFrame = frame === mainFrame;
        try {
            const result = await analyzeFrameElements(frame, index, Math.max(0, maxElements - index));
            totalCandidates += result.total;
            for (const el of result.elements) {
                allElements.push({
                    ...el,
                    frame: isMainFrame ? undefined : frame.url(),
                });
            }
            index += result.elements.length;
            // page/scroll はメインフレームの値を採用する
            if (isMainFrame) {
                pageInfo = result.page;
                scrollInfo = result.scroll;
            }
        }
        catch (err) {
            // detached frame（走査中にDOMから切り離された iframe）はスキップ
            console.error(`[dom-analyzer] analyzeDom: detached frame をスキップしました (${frame.url()}): ${err}`);
        }
    }
    // 押せる部品の件数を先に確定する（打ち切りの判定は字で拾った物を含めない）
    const interactiveCount = allElements.length;
    // ここから字で拾う処理（検索語が空なら何もしないので、字なしの呼び出しの結果は変わらない）
    const query = (options.textQuery ?? '').trim().toLocaleLowerCase();
    let textMatchTotal;
    if (query) {
        textMatchTotal = 0;
        // 字が合った押せる部品を、フレームごとに分けて添える情報の対象にする（サーバ側の text 条件と同じ判定）
        const annotateByFrame = new Map();
        for (const el of allElements) {
            if (!el.text.toLocaleLowerCase().includes(query))
                continue;
            const list = annotateByFrame.get(el.frame) ?? [];
            list.push(el.index);
            annotateByFrame.set(el.frame, list);
        }
        const byIndex = new Map(allElements.map((el) => [el.index, el]));
        let textIndex = Math.max(TEXT_MATCH_INDEX_BASE, interactiveCount);
        let picked = 0;
        for (const frame of page.frames()) {
            if (frame.isDetached())
                continue;
            const isMainFrame = frame === mainFrame;
            const frameKey = isMainFrame ? undefined : frame.url();
            try {
                const result = await analyzeFrameTextMatches(frame, textIndex, Math.max(0, MAX_TEXT_MATCHES - picked), query, annotateByFrame.get(frameKey) ?? []);
                textMatchTotal += result.total;
                // 字が合った押せる部品に container と rect を添える（index・その他の値は変えない）
                for (const note of result.annotations) {
                    const target = byIndex.get(note.index);
                    if (!target)
                        continue;
                    if (note.container !== undefined)
                        target.container = note.container;
                    target.rect = note.rect;
                }
                // 字で拾った要素を押せる部品と同じ形で足す。不可逆判定はサーバ側と同じ共有関数で掛ける
                for (const extra of result.extras) {
                    const info = {
                        index: extra.index,
                        tag: extra.tag,
                        text: extra.text,
                        textMatched: true,
                        rect: extra.rect,
                        frame: frameKey,
                    };
                    if (extra.role !== undefined)
                        info.role = extra.role;
                    if (extra.id !== undefined)
                        info.id = extra.id;
                    if (extra.href !== undefined)
                        info.href = extra.href;
                    if (extra.container !== undefined)
                        info.container = extra.container;
                    if (isIrreversibleAction(extra.text, extra.ariaLabel, {
                        tag: extra.tag,
                        role: extra.role ?? null,
                        href: extra.href ?? null,
                    })) {
                        info.irreversible = true;
                    }
                    allElements.push(info);
                }
                textIndex += result.extras.length;
                picked += result.extras.length;
            }
            catch (err) {
                // detached frame（走査中にDOMから切り離された iframe）はスキップ
                console.error(`[dom-analyzer] analyzeDom(text): frame をスキップしました (${frame.url()}): ${err}`);
            }
        }
    }
    return {
        url,
        title,
        elements: allElements,
        viewport,
        page: pageInfo,
        scroll: scrollInfo,
        totalCandidates,
        // 返した件数より候補が多ければ上限で打ち切ったことになる（字で拾った物は数えない）
        truncated: totalCandidates > interactiveCount,
        ...(textMatchTotal !== undefined ? { textMatchTotal } : {}),
    };
}
/**
 * 単一フレーム内の見出し・ランドマーク要素を解析する。
 * インタラクティブ要素（analyzeFrameElements）とは別に、ページ全体の骨格把握用に取得する。
 *
 * @param frame - 解析対象の Playwright Frame
 * @param maxCount - このフレームで取得できるノード数の上限（全フレーム合計の残り枠）
 */
async function analyzeFrameStructure(frame, maxCount) {
    return frame.evaluate(({ max }) => {
        /** 要素が非表示かどうかを判定（analyzeFrameElements の isHidden と同一ロジック） */
        function isHidden(el) {
            const style = window.getComputedStyle(el);
            if (style.display === 'none')
                return true;
            if (style.visibility === 'hidden')
                return true;
            if (el.offsetParent === null) {
                if (style.position !== 'fixed')
                    return true;
            }
            return false;
        }
        /** テキストを80文字に切り詰める（空白正規化込み） */
        function truncate(text, limit = 80) {
            const trimmed = text.trim().replace(/\s+/g, ' ');
            return trimmed.length > limit ? trimmed.slice(0, limit) : trimmed;
        }
        // 見出し対象セレクタ
        const headingSelector = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
        // ランドマーク対象セレクタ（aria-label付きform/sectionのみ対象。無印は多すぎてノイズになるため除外）
        const landmarkSelector = [
            'main',
            'nav',
            'header',
            'footer',
            'aside',
            'form[aria-label]',
            'section[aria-label]',
            '[role="main"]',
            '[role="navigation"]',
            '[role="banner"]',
            '[role="contentinfo"]',
            '[role="complementary"]',
            '[role="region"]',
            '[role="search"]',
            '[role="form"]',
        ].join(',');
        const nodes = [];
        // heading: textContent をそのまま使う（見出しは装飾より内容が主）
        const headings = Array.from(document.querySelectorAll(headingSelector)).filter((el) => !isHidden(el));
        for (const el of headings) {
            if (nodes.length >= max)
                break;
            const role = el.getAttribute('role');
            const tag = role ?? el.tagName.toLowerCase();
            const text = truncate(el.textContent ?? '');
            nodes.push({ kind: 'heading', tag, text });
        }
        // landmark: aria-label を優先し、無ければ textContent。どちらも空なら (unlabeled) として残す
        const landmarks = Array.from(document.querySelectorAll(landmarkSelector)).filter((el) => !isHidden(el));
        for (const el of landmarks) {
            if (nodes.length >= max)
                break;
            const htmlEl = el;
            const role = el.getAttribute('role');
            const tag = role ?? el.tagName.toLowerCase();
            const rawText = htmlEl.getAttribute('aria-label') || htmlEl.textContent || '';
            const text = truncate(rawText) || '(unlabeled)';
            nodes.push({ kind: 'landmark', tag, text });
        }
        return { nodes };
    }, { max: maxCount });
}
/**
 * ページ全体の構造要素（見出し・ランドマーク）を解析する。
 * neko_snapshot(interactive_only=false) が呼び出す。analyzeDom とは独立しており、
 * 既存の analyzeDom / analyzeFrameElements の挙動には一切影響しない。
 *
 * 処理順:
 * 1. page.frames() で全フレームを列挙し、順に解析（analyzeDom と同じくdetachedはスキップ）
 * 2. 各フレームで非表示要素を除外し、見出し→ランドマークの順で残り枠まで収集
 * 3. iframe 内の要素には frame プロパティを付与
 *
 * @param page - Playwright Page オブジェクト
 * @param maxNodes - 取得するノード数の上限（全フレーム合計、既定100）
 * @returns StructureNode[]
 */
export async function analyzeStructure(page, maxNodes = 100) {
    const mainFrame = page.mainFrame();
    const allNodes = [];
    for (const frame of page.frames()) {
        if (allNodes.length >= maxNodes)
            break;
        // detached frame（走査中にDOMから切り離された iframe）は evaluate 前にスキップする
        if (frame.isDetached()) {
            console.error(`[dom-analyzer] analyzeStructure: detached frame をスキップしました (${frame.url()})`);
            continue;
        }
        const isMainFrame = frame === mainFrame;
        try {
            const result = await analyzeFrameStructure(frame, maxNodes - allNodes.length);
            for (const node of result.nodes) {
                allNodes.push({
                    ...node,
                    frame: isMainFrame ? undefined : frame.url(),
                });
            }
        }
        catch (err) {
            // detached frame（走査中にDOMから切り離された iframe）はスキップ
            console.error(`[dom-analyzer] analyzeStructure: detached frame をスキップしました (${frame.url()}): ${err}`);
        }
    }
    return allNodes;
}
//# sourceMappingURL=dom-analyzer.js.map