// @ts-nocheck
import { normalizeDoi } from '../../modules/storage/index.js';
import { primaryLocalPdf } from './primary-pdf.js';
import { cstPublisher, publisherUrlAllowed, signedPdfExpired, automaticPdfDisabled, AUTOMATIC_PDF_DISABLED_MESSAGE, pdfUrlForDoi } from './cst-policy.js';
import { CST_PUBLISHER_SAMPLES } from './cst-policy.js';
import { captureCstClickDownload } from './cst-click-download.js';
function setViewerVisible(viewer, visible) {
    const chrome = viewer;
    if (viewer.closed)
        return;
    try {
        if (visible) {
            if (chrome.windowState === chrome.STATE_MINIMIZED)
                chrome.restore?.();
        }
        else if (chrome.windowState !== chrome.STATE_MINIMIZED)
            chrome.minimize?.();
    }
    catch { }
}
const ACTOR = 'PaperEnricherCst';
const nativeHost = (z) => z.getMainWindow?.();
export function cstNativeCipher(z) {
    try {
        const host = nativeHost(z);
        return host.Cc['@mozilla.org/security/sdr;1'].getService(host.Ci.nsISecretDecoderRing);
    }
    catch {
        return null;
    }
}
/** basicViewer normally replaces its title on navigation; restore the task identity after that handler. */
const viewerTitles = new WeakMap();
export function bindCstViewerTitle(viewer, number, label, stage = '打开 DOI') {
    let state = viewerTitles.get(viewer);
    if (!state) {
        state = { browser: null, title: '' };
        viewerTitles.set(viewer, state);
    }
    state.title = `${number}. ${label} — ${stage}`;
    const current = state, apply = () => { if (!viewer.closed)
        viewer.document.title = current.title; };
    apply();
    const browser = viewer.browser ?? viewer.document.querySelector('browser');
    if (browser && state.browser !== browser) {
        state.browser = browser;
        browser.addEventListener?.('pagetitlechanged', apply);
    }
}
const abortCheck = (signal) => { if (signal.aborted)
    throw Error('已停止'); };
