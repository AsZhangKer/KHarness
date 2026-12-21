// Derive the phase from actual stream events, not merely from the existence of a running request.
export function updateFloatingPhase(reply, event) {
  const { t, phase, cancelled, text } = event;
  if (t === 'done' || t === 'error' || t === 'end' || t === 'stopped') {
    reply._floatingPhase = t === 'error' ? 'error' : t === 'stopped' || cancelled ? 'stopped'
      : t === 'end' && ['error', 'stopped'].includes(reply._floatingPhase) ? reply._floatingPhase : 'done';
    reply._floatingTools = 0;
    reply._floatingCommand = false;
    reply._floatingCompress = false;
    return;
  }
  if (t === 'tool') reply._floatingTools = (reply._floatingTools || 0) + 1;
  else if (t === 'tool_result') reply._floatingTools = Math.max(0, (reply._floatingTools || 0) - 1);
  else if (t === 'cmd_running') reply._floatingCommand = !!event.command;
  else if (t === 'compress') reply._floatingCompress = ['start', 'running'].includes(phase);
  else if (!(text && (t === 'delta' || t === 'reason'))) return;
  if (reply._floatingCompress) reply._floatingPhase = 'compress';
  else if (reply._floatingTools || reply._floatingCommand) reply._floatingPhase = 'tool';
  else reply._floatingPhase = t === 'reason' ? 'thinking' : t === 'delta' ? 'output' : 'waiting';
}
