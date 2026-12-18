// 会话导出只序列化服务端载荷；不从正在渲染的消息缓存重建另一份。
export function contextFilename(title, format) {
  const name = String(title || '会话').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\\/:*?"<>|]/g, '_').slice(0, 60).replace(/[. ]+$/, '');
  const base = !name || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name) ? '会话' : name;
  return `${base}${format === 'md' ? '.md' : '.context.json'}`;
}

export function contextMarkdown(ctx, { shareOnly = false } = {}) {
  const chat = ctx.chat || {};
  const singleLine = (text) => String(text || '').replace(/[\r\n]+/g, ' ');
  const lines = [`# ${singleLine(chat.title) || '会话'}`, '', `- 导出时间：${ctx.exported_at || ''}`];
  if (!shareOnly) {
    lines.push(`- 工作目录：${singleLine(chat.cwd) || '未设置'}`, `- 模型：${singleLine(chat.model?.model_id) || '未记录'}`);
  }
  if (ctx.redacted) lines.push('- 已应用已知凭据与自定义规则脱敏；分享前请复核内容。');
  lines.push('');
  if (!shareOnly && chat.summary) lines.push('## 会话摘要', '', chat.summary, '');
  for (const m of ctx.messages || []) {
    lines.push(m.role === 'user' ? '## 用户' : `## 助手${!shareOnly && m.model ? ` · ${singleLine(m.model)}` : ''}`, '');
    if (!shareOnly) {
      const steps = Array.isArray(m.steps) ? m.steps : [];
      const calls = steps.filter((s) => s?.type === 'tool');
      if (steps.length) {
        lines.push(`<details><summary>工具轨迹（${calls.length} 次调用）</summary>`, '');
        for (const s of steps) {
          if (s?.type === 'tool') lines.push(`- 调用 ${singleLine(s.name)}：${JSON.stringify(s.args || {}).slice(0, 200)}`);
          else if (s?.type === 'result') lines.push(`- ${singleLine(s.name)} 回执：${String(s.error || s.output || '').split('\n')[0].slice(0, 200)}`);
          else if (s?.type === 'note') lines.push(`- ${singleLine(s.message)}`);
        }
        lines.push('', '</details>', '');
      }
      if (String(m.reasoning || '').trim()) lines.push('<details><summary>推理记录</summary>', '', m.reasoning, '', '</details>', '');
    }
    lines.push(m.content || '', '');
  }
  return lines.join('\n');
}

export function downloadContext(ctx, format, options) {
  const markdown = format === 'md';
  const url = URL.createObjectURL(new Blob([markdown ? contextMarkdown(ctx, options) : JSON.stringify(ctx, null, 2)], {
    type: markdown ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8',
  }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = contextFilename(ctx.chat?.title, format);
    a.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}
