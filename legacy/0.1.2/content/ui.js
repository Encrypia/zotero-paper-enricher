'use strict';
window.addEventListener('load', () => {
  const {app, origin} = window.arguments[0];
  const $ = id => document.getElementById(id);
  let rows = [], scannedOptions = null, currentJob = null, scanning = false;
  const options = () => ({scope:$('scope').value, recursive:$('recursive').checked, abstract:$('abstract').checked, pdf:$('pdf').checked});
  const describe = () => {
    const active = app.jobs[app.jobs.length - 1];
    if (active && active.rows === rows) currentJob = active;
    const running = app.busy;
    $('preview').disabled = scanning || running;
    $('run').disabled = scanning || running || !rows.length || !scannedOptions;
    $('cancel').disabled = !running || !currentJob;
    $('export').disabled = !rows.length;
    for (const id of ['scope','recursive','abstract','pdf']) $(id).disabled = scanning || running;
    $('rows').replaceChildren();
    for (const row of rows) {
      const tr = document.createElement('tr');
      for (const value of [row.title, row.abstractStatus, row.pdfStatus, [...row.sources.map(s => s.url), ...row.errors].filter(Boolean).join('\n')]) {
        const td = document.createElement('td'); td.textContent = value; tr.appendChild(td);
      }
      $('rows').appendChild(tr);
    }
    if (!scanning) $('status').textContent = currentJob ? `${currentJob.status}\n${rows.length} 篇；摘要已补齐 ${rows.filter(r=>r.abstractStatus==='已补齐摘要').length}；PDF 已下载 ${rows.filter(r=>r.pdfStatus==='已下载 PDF').length}\n记录：${currentJob.logPath || '正在创建'}` : `预览 ${rows.length} 篇：${rows.filter(r=>r.abstractMissing).length} 篇缺摘要，${rows.filter(r=>r.pdfMissing).length} 篇缺少本地 PDF。`;
  };
  app.listeners.add(describe);
  window.addEventListener('unload', () => { app.listeners.delete(describe); app.dialogs.delete(window); });
  for (const id of ['scope','recursive','abstract','pdf']) $(id).addEventListener('change', () => {scannedOptions=null; currentJob=null; $('run').disabled=true; $('status').textContent='选项已改变，请重新扫描预览。';});
  $('preview').addEventListener('click', async () => {
    scanning=true; currentJob=null; scannedOptions=null; describe(); $('status').textContent='正在扫描本地条目与附件…';
    try { const config=options(); rows=await app.preview(origin,config); scannedOptions=config; }
    catch(e) { $('status').textContent='扫描失败：'+String(e.message||e); rows=[]; }
    finally { scanning=false; if(rows.length) describe(); else { $('preview').disabled=false; for(const id of ['scope','recursive','abstract','pdf'])$(id).disabled=false; } }
  });
  $('run').addEventListener('click', async () => {
    if (!scannedOptions) return;
    try { await app.run(rows,scannedOptions); } catch(e) {$('status').textContent=String(e.message||e);} finally {describe();}
  });
  $('cancel').addEventListener('click', () => { if(currentJob) {currentJob.cancelled=true; currentJob.status='正在停止，等待当前请求返回…'; describe();} });
  $('export').addEventListener('click', async () => {
    try {
      const Z=origin.Zotero;
      const {FilePicker}=ChromeUtils.importESModule('chrome://zotero/content/modules/filePicker.mjs');
      const fp=new FilePicker(); fp.init(window,'导出补全记录',fp.modeSave); fp.appendFilter('JSON','*.json'); fp.defaultString='paper-enricher-results.json';
      const result=await fp.show();
      if(result===fp.returnOK || result===fp.returnReplace) await Z.File.putContentsAsync(fp.file,JSON.stringify({options:scannedOptions,rows},null,2));
    } catch(e) { $('status').textContent='导出失败：'+String(e.message||e); }
  });
});
