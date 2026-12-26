function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function readSecretPatterns(db) {
  const rows = db.prepare('SELECT pattern FROM secrets ORDER BY id ASC').all();
  const keys = db.prepare("SELECT DISTINCT api_key FROM ai_providers WHERE api_key IS NOT NULL AND length(api_key) >= 8")
    .all().map(r => r.api_key);
  return [
    // 先屏蔽完整密钥，避免较短密钥或用户正则先替换其中一段，留下其余字符。
    ...keys.sort((a, b) => b.length - a.length).map(k => new RegExp(escapeRe(k), 'g')),
    ...rows.flatMap(({ pattern }) => {
      try { return [new RegExp(pattern, 'g')]; } catch { return []; }
    }),
  ];
}

const REDACTED = '***REDACTED***';
function redactSecrets(text, patterns) {
  let out = String(text ?? '');
  for (const re of patterns) {
    re.lastIndex = 0;
    out = out.replace(re, REDACTED);
  }
  return out;
}

module.exports = { readSecretPatterns, redactSecrets };
