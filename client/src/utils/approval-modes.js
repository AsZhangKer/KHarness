// Stable IDs are shared with the server and old /mode commands.
export const APPROVAL_MODES = ['default', 'strict', 'auto', 'exempt', 'fullsend'];
export const approvalLabels = { default: '默认审批', strict: '严格审批', auto: '自动审批', exempt: '宽松审批', fullsend: '免除审批' };
export const approvalHelp = {
  default: '越出工作目录或执行危险操作时询问。',
  strict: '修改文件或执行命令前询问。',
  auto: '按「审批模型」里设置的自动审批权限等级，将需要确认的操作交给审批模型自动裁决；未配置或结论不明确时由你确认。',
  exempt: '普通操作减少确认，仍保留高权限确认和权限规则。',
  fullsend: '跳过逐次审批及部分权限检查，不开放 KHarness 的私有数据。',
};

export function exemptionWarning(scope) {
  const who = scope === 'global' ? '未单独设置审批的会话' : '当前会话';
  return `${who}将跳过黑名单、项目目录边界和高权限确认（包括全屏截取）。KHarness 的私有数据仍受保护。`;
}
