/**
 * AI 服务商预设：选中后自动填好接口地址与常用模型名，用户仍可改写。
 *
 * 只收录官方公开的 OpenAI 兼容入口；其余聚合网关一律走「自定义」，
 * 避免把未经核实的地址写进配置。
 */
export interface AiProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  /** 选择后显示在地址下方的说明。 */
  note: string | null;
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    note: null,
  },
  {
    id: 'anthropic',
    label: 'Anthropic（Claude）',
    baseUrl: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-5',
    note: 'Anthropic 的 OpenAI 兼容层走 /v1。',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    note: null,
  },
  {
    id: 'opencode-go',
    label: 'OpenCode Go',
    // 聚合网关的地址因账号而异，这里不写死；选中后由用户填自己的 OpenAI 兼容地址。
    baseUrl: '',
    model: '',
    note: 'OpenCode Go 需要填你自己账号的接入地址（以 /v1 结尾）与模型名。',
  },
  {
    id: 'custom',
    label: '自定义（自己填地址）',
    baseUrl: '',
    model: '',
    note: null,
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
  const matched = AI_PROVIDER_PRESETS.find(
    (preset) => preset.baseUrl && value.startsWith(preset.baseUrl.toLowerCase()),
  );
  return matched?.id ?? 'custom';
}
