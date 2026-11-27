// @ts-nocheck
import { readJsonPref, writeJsonPref } from './prefs.js';
import { readDownloadState, probeDownloadDir } from './download-dir.js';
import { createCstVault } from './cst-vault.js';
const KEY = 'fulltext.cstcloud.queue';
/** Checkpoints contain identifiers and counters only; never auth tokens or signed URLs. */
export function createCstBatch(options) {
    const { prefs, gateway, vault } = options;
    const DOWNLOAD_SETTINGS_KEY = 'fulltext.downloadSettings';
    const INSTITUTION_SETTINGS_KEY = 'fulltext.institution';
    /** 读取下载检测设置：优先机构认证 JSON 里的 download 字段，再回退旧键。 */
    const readDownloadSettings = () => {
        try {
            const config = readJsonPref(prefs, INSTITUTION_SETTINGS_KEY, null);
            const saved = config && typeof config === 'object' ? config.download : null;
            if (saved && typeof saved === 'object') {
                return { enabled: saved.enabled !== false, dir: String(saved.dir ?? '') };
            }
        } catch { }
        const standalone = readJsonPref(prefs, DOWNLOAD_SETTINGS_KEY, null);
        if (standalone && typeof standalone === 'object') {
            return { enabled: standalone.enabled !== false, dir: String(standalone.dir ?? '') };
        }
        return readDownloadState(prefs);
    };
    /** 写入机构认证同一个 JSON（保留 provider/openDoi 等其它字段），并同步一份旧键。 */
    const writeDownloadSettings = (next) => {
        const settings = { enabled: next.enabled !== false, dir: String(next.dir ?? '') };
        try {
            const config = readJsonPref(prefs, INSTITUTION_SETTINGS_KEY, {}) ?? {};
            writeJsonPref(prefs, INSTITUTION_SETTINGS_KEY, { ...config, download: settings });
        } catch { }
        writeJsonPref(prefs, DOWNLOAD_SETTINGS_KEY, settings);
    };
    let diagnosing = false;
    const raw = readJsonPref(prefs, KEY, null);
    let job = raw && Array.isArray(raw.items) && Number.isInteger(raw.index) && raw.index >= 0 && raw.index <= raw.items.length ? raw : null;
    let state = { phase: job && job.index < job.items.length ? 'stopped' : 'idle', total: job?.items.length ?? 0, completed: job?.index ?? 0, saved: job?.saved ?? 0, existing: job?.existing ?? 0, failed: job?.failed ?? 0, pending: job ? job.items.length - job.index : 0, currentLabel: '', provider: '', message: job ? '可继续上次任务' : '' };
    const listeners = new Set();
    let controller = null, active = false, disposed = false, epoch = 0;
    let fieldJob = '', fieldSignal = null;
    const skippedProviders = new Set();
    let testing = false;
    const emit = (patch) => { state = { ...state, ...patch }; for (const listener of listeners)
        try {
            listener({ ...state });
        }
        catch { } };
    const save = () => { if (job)
        writeJsonPref(prefs, KEY, job); };
    /** 认证状态：运行时保存，设置页重开也能显示最近一次结论。 */
    let auth = { verified: false, checkedAt: null, message: '未测试' };
    const remember = (message) => { auth = { verified: String(message).startsWith('机构认证通过'), checkedAt: Date.now(), message }; emit({}); return message; };
    let backgroundBusy = false, backgroundAbort = null, backgroundTask = null, authRevision = 0;
    /**
     * 后台会话检查：只在启用 CSTCloud、已保存自动登录凭据且没有任务在跑时。
     * 只读 Cookie 会话（不打开窗口、不提交密码），所以不会打断用户。
     */
    const backgroundCheck = async () => {
        let config = {};
        try { config = readJsonPref(prefs, INSTITUTION_SETTINGS_KEY, {}) ?? {}; } catch { }
        const credentials = vault.status();
        if (disposed || active || backgroundBusy || state.phase === 'paused' || config.provider !== 'cstcloud' || !credentials.saved || !credentials.autoLogin || !gateway.testAuthentication)
            return;
        backgroundBusy = true;
        backgroundAbort = new AbortController();
        const revision = authRevision;
        try {
            const message = await gateway.testAuthentication(backgroundAbort.signal);
            if (message && revision === authRevision && !backgroundAbort.signal.aborted)
                remember(message);
        }
        catch { }
        finally {
            backgroundBusy = false;
            backgroundAbort = null;
        }
    };
    const monitor = setInterval(() => { if (!backgroundTask)
        backgroundTask = backgroundCheck().finally(() => { backgroundTask = null; }); }, 60000);
    monitor.unref?.();
    const run = async (confirmed = false) => {
        // 只在确实有后台检查时才让出执行权，避免把 controller 的创建推迟到 stop() 之后。
        if (backgroundTask) { backgroundAbort?.abort(); await backgroundTask; }
        if (disposed)
            throw Error('插件已停止');
        if (active)
            throw Error('机构下载正在运行');
        if (!job)
            return;
        active = true;
        controller = new AbortController();
        const signal = controller.signal, token = ++epoch;
        try {
            emit({ phase: 'running', message: '正在检查附件' });
            while (job.index < job.items.length && !signal.aborted) {
                const result = await gateway.attempt(job.items[job.index], signal, confirmed, { number: job.index + 1, total: job.items.length });
                confirmed = false;
                if (signal.aborted || token !== epoch)
                    break;
                const history = readJsonPref(prefs, 'fulltext.cstcloud.history', []);
                writeJsonPref(prefs, 'fulltext.cstcloud.history', [...history, { at: new Date().toISOString(), item: job.items[job.index], status: result.status, provider: result.provider, message: result.message }].slice(-200));
                emit({ currentLabel: result.label, provider: result.provider, message: result.message });
                if (result.status === 'paused') {
                    save();
                    emit({ phase: 'paused' });
                    gateway.openVerification();
                    return;
                }
                if (result.status === 'saved')
                    job.saved++;
                else if (result.status === 'existing')
                    job.existing++;
                else if (result.status === 'failed')
                    job.failed++;
                job.index++;
                save();
                emit({ completed: job.index, pending: job.items.length - job.index, saved: job.saved, existing: job.existing, failed: job.failed });
            }
            if (!signal.aborted && token === epoch)
                emit({ phase: 'completed', message: `完成：保存 ${job.saved} 篇，已有 ${job.existing} 篇，未获取 ${job.failed} 篇` });
        }
        catch {
            if (!signal.aborted && token === epoch) {
                save();
                emit({ phase: 'paused', message: '请求失败，任务已保留；稍后继续或打开认证窗口检查' });
            }
        }
        finally {
            active = false;
            controller = null;
            if (signal.aborted)
                emit({ phase: 'stopped', message: '已停止，可继续上次任务' });
        }
    };
    const startItems = async (items) => {
        if (active)
            throw Error('机构下载正在运行');
        const seen = new Set();
        const refs = items.filter(i => { const id = i.libraryId + '/' + i.itemKey; if (seen.has(id))
            return false; seen.add(id); return true; }).map(i => ({ libraryId: i.libraryId, itemKey: i.itemKey }));
        if (!refs.length)
            throw Error('请选择文献或收藏夹');
        job = { items: refs, index: 0, saved: 0, existing: 0, failed: 0 };
        save();
        emit({ total: refs.length, completed: 0, pending: refs.length, saved: 0, existing: 0, failed: 0 });
        await run();
    };
    const startCollection = async (collection) => { if (active)
        throw Error('机构下载正在运行'); emit({ phase: 'scanning', message: '正在读取收藏夹' }); try {
        await startItems(await options.list(collection));
    }
    catch (e) {
        emit({ phase: 'stopped' });
        throw e;
    } };
    return {
        async ensureFulltext(item, external, position, jobId) {
            if (backgroundTask) { backgroundAbort?.abort(); await backgroundTask; }
            if (active)
                throw Error('全文任务正在运行');
            if (disposed || external.aborted)
                throw Error('已停止');
            if (fieldJob !== jobId || fieldSignal !== external) {
                fieldJob = jobId;
                fieldSignal = external;
                skippedProviders.clear();
            }
            active = true;
            controller = new AbortController();
            const abort = () => controller?.abort();
            external.addEventListener('abort', abort, { once: true });
            const signal = controller.signal;
            // 这个词条在「查找全文」那条路径上曾经没有任何超时保护：
            // 内置浏览器卡死（验证页）时会一直等。这里统一加 20 秒看门狗。
            const attemptWithWatchdog = async (confirmed) => {
                const raced = await Promise.race([
                    gateway.attempt(item, signal, confirmed, position),
                    new Promise((resolve) => setTimeout(() => resolve({ status: 'timeout' }), 20000)),
                ]);
                if (raced && raced.status === 'timeout') {
                    const forced = gateway.forceHandoff
                        ? await gateway.forceHandoff(item, '', '')
                        : undefined;
                    return forced ?? { status: 'handoff', label: '', provider: '', message: '内置浏览器超时，已跳过' };
                }
                return raced;
            };
            try {
                const provider = await gateway.providerForItem?.(item);
                if (provider && skippedProviders.has(provider))
                    return { ok: false, added: false, message: '本次已跳过此出版商的认证入口' };
                // 硬看门狗：attempt 卡住（验证页无响应等）时 20 秒强制转外部。
                let result = await Promise.race([
                    gateway.attempt(item, signal, false, position),
                    new Promise((resolve) => setTimeout(() => resolve({ status: 'timeout' }), 20000)),
                ]);
                if (result && result.status === 'timeout') {
                    const forced = gateway.forceHandoff
                        ? await gateway.forceHandoff(item, '', '')
                        : undefined;
                    result = forced ?? { status: 'handoff', label: '', provider: '', message: '内置浏览器超时，已跳过' };
                }
                if (result.status === 'paused' && skippedProviders.has(result.provider))
                    return { ok: false, added: false, message: '本次已跳过此出版商的认证入口' };
                while (result.status === 'paused' && !signal.aborted) {
                    emit({ phase: 'paused', currentLabel: result.label, provider: result.provider, message: result.message });
                    gateway.openVerification();
                    // 15 秒内没完成认证就转外部，避免无限等待（内置验证页可能根本过不去）。
                    const verified = gateway.waitForVerification
                        ? await Promise.race([
                            gateway.waitForVerification(signal),
                            new Promise((resolve) => setTimeout(() => resolve(false), 15000)),
                        ])
                        : false;
                    if (!verified) {
                        // 机构登录无法完成：转外部浏览器 + 交接窗口，等用户应答后再决定。
                        const handoff = gateway.requestHandoff
                            ? await gateway.requestHandoff(item, '', result.label, result.provider || '该出版社')
                            : undefined;
                        if (handoff) {
                            result = handoff;
                            break;
                        }
                        skippedProviders.add(result.provider);
                        break;
                    }
                    result = await attemptWithWatchdog(true);
                }
                if (signal.aborted)
                    throw Error('已停止');
                const history = readJsonPref(prefs, 'fulltext.cstcloud.history', []);
                writeJsonPref(prefs, 'fulltext.cstcloud.history', [...history, { at: new Date().toISOString(), item, status: result.status, provider: result.provider, message: result.message }].slice(-200));
                // 转外部时必须等用户处理：保存成功或点“找不到，跳过”，再继续下一条。
                if (result.status === 'handoff') {
                    emit({ phase: 'paused', currentLabel: result.label, provider: result.provider, message: result.message });
                    const message = result.message;
                    emit({ phase: 'idle', message });
                    return { ok: false, added: false, message, pending: true, externalUrl: result.externalUrl };
                }
                emit({ phase: 'idle', message: result.message });
                return { ok: result.status === 'saved' || result.status === 'existing', added: result.status === 'saved', message: result.message, pending: result.status === 'handoff' };
            }
            finally {
                external.removeEventListener('abort', abort);
                controller = null;
                active = false;
            }
        },
        async testAuthentication(onProgress) { if (active || backgroundBusy)
            throw Error('认证检查或条目补全正在运行，请稍后重试'); if (!gateway.testAuthentication)
            throw Error('认证测试不可用'); active = true; testing = true; controller = new AbortController(); try {
            return remember(await gateway.testAuthentication(controller.signal, onProgress));
        }
        finally {
            active = false;
            testing = false;
            controller = null;
        } },
        cancelAuthenticationTest() { if (testing)
            controller?.abort(); },
        status: () => ({ ...state }), authenticationStatus: () => ({ ...auth }), subscribe(listener) { listeners.add(listener); listener({ ...state }); return () => { listeners.delete(listener); }; },
        probePublishers: async (onProgress) => { if (diagnosing)
            return { blocked: [], message: '已有诊断在运行，请等它结束' }; diagnosing = true; const controller = new AbortController(); try {
            return await (gateway.probePublishers?.(controller.signal, onProgress) ?? Promise.resolve({ blocked: [], message: '当前版本不支持该探测' }));
        }
        finally {
            controller.abort();
            diagnosing = false;
        } },
        probeBrowser: async (url) => { if (diagnosing)
            return { ok: false, message: '已有诊断在运行，请等它结束' }; diagnosing = true; const controller = new AbortController(); try {
            return await (gateway.probeEmbeddedBrowser?.(controller.signal, url) ?? Promise.resolve({ ok: false, message: '当前版本不支持该诊断' }));
        }
        finally {
            controller.abort();
            diagnosing = false;
        } },
        credentialStatus: () => vault.status(), saveCredential: (a, p, auto) => { vault.save(a, p, auto); authRevision++; backgroundAbort?.abort(); auth = { verified: false, checkedAt: null, message: '凭据已更新，未测试' }; emit({}); }, publisherProbe: () => readJsonPref(prefs, 'cstcloud.publisherProbe', null),
        savePublisherProbe: (state) => writeJsonPref(prefs, 'cstcloud.publisherProbe', state),
        downloadState: () => readDownloadSettings(),
        setDownloadEnabled: (enabled) => { writeDownloadSettings({ ...readDownloadSettings(), enabled: enabled === true }); },
        refreshDownloadDir: async () => { const result = await probeDownloadDir(); if (result.dir) writeDownloadSettings({ ...readDownloadSettings(), dir: result.dir }); return result; },
        setDownloadDir: (dir) => { writeDownloadSettings({ ...readDownloadSettings(), dir: String(dir ?? '').trim() }); },
        verifyState: () => readJsonPref(prefs, 'cstcloud.verifyState', null), saveVerifyState: (state) => writeJsonPref(prefs, 'cstcloud.verifyState', state), savedCredential: () => { try {
            const v = vault.read();
            return v ? { account: v.account, password: v.password } : null;
        }
        catch {
            return null;
        } }, clearCredential: () => { vault.clear(); authRevision++; backgroundAbort?.abort(); auth = { verified: false, checkedAt: null, message: '未保存' }; emit({}); },
        startItems, startCollection, startSelected: () => startItems(options.selected()),
        async startCurrentCollection() { const collection = options.currentCollection(); if (!collection)
            throw Error('请先选择收藏夹'); await startCollection(collection); },
        resume: () => run(state.phase === 'paused'), stop() { controller?.abort(); if (!active)
            emit({ phase: 'stopped', message: '已停止，可继续上次任务' }); },
        openVerification: () => gateway.openVerification(), dispose() { disposed = true; epoch++; clearInterval(monitor); backgroundAbort?.abort(); controller?.abort(); gateway.dispose(); listeners.clear(); },
    };
}

