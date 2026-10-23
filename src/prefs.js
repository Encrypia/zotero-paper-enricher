/* 默认偏好（Zotero 以 extensions.zotero. 为前缀加载本文件）。
 *
 * 只有布尔/字符串/数字可以写在 prefs.js 里；JSON 配置（模块设置、界面偏好）
 * 以字符串保存，空串表示“尚未保存”，读取方回退到代码里的默认值。
 * 密钥永远不在这里，prefs 只保存 credentialId 引用。
 */
pref("extensions.zotero.paper-enricher.logLevel", "info");
pref("extensions.zotero.paper-enricher.ui.preferences", "");
pref("extensions.zotero.paper-enricher.settings.index", "");
pref("extensions.zotero.paper-enricher.recommend.weights", "");
pref("extensions.zotero.paper-enricher.state.recommendations", "");