export function cstActorRequest(actor, name, data, signal) {
    abortCheck(signal);
    if (!actor)
        return Promise.resolve(null);
    return new Promise((resolve, reject) => { let done = false; const finish = (value, error) => { if (done)
        return; done = true; clearTimeout(timer); signal.removeEventListener('abort', cancel); if (error)
        reject(error);
    else
        resolve(value); }; const cancel = () => finish(null, Error('已停止')); const timer = setTimeout(() => finish(null), 3000); signal.addEventListener('abort', cancel, { once: true }); if (signal.aborted) {
        cancel();
        return;
    } actor.sendQuery(name, data).then(v => finish(v), () => finish(null)); });
}
const delay = (signal, ms) => new Promise((resolve, reject) => {
    if (signal.aborted) {
        reject(Error('已停止'));
        return;
    }
    const onAbort = () => { clearTimeout(timer); reject(Error('已停止')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
});
/** Native XHR avoids Zotero.HTTP's unconditional logging of signed PDF query strings. */
export async function cstBinaryRequest(host, url, userContextId, signal) {
    abortCheck(signal);
    return new Promise((resolve, reject) => {
        const xhr = new host.XMLHttpRequest();
        let settled = false;
        const finish = (error) => { if (settled)
            return; settled = true; signal.removeEventListener('abort', cancel); xhr.onload = xhr.onerror = xhr.ontimeout = null; xhr.onprogress = null; if (error)
            reject(error);
        else
            resolve({ status: xhr.status, bytes: new Uint8Array(xhr.response ?? new ArrayBuffer(0)), url: xhr.responseURL }); };
        const cancel = () => { xhr.abort(); finish(Error('已停止')); };
        try {
            xhr.open('GET', url, true);
            xhr.setOriginAttributes({ userContextId });
            xhr.responseType = 'arraybuffer';
            xhr.timeout = 45000;
            xhr.onload = () => finish();
            xhr.onerror = () => finish(Error('下载请求失败'));
            xhr.ontimeout = () => finish(Error('下载请求超时'));
            xhr.onprogress = event => { if (event.loaded > 100 * 1024 * 1024) {
                xhr.abort();
                finish(Error('PDF 超过 100MB，需手动处理'));
            } };
            signal.addEventListener('abort', cancel, { once: true });
            if (signal.aborted) {
                cancel();
                return;
            }
            xhr.send();
        }
        catch {
            finish(Error('下载接口不可用'));
        }
    });
}
/** Prevent import's automatic text indexing for this parent only; other items keep their normal behaviour. */
export async function cstImportWithoutIndex(z, parent, path, signal) {
    const native = z, full = native.Fulltext ?? native.FullText;
    if (!full)
        throw Error('无法隔离自动正文索引，未导入');
    const index = full.indexItems, queue = full.queueItem;
    const belongs = (id) => { const item = z.Items?.get(id); return !!item && item.parentItemID === parent.id; };
    const guardedIndex = async (ids, ...args) => { const rest = (Array.isArray(ids) ? ids : [ids]).filter(id => !belongs(id)); if (rest.length)
        return index.call(full, rest, ...args); return undefined; };
    const guardedQueue = async (item, ...args) => { if (item.parentItemID !== parent.id)
        return queue.call(full, item, ...args); return undefined; };
    full.indexItems = guardedIndex;
    full.queueItem = guardedQueue;
    try {
        abortCheck(signal);
        return await native.Attachments.importFromFile({ file: path, parentItemID: parent.id, title: '全文 PDF', contentType: 'application/pdf' });
    }
    finally {
        if (full.indexItems === guardedIndex)
            full.indexItems = index;
        if (full.queueItem === guardedQueue)
            full.queueItem = queue;
    }
}
export async function findNativePdf(z, item, signal) {
    const attachments = z.Attachments;
    if (!attachments?.getFileResolvers || !attachments.downloadFirstAvailableFile)
        return false;
    const resolvers = await attachments.getFileResolvers(item);
    if (!resolvers.length)
        return false;
    const host = nativeHost(z), native = z, doi = normalizeDoi(item.getField('DOI'));
    const path = host.PathUtils.join(native.getTempDirectory().path, `paper-enricher-native-${item.id}-${Date.now()}.pdf`);
    try {
        abortCheck(signal);
        const result = await attachments.downloadFirstAvailableFile(resolvers, path, {
            enforceFileType: true, shouldDisplayCaptcha: false, onBeforeRequest: () => abortCheck(signal),
        });
        abortCheck(signal);
        if (!result || !result.url)
            return false;
        const header = await host.IOUtils.read(path, { maxBytes: 5 });
        if (header.length !== 5 || ![37, 80, 68, 70, 45].every((byte, i) => header[i] === byte))
            return false;
        await item.loadDataType?.('childItems');
        if (item.deleted || normalizeDoi(item.getField('DOI')) !== doi || await primaryLocalPdf(z, item))
            return false;
        await cstImportWithoutIndex(z, item, path, signal);
        return true;
    }
    finally {
        await host.IOUtils.remove(path, { ignoreAbsent: true }).catch(() => { });
    }
}
export async function pickLocalPdf(z, item, signal) {
    abortCheck(signal);
    const doi = normalizeDoi(item.getField('DOI'));
    const window = z.getMainWindow?.();
    if (!window?.browsingContext)
        throw Error('无法打开 PDF 文件选择器');
    const api = window.Ci.nsIFilePicker, picker = window.Cc['@mozilla.org/filepicker;1'].createInstance(api);
    picker.init(window.browsingContext, '选择这篇论文的 PDF', api.modeOpen);
    picker.appendFilter('PDF', '*.pdf');
    const path = await new Promise(resolve => picker.open(value => resolve(value === api.returnOK ? picker.file?.path ?? null : null)));
    abortCheck(signal);
    if (!path)
        return false;
    const header = await nativeHost(z).IOUtils.read(path, { maxBytes: 5 });
    if (header.length !== 5 || ![37, 80, 68, 70, 45].every((byte, i) => header[i] === byte))
        throw Error('选择的文件不是有效 PDF');
    if (item.deleted || normalizeDoi(item.getField('DOI')) !== doi)
        throw Error('原条目已变更，请重新选择 PDF');
    await item.loadDataType?.('childItems');
    if (await primaryLocalPdf(z, item))
        return false;
    await cstImportWithoutIndex(z, item, path, signal);
    return true;
}
const manualEscape = new Set<string>();
/** 文件级追踪：<dataDir>/paper-enricher/cst-trace.log，用于定位卡点。 */
const cstTraceLines: string[] = [];
function cstTrace(z: unknown, message: string): void {
  try {
    const api = z as {
      DataDirectory?: { dir?: string };
      PathUtils?: { join(...p: string[]): string };
      File?: { putContentsAsync?(path: string, contents: string): Promise<unknown> };
    };
    const dir = api.DataDirectory?.dir;
    const put = api.File?.putContentsAsync;
    if (!dir || !put) return;
    cstTraceLines.push(`${new Date().toISOString()} ${message}`);
    while (cstTraceLines.length > 300) cstTraceLines.shift();
    const join = api.PathUtils?.join ?? ((...p: string[]) => p.join('/'));
    void put.call(api.File, join(dir, 'paper-enricher', 'cst-trace.log'), cstTraceLines.join('\n')).catch(() => undefined);
  } catch { }
}


/** 转外部浏览器时优先直链 PDF，未覆盖则回落 doi.org。 */
const externalUrl = (doi, itemUrl) => {
  try {
    const url = itemUrl ?? itemUrlCache.get(doi) ?? '';
    const direct = pdfUrlForDoi(doi, url);
    if (direct) return direct;
  } catch { }
  return 'https://doi.org/' + doi;
};

/** 同时最多 3 个外部页签：超出排队。 */
const MAX_EXTERNAL = 3;
/** doi -> 条目保存的文章页 URL（用于拼 PII）。 */
const itemUrlCache = new Map();
let externalActive = 0;
const externalWaiters = [];
function releaseExternal() {
  const next = externalWaiters.shift();
  if (next) next();
  else externalActive -= 1;
}
async function openExternalLimited(url) {
  if (externalActive >= MAX_EXTERNAL) {
    await new Promise((resolve) => externalWaiters.push(resolve));
  } else {
    externalActive += 1;
  }
  try { return url; } catch { return url; }
}


export function createCstNativeGateway(z, vault, options = {}) {
    const challengedOnce = new Set();
    let viewer = null, registered = false, current = null, publisher = null, disposed = false;
    const host = () => nativeHost(z), native = z;
    let viewerStage = '打开 DOI';
    const init = () => { if (disposed)
        throw Error('已停止'); if (!registered) {
        host().ChromeUtils.registerWindowActor(ACTOR, { child: { esModuleURI: 'chrome://paper-enricher/content/cst-access-child.mjs?v=136.1' }, allFrames: false, matches: ['https://*/*'] });
        registered = true;
    } };
    /**
    * 会话即令牌：CST 登录成功后 Cookie 落在 Zotero 的 cookie 库（0.5.18 起不再用临时容器），
    * 所以"验证成功"应当以会话是否存在为准，页面文字只作辅助。
    */
    const hasCstSession = () => {
        try {
            const cookies = globalThis.Services?.cookies;
            if (!cookies?.getCookiesFromHost)
                return false;
            const now = Date.now();
            for (const host of ['passport.escience.cn', 'escience.cn', 'cstcloud.net', 'uc.cstcloud.net']) {
                for (const cookie of cookies.getCookiesFromHost(host, {})) {
                    if (!cookie?.name)
                        continue;
                    if (cookie.isSession || (cookie.expiryTime ?? 0) * 1000 > now)
                        return true;
                }
            }
            return false;
        }
        catch {
            return false;
        }
    };
    const actor = () => { const b = viewer?.browser ?? viewer?.document.querySelector('browser'); return b?.browsingContext?.currentWindowGlobal?.getActor(ACTOR); };
    const query = async (name, data, signal) => { try {
        return await cstActorRequest(actor(), name, data, signal);
    }
    catch {
        abortCheck(signal);
        return null;
    } };
    const inspect = async (signal) => await query('inspect', { pdfSelectors: publisher?.pdfSelectors ?? [] }, signal);
    /** 不依赖窗口 Actor 的标题读取：Actor 未挂上时的兜底。 */
    const browserTitle = () => { try {
        const b = (viewer?.browser ?? viewer?.document.querySelector('browser'));
        return String(b?.contentTitle ?? b?.contentDocument?.title ?? '');
    }
    catch {
        return '';
    } };
    /** 统计条目下的 PDF 附件数，供交接窗口判断是否已导入。 */
    const pdfCount = async (ref) => {
        try {
            const items = z.Items;
            const parent = await items?.getByLibraryAndKeyAsync?.(ref.libraryId, ref.itemKey);
            if (!parent || Array.isArray(parent)) return 0;
            await parent.loadDataType?.('childItems');
            const ids = parent.getAttachments?.() ?? [];
            let count = 0;
            for (const id of ids) {
                const child = items?.getAsync ? await items.getAsync(id) : items?.get?.(id);
                if (child && !Array.isArray(child) && !child.deleted && child.attachmentContentType === 'application/pdf') count++;
            }
            return count;
        }
        catch { return 0; }
    };
    const open = async (doi, signal) => {
        init();
        if (viewer && !viewer.closed) {
            viewer.close();
            viewer = null;
            await delay(signal, 150);
        }
        abortCheck(signal);
        viewer = native.openInViewer(externalUrl(doi), { allowJavaScript: true });
        setViewerVisible(viewer, false);
        try { installEscapeButton(viewer, doi); } catch { }
    };
    /** 在内置窗口标题栏加一个「关掉并拉黑」按钮，作为人工逃生口。 */
  const installEscapeButton = (target, doKey) => {
    try {
      const doc = target?.document;
      if (!doc?.createXULElement) return;
      const bar = doc.getElementById('pe-cst-escape') ?? doc.createXULElement('hbox');
      if (bar.id !== 'pe-cst-escape') { bar.id = 'pe-cst-escape'; doc.documentElement?.appendChild(bar); }
      if (bar.childElementCount > 0) return;
      const button = doc.createXULElement('button');
      button.setAttribute('label', '关掉并拉黑该出版社');
      button.addEventListener('command', () => {
        try {
          const pub = doKey ? cstPublisher(doKey) : null;
          if (pub) {
            manualEscape.add(pub.id);
            const list = options.blocked?.load() ?? [];
            if (!list.includes(pub.id)) options.blocked?.save([...list, pub.id]);
          }
        } catch { }
        try { closeViewerHardened(target); } catch { }
      });
      bar.appendChild(button);
    } catch { }
  };

  const clickDownload = async (pdf, signal) => {
        const h = host(), browser = viewer?.browser ?? viewer?.document.querySelector('browser');
        if (!browser || !publisher)
            return null;
        const { nsUnknownContentTypeDialog } = h.ChromeUtils.importESModule('resource://gre/modules/HelperAppDlg.sys.mjs');
        const { Downloads } = h.ChromeUtils.importESModule('resource://gre/modules/Downloads.sys.mjs');
        const path = h.PathUtils.join(native.getTempDirectory().path, `paper-enricher-click-${Date.now()}.pdf`), file = z.File?.pathToFile?.(path);
        if (!file)
            return null;
        const expected = new URL(pdf), allowed = publisher;
        let needsHuman = false;
        return captureCstClickDownload({ picker: nsUnknownContentTypeDialog.prototype, targetFile: file, targetPath: path, list: await Downloads.getList(Downloads.ALL),
            matchesSource: url => { try {
                const u = new URL(url);
                return publisherUrlAllowed(url, allowed) && u.origin === expected.origin && u.pathname === expected.pathname && (allowed.id === 'iop' || u.search === expected.search);
            }
            catch {
                return false;
            } },
            ...(allowed.id === 'iop' ? { waitForSavePromptMs: 60000 } : {}),
            onSavePrompt: elapsedMs => z.debug?.(`[paper-enricher] CSTCloud: 页面下载收到保存请求，耗时 ${elapsedMs} ms`),
            needsHumanVerification: async () => { needsHuman = Boolean((await inspect(signal))?.challenge); return needsHuman; },
            click: async () => {
                const chrome = viewer;
                if (allowed.id === 'iop' && chrome?.loadURI && chrome.Services) {
                    chrome.loadURI(chrome.Services.io.newURI(pdf), { allowJavaScript: true });
                    return true;
                }
                const result = await query('clickPdf', { url: pdf, allowedHosts: allowed.hosts }, signal);
                return result?.status === 'clicked';
            },
            stopNavigation: () => { if (needsHuman)
                return; void actor()?.sendQuery('cancelPdfClick').catch(() => { }); browser.stop?.(); },
            read: path => h.IOUtils.read(path), remove: path => h.IOUtils.remove(path, { ignoreAbsent: true }) }, signal);
    };
    return {
        async providerForItem(ref) { const item = await z.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey); return item ? cstPublisher(normalizeDoi(item.getField('DOI')) ?? '')?.label ?? '' : ''; },
        async attempt(ref, signal, _confirmed, position, authenticationRedirected = false) {
            const item = await z.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
            abortCheck(signal);
            const label = item ? item.getField('title') : ref.itemKey;
            const result = (status, message, humanVerification = false) => ({ status: status === 'paused' && !humanVerification ? 'failed' : status, label, provider: publisher?.label ?? '', message });
            if (!item || item.deleted || item.itemType !== 'journalArticle')
                return result('skipped', '不支持非期刊论文');
            await item.loadDataType?.('childItems');
            if (await primaryLocalPdf(z, item))
                return result('existing', '已有本地 PDF');
            if (automaticPdfDisabled(item.getField('DOI')))
                return { status: 'skipped', label, provider: cstPublisher(normalizeDoi(item.getField('DOI')) ?? '')?.label ?? '', message: AUTOMATIC_PDF_DISABLED_MESSAGE };
            const doi = normalizeDoi(item.getField('DOI'));
            publisher = doi ? cstPublisher(doi) : null;
            if (!doi || !publisher)
                return result('failed', doi ? '尚无此出版社的 CST 适配入口' : '缺少有效 DOI');
            // 该出版商实测过不去 Cloudflare：不打开内置窗口，直接转外部浏览器。
            if ((options.blocked?.load() ?? []).includes(publisher.id)) {
                try {
                    
                }
                catch { }
                try {
                    await options.prepareHandoff?.(ref);
                }
                catch { }
                return { ...result('handoff', `${publisher.label} 已实测无法通过 Cloudflare；请用 Connector 保存 PDF`), externalUrl: externalUrl(doi) };
            }
            // 后台模式（默认）：不打开内置窗口，直接转外部浏览器。
            if (options.backgroundOnly !== false) {
                try { await options.prepareHandoff?.(ref); } catch { }
                return { ...result('handoff', `${publisher.label} 需在外部浏览器完成`), externalUrl: externalUrl(doi) };
            }
            const same = current?.libraryId === ref.libraryId && current.itemKey === ref.itemKey;
            if (!same || !viewer || viewer.closed) {
                current = { ...ref };
                viewerStage = '打开 DOI';
                await open(doi, signal);
            }
            else
                setViewerVisible(viewer, false);
            const challengeKey = '' + ref.libraryId + '/' + ref.itemKey;
            let alreadyChallenged = challengedOnce.has(challengeKey), showViewer = alreadyChallenged;
            let page = null, sawIdp = false, loginSubmittedAt = 0, reopenedExpiredSession = false, challengeSince = 0, challengeHits = 0, fillAttempts = 0;
            cstTrace(z, `attempt start item=${ref.itemKey} doi=${doi ?? ''}`);
            try {
                const it = await z.Items?.getByLibraryAndKeyAsync?.(ref.libraryId, ref.itemKey);
                const u = it && !Array.isArray(it) ? (it.getField?.('url') ?? '') : '';
                if (u && doi) itemUrlCache.set(doi, u);
            } catch { }
            const attemptStartedAt = Date.now();
            // 兜底：识别不到验证页时，也不能无限等待。
            const stuckHandoff = async (reason) => {
                try { viewer?.close(); } catch { }
                viewer = null; current = null;
                try {
                    const list = options.blocked?.load() ?? [];
                    if (publisher && !list.includes(publisher.id)) options.blocked?.save([...list, publisher.id]);
                } catch { }
                
                try { await options.prepareHandoff?.(ref); } catch { }
                try {
                    options.showHandoffWindow?.({
                        title: label, doi: doi || null, itemKey: ref.itemKey,
                        openInBrowser: () => {  },
                        pdfCount: () => pdfCount(ref),
                    });
                } catch { }
                let outcome = 'skipped';
                try { outcome = await (options.waitForHandoff?.(ref.itemKey) ?? Promise.resolve('skipped')); } catch { }
                return { ...result('handoff', reason), externalUrl: externalUrl(doi) };
            };
            for (let step = 0; step < 40; step++) {
                if (viewer && !showViewer) {
                    setViewerVisible(viewer, false);
                }
                if (viewer) {
                    bindCstViewerTitle(viewer, position?.number ?? 1, label, viewerStage);
                }
                abortCheck(signal);
                if (publisher && manualEscape.has(publisher.id)) {
                    return result('handoff', '已手动关闭并拉黑该出版社，转外部浏览器处理');
                }
                if (step > 3 && Date.now() - attemptStartedAt > 10000) {
                    cstTrace(z, 'stuck timeout -> handoff');
                    return await stuckHandoff('内置浏览器 10 秒未完成（可能是验证页未被识别），已转外部浏览器');
                }
                viewerStage = '识别页面';
                if (viewer) { bindCstViewerTitle(viewer, position?.number ?? 1, label, viewerStage); }
                page = await inspect(signal);
                cstTrace(z, `step=${step} page=${page ? 'ok' : 'null'} challenge=${page?.challenge ? 1 : 0} title=${(page?.title || browserTitle() || '').slice(0, 40)}`);
                if (page?.denied) {
                    cstTrace(z, 'denied by publisher -> skip');
                    closeViewerHardened(viewer);
                    viewer = null; current = null;
                    return result('skipped', '机构无该文献全文权限');
                }
                if (page?.challenge) {
                    setViewerVisible(viewer, true);
                    showViewer = true;
                    challengeHits += 1;
                    viewerStage = '处理挑战';
                    if (viewer) { bindCstViewerTitle(viewer, position?.number ?? 1, label, viewerStage); }
                    if (!challengeSince)
                        challengeSince = Date.now(); // 零容忍：首次挑战即转外部，不再等待或重试。
                    if (challengeHits >= 1) {
                        // 先关掉内置窗口：验证页在后台继续跑会拖住主进程。
                        viewerStage = '转外部浏览器';
                        try { if (viewer) { bindCstViewerTitle(viewer, position?.number ?? 1, label, viewerStage); } } catch { }
                        try { viewer?.close(); } catch { }
                        viewer = null;
                        current = null;
                        try {
                            const list = options.blocked?.load() ?? [];
                            if (publisher && !list.includes(publisher.id))
                                options.blocked?.save([...list, publisher.id]);
                        }
                        catch { }
                        try {
                            
                        }
                        catch { }
                        try {
                            await options.prepareHandoff?.(ref);
                        }
                        catch { }
                        try {
                            options.showHandoffWindow?.({ title: label, doi, itemKey: ref.itemKey, openInBrowser: () => { try {
                                    
                                }
                                catch { } }, pdfCount: () => pdfCount(ref) });
                        }
                        catch { }
                        return { ...result('handoff', '内置浏览器无法通过 Cloudflare 人机验证；请用 Connector 保存 PDF'), externalUrl: externalUrl(doi) };
                    }
                    await delay(signal, 1000);
                    continue;
                }
                if (page?.trustedIdp) {
                    if (/uncaught exception|expired|会话.*(?:失效|过期)/i.test(page.title)) {
                        if (reopenedExpiredSession)
                            return result('paused', '机构认证会话仍然异常，请检查认证页面');
                        reopenedExpiredSession = true;
                        loginSubmittedAt = 0;
                        sawIdp = false;
                        z.debug?.('[paper-enricher] CSTCloud: 重新发起过期认证');
                        await open(doi, signal);
                        await delay(signal, 750);
                        continue;
                    }
                    sawIdp = true;
                    let secret = null;
                    try {
                        secret = vault.read();
                    }
                    catch { }
                    if (!page.passwordForm) {
                        await delay(signal, 500);
                        continue;
                    }
                    if (secret?.account && secret.password) {
                        // 部分登录页要等前端绑定后才接受提交：最多重试 3 次，每次间隔 4 秒。
                        const retryDue = !loginSubmittedAt || Date.now() - loginSubmittedAt > 4000;
                        if (retryDue && fillAttempts < 3) {
                            fillAttempts += 1;
                            const filled = await query('fillCst', { account: secret.account, password: secret.password }, signal);
                            if (filled?.status === 'submitted') {
                                loginSubmittedAt = Date.now();
                                z.debug?.(`[paper-enricher] CSTCloud: 提交凭据（第 ${fillAttempts} 次）`);
                            }
                            else if (step > 5)
                                return result('paused', '请在弹窗完成机构登录；当前登录表单尚未就绪');
                        }
                        else if (fillAttempts >= 3 && Date.now() - loginSubmittedAt > 8000)
                            return result('paused', '请完成 CSTCloud 机构登录或二次认证，再继续');
                    }
                    else if (!loginSubmittedAt || Date.now() - loginSubmittedAt > 6000)
                        return result('paused', '请完成 CSTCloud 机构登录或二次认证，再继续');
                }
                else if (page && (publisher.id === 'optica' || publisher.id === 'iop') && new URL(page.url).origin === 'https://wayfinder.openathens.net') {
                    // This broker is trusted for institution selection only, never for PDF downloads or credentials.
                    const route = await query('chooseCst', { allowedHosts: ['wayfinder.openathens.net'] }, signal);
                    if (route?.status === 'selected')
                        z.debug?.('[paper-enricher] CSTCloud: 已选择 OpenAthens 机构');
                    if ((!route || route.status === 'not_found' || route.status === 'waiting') && step > 25)
                        return result('paused', `${publisher.label} 机构选择页未找到 CSTCloud，请核对机构选项`);
                }
                else if (page && publisherUrlAllowed(page.url, publisher)) {
                    if (page.pdfUrls.length && (publisher.id !== 'iop' || page.visibleIopPdf))
                        break;
                    if (!sawIdp) {
                        const route = await query('chooseCst', { allowedHosts: publisher.hosts }, signal);
                        if ((!route || route.status === 'not_found') && step > (new URL(page.url).hostname === 'wayf.springernature.com' ? 25 : 5))
                            return result('paused', '请在弹窗完成 CSTCloud 机构认证后点击继续');
                    }
                    else if (step > 2)
                        return result('paused', '尚未找到 PDF 下载入口，请确认机构权限或在窗口中打开论文详情页');
                }
                await delay(signal, 750);
            }
            abortCheck(signal);
            if (!page || !publisherUrlAllowed(page.url, publisher))
                return result('paused', '认证尚未完成，请在窗口检查 CSTCloud 入口');
            const pageDoi = normalizeDoi(page.doi);
            if (!pageDoi && (/(^|\.)(?:wayf|idp)\./i.test(new URL(page.url).hostname) || /\/(?:saml|sso|auth|login)(?:\/|$)/i.test(new URL(page.url).pathname)))
                return result('paused', '机构认证尚未完成，请在当前弹窗继续');
            if (pageDoi !== doi)
                return result('paused', pageDoi ? '页面 DOI 与原条目不同，未下载' : '页面未提供可核对 DOI，需人工确认原文入口');
            if (publisher.id === 'iop' && !page.visibleIopPdf)
                return result('paused', 'IOP 论文页未显示 PDF 按钮，请检查机构认证入口');
            const pdf = page.pdfUrls.find(url => publisherUrlAllowed(url, publisher) && !signedPdfExpired(url));
            if (!pdf)
                return result('paused', '没有可用 PDF 链接，请重新打开该论文下载入口后继续');
            viewerStage = '下载 PDF';
            if (viewer)
                bindCstViewerTitle(viewer, position?.number ?? 1, label, viewerStage);
            const response = await cstBinaryRequest(host(), pdf, 0, signal);
            abortCheck(signal);
            const authenticate = async (message) => { const oldUrl = page.url; const route = await query('chooseCst', { allowedHosts: publisher.hosts }, signal); if (!authenticationRedirected && route && ['opened', 'selected'].includes(route.status)) {
                for (let n = 0; n < 12; n++) {
                    await delay(signal, 300);
                    const arrived = await inspect(signal);
                    if (arrived && arrived.url !== oldUrl)
                        break;
                }
                return this.attempt(ref, signal, true, position, true);
            } return result('paused', message); };
            if (response.status === 403 || response.status === 429 || response.status === 401)
                return authenticate(`PDF 返回 ${response.status}，请完成机构认证或跳过此出版商`);
            let bytes = response.bytes;
            if (response.status < 200 || response.status >= 300 || !publisherUrlAllowed(response.url, publisher) || bytes.length < 5 || [37, 80, 68, 70, 45].some((v, i) => bytes[i] !== v)) {
                // Springer can serve HTML to background requests while an ordinary authenticated click downloads the PDF.
                const captured = ['springer', 'iop'].includes(publisher.id) ? await clickDownload(pdf, signal) : null;
                abortCheck(signal);
                if (!captured) {
                    if ((await inspect(signal))?.challenge) {
                        setViewerVisible(viewer, true);
                        viewer?.focus();
                        return result('paused', 'PDF 下载需要人机验证（Cloudflare），请在弹出窗口完成后点「继续」', true);
                    }
                    return authenticate('后台未取得 PDF');
                }
                bytes = captured;
            }
            // Recheck after the network request, including edits performed in another window.
            await item.loadDataType?.('childItems');
            if (await primaryLocalPdf(z, item))
                return result('existing', '已由其他操作添加 PDF');
            if (item.deleted || normalizeDoi(item.getField('DOI')) !== doi)
                return result('paused', '条目标识已变更，未写入附件');
            const temp = host().PathUtils.join(native.getTempDirectory().path, `paper-enricher-cst-${item.id}-${Date.now()}.pdf`);
            try {
                await host().IOUtils.write(temp, bytes);
                abortCheck(signal);
                await cstImportWithoutIndex(z, item, temp, signal);
            }
            finally {
                await host().IOUtils.remove(temp, { ignoreAbsent: true }).catch(() => { });
            }
            return result('saved', 'PDF 已保存到原条目下');
        },
        openVerification() { if (!viewer || viewer.closed)
            throw Error('请先开始查找选中文献或收藏夹全文'); setViewerVisible(viewer, true); viewer.focus(); },
        async waitForVerification(signal) {
            abortCheck(signal);
            const win = viewer, doc = win?.document;
            if (!win || win.closed || !doc?.createXULElement || !doc.documentElement)
                return false;
            return new Promise((resolve, reject) => {
                const bar = doc.createXULElement('hbox'), next = doc.createXULElement('button'), skip = doc.createXULElement('button');
                next.setAttribute('label', '继续');
                skip.setAttribute('label', '跳过此出版商');
                bar.appendChild(next);
                bar.appendChild(skip);
                const ref = current;
                if (ref && z.launchURL) {
                    const external = doc.createXULElement('button');
                    external.setAttribute('label', '在浏览器中打开');
                    external.addEventListener('command', () => {
                        void (async () => {
                            const item = await z.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
                            const doi = item && !item.deleted ? normalizeDoi(item.getField('DOI')) : null;
                            if (doi && !signal.aborted && !win.closed)
                                z.launchURL?.(externalUrl(doi));
                        })().catch(() => { });
                    });
                    bar.appendChild(external);
                }
                doc.documentElement.appendChild(bar);
                let done = false;
                const finish = (value, aborted = false) => { if (done)
                    return; done = true; bar.remove(); signal.removeEventListener('abort', cancel); win.removeEventListener?.('unload', closed); if (aborted)
                    reject(Error('已停止'));
                else
                    resolve(value); };
                const cancel = () => finish(false, true), closed = () => finish(false);
                next.addEventListener('command', () => finish(true));
                skip.addEventListener('command', () => finish(false));
                signal.addEventListener('abort', cancel, { once: true });
                win.addEventListener?.('unload', closed);
                if (signal.aborted)
                    cancel();
            });
        },
        /** 认证结束统一收尾：成功时关掉窗口，避免用户还要手动叉掉。 */
        /**
         * 现场诊断：内置浏览器能不能自己通过 Cloudflare 挑战。
         *
         * 背景：外部探测已证明 UA 不是变量（Firefox/Chrome UA 都被发挑战），
         * 真正要验的是"这个 Gecko 环境能否执行挑战脚本并拿到 cf_clearance"。
         * 做法：打开 nowsecure.nl（社区常用检测页），观察标题是否从挑战页变成正常页。
         */
        async probeEmbeddedBrowser(signal, url) {
            const closeViewerForProbe = () => { try {
                viewer?.close();
            }
            catch { } viewer = null; current = null; publisher = null; };
            init();
            closeViewerForProbe();
            const selectedDoiUrl = () => { try {
                const pane = z.getMainWindow?.()?.ZoteroPane;
                const doi = String(pane?.getSelectedItems?.()?.[0]?.getField?.('DOI') ?? '').trim();
                return doi ? externalUrl(doi) : null;
            }
            catch {
                return null;
            } };
            const target = typeof url === 'string' && /^https:\/\//i.test(url) ? url : (selectedDoiUrl() ?? 'https://nowsecure.nl');
            viewer = native.openInViewer(target, { allowJavaScript: true });
            setViewerVisible(viewer, true);
            viewer?.focus();
            const seen = [];
            let sawChallenge = false;
            // 判"通过"必须同时满足：等到 ≥8 秒、页面可读、无挑战标记、标题非空且不是挑战文案。
            // 只看"标题不匹配"会把"读不到页面"误判成通过（上一版就错在这里）。
            for (let step = 0; step < 25; step++) {
                await delay(signal, 1000);
                const page = await inspect(signal);
                if (!page) {
                    if (!seen.length)
                        seen.push('无法读取页面');
                    continue;
                }
                const challengeTitle = /just a moment|checking your browser|verify you are human|attention required/i.test(page.title || '');
                if (page.challenge)
                    sawChallenge = true;
                const state = page.challenge ? '挑战中' : page.title || '(无标题)';
                if (seen[seen.length - 1] !== state)
                    seen.push(state);
                if (step >= 8 && !page.challenge && !challengeTitle && page.title.trim())
                    return {
                        ok: true,
                        message: `${target} → 页面加载成功：${page.title}${sawChallenge ? '（遇到过挑战并已通过）' : '（本次未下发挑战，结论仅代表能正常加载）'}`,
                    };
            }
            return { ok: false, message: `${target} 未通过${sawChallenge ? '（Cloudflare 挑战未结束）' : ''}。最后状态：${seen.slice(-3).join(' → ') || '未知'}` };
        },
        /** 逐个出版商探测内置浏览器能否通过 Cloudflare；被拦的写入黑名单。 */
        async probePublishers(signal, onProgress) {
            // 必须先 init()：窗口 Actor 注册后才 inspect 得到页面，否则全部是未判定。
            init();
            const blocked = [];
            const report = [];
            // 第 0 步：先测内置浏览器基线（Cloudflare 检测页），说明后续判定是否可信。
            {
                try {
                    viewer?.close();
                }
                catch { }
                viewer = native.openInViewer('https://nowsecure.nl', { allowJavaScript: true });
                setViewerVisible(viewer, true);
                let challenged = false, loaded = false, unreadable = 0;
                let baselineTitle = '';
                for (let step = 0; step < 20; step++) {
                    await delay(signal, 1000);
                    const page = await inspect(signal);
                    const title = page?.title || browserTitle();
                    if (!page && !title) {
                        unreadable++;
                        continue;
                    }
                    baselineTitle = title || baselineTitle;
                    const challengeTitle = /just a moment|checking your browser|verify you are human|attention required/i.test(title);
                    if (page?.challenge || challengeTitle) {
                        challenged = true;
                        continue;
                    }
                    if (title) {
                        loaded = true;
                        break;
                    }
                }
                report.push(`内置浏览器基线 ${challenged && !loaded ? '✗ 被拦' : loaded ? '✓ 正常' : `? 未判定（读不到 ${unreadable}/20，标题：${baselineTitle || '—'}）`}`);
            }
            for (const [sampleIndex, sample] of CST_PUBLISHER_SAMPLES.entries()) {
                try { onProgress?.(`正在测试出版商 ${sampleIndex + 1}/${CST_PUBLISHER_SAMPLES.length}：${sample.label}…`); } catch { }
                abortCheck(signal);
                try {
                    viewer?.close();
                }
                catch { }
                viewer = native.openInViewer('https://doi.org/' + sample.doi, { allowJavaScript: true });
                setViewerVisible(viewer, true);
                let challenged = false, loaded = false, unreadable = 0, lastTitle = '';
                for (let step = 0; step < 20; step++) {
                    await delay(signal, 1000);
                    const page = await inspect(signal);
                    const title = page?.title || browserTitle();
                    if (!page && !title) {
                        unreadable++;
                        continue;
                    }
                    lastTitle = title || lastTitle;
                    const challengeTitle = /just a moment|checking your browser|verify you are human|attention required/i.test(title);
                    if (page?.challenge || challengeTitle) {
                        challenged = true;
                        continue;
                    }
                    if (title) {
                        loaded = true;
                        break;
                    }
                }
                if (challenged && !loaded) {
                    blocked.push(sample.publisherId);
                    report.push(`${sample.label} ✗ 被拦`);
                }
                else
                    report.push(`${sample.label} ${loaded ? '✓ 可加载' : unreadable >= 20 ? '? 读不到页面（20 次全空）' : `? 未判定（读不到 ${unreadable}/20，标题：${lastTitle || '—'}）`}`);
            }
            try {
                viewer?.close();
            }
            catch { }
            viewer = null;
            options.blocked?.save(blocked);
            return { blocked, message: report.join('；') };
        },
        /** 机构登录无法完成时的兜底：打开浏览器 + 交接窗口，并等用户应答。 */
    /** 硬看门狗：attempt 卡住时由批次层调用，强制转外部浏览器。 */
    async forceHandoff(ref, label, publisherLabel) {
        let doi = '';
        try {
            const item = await z.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
            doi = normalizeDoi(item?.getField('DOI') ?? '') ?? '';
        } catch { }
        let publisher = null;
        try { publisher = doi ? cstPublisher(doi) : null; } catch { }
        try { if (publisher) { const list = options.blocked?.load() ?? []; if (!list.includes(publisher.id)) options.blocked?.save([...list, publisher.id]); } } catch { }
        try { viewer?.close(); } catch { }
        viewer = null; current = null;
        try {  } catch { }
        try { await options.prepareHandoff?.(ref); } catch { }
        try {
            options.showHandoffWindow?.({
                title: label || '', doi: doi || null, itemKey: ref.itemKey,
                openInBrowser: () => { try { void openExternalLimited(externalUrl(doi)).then(() => options.openExternal?.(externalUrl(doi))); } catch { } },
                pdfCount: () => pdfCount(ref),
            });
        } catch { }
        let outcome = 'skipped';
        try { outcome = await (options.waitForHandoff?.(ref.itemKey) ?? Promise.resolve('skipped')); } catch { }
        return {
            status: 'handoff', label: label || '', provider: publisherLabel || '',
            message: '已转外部浏览器', externalUrl: externalUrl(doi),
        };
        },
    async requestHandoff(ref, doiHint, label, publisherLabel) {
        let doi = doiHint || '';
        if (!doi) {
            try {
                const item = await z.Items?.getByLibraryAndKeyAsync(ref.libraryId, ref.itemKey);
                doi = normalizeDoi(item?.getField('DOI') ?? '') ?? '';
            }
            catch { }
        }
        const url = doi ? externalUrl(doi) : null;
        try {  }
        catch { }
        try { await options.prepareHandoff?.(ref); }
        catch { }
        try {
            options.showHandoffWindow?.({
                title: label || '', doi: doi || null, itemKey: ref.itemKey,
                openInBrowser: () => { try {  }
                catch { } },
                pdfCount: () => 0,
            });
        }
        catch { }
        let outcome = 'skipped';
        try { outcome = await (options.waitForHandoff?.() ?? Promise.resolve('skipped')); }
        catch { }
        return {
            status: 'handoff', label: label || '', provider: publisherLabel || '',
            message: `${publisherLabel} 需在外部浏览器完成`, externalUrl: url,
        };
    },
    async testAuthentication(signal, onProgress) {
        const step = (text) => { try { onProgress?.(text); } catch { } };
            const closeViewer = () => { try {
                viewer?.close();
            }
            catch { } viewer = null; current = null; publisher = null; };
            init();
            const saved = vault.read();
            if (!saved)
                return '未保存账号密码';
            if (hasCstSession()) {
                closeViewer();
                return '机构认证通过（会话有效）';
            }
            let page = await inspect(signal);
            if (!page?.trustedIdp) {
                viewer?.close();
                current = null;
                publisher = null;
                viewer = native.openInViewer('https://passport.escience.cn/', { allowJavaScript: true });
            }
            let submitted = false, opened = false;
        step('正在打开机构登录页…');
            for (let step = 0; step < 120; step++) {
                await delay(signal, 1000);
                if (hasCstSession()) {
                    closeViewer();
                    return '机构认证通过';
                }
                page = await inspect(signal);
                if (page?.challenge) {
                    setViewerVisible(viewer, true);
                    viewer?.focus();
                    return '需完成验证码';
                }
                if (page?.authenticated) {
                    closeViewer();
                    return '机构认证通过';
                }
                if (page?.trustedIdp && /uncaught exception/i.test(page.title))
                    return '机构认证服务异常';
                if (page?.trustedIdp && page.passwordForm && !submitted) {
                    const filled = await query('fillCst', { account: saved.account, password: saved.password }, signal);
                    submitted = filled?.status === 'submitted';
                }
                else if (page?.trustedIdp && !page.passwordForm && !opened) {
                    const route = await query('openCstLogin', {}, signal);
                    opened = route?.status === 'opened';
                }
            }
            if (hasCstSession()) {
                closeViewer();
                return '机构认证通过（会话有效）';
            }
            viewer?.focus();
            return '待完成机构登录';
        },
        dispose() { disposed = true; viewer?.close(); if (registered) {
            host().ChromeUtils.unregisterWindowActor(ACTOR);
            registered = false;
        } },
    };
}
