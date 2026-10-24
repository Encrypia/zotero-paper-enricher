/**
 * 端口发现文件。
 *
 * 为什么需要它：端口是随机的，用户与客户端不能靠固定端口猜。
 * 文件里必须写清服务标识与端口，避免与其它 MCP 桥接（例如固定 8080 的
 * cookjohn/zotero-mcp）或 Zotero 自身的 23119 端口混淆。
 *
 * 注意：发现文件只说明"端点在哪"，**不是授权**；任何请求仍需配对凭据。
 */

export const AGENT_SERVICE_ID = 'zotero-paper-enricher-agent';
export const AGENT_DISCOVERY_FILE = 'agent-endpoint.json';
export const AGENT_DISCOVERY_NOTE =
  '这是 Zotero Paper Enricher 插件的本机 Agent 端点（随机端口）。它不是 Zotero 的 23119 端口，也与 cookjohn/zotero-mcp 的 8080 无关；' +
  '来自 localhost 不代表已授权，必须先用一次性配对码配对，并在请求头携带 Bearer 凭据。';

export interface AgentDiscoveryInfo {
  service: string;
  kind: 'mcp-streamable-http' | 'json-rpc';
  url: string;
  path: string;
  port: number;
  instanceId: string;
  pluginVersion: string;
  protocolVersion: string;
  mcpProtocolVersion: string;
  createdAt: string;
  note: string;
}

export interface AgentDiscoveryInput {
  port: number;
  instanceId: string;
  pluginVersion: string;
  protocolVersion: string;
  mcpProtocolVersion: string;
  now: string;
}

export function createDiscoveryInfo(input: AgentDiscoveryInput): AgentDiscoveryInfo {
  if (!Number.isInteger(input.port) || input.port <= 0 || input.port > 65535) {
    throw new TypeError(`端口不合法：${input.port}`);
  }
  return {
    service: AGENT_SERVICE_ID,
    kind: 'mcp-streamable-http',
    path: '/mcp',
    url: `http://127.0.0.1:${input.port}/mcp`,
    port: input.port,
    instanceId: input.instanceId,
    pluginVersion: input.pluginVersion,
    protocolVersion: input.protocolVersion,
    mcpProtocolVersion: input.mcpProtocolVersion,
    createdAt: input.now,
    note: AGENT_DISCOVERY_NOTE,
  };
}

export function serializeDiscoveryInfo(info: AgentDiscoveryInfo): string {
  return `${JSON.stringify(info, null, 2)}\n`;
}

export function discoveryFilePath(directory: string, fileName: string = AGENT_DISCOVERY_FILE): string {
  return `${directory.replace(/[\\/]+$/, '')}/${fileName}`;
}

/** 由 12 注入真实文件读写；13 只负责内容与路径规则。 */
export interface AgentDiscoveryWriter {
  write(filePath: string, content: string): Promise<void>;
  remove(filePath: string): Promise<void>;
}
