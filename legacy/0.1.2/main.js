(function (root) {
  'use strict';
  const Z = root.Zotero, C = root.PaperEnricherCore;
  const ID = 'paper-enricher-menu';
  const supported = new Set(['journalArticle', 'conferencePaper', 'preprint', 'thesis', 'bookSection', 'report']);
  const app = {
    alive: true, busy: false, dialogs: new Set(), jobs: [], listeners: new Set(),
    start() { Z.PaperEnricher = this; for (const w of Z.getMainWindows()) this.addMenu(w); },
    addMenu(w) {
      if (w.document.getElementById(ID)) return;
      const popup = w.document.getElementById('menu_ToolsPopup');
      if (!popup) return;
      const el = w.document.createXULElement('menuitem');
      el.id = ID; el.setAttribute('label', '论文摘要与全文补全…');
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
      const args = {app: this, origin: w};
      const dialog = w.openDialog('chrome://paper-enricher/content/ui.xhtml', 'paper-enricher', 'chrome,centerscreen,resizable,width=1080,height=740', args);
      this.dialogs.add(dialog);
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
    async select(w, mode, recursive) {
      let items;
      if (mode === 'selected') items = w.ZoteroPane.getSelectedItems();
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
        if (item.parentItemID) item = Z.Items.get(item.parentItemID);
        if (!item?.isRegularItem() || item.deleted || !supported.has(item.itemType)) continue;
        if (item.getField('title') === 'Addon Item') continue;
        unique.set(item.id, item);
      }
      return [...unique.values()];
    },
    async preview(w, options) {
      const items = await this.select(w, options.scope, options.recursive);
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
    async json(url, job) {
      this.checkpoint(job);
      const response = await Z.HTTP.request('GET', url, {responseType:'json', timeout:18000, errorDelayMax:0, noRetryOnThrottle:true});
      this.checkpoint(job);
      return response.response;
    },
    async abstract(item, row, job) {
      const doi = row.doi;
      const attempt = async (name, lookup) => {
        try { const result = await lookup(); return result && C.clean(result.text).length >= 40 ? {...result, text:C.clean(result.text)} : null; }
        catch (e) { if (this.cancelled(job)) throw e; row.errors.push(`${name}: ${C.classifyError(e)}`); return null; }
      };
      if (doi) {
        let url = 'https://api.crossref.org/works/' + encodeURIComponent(doi);
        let result = await attempt('Crossref', async () => ({text:C.crossref((await this.json(url, job)).message, doi), source:url}));
        if (result) return result;
        url = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=' + encodeURIComponent('DOI:"' + doi + '"') + '&format=json&resultType=core&pageSize=5';
        result = await attempt('Europe PMC', async () => {
          const records = (await this.json(url, job)).resultList?.result || [];
          return {text: records.map(r => C.europe(r, doi)).find(Boolean) || '', source:url};
        });
        if (result) return result;
        // A DOI-bound publisher page may expose the original abstract even when Crossref does not.
        result = await attempt('出版社页面', async () => {
          this.checkpoint(job);
          const page = await Z.HTTP.request('GET', 'https://doi.org/' + doi, {responseType:'document', timeout:18000, errorDelayMax:0, noRetryOnThrottle:true});
          this.checkpoint(job);
          const doc = page.response;
          const metaDOI = [...doc.querySelectorAll('meta[name], meta[property]')].find(m => /^(citation_doi|dc\.identifier|prism\.doi)$/i.test(m.getAttribute('name') || m.getAttribute('property') || '') && C.doi(m.content) === doi);
          if (!metaDOI) return null;
          const meta = [...doc.querySelectorAll('meta[name], meta[property]')].find(m => /^(citation_abstract|dcterms\.abstract)$/i.test(m.getAttribute('name') || m.getAttribute('property') || ''));
          return meta ? {text:meta.content, source:doc.URL || 'https://doi.org/' + doi} : null;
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
                  row.sources.push({kind:'abstract', url:result.source});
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
})(globalThis);
