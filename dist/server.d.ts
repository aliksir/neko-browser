/**
 * 保存先ディレクトリ内でサニタイズ済みファイル名の空きパスを見つけ、見つけたその場で
 * openSync(candidate, 'wx') により0バイトのプレースホルダを作成して予約する。
 * kurouto P1-A指摘(2026-09-04): existsSyncで判定するだけだと、判定からdownload.saveAs()実行までの
 * 間隙(ダウンロード所要時間まるごと)に別のダウンロードが同じパスを掴み、saveAsのcopyが排他フラグを
 * 使わないため無条件に上書きされ得る(TOCTOU)。'wx'フラグは既存があれば例外を投げるため、
 * プロセスを跨いだ競合にも効くアトミックな予約になる。
 * 呼び出し側は、戻り値のパスを最終的に使わなかった場合は必ずunlinkSyncでプレースホルダを片付けること。
 * "name (1).ext" → "name (2).ext" の順で最大1000回試す。見つからない場合はnullを返す。
 */
export declare function findAvailableDownloadPath(dir: string, sanitizedName: string): string | null;
export declare class NekoBrowserServer {
    private readonly server;
    private context;
    private currentPage;
    private readonly tabMap;
    private readonly pageToTabId;
    private dialogAction;
    private dialogOnceAction;
    private dialogPromptText;
    private lastDialogInfo;
    private readonly grantedClipboardPermissions;
    private armedDestructive;
    private readonly recordersAttached;
    private readonly networkLog;
    private networkSeq;
    private readonly networkByRequest;
    private readonly consoleLog;
    private readonly snapshotPrev;
    private readonly downloadLog;
    private downloadSeq;
    private lastDomElements;
    constructor();
    private setupHandlers;
    private ensureContext;
    /**
     * dialog(alert/confirm/prompt)の自動応答リスナーを1つのpageに登録する（機能10）。
     * ensureContext内の新規ページ用・既存ページ用の2箇所から呼ばれていた重複実装をここに1本化する。
     * once(dialogOnceAction)が設定されていれば既定(dialogAction)より優先し、使用後はnullへ戻して
     * 次回以降は既定へ戻る（消費は1回のみ）。
     */
    private attachDialogListener;
    /** ネットワークログのリングバッファ上限件数（コンテキスト全体で共通） */
    private static readonly NETWORK_LOG_LIMIT;
    /** コンソールログのタブ毎の上限件数 */
    private static readonly CONSOLE_LOG_LIMIT_PER_TAB;
    /** ダウンロードログのリングバッファ上限件数 */
    private static readonly DOWNLOAD_LOG_LIMIT;
    /**
     * request/response/requestfailed イベントをコンテキスト単位（全タブ共通）で記録する。
     * ensureContext の初期化ブロックから1回だけ呼ばれる（コンテキストは1セッションにつき1つのため多重登録の懸念はない）。
     */
    private attachContextRecorders;
    /**
     * ページ単位のイベント(console/pageerror/download/close)を記録するリスナーを登録する。
     * dialog(alert/confirm/prompt)の自動応答は ensureContext 側に残す（親方裁定・2026-09-04: 安全経路のため移設しない）。
     * 同一pageへの二重登録を防ぐため recordersAttached(WeakSet) で登録済みか確認する。
     */
    private attachPageRecorders;
    /** 記録イベント発生時点でtabIdを確定させる。未登録ページはgetTabInfoListと同じ方式で遅延採番する */
    private resolveOrAssignTabId;
    /** コンソールログをタブ毎の上限件数(300)で管理するリングバッファへ追加する */
    private pushConsoleLog;
    /**
     * ダウンロードファイル名をサニタイズする（Content-Dispositionのファイル名由来のパストラバーサル対策）。
     * 1.区切り除去(basename相当) 2.制御文字/禁止文字を_に置換 3."."."を無害化 4.前後の空白/ドット除去
     * 5.200文字切り詰め(拡張子は残す) 6.空になったら既定名、の順で適用する。
     * 単体テストからprivateのまま直接呼べるようクラスメソッドにしてある(既存privateメソッドと同じ方式)。
     */
    private sanitizeDownloadFilename;
    /** ダウンロードログをリングバッファ上限件数(200)で管理する配列へ追加する */
    private pushDownloadLog;
    /**
     * page.on('download') ハンドラの実処理。サニタイズ→同名回避→保存先封じ込め検査→保存の順で行い、
     * 成功/失敗いずれもdownloadLogへ記録する（失敗を握りつぶさず、stderrにも1行出す）。
     * 総司令追加依頼(REQ-20260904-001): 保存名がGUIDになる不具合の是正。
     */
    private handleDownload;
    /**
     * URLをログ出力用にマスクする（block対象origin秘匿 + 機密クエリパラメータのredact + 汎用マスク）。
     * クエリだけでなくフラグメント（#access_token=... 等のOAuth Implicit Flow由来のトークン）も同じ基準で伏せる。
     * kurouto P1-1指摘: フラグメントを見ていなかったため塞いだ（2026-09-04）
     */
    private maskUrlForLog;
    /**
     * HTTPヘッダをログ出力用にマスクする（cookie/authorization等の名前ベース + トークン様値の検出）。
     * kurouto P1-1指摘: referer/location/content-location等、値がURLそのものであるヘッダは
     * コロンやスラッシュを含むためトークン様パターン(32文字以上の英数記号)に一致せず素通りしていた。
     * URL値はmaskUrlForLogへ委譲し、URLマスキングの基準をネットワーク記録全体で統一する（2026-09-04）。
     * 既存の枝の判定順序(名前一致→トークン様値→それ以外)は変えず、URL値の枝を間に追加した。
     */
    private maskHeadersForLog;
    private requireActivePage;
    /** Power Platformでは条件指定の安全操作を既定にし、旧APIの誤操作を防ぐ */
    private rawPowerPlatformActionBlocked;
    /** 不安全なデバッグ用出力・スクリプト実行は明示設定時だけ有効にする */
    private unsafeDebugFeatureEnabled;
    private findTabId;
    /**
     * 全フレームを走査し、指定indexの要素が存在するフレームのLocatorを返す。
     * iframe内の要素にも到達可能にするためのヘルパー。
     */
    private resolveLocator;
    /**
     * 条件に一致する要素を最新DOMから一意に選び、DOM再描画時は最大2回再試行する。
     * インデックスは解析結果と実操作の間だけ使い、長時間保持しない。
     */
    private resolveTargetLocator;
    /** 条件指定対象を確認トークンに結び付け、別要素への転用を防ぐ */
    private targetFingerprint;
    private textResult;
    private errorResult;
    private imageResult;
    private nekoNavigate;
    private nekoClick;
    private nekoType;
    private nekoReplaceText;
    private nekoArmDestructive;
    private nekoClickTarget;
    private nekoReplaceTarget;
    private nekoFill;
    private nekoPressKey;
    private nekoGetState;
    private nekoFindElements;
    /**
     * ElementInfo を neko_snapshot の要素行 `[index] role "text"` 形式に整形する。
     * value は資格情報・個人情報になり得るため出力しない（neko_get_state / neko_find_elements と同方針）。
     * placeholder も同様の理由でマスクする（仕様書はtextのみ明記だが、安全側に倒した）。
     */
    private formatSnapshotElementLine;
    /** StructureNode を `heading(h2) "テキスト"` 形式に整形する（マスクはこの関数内で行う） */
    private formatStructureLine;
    private nekoSnapshot;
    private nekoGetText;
    private nekoScreenshot;
    private nekoScroll;
    private nekoScrollIntoView;
    private nekoGoBack;
    private nekoGoForward;
    private nekoReload;
    private nekoReloadIgnoringCache;
    private nekoGetHtml;
    /** status フィルタ文字列("200"完全一致 または "2xx"等のワイルドカード)がエントリのstatusに一致するか判定する */
    private matchesStatusFilter;
    /** NetworkLogEntry を neko_network list の1行 `#12 GET 200 script https://... 1234B 45ms` に整形する */
    private formatNetworkLine;
    private nekoNetwork;
    /** ConsoleLogEntry を neko_console list の1行 `[tabId] ts level "text" (location)` に整形する */
    private formatConsoleLine;
    private nekoConsole;
    /**
     * DownloadLogEntry を neko_downloads list の1行に整形する。
     * completed/in_progressは保存パス(+サイズ)を、failedは保存パスの代わりに失敗理由を出す。
     */
    private formatDownloadLine;
    private nekoDownloads;
    private getTabInfoList;
    private nekoListTabs;
    private nekoSwitchTab;
    private nekoCloseTab;
    private nekoUploadFile;
    private nekoEvaluate;
    private nekoSelect;
    private nekoWaitFor;
    /**
     * neko_wait_for の dom_stable_ms 本体。メインフレームに MutationObserver を仕掛け、
     * 最後の変化から quietMs のあいだ変化が無ければ成功、timeoutMs を超えたら失敗を返す。
     * 監視は document 全体（子要素の増減・属性・テキスト）。iframe の中の変化は見ない。
     */
    private waitForDomStable;
    private nekoHandleDialog;
    private nekoHover;
    private nekoCheck;
    private nekoDoubleClick;
    private nekoGetAttribute;
    private nekoGetValue;
    /**
     * UI通知文言(role=alert/status/alertdialog, aria-live)を全フレームから収集する。
     * viewport外・iframe内の要素も対象にする(スクロール不要でUI通知を確認できるのが本機能の目的)。
     * ページ本文と異なりPower Fx式や資格情報を含まないため、Power Platformでもブロックしない。
     */
    private nekoGetAlerts;
    /**
     * HTML5ドラッグ&ドロップ操作(並び替え可能リスト等)。
     * steps未指定時はPlaywright標準のdragTo(dragstart/dragover/dropを正しく発火)を使う。
     * steps指定時のみ手動経路(hover→mouse.down→中間move×steps→hover→mouse.up)に切り替える。
     */
    private nekoDrag;
    /**
     * neko_clipboard実行時、現在ページのオリジンに限定して必要最小限のクリップボード権限を付与する
     * (P1-A是正 + 親方裁定による必要最小限化)。origin未指定のgrantPermissionsは全オリジンに効いて
     * しまうため現在オリジンへ絞る。Chromiumのgrant PermissionsはオリジンごとのPermission集合を
     * 「置き換える」ため、素直に必要分だけ渡すと既存の付与済み権限が消える。付与済み権限を
     * grantedClipboardPermissionsで記録しておき、必要な権限との和集合を都度計算してから1回だけ
     * grantPermissionsを呼ぶ。既に全部揃っていれば何もしない(二重付与を省く)。about:blank等で
     * originが解釈できない場合や付与自体が失敗する場合はここでは無視し、後続のnavigator.clipboard
     * 有無判定(既存の未対応ガード)がエラー文言を返す設計に委ねる。
     */
    private grantClipboardPermissions;
    /**
     * クリップボードのwrite/paste/read。PA上の日本語入力文字化け(E8)対策が主目的。
     * readは既定で無効(親方裁定): OSクリップボードは総司令のデスクトップと共有される資源で、
     * ホスト/オリジンに属さない。Power Platform判定やセッション単位の状態は「PAを開く前にread」
     * 「別スロットでread」で抜けられるうえ状態を増やすため使わず、場所に依存しない単純な
     * グローバルゲート(NEKO_BROWSER_ENABLE_EVALUATE)だけで止める。write/pasteは入力を助けるだけで
     * 情報を外に出さないため常に許可する。
     */
    private nekoClipboard;
    private nekoClose;
    start(): Promise<void>;
    stop(): Promise<void>;
}
