const express = require('express');
const { db } = require('../database');
const { ok, fail, wrap } = require('../utils/respond');
const relay = require('../utils/relay');

const router = express.Router();

const THINK_LEVELS = ['', 'minimal', 'low', 'medium', 'high', 'xhigh'];

function sanitizeName(v) { return String(v ?? '').trim().slice(0, 100); }

function parseRelayBody(body, existing = null) {
  const b = body || {};
  const providerId = parseInt(b.provider_id ?? existing?.provider_id, 10);
  if (!Number.isInteger(providerId) || providerId < 1) return { error: '请选择上游提供商' };
  const provider = db.prepare('SELECT id, name FROM ai_providers WHERE id = ?').get(providerId);
  if (!provider) return { error: '所选上游提供商不存在' };
  const providerModels = new Set(db.prepare('SELECT model_id FROM ai_models WHERE provider_id = ?').all(providerId).map((x) => String(x.model_id)));
  const rawModels = Array.isArray(b.models) ? b.models : null;
  if (!rawModels || !rawModels.length) return { error: '请至少添加一个模型映射' };
  const seenPublic = new Set();
  const models = [];
  for (let i = 0; i < rawModels.length; i++) {
    const row = rawModels[i] || {};
    const upstream = String(row.upstream_model_id ?? '').trim();
    const pub = String(row.public_model_id ?? '').trim();
    if (!upstream) return { error: `第 ${i + 1} 个映射缺少上游模型` };
    if (!providerModels.has(upstream)) return { error: `上游模型「${upstream}」不在所选提供商的模型列表中` };
    if (!pub) return { error: `第 ${i + 1} 个映射缺少新模型名` };
    if (pub.length > 120) return { error: `新模型名过长（最多 120 字符）：${pub.slice(0, 40)}…` };
    if (/\s/.test(pub)) return { error: `新模型名不能包含空白字符：${pub}` };
    const lower = pub.toLowerCase();
    if (seenPublic.has(lower)) return { error: `新模型名「${pub}」在本中转里重复` };
    seenPublic.add(lower);
    const dup = db.prepare('SELECT relay_id FROM relay_models WHERE public_model_id = ? COLLATE NOCASE AND relay_id <> ?')
      .get(pub, existing ? Number(existing.id) : 0);
    if (dup) return { error: `新模型名「${pub}」已被其他中转使用` };
    models.push({ upstream_model_id: upstream, public_model_id: pub });
  }
  const num = (v, def = 0) => {
    if (v === undefined || v === null || v === '') return def;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 100000000 ? n : NaN;
  };
  const rpm = num(b.rpm, existing ? Number(existing.rpm) : 0);
  const rph = num(b.rph, existing ? Number(existing.rph) : 0);
  const rpd = num(b.rpd, existing ? Number(existing.rpd) : 0);
  if (!Number.isFinite(rpm) || !Number.isFinite(rph) || !Number.isFinite(rpd)) return { error: 'RPM / RPH / RPD 需为不小于 0 的整数（0 = 不限制）' };
  const level = String(b.max_thinking_level ?? existing?.max_thinking_level ?? '').trim().toLowerCase();
  if (!THINK_LEVELS.includes(level)) return { error: '最大思考等级无效' };
  const passthrough = b.passthrough === undefined ? (existing ? Number(existing.passthrough) : 1) : (b.passthrough ? 1 : 0);
  return {
    data: {
      name: sanitizeName(b.name ?? existing?.name ?? ''),
      provider_id: providerId,
      passthrough,
      rpm, rph, rpd,
      max_thinking_level: level,
      models,
    },
  };
}

/* ---------- 全局开关 / 端口 / API Key ---------- */
router.get('/status', wrap((req, res) => ok(res, relay.status())));

router.post('/enabled', wrap(async (req, res) => {
  const on = !!req.body?.enabled;
  const st = on ? await relay.enable() : await relay.disable();
  ok(res, st, on ? 'API 中转已开启' : 'API 中转已关闭');
}));

router.post('/port', wrap(async (req, res) => {
  try {
    const st = await relay.setPort(req.body?.port);
    ok(res, st, `中转端口已设为 ${st.port}`);
  } catch (e) {
    fail(res, e.status || 500, e.message || '设置端口失败');
  }
}));

