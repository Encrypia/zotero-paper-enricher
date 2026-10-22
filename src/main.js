(function (root) {
  'use strict';
  const Z = root.Zotero, C = root.PaperEnricherCore;
  const ID = 'paper-enricher-menu';
  const supported = new Set(['journalArticle', 'conferencePaper', 'preprint', 'thesis', 'book', 'bookSection', 'report']);
  const app = {
    alive: true, busy: false, dialogs: new Set(), jobs: [], listeners: new Set(), manualPreviews: new WeakSet(),
    start() { Z.PaperEnricher = this; for (const w of Z.getMainWindows()) this.addMenu(w); },
    addMenu(w) {
      if (w.document.getElementById(ID)) return;
      const popup = w.document.getElementById('zotero-itemmenu');
      if (!popup) return;
      const el = w.document.createXULElement('menuitem');
      el.id = ID; el.setAttribute('label', '补全缺失摘要与 PDF');
      el.addEventListener('command', () => this.open(w)); popup.appendChild(el);
    },
    removeMenu(w) { w.document.getElementById(ID)?.remove(); },
    stop() {
      this.alive = false;
      for (const job of this.jobs) job.cancelled = true;
      for (const w of Z.getMainWindows()) this.removeMenu(w);
      for (const w of this.dialogs) { try { w.close(); } catch (_) {} }
      this.dialogs.clear(); this.listeners.clear();
      if (Z.PaperEnricher === this) delete Z.PaperEnricher;
    },
    open(w) {
      if (this.busy) {
        const existing = [...this.dialogs].find(d => !d.closed);
        if (existing) { existing.focus(); return existing; }
      }
      const args = {app: this, origin: w, selectedItems:w.ZoteroPane.getSelectedItems().slice()};
      const dialog = w.openDialog('chrome://paper-enricher/content/ui.xhtml', 'paper-enricher', 'chrome,centerscreen,resizable,width=1080,height=740', args);
      this.dialogs.add(dialog);
      return dialog;
    },
    emit() { for (const fn of this.listeners) { try { fn(); } catch (e) { Z.logError(e); } } },
    cancelled(job) { return job.cancelled || !this.alive; },
    checkpoint(job) { if (this.cancelled(job)) throw new Error('任务已停止'); },
    async localPDF(item) {
      for (const id of item.getAttachments()) {
        const file = Z.Items.get(id);
        if (file?.attachmentContentType === 'application/pdf' && await file.fileExists()) return file;
      }
      return null;
    },
    async select(w, mode, recursive, selectedItems) {
      let items;
      if (mode === 'selected') items = selectedItems || w.ZoteroPane.getSelectedItems();
      else {
        const collection = w.ZoteroPane.getSelectedCollection();
        if (!collection) throw new Error('请先选择一个收藏夹；本插件不默认扫描整个文库');
        const search = new Z.Search(); search.libraryID = collection.libraryID;
        search.addCondition('collectionID', 'is', collection.id);
        if (recursive) search.addCondition('recursive', 'true');
        items = await Z.Items.getAsync(await search.search());
      }
      const unique = new Map();
      for (let item of items) {
        if (!item?.isRegularItem() || item.deleted || item.isFeedItem || !supported.has(item.itemType)) continue;
        if (/^addon item$/i.test(String(item.getField('title')).trim())) continue;
        unique.set(item.id, item);
      }
      return [...unique.values()];
    },
    async preview(w, options, selectedItems) {
      const items = await this.select(w, options.scope, options.recursive, selectedItems);
      const rows = [];
      for (const item of items) {
        const library = Z.Libraries.get(item.libraryID);
        const abstractMissing = !String(item.getField('abstractNote') || '').trim();
        const pdf = await this.localPDF(item);
        const doi = C.doi(item.getField('DOI') || item.getExtraField?.('DOI'));
        rows.push({id: item.id, key: item.key, libraryID: item.libraryID, title: item.getField('title'), doi,
          abstractMissing, pdfMissing: !pdf, editable: !!library?.editable, filesEditable: !!library?.filesEditable,
          abstractStatus: abstractMissing ? '待补齐' : '已有摘要', pdfStatus: pdf ? '已有本地 PDF' : '待查找', sources: [], errors: []});
      }
      return rows;
    },
    async request(url, job, responseType) {
      for (let attempt = 0; attempt < 2; attempt++) {
        this.checkpoint(job);
        try {
          const response = await Z.HTTP.request('GET', url, {responseType, timeout:attempt ? 25000 : 18000, errorDelayMax:0, noRetryOnThrottle:true});
          this.checkpoint(job);
          return response;
        } catch (e) {
          this.checkpoint(job);
          const status = Number(e?.status || e?.xmlhttp?.status || 0);
          const transient = [502,503,504].includes(status) || (!status && /timeout|timed out|NS_ERROR_NET_TIMEOUT|连接至服务器时发生错误/i.test(String(e?.message || e)));
          if (attempt || !transient) throw e;
          await Z.Promise.delay(1200);
        }
      }
    },
    async json(url, job) {
      return (await this.request(url, job, 'json')).response;
    },
    async openDOI(row) {
      const item = await this.manualItem(row);
      const doi = C.doi(item.getField('DOI') || item.getExtraField?.('DOI'));
      if (!doi) throw new Error('此条目没有有效 DOI');
      const url = 'https://doi.org/' + doi;
      Z.launchURL(url);
      return url;
    },
    async manualItem(row) {
      const item = await Z.Items.getAsync(row.id);
      if (!item || item.deleted || !item.isRegularItem() || item.key !== row.key || item.libraryID !== row.libraryID) throw new Error('目标条目已改变，请重新扫描');
      return item;
    },
    async previewManual(row, input, source) {
      if (this.busy) throw new Error('请等待当前任务结束后再手动补齐');
      const item = await this.manualItem(row);
      if (!Z.Libraries.get(item.libraryID)?.editable) throw new Error('文库无条目写入权限');
      if (String(item.getField('abstractNote') || '').trim()) throw new Error('条目已有摘要，已保留；无需再次写入');
      const text = String(input || '').replace(/\r\n?/g, '\n').trim();
      if (text.length < 40 || text.length > 20000) throw new Error('请仅粘贴摘要正文（40–20000 字符）');
      if (/<(?:html|body|script)\b/i.test(text)) throw new Error('请粘贴摘要正文，不要粘贴网页代码');
      const sourceURL = String(source || '').trim();
      if (!/^https?:\/\/[^\s]+$/i.test(sourceURL) || /^https?:\/\/[^/]*@/i.test(sourceURL)) throw new Error('请填写摘要来源网页的 http/https 地址');
      const doi = C.doi(item.getField('DOI') || item.getExtraField?.('DOI'));
      const ticket = Object.freeze({id:item.id, key:item.key, libraryID:item.libraryID, title:item.getField('title'), doi, text, sourceURL});
      this.manualPreviews.add(ticket);
      return ticket;
    },
    async saveManual(ticket, confirmed) {
      if (!confirmed) throw new Error('请先核对目标文献与摘要内容，并勾选确认');
      if (!ticket || !this.manualPreviews.has(ticket)) throw new Error('请先预览摘要；修改后需要重新预览');
      if (this.busy) throw new Error('已有任务运行中');
      this.busy = true;
      let job;
      try {
        const item = await this.manualItem(ticket);
        if (C.doi(item.getField('DOI') || item.getExtraField?.('DOI')) !== ticket.doi) throw new Error('目标 DOI 已改变，请重新预览');
        if (!Z.Libraries.get(item.libraryID)?.editable) throw new Error('文库无条目写入权限');
        if (String(item.getField('abstractNote') || '').trim()) throw new Error('条目已有摘要，已保留');
        const row = {id:item.id,key:item.key,libraryID:item.libraryID,title:item.getField('title'),doi:ticket.doi,abstractStatus:'待写入',sources:[{kind:'abstract',method:'manual-paste',url:ticket.sourceURL,userConfirmed:true}],errors:[]};
        job = {id:'manual-' + Date.now(),started:new Date().toISOString(),cancelled:false,status:'手动摘要待写入',options:{abstract:true,pdf:false,manual:true},rows:[row]};
        this.jobs.push(job);
        await this.persist(job);
        this.checkpoint(job);
        if (String(item.getField('abstractNote') || '').trim()) throw new Error('条目已有摘要，已保留');
        this.manualPreviews.delete(ticket);
        item.setField('abstractNote', ticket.text);
        try { await item.saveTx(); }
        catch (e) { row.abstractStatus = '摘要写入结果待核查'; throw e; }
        row.abstractStatus = '已补齐摘要'; row.abstractCharacters = ticket.text.length;
        job.status = '手动摘要已写入'; job.finished = new Date().toISOString();
        try { await this.persist(job); } catch (e) { job.status += '；最终日志保存失败'; Z.logError(e); }
        return job;
      } catch (e) {
        if (job) { job.status = C.classifyError(e); job.finished = new Date().toISOString(); try { await this.persist(job); } catch (_) {} }
        throw e;
      } finally { this.busy = false; this.emit(); }
    },
    async abstract(item, row, job) {
      const doi = row.doi;
      const attempt = async (name, lookup) => {
        this.checkpoint(job);
        row.attempts ||= [];
        if (job.rateLimitedSources?.has(name)) { row.attempts.push({provider:name,status:'本批次已限流，跳过'}); return null; }
        row.abstractStatus = `正在尝试：${name}`; this.emit();
        const entry = {provider:name,status:'请求中'}; row.attempts.push(entry);
        try {
          const result = await lookup(); this.checkpoint(job);
          const text = result ? C.clean(result.text) : '';
          entry.status = text.length >= 40 && text.length <= 20000 ? '已找到摘要' : '无匹配摘要';
          return entry.status === '已找到摘要' ? {...result, text, provider:name} : null;
        } catch (e) {
          if (this.cancelled(job)) throw e;
          const status = Number(e?.status || e?.xmlhttp?.status || 0);
          if (status === 404) { entry.status = '无匹配记录'; return null; }
          entry.status = C.classifyError(e);
          if (status === 429) { job.rateLimitedSources ||= new Set(); job.rateLimitedSources.add(name); }
          row.errors.push(`${name}: ${entry.status}`); return null;
        }
      };
      if (doi) {
        let url = 'https://api.crossref.org/works/' + encodeURIComponent(doi);
        let result = await attempt('Crossref', async () => ({text:C.crossref((await this.json(url, job)).message, doi), source:url}));
        if (result) return result;
        url = 'https://api.openalex.org/works/https://doi.org/' + encodeURIComponent(doi) + '?select=id,doi,abstract_inverted_index';
        result = await attempt('OpenAlex', async () => ({text:C.openalex(await this.json(url, job), doi), source:url}));
        if (result) return result;
        url = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=' + encodeURIComponent('DOI:"' + doi + '"') + '&format=json&resultType=core&pageSize=5';
        result = await attempt('Europe PMC', async () => {
          const records = (await this.json(url, job)).resultList?.result || [];
          return {text: records.map(r => C.europe(r, doi)).find(Boolean) || '', source:url};
        });
        if (result) return result;
        url = 'https://api.semanticscholar.org/graph/v1/paper/DOI:' + encodeURIComponent(doi) + '?fields=title,abstract,externalIds,url';
        result = await attempt('Semantic Scholar', async () => ({text:C.semantic(await this.json(url, job), doi), source:url}));
        if (result) return result;
        url = 'https://api.datacite.org/dois/' + encodeURIComponent(doi);
        result = await attempt('DataCite', async () => ({text:C.datacite(await this.json(url, job), doi), source:url}));
        if (result) return result;
        result = await attempt('PubMed', async () => {
          const base = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
          const search = await this.json(base + 'esearch.fcgi?db=pubmed&term=' + encodeURIComponent('"' + doi + '"[doi]') + '&retmode=json&retmax=5', job);
          const ids = (search.esearchresult?.idlist || []).filter(x => /^\d+$/.test(x));
          if (!ids.length) return null;
          await Z.Promise.delay(400); this.checkpoint(job);
          const response = await this.request(base + 'efetch.fcgi?db=pubmed&id=' + ids.join(',') + '&retmode=xml', job, 'text');
          const xml = typeof response.response === 'string' ? response.response : response.responseText;
          if (!xml?.trim()) return null;
          const Parser = Z.getMainWindow()?.DOMParser;
          if (!Parser) throw new Error('XML 解析器未就绪');
          const doc = new Parser().parseFromString(xml, 'application/xml');
          if (doc.querySelector('parsererror')) throw new Error('PubMed 返回了无效 XML');
          for (const record of doc.querySelectorAll('PubmedArticle, PubmedBookArticle')) {
            const data = {dois:[...record.querySelectorAll('PubmedData > ArticleIdList > ArticleId[IdType="doi"], PubmedBookData > ArticleIdList > ArticleId[IdType="doi"]')].map(x => x.textContent),abstractParts:[...record.querySelectorAll('Article > Abstract > AbstractText, BookDocument > Abstract > AbstractText')].map(x => ({label:x.getAttribute('Label') || '',text:x.textContent}))};
            const text = C.pubmed(data, doi);
            const pmid = record.querySelector('MedlineCitation > PMID, BookDocument > PMID')?.textContent;
            if (text && /^\d+$/.test(pmid || '')) return {text,source:'https://pubmed.ncbi.nlm.nih.gov/' + pmid + '/'};
          }
          return null;
        });
        if (result) return result;
        // A DOI-bound publisher page may expose the original abstract even when Crossref does not.
        result = await attempt('出版社页面', async () => {
          this.checkpoint(job);
          const page = await this.request('https://doi.org/' + doi, job, 'text');
          this.checkpoint(job);
          const html = typeof page.response === 'string' ? page.response : page.responseText;
          if (!html?.trim()) throw new Error('出版社返回空页面，可使用“打开 DOI 页面”后手动粘贴摘要');
          if (/verify.{0,30}(?:robot|human)|captcha|just a moment|enable javascript/i.test(html.slice(0, 12000)) && !/citation_abstract/i.test(html)) throw new Error('出版社页面需要浏览器验证，请打开 DOI 页面后手动粘贴摘要');
          const Parser = Z.getMainWindow()?.DOMParser;
          if (!Parser) throw new Error('网页解析器未就绪，请稍后重试或手动粘贴摘要');
          const doc = new Parser().parseFromString(html, 'text/html');
          if (!doc?.querySelectorAll) throw new Error('未取得可解析网页，请打开 DOI 页面后手动粘贴摘要');
          const metaDOI = [...doc.querySelectorAll('meta[name], meta[property]')].find(m => /^(citation_doi|dc\.identifier|prism\.doi)$/i.test(m.getAttribute('name') || m.getAttribute('property') || '') && C.doi(m.content) === doi);
          if (!metaDOI) return null;
          const meta = [...doc.querySelectorAll('meta[name], meta[property]')].find(m => /^(citation_abstract|dcterms\.abstract)$/i.test(m.getAttribute('name') || m.getAttribute('property') || ''));
          return meta ? {text:meta.content, source:page.responseURL || 'https://doi.org/' + doi} : null;
        });
        if (result) return result;
        // DOI translators are used in non-saving mode: never create duplicate items.
        result = await attempt('Zotero DOI 元数据', async () => {
          this.checkpoint(job);
          const tr = new Z.Translate.Search(); tr.setIdentifier({DOI:doi});
          const translators = await tr.getTranslators(); this.checkpoint(job);
          if (!translators.length) return null;
          tr.setTranslator(translators);
          const data = await tr.translate({libraryID:false, saveAttachments:false}); this.checkpoint(job);
          const candidate = data.find(x => C.doi(x.DOI) === doi && C.clean(x.abstractNote).length >= 40);
          return candidate ? {text:candidate.abstractNote, source:'https://doi.org/' + doi} : null;
        });
        if (result) return result;
      }
      const pdf = await this.localPDF(item);
      if (pdf) {
        const result = await attempt('本地 PDF 原文摘要', async () => {
          this.checkpoint(job);
          const data = await Z.PDFWorker.getFullText(pdf.id, 3); this.checkpoint(job);
          const source = pdf.libraryID === Z.Libraries.userLibraryID ? `zotero://open-pdf/library/items/${pdf.key}` : `Zotero attachment libraryID=${pdf.libraryID} key=${pdf.key}`;
          return {text:C.extractAbstract(data.text), source};
        });
        if (result) return result;
      }
      return null;
    },
    async persist(job) {
      const dir = Z.File.pathToFile(Z.DataDirectory.dir); dir.append('paper-enricher');
      await Z.File.createDirectoryIfMissingAsync(dir.path);
      const file = dir.clone(); file.append(job.id + '.json');
      const snapshot = {schema:1, id:job.id, started:job.started, finished:job.finished || null, options:job.options,
        cancelled:job.cancelled, status:job.status, rows:job.rows};
      await Z.File.putContentsAsync(file.path, JSON.stringify(snapshot, null, 2));
      job.logPath = file.path;
    },
    async run(rows, options) {
      if (this.busy) throw new Error('已有任务运行中，请等待或停止当前任务');
      if (!options.abstract && !options.pdf) throw new Error('至少选择一个处理功能');
      this.busy = true;
      const job = {id:'run-' + Date.now(), started:new Date().toISOString(), cancelled:false, status:'运行中', options:{...options}, rows};
      this.jobs.push(job); this.emit();
      try {
        await this.persist(job); // A writable journal is required before any mutation.
        for (const row of rows) {
          if (this.cancelled(job)) break;
          const item = await Z.Items.getAsync(row.id);
          if (!item || item.deleted || !item.isRegularItem()) { row.errors.push('条目已删除或不可用'); continue; }
          if (options.abstract) {
            if (String(item.getField('abstractNote') || '').trim()) row.abstractStatus = '已有摘要，保留';
            else if (!row.editable) row.abstractStatus = '文库无条目写入权限';
            else {
              row.abstractStatus = '正在获取原文摘要…'; this.emit();
              try {
                const result = await this.abstract(item, row, job); this.checkpoint(job);
                if (!result) row.abstractStatus = row.doi ? '未找到可靠原文摘要' : '无 DOI，且未提取到 PDF 原文摘要';
                else if (C.shouldWrite(item.getField('abstractNote'), result.text)) {
                  // Store intent before saving, and recheck the field immediately before write.
                  row.sources.push({kind:'abstract', provider:result.provider, url:result.source});
                  row.abstractStatus = '待写入'; await this.persist(job); this.checkpoint(job);
                  if (C.shouldWrite(item.getField('abstractNote'), result.text)) {
                    item.setField('abstractNote', result.text);
                    try { await item.saveTx(); }
                    catch (e) { job.cancelled = true; row.abstractStatus = '摘要写入结果待核查'; throw e; }
                    row.abstractStatus = '已补齐摘要'; row.abstractCharacters = result.text.length;
                  } else row.abstractStatus = '已有摘要，保留';
                } else row.abstractStatus = '已有摘要，保留';
              } catch (e) { if(row.abstractStatus !== '摘要写入结果待核查') row.abstractStatus = this.cancelled(job) ? '已停止' : '摘要获取失败'; row.errors.push(C.classifyError(e)); }
            }
          }
          if (this.cancelled(job)) { await this.persist(job); break; }
          if (options.pdf && !await this.localPDF(item)) {
            if (!row.filesEditable) row.pdfStatus = '文库无附件写入权限';
            else {
              row.pdfStatus = '正在查找可访问全文…'; this.emit();
              try {
                const resolvers = Z.Attachments.getFileResolvers(item, ['doi','url','oa']);
                if (!resolvers.length) row.pdfStatus = '缺少 DOI/URL，无法自动定位';
                else {
                  const file = await Z.Attachments.addFileFromURLs(item, resolvers, {
                    onBeforeRequest: () => { this.checkpoint(job); },
                    onAccessMethodStart: method => { row.pdfStatus = `查找中：${method}`; this.emit(); }
                  });
                  row.pdfStatus = file ? (file.attachmentContentType === 'application/pdf' ? '已下载 PDF' : '已获取全文文件（非 PDF）') : '未找到可访问全文';
                  if (file) row.sources.push({kind:'fulltext', itemKey:file.key, url:file.getField('url')});
                }
              } catch (e) { row.pdfStatus = this.cancelled(job) ? '已停止' : '全文获取失败'; row.errors.push(C.classifyError(e)); }
            }
          } else if (options.pdf) row.pdfStatus = '已有本地 PDF，跳过';
          if (this.cancelled(job)) { await this.persist(job); break; }
          try { await this.persist(job); } catch (e) { job.cancelled = true; throw new Error('日志保存失败，停止后续条目：' + C.classifyError(e)); }
          this.emit();
          await Z.Promise.delay(500);
        }
        job.status = this.cancelled(job) ? '已停止（可重新预览后续跑）' : '处理结束（请核对逐项结果）';
      } catch (e) { job.status = '任务中断：' + C.classifyError(e); }
      finally {
        job.finished = new Date().toISOString();
        try { await this.persist(job); } catch (e) { job.status += '；日志保存失败'; Z.logError(e); }
        this.busy = false; this.emit();
      }
      return job;
    }
  };
  root.PaperEnricher = app;
})(typeof _globalThis !== 'undefined' ? _globalThis : globalThis);
