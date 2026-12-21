// 字符串形式的参数与键值对原样交给服务端解析。
export function configuration(input) {
  const name = String(input.name ?? '').trim();
  const command = String(input.command ?? '').trim();
  const url = String(input.url ?? input.serverUrl ?? '').trim();
  const cwd = String(input.cwd ?? '').trim();
  const type = String(input.transport || input.type || (url ? 'http' : 'stdio')).trim().toLowerCase();
  const transport = /^streamable[-_]?http$/.test(type) ? 'http' : type;
  if (!name || name.length > 40) throw Error('名称应为 1–40 个字符');
  if (!['stdio', 'http'].includes(transport)) throw Error('只支持 stdio 和 Streamable HTTP，不支持 ' + type);
  const local = transport === 'stdio';
  if (local) {
    if (!command) throw Error('请填写启动命令');
    if (command.length > 300 || cwd.length > 300) throw Error('命令和工作目录分别不能超过 300 个字符');
  } else if (!/^https?:\/\//i.test(url) || !URL.canParse(url) || url.length > 400) throw Error('请填写有效的 HTTP(S) 地址，最多 400 个字符');
  const args = local ? input.args ?? [] : [];
  if (typeof args !== 'string' && (!Array.isArray(args) || args.length > 24 || args.some(a => typeof a === 'object'))) throw Error('args 应为字符串或最多 24 个参数的数组');
  const pairs = (local ? input.env : input.headers) ?? {};
  if (typeof pairs !== 'string' && (typeof pairs !== 'object' || Array.isArray(pairs) || Object.entries(pairs).some(([k,v]) => !k.trim() || typeof v === 'object'))) throw Error('环境变量或请求头应为键值对象或 KEY=VALUE 文本');
  return { name, transport, command: local ? command : '', cwd: local ? cwd : '', args, env: local ? pairs : {}, url: local ? '' : url, headers: local ? {} : {}, enabled: !!input.enabled };
}

export function preview(text, servers) {
  const source = JSON.parse(text);
  const entries = Array.isArray(source) ? source.map(s => [s?.name ?? s?.id, s]) : Object.entries(source?.mcpServers ?? source?.servers ?? source ?? {});
  if (!entries.length) throw Error('没有找到服务器配置');
  const seen = new Set();
  return entries.map(([name, value]) => {
    try {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('应为服务器配置对象');
      if (value.command && (value.url || value.serverUrl)) throw Error('不能同时指定命令和地址');
      const body = configuration({ ...value, name, enabled: false });
      if (seen.has(body.name)) throw Error('名称重复');
      seen.add(body.name);
      const existing = servers.find(s => s.name === body.name);
      return { body, id: existing?.id, selected: !existing, result: '' };
    } catch (e) { throw Error(`${name || '未命名'}：${e.message}`); }
  });
}

export function state(s) {
  if (s.status === 'connecting') return 'connecting';
  if (s.connected) return 'live';
  if (!s.enabled) return 'off';
  return ['dead', 'error'].includes(s.status) ? 'error' : 'offline';
}

export function endpoint(s) {
  if (s.transport === 'stdio') return s.command;
  try { return new URL(s.url).origin; } catch { return '地址无效'; }
}
