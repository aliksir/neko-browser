/**
 * DOM解析エンジン
 * page.evaluate() でブラウザ内 JS を実行し、インタラクティブ要素に
 * data-mcp-index 属性を付与して要素情報と状態を返す。
 * iframe を含む全フレームを走査し、フレームをまたいだ通しインデックスで採番する。
 */
import type { Page } from 'playwright';
import type { ElementInfo, ViewportInfo, PageInfo, ScrollInfo } from './types.js';
export declare const DEFAULT_MAX_ELEMENTS = 300;
/** analyzeDom の返却値（server.ts が domResult.* としてアクセスするため） */
export interface DomAnalysisResult {
    /** ページ URL（page.url() から取得） */
    url: string;
    /** ページタイトル（page.title() から取得） */
    title: string;
    /** インタラクティブ要素一覧（data-mcp-index 付与済み、全フレーム分を通しindexで格納） */
    elements: ElementInfo[];
    /** ビューポートサイズ */
    viewport?: ViewportInfo;
    /** ページ全体サイズ（メインフレーム基準） */
    page?: PageInfo;
    /** スクロール位置（メインフレーム基準） */
    scroll?: ScrollInfo;
    /** 打ち切り前の候補の総数（全フレームの非表示を除いたインタラクティブ要素の合計） */
    totalCandidates: number;
    /** 上限（maxElements）で打ち切ったか。totalCandidates > elements.length のとき true */
    truncated: boolean;
    /** 字で拾った候補の総数（textQuery 指定時だけ。MAX_TEXT_MATCHES で切る前の件数） */
    textMatchTotal?: number;
}
/** analyzeDom の追加条件（字で探す呼び出しだけが使う） */
export interface AnalyzeDomOptions {
    /** 小文字化・前後空白除去済みの検索語。空なら字で拾う処理は行わない（従来と同じ結果になる） */
    textQuery?: string;
}
export declare const TEXT_MATCH_INDEX_BASE = 10000;
export declare const MAX_TEXT_MATCHES = 100;
/** 判定に使う要素の種類情報（analyzeDom が集める tag / role / href に対応） */
export interface IrreversibleElementKind {
    /** 小文字のタグ名（例: 'button' / 'a' / 'input'） */
    tag?: string;
    /** role 属性の値 */
    role?: string | null;
    /** input 要素の type（例: 'submit'） */
    type?: string;
    /** a 要素の href 属性の生の値（解決前の文字列） */
    href?: string | null;
}
/**
 * 要素テキストが不可逆操作のパターンに一致するか判定（サーバ側で使用）
 * element を渡さない場合は要素の種類が分からないため、安全側に倒してリンク除外群も判定する
 */
export declare function isIrreversibleAction(text: string, ariaLabel?: string, element?: IrreversibleElementKind): boolean;
/**
 * DOM内の古い data-mcp-index 属性を全フレームから全消去する。
 * navigate 後や get_state 再呼び出し前に実行する。
 */
export declare function clearIndexAttributes(page: Page): Promise<void>;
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
export declare function analyzeDom(page: Page, maxElements?: number, options?: AnalyzeDomOptions): Promise<DomAnalysisResult>;
/** 構造要素（見出し・ランドマーク）1件分の情報 */
export interface StructureNode {
    /** 種別: heading=見出し要素、landmark=ランドマーク要素 */
    kind: 'heading' | 'landmark';
    /** タグ名（小文字）。role属性を持つ要素はrole値を優先する（Fluent UI等でdivにroleを付与するケースが多く、タグ名だけでは何のランドマークか判別できないため） */
    tag: string;
    /** テキスト内容（80文字まで、空白正規化済み） */
    text: string;
    /** iframeのURL（メインフレームの場合はundefined） */
    frame?: string;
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
export declare function analyzeStructure(page: Page, maxNodes?: number): Promise<StructureNode[]>;
