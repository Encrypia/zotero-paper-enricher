'use strict';
window.addEventListener('load', () => {
  const {app, origin, selectedItems} = window.arguments[0];
  const $ = id => document.getElementById(id);
  const config = {scope:'selected',recursive:false,abstract:true,pdf:true};
  let rows = [], currentJob = null, scanning = true, initCancelled = false;
  let manualRow = null, manualTicket = null, manualSaving = false;
  let ignoredCount = 0;
  const invalidateManual = () => {
    manualTicket = null; $('manual-confirm').checked = false;
    $('manual-save').disabled = true; $('manual-preview').hidden = true;
  };
  const previewManual = async () => {
    invalidateManual();
    if (!manualRow) return;
    const target = manualRow, text = $('manual-text').value, source = $('manual-source').value;
    try {
      const ticket = await app.previewManual(target, text, source);
      if (manualRow !== target || $('manual-text').value !== text || $('manual-source').value !== source) return;
      manualTicket = ticket;
      $('manual-preview').textContent = `${ticket.title}\nDOI：${ticket.doi || '无 DOI（请按题名核对）'}\n来源：${ticket.sourceURL}\n\n${ticket.text}`;
      $('manual-preview').hidden = false;
      $('manual-message').textContent = `预览 ${ticket.text.length} 字符。请核对内容并勾选确认后写入。`;
    } catch (e) { $('manual-message').textContent = String(e.message || e); }
  };
  const showManual = async row => {
    manualRow = row; invalidateManual();
    $('manual-panel').hidden = false;
    $('manual-target').textContent = `${row.title}\nDOI：${row.doi || '无 DOI'}\n条目：${row.key}`;
    $('manual-source').value = row.doi ? 'https://doi.org/' + row.doi : '';
    $('manual-text').value = '';
    try { $('manual-text').value = origin.Zotero.Utilities.Internal.getClipboard('text/unicode') || ''; }
    catch (_) { /* Manual paste remains available if clipboard access fails. */ }
    $('manual-message').textContent = '请粘贴摘要正文，并填写实际来源网页。';
    $('manual-panel').scrollIntoView({block:'start'});
    if ($('manual-text').value.trim()) await previewManual();
  };
  const describe = () => {
    const active = app.jobs[app.jobs.length - 1];
    if (active && active.rows === rows) currentJob = active;
    const running = app.busy;
    $('cancel').disabled = !scanning && (!running || !currentJob);
    $('export').disabled = !rows.length;
    $('manual-save').disabled = running || manualSaving || !manualTicket || !$('manual-confirm').checked;
    for (const id of ['manual-text','manual-source','manual-preview-button','manual-confirm','manual-close']) $(id).disabled = running || manualSaving;
    $('rows').replaceChildren();
    for (const row of rows) {
      const tr = document.createElement('tr');
      for (const value of [row.title, row.abstractStatus, row.pdfStatus, [...row.sources.map(s => (s.provider ? s.provider + ': ' : '') + s.url), ...row.errors].filter(Boolean).join('\n')]) {
        const td = document.createElement('td'); td.textContent = value; tr.appendChild(td);
      }
      const actions = document.createElement('td'); actions.className = 'row-actions';
      const open = document.createElement('button'); open.textContent = '打开 DOI 页面'; open.disabled = running || !row.doi;
      open.addEventListener('click', async () => { try { await app.openDOI(row); } catch(e) { $('status').textContent = String(e.message || e); } });
      const paste = document.createElement('button'); paste.textContent = '粘贴摘要并预览写入'; paste.disabled = running || manualSaving;
      paste.addEventListener('click', () => showManual(row));
      actions.append(open, paste); tr.appendChild(actions);
      $('rows').appendChild(tr);
    }
    if (!scanning) $('status').textContent = currentJob ? `${currentJob.status}\n${rows.length} 篇（已忽略 ${ignoredCount} 个非文献或重复选项）；摘要已补齐 ${rows.filter(r=>r.abstractStatus==='已补齐摘要').length}；PDF 已下载 ${rows.filter(r=>r.pdfStatus==='已下载 PDF').length}\n记录：${currentJob.logPath || '正在创建'}` : (initCancelled ? '已停止，未开始补全。' : `已识别 ${rows.length} 篇文献，非文献条目已忽略。`);
  };
  app.listeners.add(describe);
  for (const id of ['manual-text','manual-source']) $(id).addEventListener('input', invalidateManual);
  $('manual-preview-button').addEventListener('click', previewManual);
  $('manual-confirm').addEventListener('change', () => { $('manual-save').disabled = !manualTicket || !$('manual-confirm').checked || app.busy || manualSaving; });
  $('manual-close').addEventListener('click', () => { invalidateManual(); manualRow = null; $('manual-text').value = ''; $('manual-panel').hidden = true; });
  $('manual-save').addEventListener('click', async () => {
    if (manualSaving || !manualTicket) return;
    const ticket = manualTicket, row = manualRow, confirmed = $('manual-confirm').checked;
    manualSaving = true; describe();
    try {
      const job = await app.saveManual(ticket, confirmed);
      row.abstractStatus = '已补齐摘要'; row.abstractMissing = false; row.abstractCharacters = ticket.text.length;
      row.sources.push(...job.rows[0].sources);
      invalidateManual(); $('manual-message').textContent = `${job.status}\n记录：${job.logPath}`;
    } catch (e) { invalidateManual(); $('manual-message').textContent = String(e.message || e); }
    finally { manualSaving = false; describe(); }
  });
  window.addEventListener('unload', () => { app.listeners.delete(describe); app.dialogs.delete(window); });
  $('cancel').addEventListener('click', () => {
    initCancelled = true;
    if (currentJob) { currentJob.cancelled = true; currentJob.status = '正在停止，等待当前请求返回…'; }
    $('status').textContent = '正在停止…'; describe();
  });
  $('export').addEventListener('click', async () => {
    try {
      const Z=origin.Zotero;
      const {FilePicker}=ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
      const fp=new FilePicker(); fp.init(window,'导出补全记录',fp.modeSave); fp.appendFilter('JSON','*.json'); fp.defaultString='paper-enricher-results.json';
      const result=await fp.show();
      if(result===fp.returnOK || result===fp.returnReplace) await Z.File.putContentsAsync(fp.file,JSON.stringify({options:config,rows},null,2));
    } catch(e) { $('status').textContent='导出失败：'+String(e.message||e); }
  });
  // The context-menu command authorizes processing the captured selection.
  (async () => {
    $('status').textContent = '正在识别选中文献，忽略非文献条目…'; describe();
    try {
      rows = await app.preview(origin, config, selectedItems);
      ignoredCount = Math.max(0, (selectedItems || []).length - rows.length);
      scanning = false;
      if (initCancelled || window.closed) { describe(); return; }
      if (!rows.length) { describe(); $('status').textContent = '所选内容中没有可处理文献；笔记、附件、网页及插件占位条目已忽略。'; return; }
      await app.run(rows, config); describe();
    } catch (e) { scanning = false; describe(); $('status').textContent = '处理失败：' + String(e.message || e); }
  })();

});
