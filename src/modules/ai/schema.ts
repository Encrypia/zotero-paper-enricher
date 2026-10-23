export interface SchemaIssue {
  path: string;
  reason: string;
}

export interface SchemaValidation {
  ok: boolean;
  /** 只保留结构声明的字段；多余字段被丢弃。 */
  value: unknown;
  issues: SchemaIssue[];
}

const SUPPORTED_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'] as const;
const MAX_DEPTH = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readTypes(node: Record<string, unknown>): string[] | null {
  const type = node.type;
  if (typeof type === 'string') return [type];
  if (Array.isArray(type)) {
    const types = type.filter((item): item is string => typeof item === 'string');
    return types.length ? types : null;
  }
  return null;
}

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case 'object':
      return isRecord(value);
    case 'array':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    default:
      return false;
  }
}

interface NodeResult {
  ok: boolean;
  value: unknown;
}

const FAIL: NodeResult = { ok: false, value: null };

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function validateNode(
  node: unknown,
  value: unknown,
  path: string,
  issues: SchemaIssue[],
  depth: number,
): NodeResult {
  if (depth > MAX_DEPTH) {
    issues.push({ path, reason: '结构嵌套过深' });
    return FAIL;
  }
  if (node === true) return { ok: true, value };
  if (node === false) {
    issues.push({ path, reason: '结构不允许任何值' });
    return FAIL;
  }
  if (!isRecord(node)) {
    issues.push({ path, reason: '结构节点必须是对象或布尔值' });
    return FAIL;
  }

  if (Array.isArray(node.enum) && !node.enum.some((item) => sameJson(item, value))) {
    issues.push({ path, reason: '取值不在枚举范围内' });
    return FAIL;
  }

  const types = readTypes(node);
  if (types && !types.some((type) => matchesType(type, value))) {
    issues.push({ path, reason: `类型应为 ${types.join('|')}` });
    return FAIL;
  }

  const inferred = isRecord(value) && isRecord(node.properties)
    ? 'object'
    : Array.isArray(value) && node.items !== undefined
      ? 'array'
      : null;
  const matched = types ? types.find((type) => matchesType(type, value)) ?? null : inferred;

  switch (matched) {
    case 'object': {
      const source = value as Record<string, unknown>;
      const properties = isRecord(node.properties) ? node.properties : {};
      const required = Array.isArray(node.required)
        ? node.required.filter((key): key is string => typeof key === 'string')
        : [];
      for (const key of required) {
        if (!(key in source)) issues.push({ path: `${path}.${key}`, reason: '缺少必填字段' });
      }
      const result: Record<string, unknown> = {};
      for (const [key, childSchema] of Object.entries(properties)) {
        if (!(key in source)) continue;
        const child = validateNode(childSchema, source[key], `${path}.${key}`, issues, depth + 1);
        if (child.ok) result[key] = child.value;
      }
      return { ok: true, value: result };
    }
    case 'array': {
      const items = node.items;
      const source = value as unknown[];
      if (typeof node.minItems === 'number' && source.length < node.minItems) {
        issues.push({ path, reason: `至少需要 ${node.minItems} 项` });
      }
      if (typeof node.maxItems === 'number' && source.length > node.maxItems) {
        issues.push({ path, reason: `最多允许 ${node.maxItems} 项` });
      }
      const result: unknown[] = [];
      source.forEach((item, index) => {
        if (items === undefined) {
          result.push(item);
          return;
        }
        const child = validateNode(items, item, `${path}[${index}]`, issues, depth + 1);
        if (child.ok) result.push(child.value);
      });
      return { ok: true, value: result };
    }
    case 'string': {
      const text = value as string;
      if (typeof node.minLength === 'number' && text.length < node.minLength) {
        issues.push({ path, reason: `长度不能少于 ${node.minLength}` });
      }
      if (typeof node.maxLength === 'number' && text.length > node.maxLength) {
        issues.push({ path, reason: `长度不能超过 ${node.maxLength}` });
      }
      return { ok: true, value: text };
    }
    case 'number':
    case 'integer': {
      const numeric = value as number;
      if (typeof node.minimum === 'number' && numeric < node.minimum) {
        issues.push({ path, reason: `不得小于 ${node.minimum}` });
      }
      if (typeof node.maximum === 'number' && numeric > node.maximum) {
        issues.push({ path, reason: `不得大于 ${node.maximum}` });
      }
      return { ok: true, value: numeric };
    }
    default:
      return { ok: true, value };
  }
}

/**
 * 严格按约定结构校验并归一化生成结果。
 *
 * - 必需字段缺失、类型不符、枚举越界、超出长度/数量限制 → 失败；
 * - 结构外的多余字段直接丢弃，不写进返回值；
 * - 只支持本项目用到的 JSON Schema 子集（type/properties/required/items/enum/长度与数值限制）。
 */
export function validateStructuredValue(schema: unknown, raw: unknown): SchemaValidation {
  const issues: SchemaIssue[] = [];
  const node = validateNode(schema, raw, '$', issues, 0);
  if (!node.ok || issues.length) {
    return { ok: false, value: null, issues: issues.length ? issues : [{ path: '$', reason: '结构校验失败' }] };
  }
  return { ok: true, value: node.value, issues };
}

function walkSchema(node: unknown, path: string, issues: string[], depth: number): void {
  if (depth > MAX_DEPTH) {
    issues.push(`${path}: 结构嵌套过深`);
    return;
  }
  if (node === true || node === false) return;
  if (!isRecord(node)) {
    issues.push(`${path}: 结构节点必须是对象或布尔值`);
    return;
  }
  const types = readTypes(node);
  if (types) {
    for (const type of types) {
      if (!(SUPPORTED_TYPES as readonly string[]).includes(type)) issues.push(`${path}: 不支持的类型 ${type}`);
    }
  }
  if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length === 0)) {
    issues.push(`${path}: enum 必须是非空数组`);
  }
  if (node.properties !== undefined) {
    if (!isRecord(node.properties)) {
      issues.push(`${path}: properties 必须是对象`);
    } else {
      for (const [key, child] of Object.entries(node.properties)) {
        walkSchema(child, `${path}.${key}`, issues, depth + 1);
      }
    }
  }
  if (node.required !== undefined) {
    if (!Array.isArray(node.required) || node.required.some((key) => typeof key !== 'string')) {
      issues.push(`${path}: required 必须是字符串数组`);
    } else {
      const properties = isRecord(node.properties) ? node.properties : {};
      for (const key of node.required) {
        if (typeof key === 'string' && !(key in properties)) {
          issues.push(`${path}: required 字段 ${key} 未在 properties 中声明`);
        }
      }
    }
  }
  if (node.items !== undefined) walkSchema(node.items, `${path}[]`, issues, depth + 1);
  const effective = types?.[0] ?? (node.properties !== undefined ? 'object' : null);
  if (effective === 'array' && node.items === undefined) issues.push(`${path}: 数组结构必须声明 items`);
}

/**
 * 发送前检查结构本身是否可用：不可用的结构不必花钱让服务端报错。
 * 根必须是 object（结构化任务都产出对象）。
 */
export function describeSchemaIssues(schema: unknown): string[] {
  if (!isRecord(schema)) return ['schema 必须是 JSON Schema 对象'];
  const issues: string[] = [];
  const types = readTypes(schema);
  const effective = types?.[0] ?? (schema.properties !== undefined ? 'object' : null);
  if (effective !== 'object') issues.push('根结构必须是 type: "object"');
  walkSchema(schema, '$', issues, 0);
  return issues;
}
