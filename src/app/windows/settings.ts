import type { ServiceMap } from '../../contracts/services.js';
import type { UiContribution, UiSettingsSectionContribution } from '../../contracts/agent.js';
import { createSettingsController } from '../../ui/settings-state.js';
import { mountSettingsWindow } from '../../ui/dom/settings-window.js';
import { currentWindow } from '../../ui/dom/dom-types.js';
import type { UiPreferences, UiPreferenceStore } from '../../ui/settings-state.js';
import { createMemoryPreferenceStore } from '../../ui/settings-state.js';
import { renderAgentSettingsSection, type AgentSettingValue } from './agent-settings.js';
import { mountCloudSyncSettings, type CloudSyncSettingsHandle } from './cloud-sync-settings.js';

interface SettingsArgs {
  institutionAccess?:import('../../ui/institution-access.js').InstitutionAccess;
  openExternal?:(url:string)=>void;
  sourceCredentials?:import('../../ui/source-credentials.js').SourceCredentialAccess;
  cloudSyncSettings?: CloudSyncSettingsHandle;
  services: ServiceMap;
  preferences?: UiPreferences;
  preferenceStore?: UiPreferenceStore;
  /** 13 的设置区块描述符（只读；渲染由本窗口用 11 的 DOM 辅助完成）。 */
  agentContribution?: UiContribution;
  agentSettings?: Record<string, AgentSettingValue>;
  saveAgentSettings?: (patch: Record<string, AgentSettingValue>) => void;
}

const args = (currentWindow()?.arguments?.[0] as SettingsArgs | undefined) ?? null;
const win = currentWindow();

if (!args?.services) {
  const status = win?.document.getElementById('config-status');
  if (status) status.textContent = '缺少服务参数，请从“工具 → 论文补全设置…”打开。';
} else {
  const controller = createSettingsController({
    settings: args.services.settings,
    preferences: args.preferenceStore ?? createMemoryPreferenceStore(args.preferences),
    ai: args.services.ai,
  });
  const disposeSettings=mountSettingsWindow({ controller,sourceCredentials:args.sourceCredentials,openExternal:args.openExternal,institutionAccess:args.institutionAccess });
  win?.addEventListener('unload',disposeSettings);
  void controller.load();

  // 13 只给描述符；用 11 的 DOM 辅助渲染到同一个 #sections 容器。
  const sections: UiSettingsSectionContribution[] = args.agentContribution?.settingsSections ?? [];
  const doc = win?.document;
  const container = doc?.getElementById('sections');
  if (doc && container) {
    if (args.cloudSyncSettings) {
      const dispose = mountCloudSyncSettings(doc, container, args.cloudSyncSettings);
      win?.addEventListener('unload', dispose);
    }
    for (const section of sections) {
      renderAgentSettingsSection({
        doc,
        container,
        section,
        values: args.agentSettings ?? {},
        onChange: (key, value) => {
          args.saveAgentSettings?.({ [key]: value });
        },
      });
    }
  }
}
