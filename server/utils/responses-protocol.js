// Responses wire format; the rest of KHarness keeps its existing chat message/stream shape.
function requestBody(payload) {
  const input = [];
  const callId = id => String(id || '');
  for (const message of payload.messages || []) {
    if (!message) continue;
    const { role, content } = message;
    if (role === 'tool') {
      input.push({ type: 'function_call_output', call_id: callId(message.tool_call_id), output: String(content ?? '') });
      continue;
    }
    if (!['system', 'developer', 'user', 'assistant'].includes(role)) continue;
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    const blocks = parts.flatMap(part => {
      if (part?.type === 'text' && typeof part.text === 'string' && part.text) return [{ type: 'input_text', text: part.text }];
      if (role !== 'user' || !part) return [];
      if (part.type === 'image_url' && part.image_url?.url) return [{ type: 'input_image', image_url: part.image_url.url, detail: part.image_url.detail || 'auto' }];
      if (part.type === 'image' && part.source?.type === 'base64') return [{ type: 'input_image', image_url: `data:${part.source.media_type};base64,${part.source.data}`, detail: 'auto' }];
      return [];
    });
    if (blocks.length || (role === 'user' && !message.tool_calls?.length)) input.push({ role, content: blocks.length ? blocks : [{ type: 'input_text', text: ' ' }] });
    if (role === 'assistant') {
      for (const call of message.tool_calls || []) {
        if (!call?.id || !call.function?.name) continue;
        input.push({ type: 'function_call', call_id: callId(call.id), name: call.function.name, arguments: call.function.arguments || '{}' });
      }
    }
  }
  const body = { model: payload.model, input, stream: !!payload.stream, store: false };
  const max = Number(payload.max_output_tokens ?? payload.max_completion_tokens ?? payload.max_tokens);
  if (Number.isFinite(max) && max > 0) body.max_output_tokens = Math.floor(max);
  const tools = (Array.isArray(payload.tools) ? payload.tools : []).filter(t => t?.type === 'function' && t.function?.name).map(({ function: fn }) => ({
    type: 'function', name: fn.name, description: fn.description || '', parameters: fn.parameters || { type: 'object', properties: {} }, strict: fn.strict === true,
  }));
  if (tools.length) {
    body.tools = tools;
    const choice = payload.tool_choice;
    if (['auto', 'none', 'required'].includes(choice)) body.tool_choice = choice;
    else if (choice?.type === 'function' && choice.function?.name) body.tool_choice = { type: 'function', name: choice.function.name };
    if (typeof payload.parallel_tool_calls === 'boolean') body.parallel_tool_calls = payload.parallel_tool_calls;
  }
  const reasoning = typeof payload.reasoning_effort === 'string' ? { effort: payload.reasoning_effort } : payload.reasoning;
  if (reasoning?.effort && !['default', 'auto'].includes(reasoning.effort)) body.reasoning = { effort: reasoning.effort };
  // Chat-only fields (penalties, stream_options) and default sampling values are not sent.
  // Many reasoning-only gateways reject temperature/top_p even if set to a default.
  return body;
}

function usageOf(usage) {
  if (!usage || typeof usage !== 'object') return undefined;
  return {
    prompt_tokens: Number(usage.input_tokens) || 0,
    completion_tokens: Number(usage.output_tokens) || 0,
    total_tokens: Number(usage.total_tokens) || ((Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0)),
    prompt_tokens_details: { cached_tokens: Number(usage.input_tokens_details?.cached_tokens) || 0 },
    completion_tokens_details: { reasoning_tokens: Number(usage.output_tokens_details?.reasoning_tokens) || 0 },
  };
}

function finishOf(data, called) {
  if (data?.status === 'incomplete') return data.incomplete_details?.reason === 'content_filter' ? 'content_filter' : 'length';
  return called ? 'tool_calls' : 'stop';
}

const errorOf = (data, fallback = 'Responses 上游请求失败') => ({ error: { message: String(data?.error?.message || data?.message || fallback) } });
const outputOf = data => Array.isArray(data?.output) ? data.output : [];
const visibleText = item => (Array.isArray(item?.content) ? item.content : [])
  .map(p => p?.type === 'output_text' ? p.text : p?.type === 'refusal' ? p.refusal : '').join('');
