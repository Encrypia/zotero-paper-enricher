/**
 * AI 服务商预设：选中后自动填好接口地址；模型不预设，连上服务商后按账号
 * 实际可用模型拉取（`GET {baseUrl}/models`），避免把不存在或已下线的模型名写死。
 */
export interface AiProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  /** 选择后显示在地址下方的说明。 */
  note: string | null;
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    note: null,
  },
  {
    id: 'anthropic',
    label: 'Anthropic（Claude）',
    baseUrl: 'https://api.anthropic.com/v1',
    note: 'Anthropic 的 OpenAI 兼容层走 /v1。',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    note: null,
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    note: '仅列出支持 Chat Completions 的模型；模型列表不代表账号订阅或额度已通过验证。',
  },
  {
    id: 'custom',
    label: '自定义',
    baseUrl: '',
    note: '填任意 OpenAI 兼容地址（以 /v1 结尾）。',
  },
];

export function aiProviderPreset(id: string | null | undefined): AiProviderPreset | null {
  if (!id) return null;
  return AI_PROVIDER_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** 按已有地址反推服务商，用于把旧配置显示成正确的下拉项。 */
export function guessProviderId(baseUrl: string): string {
  const value = baseUrl.trim().toLowerCase();
  if (!value) return 'custom';
  if (/^https:\/\/opencode\.ai\/(?:zen\/go\/v1|inference\/go\/(?:openai\/)?v1)\/?$/.test(value)) return 'opencode-go';
  const matched = AI_PROVIDER_PRESETS.find(
    (preset) => preset.baseUrl && value.replace(/\/+$/, '') === preset.baseUrl.toLowerCase().replace(/\/+$/, ''),
  );
  return matched?.id ?? 'custom';
}
