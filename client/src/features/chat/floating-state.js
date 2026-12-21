import { watch } from 'vue';
import { useChatStore } from './chatStore';
import { uiPrefs } from '../../stores/prefs';
import { themeState } from '../../stores/theme';
import { toastErr } from '../../utils/errText';

const MAX_TEXT = 2400;
const bounded = (text, max = MAX_TEXT) => String(text || '').slice(-max);
const fmtArg = value => {
  try { return JSON.stringify(value || {}, null, 2); } catch { return '无法显示参数，请在主窗口审阅。'; }
};
const lastAssistant = messages => messages?.findLast(m => m.role === 'assistant' && !m.local);
export function ringState(used, limit, threshold, phase) {
  if (phase === 'compress') return { pct:100, tone:'gray' };
  const ratio = limit > 0 ? Math.min(100, Math.max(0, used / limit * 100)) : 0;
  const cap = Number(threshold) || 75;
  return { pct: Math.round(ratio * 10) / 10, tone: ratio >= cap - 10 ? 'red' : ratio >= 50 ? 'orange' : 'green' };
}

export function floatingFrame(store, prefs, theme) {
  if (!prefs.floatingEnabled) return { enabled:false };
  const state = store.state;
  const selected = String(state.chatId || 'tmp');
  const ap = store.currentApprovals.value[0] || state.approvals[0];
  const q = store.currentQuestion.value || Object.values(state.questions)[0];
  const args = ap ? fmtArg(ap.args) : '';
  const review = ap?.preview ? fmtArg(ap.preview) : '';
  const pending = ap ? {
    kind:'approval', id:String(ap.id), title:ap.tool, text:bounded(ap.reason),
    detail:args.slice(0, 24000), high:!!ap.is_high || ap.level === 'red',
    review:review.slice(0, 24000), needsMain:args.length > 24000 || review.length > 24000,
  } : q ? {
    kind:'question', id:String(q.id), text:bounded(q.question),
    options:(q.options || []).map(String),
    index:q.q_index, total:q.q_total,
  } : null;
  const wanted = ap ? ap.chat_id : q?.chat_id;
  const busyKey = Object.keys(state.busyChats).find(k => state.busyChats[k]);
  const key = String(wanted || (state.busyChats[selected] ? selected : state.pressingChatId || busyKey || selected));
  const current = key === selected;
  const reply = lastAssistant(current ? state.messages : state.msgBuf[key]);
  const project = state.projects.find(p => p.id === state.chats.find(c => String(c.id) === key)?.project_id);
  const latestPhase = reply?._floatingPhase;
  const phase = state.pressing && String(state.pressingChatId) === key ? 'compress'
    : ['done','stopped','error'].includes(latestPhase) ? latestPhase
    : state.busyChats[key] ? (latestPhase || (reply?.content ? 'output' : 'waiting')) : 'idle';
  const limit = current ? (state.contextLimit || reply?._floatingLimit || 0) : (reply?._floatingLimit || 0);
  const used = reply?._floatingUsed ?? (current ? (state.contextNext || state.contextUsed || 0) : 0);
  const threshold = reply?._floatingThreshold || prefs.compressThreshold;
  return {
    enabled:true, style:prefs.floatingStyle, visibility:prefs.floatingVisibility, top:prefs.floatingBallTop,
    ballSize:prefs.floatingBallSize, opacity:prefs.floatingOpacity, theme, phase, pending, text:bounded(reply?.content),
    project: project?.name || (current ? store.activeProject.value?.name : '') || '自由会话',
    model: reply?.model_name || (current ? store.modelName.value : '') || '未选择模型',
    used, limit, ...ringState(used, limit, threshold, phase),
  };
}

export function startFloatingState() {
  const api = window.khDesktop;
  if (!api?.publishFloating) return;
  const store = useChatStore();
  let timer, last = '', pendingId = '';
  const snapshot = () => floatingFrame(store, uiPrefs.state, themeState.id);
  function send(frame) {
    const json = JSON.stringify(frame);
    if (json === last) return;
    last = json;
    api.publishFloating(frame);
  }
  watch(snapshot, frame => {
    const id = frame.pending?.id || '';
    if (id !== pendingId || !frame.enabled) {
      pendingId = id;
      clearTimeout(timer); timer = null;
      send(frame); return;
    }
    if (!timer) timer = setTimeout(() => { timer = null; send(snapshot()); }, 75);
  }, { immediate:true });
  api.onFloatingDecision?.(async ({ id, choice, text }) => {
    const item = snapshot().pending;
    if (!item || item.id !== id) return;
    try {
      if (item.kind === 'approval' && ['allow','deny'].includes(choice)) {
        if (choice === 'allow' && item.needsMain) return;
        await store.decideApproval(choice === 'allow', id);
      } else if (item.kind === 'question' && (choice === 'cancel' || (choice === 'answer' && text?.trim()))) {
        await store.answerQuestion({ text, cancelled:choice === 'cancel' }, id);
      }
    } catch (err) { toastErr(err, '悬浮助手提交失败'); }
  });
}