const summaryText = item => (Array.isArray(item?.summary) ? item.summary : []).map(p => p?.text || '').join('');

function normalizeReply(data) {
  if (data?.error || data?.status === 'failed') return errorOf(data);
  const output = outputOf(data);
  const message = { role: 'assistant', content: output.filter(i => i?.type === 'message').map(visibleText).join('') || data?.output_text || '' };
  const reasoning = output.filter(i => i?.type === 'reasoning').map(summaryText).join('');
  if (reasoning) message.reasoning_content = reasoning;
  const calls = data?.status === 'incomplete' ? [] : output.filter(i => i?.type === 'function_call' && i.call_id && i.name)
    .map(i => ({ id: i.call_id, type: 'function', function: { name: i.name, arguments: i.arguments || '{}' } }));
  if (calls.length) message.tool_calls = calls;
  return { choices: [{ index: 0, message, finish_reason: finishOf(data, calls.length) }], usage: usageOf(data?.usage) };
}

function createChunkNormalizer() {
  // Key by output index (stable across added/delta/done), independent of tool ordinal.
  const calls = new Map();
  const emittedText = new Set();
  const emittedReason = new Set();
  let terminal = false;
  const packet = (delta, finish_reason = null, usage) => ({ choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : {}) });
  function tool(index, item, delta, final) {
    const old = calls.get(index) || { args: '' };
    calls.set(index, {
      call_id: item?.call_id || old.call_id,
      name: item?.name || old.name,
      args: typeof final === 'string' && final ? final : old.args + String(delta || ''),
    });
  }
  return (e) => {
    if (!e || terminal) return null;
    const type = e.type;
    const index = e.output_index ?? 0;
    if (type === 'error' || type === 'response.failed' || e.error) { terminal = true; return errorOf(e.response || e); }
    if (type === 'response.output_text.delta' || type === 'response.refusal.delta') {
      if (typeof e.delta !== 'string' || !e.delta) return null;
      emittedText.add(index);
      return packet({ content: e.delta });
    }
    if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      if (typeof e.delta !== 'string' || !e.delta) return null;
      emittedReason.add(index);
      return packet({ reasoning_content: e.delta });
    }
    if (type === 'response.output_item.added' && e.item?.type === 'function_call') tool(index, e.item, '', e.item.arguments);
    else if (type === 'response.function_call_arguments.delta') tool(index, null, e.delta, null);
    else if (type === 'response.function_call_arguments.done') tool(index, null, '', e.arguments);
    else if (type === 'response.output_item.done' && e.item?.type === 'function_call') tool(index, e.item, '', e.item.arguments);
    else if (type === 'response.completed' || type === 'response.incomplete') {
      terminal = true;
      const res = e.response || {};
      if (res.error || res.status === 'failed') return errorOf(res);
      let content = '', reasoning = '';
      outputOf(res).forEach((item, i) => {
        if (item?.type === 'function_call') tool(i, item, '', item.arguments);
        if (item?.type === 'message' && !emittedText.has(i)) content += visibleText(item);
        if (item?.type === 'reasoning' && !emittedReason.has(i)) reasoning += summaryText(item);
      });
      if (!emittedText.size && !content && typeof res.output_text === 'string') content = res.output_text;
      // Submit tool calls only after a successful terminal event: partial JSON must not execute on a broken stream.
      const outcome = { ...res, status: type === 'response.incomplete' ? 'incomplete' : res.status };
      const wire = outcome.status === 'incomplete' ? [] : [...calls.entries()].sort(([a], [b]) => a - b)
        .filter(([, c]) => c.call_id && c.name).map(([, c], index) => ({
          index, id: c.call_id, type: 'function', function: { name: c.name, arguments: c.args || '{}' },
        }));
      return packet({ ...(content ? { content } : {}), ...(reasoning ? { reasoning_content: reasoning } : {}), ...(wire.length ? { tool_calls: wire } : {}) },
        finishOf(outcome, wire.length), usageOf(res.usage));
    }
    return null;
  };
}

function thinkingVariants(norm) {
  if (norm?.mode !== 'on') return [];
  return [{ label: 'responses-effort', fields: eff => ({ reasoning: { effort: eff || 'medium' } }) }];
}

module.exports = { requestBody, normalizeReply, createChunkNormalizer, thinkingVariants };