router.post('/api-key', wrap((req, res) => {
  try {
    if (req.body?.generate) {
      const key = relay.generateApiKey();
      return ok(res, { api_key: key }, '已生成新的 API Key');
    }
    const key = relay.setApiKey(req.body?.api_key);
    ok(res, { api_key: key }, 'API Key 已保存');
  } catch (e) {
    fail(res, e.status || 400, e.message || '保存 API Key 失败');
  }
}));

/* ---------- 中转 CRUD ---------- */
router.get('/relays', wrap((req, res) => {
  ok(res, { relays: relay.listRelays(), status: relay.status() });
}));

router.post('/relays', wrap((req, res) => {
  const v = parseRelayBody(req.body);
  if (v.error) return fail(res, 400, v.error);
  const d = v.data;
  let id;
  try {
    db.transaction(() => {
      const r = db.prepare(`INSERT INTO relays (name, provider_id, passthrough, rpm, rph, rpd, max_thinking_level)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(d.name, d.provider_id, d.passthrough, d.rpm, d.rph, d.rpd, d.max_thinking_level);
      id = Number(r.lastInsertRowid);
      const ins = db.prepare('INSERT INTO relay_models (relay_id, upstream_model_id, public_model_id) VALUES (?, ?, ?)');
      for (const m of d.models) ins.run(id, m.upstream_model_id, m.public_model_id);
    })();
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) return fail(res, 400, '映射后的模型名不能重复');
    throw e;
  }
  ok(res, { relay: relay.readRelay(id) }, '中转已创建');
}));

router.put('/relays/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  const existing = Number.isInteger(id) ? db.prepare('SELECT * FROM relays WHERE id = ?').get(id) : null;
  if (!existing) return fail(res, 404, '中转不存在');
  const v = parseRelayBody(req.body, existing);
  if (v.error) return fail(res, 400, v.error);
  const d = v.data;
  try {
    db.transaction(() => {
      db.prepare(`UPDATE relays SET name = ?, provider_id = ?, passthrough = ?, rpm = ?, rph = ?, rpd = ?,
          max_thinking_level = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .run(d.name, d.provider_id, d.passthrough, d.rpm, d.rph, d.rpd, d.max_thinking_level, id);
      db.prepare('DELETE FROM relay_models WHERE relay_id = ?').run(id);
      const ins = db.prepare('INSERT INTO relay_models (relay_id, upstream_model_id, public_model_id) VALUES (?, ?, ?)');
      for (const m of d.models) ins.run(id, m.upstream_model_id, m.public_model_id);
    })();
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) return fail(res, 400, '映射后的模型名不能重复');
    throw e;
  }
  ok(res, { relay: relay.readRelay(id) }, '中转已保存');
}));

router.delete('/relays/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return fail(res, 400, '无效的中转ID');
  const existing = db.prepare('SELECT id FROM relays WHERE id = ?').get(id);
  if (!existing) return fail(res, 404, '中转不存在');
  db.transaction(() => {
    db.prepare('DELETE FROM relay_models WHERE relay_id = ?').run(id);
    db.prepare('DELETE FROM relays WHERE id = ?').run(id);
  })();
  ok(res, { id }, '中转已删除');
}));

// 合并中转：仅限同一上游提供商；合并进 ids 里第一个中转，其余中转的模型映射并入后删除其余中转
router.post('/relays/merge', wrap((req, res) => {
  const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length < 2) return fail(res, 400, '请选择至少两个中转进行合并');
  const rows = ids.map((id) => db.prepare('SELECT * FROM relays WHERE id = ?').get(id));
  if (rows.some((r) => !r)) return fail(res, 404, '选中的中转里有已经不存在的条目，请刷新');
  if (new Set(rows.map((r) => Number(r.provider_id))).size > 1) return fail(res, 400, '只能合并同一上游提供商的中转');
  const targetId = ids[0];
  const others = ids.slice(1);
  db.transaction(() => {
    const upd = db.prepare('UPDATE relay_models SET relay_id = ? WHERE relay_id = ?');
    for (const oid of others) upd.run(targetId, oid);
    const del = db.prepare('DELETE FROM relays WHERE id = ?');
    for (const oid of others) del.run(oid);
    db.prepare('UPDATE relays SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(targetId);
  })();
  ok(res, { relay: relay.readRelay(targetId) }, '中转已合并');
}));

module.exports = router;