// ---- 类型声明（实现来自编译产物恢复；此文件整体 @ts-nocheck）----
import type { ItemRef, CollectionRef } from '../../contracts/identity.js';

export interface CstAttempt {
  status: 'saved' | 'existing' | 'skipped' | 'paused' | 'failed' | 'handoff';
  label: string;
  provider: string;
  message: string;
}

export interface CstGateway {
  attempt(
    item: ItemRef,
    signal: AbortSignal,
    confirmed: boolean,
    position?: { number: number; total: number },
    authenticationRedirected?: boolean,
  ): Promise<CstAttempt>;
  openVerification(): void;
  dispose(): void;
  waitForVerification?(signal: AbortSignal): Promise<boolean>;
  testAuthentication?(signal: AbortSignal, onProgress?: (text: string) => void): Promise<string>;
  providerForItem?(item: ItemRef): Promise<string>;
  probeEmbeddedBrowser?(signal: AbortSignal, url?: string): Promise<{ ok: boolean; message: string }>;
  probePublishers?(signal: AbortSignal, onProgress?: (text: string) => void): Promise<{ blocked: string[]; message: string }>;
  waitForHandoff?(): Promise<'saved' | 'skipped'>;
  forceHandoff?(item: ItemRef, label: string, publisherLabel: string): Promise<CstAttempt | undefined>;
  requestHandoff?(
    item: ItemRef,
    doi: string,
    label: string,
    publisherLabel: string,
  ): Promise<CstAttempt | undefined>;
}

export interface CstBatchOptions {
  prefs: import('./prefs.js').PrefAccess;
  gateway: CstGateway;
  vault: ReturnType<typeof import('./cst-vault.js').createCstVault>;
  selected(): ItemRef[];
  currentCollection(): CollectionRef | null;
  list(collection: CollectionRef): Promise<ItemRef[]>;
}
