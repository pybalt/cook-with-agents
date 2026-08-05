export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cook with Agents — Kitchen Pass</title>
<style>
  :root {
    --bg: #14100c;
    --bg-panel: #1d1712;
    --bg-card: #241c15;
    --bg-hover: #2c2219;
    --border: #3a2e22;
    --text: #f0e6d8;
    --text-dim: #a8998a;
    --text-faint: #6f6154;
    --amber: #f5a524;
    --amber-dim: #b07817;
    --green: #4caf7d;
    --red: #e05d4f;
    --blue: #5b9bd5;
    --purple: #a379e0;
    --mono: "Cascadia Code", "JetBrains Mono", Consolas, monospace;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; }
  body {
    background: var(--bg);
    color: var(--text);
    font-family: "Segoe UI", system-ui, sans-serif;
    font-size: 14px;
    overflow: hidden;
  }
  #app { display: flex; height: 100vh; }
  #sidebar {
    width: 270px; min-width: 270px;
    background: var(--bg-panel);
    border-right: 1px solid var(--border);
    display: flex; flex-direction: column;
  }
  #brand {
    padding: 16px 16px 12px;
    border-bottom: 1px solid var(--border);
  }
  #brand h1 { font-size: 16px; font-weight: 600; letter-spacing: 0.3px; }
  #brand h1 .flame { margin-right: 6px; }
  #brand .cwd {
    margin-top: 4px; font-size: 11px; color: var(--text-faint);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  #conn-block { margin-top: 6px; }
  #conn { font-size: 11px; }
  #conn.live { color: var(--green); }
  #conn.off { color: var(--red); }
  #awake-status { font-size: 11px; margin-top: 4px; color: var(--text-dim); }
  #awake-status.ok { color: var(--text-dim); }
  #awake-status.warn { color: var(--amber); opacity: 0.92; }
  #awake-worker {
    font-size: 10px; color: var(--text-faint); margin-top: 2px;
    font-family: var(--mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  #session-list { flex: 1; overflow-y: auto; padding: 8px; }
  .side-section {
    font-size: 10px; text-transform: uppercase; letter-spacing: 1.2px;
    color: var(--text-faint); padding: 10px 8px 6px;
  }
  .side-item {
    display: block; width: 100%; text-align: left;
    background: transparent; border: 1px solid transparent; border-radius: 8px;
    color: var(--text); padding: 8px 10px; margin-bottom: 4px; cursor: pointer;
    font-family: inherit; font-size: 12px;
  }
  .side-item:hover { background: var(--bg-hover); }
  .side-item.selected { background: var(--bg-card); border-color: var(--amber-dim); }
  .side-item .sid { font-family: var(--mono); font-size: 11px; display: flex; align-items: center; gap: 6px; }
  .side-item .sub { color: var(--text-dim); font-size: 11px; margin-top: 3px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .side-item .star { color: var(--amber); }
  .badge {
    display: inline-block; padding: 1px 8px; border-radius: 999px;
    font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.6px;
    border: 1px solid var(--border); color: var(--text-dim);
  }
  .badge.done { color: var(--green); border-color: var(--green); }
  .badge.failed, .badge.error { color: var(--red); border-color: var(--red); }
  .badge.rank, .badge.implement, .badge.fix, .badge.forage { color: var(--amber); border-color: var(--amber-dim); }
  .badge.plan, .badge.plan-angles, .badge.synthesize, .badge.review-burners { color: var(--blue); border-color: var(--blue); }
  .badge.review, .badge.test, .badge.merge-audit { color: var(--purple); border-color: var(--purple); }
  .badge.recovery { color: var(--red); border-color: var(--red); }
  #main { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  #header { padding: 14px 20px; border-bottom: 1px solid var(--border); background: var(--bg-panel); }
  #header h2 { font-size: 15px; font-family: var(--mono); display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  #header .spec { color: var(--text-dim); font-size: 12px; margin-top: 5px;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  #header .meta { color: var(--text-faint); font-size: 11px; margin-top: 5px; display: flex; gap: 14px; flex-wrap: wrap; }
  #agents-row {
    display: flex; gap: 10px; padding: 12px 20px; overflow-x: auto;
    border-bottom: 1px solid var(--border); background: var(--bg-panel);
  }
  .agent-card {
    min-width: 170px; background: var(--bg-card); border: 1px solid var(--border);
    border-radius: 10px; padding: 10px 12px;
    display: flex; gap: 10px; align-items: flex-start;
    color: var(--text); text-align: left;
  }
  .agent-icon {
    width: 38px; height: 38px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    font-size: 19px; flex-shrink: 0;
    border: 2px solid var(--ring, var(--amber));
    background: var(--bg);
  }
  .agent-name { font-size: 12px; font-weight: 600; }
  .agent-sub { font-size: 10.5px; color: var(--text-dim); font-family: var(--mono); margin-top: 2px; }
  .agent-live-badge {
    display: inline-block; margin-top: 4px; font-size: 10px; color: var(--amber);
    font-family: var(--mono); padding: 1px 6px; border: 1px solid var(--amber-dim); border-radius: 4px;
    max-width: 140px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .agent-card.live-thinking .agent-icon {
    animation: icon-shimmer 2.4s ease-in-out infinite;
  }
  .agent-card.live-tool_call .agent-icon {
    animation: icon-spin 1.1s linear infinite;
  }
  .agent-card.live-assistant .agent-icon {
    animation: icon-glow 1.6s ease-in-out 1;
  }
  .agent-card.live-commits .agent-icon {
    animation: icon-bounce 0.9s ease-in-out infinite;
  }
  .agent-card.live-status .agent-icon,
  .agent-card.live-other .agent-icon {
    animation: icon-pulse 2s ease-in-out infinite;
  }
  @keyframes icon-shimmer {
    0%, 100% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--ring, var(--amber)) 35%, transparent); }
    50% { box-shadow: 0 0 10px 3px color-mix(in srgb, var(--ring, var(--amber)) 55%, transparent); }
  }
  @keyframes icon-spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
  @keyframes icon-glow {
    0%, 100% { filter: brightness(1); }
    40% { filter: brightness(1.4); }
  }
  @keyframes icon-bounce {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(-4px); }
  }
  @keyframes icon-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.55; }
  }
  @media (prefers-reduced-motion: reduce) {
    .agent-card[class*="live-"] .agent-icon { animation: none !important; }
  }
  #workspace { flex: 1; display: grid; grid-template-columns: 300px 1fr; min-height: 0; }
  #steps-panel { border-right: 1px solid var(--border); overflow-y: auto; padding: 14px; background: var(--bg-panel); }
  .panel-title { font-size: 11px; text-transform: uppercase; letter-spacing: 1.2px; color: var(--text-faint); margin-bottom: 10px; }
  .step-item {
    border: 1px solid var(--border); border-radius: 8px; padding: 9px 11px; margin-bottom: 8px;
    background: var(--bg-card); font-size: 12.5px;
  }
  .step-item.active { border-color: var(--amber); }
  .step-item.done { opacity: 0.72; }
  .step-head { display: flex; gap: 8px; align-items: center; }
  .step-state { flex-shrink: 0; width: 18px; text-align: center; }
  .step-title { flex: 1; }
  .step-id { font-family: var(--mono); font-size: 10.5px; color: var(--text-faint); margin-top: 3px; }
  .step-deps { font-size: 10.5px; color: var(--text-faint); margin-top: 2px; }
  .commit-count {
    font-size: 10px; background: var(--bg); border: 1px solid var(--border);
    padding: 1px 7px; border-radius: 999px; color: var(--text-dim); white-space: nowrap;
  }
  .empty-note { color: var(--text-faint); font-size: 12px; padding: 6px 2px; }
  #detail-panel { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  #tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--border); padding: 0 16px; background: var(--bg-panel); }
  .tab {
    background: transparent; border: none; color: var(--text-dim);
    padding: 10px 14px; cursor: pointer; font-family: inherit; font-size: 12.5px;
    border-bottom: 2px solid transparent;
  }
  .tab:hover { color: var(--text); }
  .tab.selected { color: var(--amber); border-bottom-color: var(--amber); }
  #detail-body { flex: 1; overflow-y: auto; padding: 16px 20px; }
  .msg { margin-bottom: 12px; max-width: 900px; }
  .msg-head { font-size: 10.5px; color: var(--text-faint); margin-bottom: 3px; display: flex; gap: 8px; align-items: center; }
  .msg-thinking .msg-body {
    color: var(--text-dim); font-style: italic; border-left: 3px solid var(--purple);
    padding: 6px 12px; background: rgba(163,121,224,0.07); border-radius: 0 8px 8px 0;
    white-space: pre-wrap; word-break: break-word; font-size: 12.5px;
  }
  .msg-assistant .msg-body {
    background: var(--bg-card); border: 1px solid var(--border); border-radius: 10px;
    padding: 10px 14px; white-space: pre-wrap; word-break: break-word; font-size: 13px;
  }
  .msg-tool .msg-body {
    font-family: var(--mono); font-size: 11.5px; color: var(--text-dim);
    background: var(--bg-card); border: 1px dashed var(--border); border-radius: 8px; padding: 7px 11px;
  }
  .msg-status .msg-body { font-size: 11px; color: var(--text-faint); text-align: center; }
  .msg-commits .msg-body {
    border: 1px solid var(--green); border-radius: 8px; padding: 8px 12px; font-size: 12px;
    color: var(--green); background: rgba(76,175,125,0.07);
  }
  #feed { font-family: var(--mono); font-size: 11.5px; max-width: 1100px; }
  .feed-line { padding: 2.5px 0; color: var(--text-dim); border-bottom: 1px solid rgba(58,46,34,0.4); white-space: pre-wrap; word-break: break-word; }
  .feed-line .ts { color: var(--text-faint); margin-right: 8px; }
  #empty-state { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--text-faint); gap: 10px; }
  #empty-state .big { font-size: 44px; }
  ::-webkit-scrollbar { width: 9px; height: 9px; }
  ::-webkit-scrollbar-thumb { background: var(--border); border-radius: 5px; }
  ::-webkit-scrollbar-track { background: transparent; }
</style>
</head>
<body>
<div id="app">
  <aside id="sidebar">
    <div id="brand">
      <h1><span class="flame">\u{1F525}</span>Kitchen Pass</h1>
      <div class="cwd" id="cwd"></div>
      <div id="conn-block">
        <div id="conn" class="off">connecting…</div>
        <div id="awake-status"></div>
        <div id="awake-worker"></div>
      </div>
    </div>
    <div id="session-list"></div>
  </aside>
  <div id="main">
    <div id="header"></div>
    <div id="agents-row"></div>
    <div id="workspace">
      <div id="steps-panel"></div>
      <div id="detail-panel">
        <div id="tabs"></div>
        <div id="detail-body"></div>
      </div>
    </div>
  </div>
</div>
<script>
(function () {
  var ROLE_ICONS = { chef: '\u{1F468}\u{200D}\u{1F373}', cook: '\u{1F373}', taster: '\u{1F445}', forager: '\u{1F9ED}', burner: '\u{1F525}' };
  var LIVE_WINDOW_MS = 20000;
  var state = { snapshot: null, selectedId: null, selectedKind: null, tab: 'chat' };

  function esc(s) {
    if (s === undefined || s === null) return '';
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function hueFor(key) {
    var h = 0;
    for (var i = 0; i < key.length; i++) { h = (h * 31 + key.charCodeAt(i)) % 360; }
    return h;
  }

  function fmtTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function fmtAgo(iso) {
    if (!iso) return '';
    var d = new Date(iso).getTime();
    if (!d) return '';
    var s = Math.max(0, Math.floor((Date.now() - d) / 1000));
    if (s < 5) return 'just now';
    if (s < 60) return s + 's ago';
    var m = Math.floor(s / 60);
    if (m < 60) return m + 'm ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'h ago';
    return Math.floor(h / 24) + 'd ago';
  }

  function phaseBadge(phase) {
    if (!phase) return '';
    return '<span class="badge ' + esc(phase) + '">' + esc(phase) + '</span>';
  }

  function currentSession() {
    var snap = state.snapshot;
    if (!snap) return null;
    var all = snap.dishes.concat(snap.probes);
    if (state.selectedId) {
      for (var i = 0; i < all.length; i++) {
        if (all[i].id === state.selectedId) return all[i];
      }
    }
    return all[0] || null;
  }

  function agentDisplayName(agent) {
    if (agent.role === 'chef') return 'Chef';
    if (agent.role === 'taster') return 'Taster';
    if (agent.role === 'cook') return agent.stepId ? 'Cook · ' + agent.stepId : 'Cook · parent';
    if (agent.role === 'burner') return 'Burner · ' + (agent.angleId || '');
    return 'Forager · ' + (agent.angleId || '');
  }

  function agentEventKey(ev) {
    if (!ev || !ev.role) return '';
    if (ev.agentId) return ev.agentId;
    var parts = [ev.role];
    if (ev.stepId) parts.push('step:' + ev.stepId);
    if (ev.angleId) parts.push('angle:' + ev.angleId);
    return parts.join(':');
  }

  function isAgentLive(agent) {
    if (!agent || !agent.lastEventTs) return false;
    var t = new Date(agent.lastEventTs).getTime();
    return t > 0 && (Date.now() - t) < LIVE_WINDOW_MS;
  }

  function agentLiveClass(agent) {
    if (!isAgentLive(agent)) return 'idle';
    var kind = agent.lastKind || 'other';
    if (kind !== 'thinking' && kind !== 'tool_call' && kind !== 'assistant' && kind !== 'commits' && kind !== 'status') {
      return 'live-other';
    }
    return 'live-' + kind;
  }

  function agentLiveBadgeText(agent) {
    if (!isAgentLive(agent) || !agent.lastKind) return '';
    if (agent.lastKind === 'thinking') return 'thinking\u2026';
    if (agent.lastKind === 'tool_call') return agent.lastToolName || 'tool';
    if (agent.lastKind === 'assistant') return 'speaking\u2026';
    if (agent.lastKind === 'commits') return 'shipping\u2026';
    return '';
  }

  function awakeStatusLabel(keepAwake) {
    if (!keepAwake || !keepAwake.ok) return { text: 'awake: off', cls: 'warn' };
    if (keepAwake.display) return { text: 'awake: on \u00b7 display not allowed', cls: 'ok' };
    return { text: 'awake: on \u00b7 display allowed', cls: 'ok' };
  }

  function workerKeepAwakeLine(runLog) {
    if (!runLog || !runLog.length) return '';
    for (var i = runLog.length - 1; i >= 0; i--) {
      var line = runLog[i];
      var idx = line.indexOf('keep-awake:');
      if (idx >= 0) return line.slice(idx).trim();
    }
    return '';
  }

  function breakAfterSentences(text) {
    if (!text) return '';
    return text.replace(/([.!?])(?=\\s|$)/g, '$1\\n');
  }

  function coalesceConversationEvents(events) {
    var out = [];
    var i = 0;
    while (i < events.length) {
      var ev = events[i];
      if (ev.kind === 'thinking' || ev.kind === 'assistant') {
        var key = agentEventKey(ev);
        var merged = Object.assign({}, ev);
        var parts = [ev.text || ''];
        var j = i + 1;
        while (j < events.length) {
          var next = events[j];
          if (next.kind !== 'thinking' && next.kind !== 'assistant') break;
          if (agentEventKey(next) !== key) break;
          parts.push(next.text || '');
          j++;
        }
        merged.text = parts.join('');
        out.push(merged);
        i = j;
      } else {
        out.push(ev);
        i++;
      }
    }
    return out;
  }

  function el(id) { return document.getElementById(id); }

  function renderAwakeStatus() {
    var snap = state.snapshot;
    var statusEl = el('awake-status');
    var workerEl = el('awake-worker');
    if (!snap || !statusEl) return;
    var label = awakeStatusLabel(snap.keepAwake);
    statusEl.textContent = label.text;
    statusEl.className = label.cls;
    var session = currentSession();
    var worker = session ? workerKeepAwakeLine(session.runLog) : '';
    if (workerEl) {
      workerEl.textContent = worker;
      workerEl.style.display = worker ? 'block' : 'none';
    }
  }

  function renderSidebar() {
    var snap = state.snapshot;
    var html = '';
    if (!snap) { el('session-list').innerHTML = ''; return; }
    if (snap.dishes.length === 0 && snap.probes.length === 0) {
      el('session-list').innerHTML = '<div class="empty-note" style="padding:14px">No dishes or probes yet.<br>Fire up a cook and watch it here.</div>';
      return;
    }
    if (snap.dishes.length > 0) {
      html += '<div class="side-section">Dishes</div>';
      snap.dishes.forEach(function (d) {
        var sel = state.selectedId === d.id ? ' selected' : '';
        html += '<button class="side-item' + sel + '" data-id="' + esc(d.id) + '" data-kind="dish">' +
          '<span class="sid">' + (d.isCurrent ? '<span class="star">★</span>' : '') + esc(d.id) + ' ' + phaseBadge(d.phase) + '</span>' +
          '<span class="sub">' + esc((d.spec || '').slice(0, 90)) + '</span></button>';
      });
    }
    if (snap.probes.length > 0) {
      html += '<div class="side-section">Probes</div>';
      snap.probes.forEach(function (p) {
        var sel = state.selectedId === p.id ? ' selected' : '';
        html += '<button class="side-item' + sel + '" data-id="' + esc(p.id) + '" data-kind="probe">' +
          '<span class="sid">' + (p.isCurrent ? '<span class="star">★</span>' : '') + '\u{1F50D} ' + esc(p.id) + ' ' + phaseBadge(p.phase) + '</span>' +
          '<span class="sub">' + esc((p.brief || '').slice(0, 90)) + '</span></button>';
      });
    }
    el('session-list').innerHTML = html;
    el('session-list').querySelectorAll('.side-item').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.selectedId = btn.getAttribute('data-id');
        state.selectedKind = btn.getAttribute('data-kind');
        render();
      });
    });
  }

  function renderHeader(session) {
    if (!session) { el('header').innerHTML = ''; return; }
    var title = session.kind === 'dish' ? '\u{1F373} ' : '\u{1F50D} ';
    var html = '<h2>' + title + esc(session.id) + ' ' + phaseBadge(session.phase) +
      (session.isCurrent ? ' <span class="badge" style="color:var(--amber);border-color:var(--amber-dim)">current</span>' : '') +
      (session.lastVerdict ? ' <span class="badge">' + esc('verdict: ' + session.lastVerdict) + '</span>' : '') + '</h2>';
    html += '<div class="spec">' + esc(session.kind === 'dish' ? session.spec : session.brief) + '</div>';
    html += '<div class="meta">' +
      '<span>started ' + esc(fmtAgo(session.startedAt)) + '</span>' +
      '<span>updated ' + esc(fmtAgo(session.updatedAt)) + '</span>' +
      '</div>';
    el('header').innerHTML = html;
  }

  function renderAgents(session) {
    var row = el('agents-row');
    if (!session || session.agents.length === 0) {
      row.innerHTML = '<div class="empty-note">No agents yet</div>';
      return;
    }
    var sorted = session.agents.slice().sort(function (a, b) {
      var rank = { chef: 0, cook: 1, taster: 2, forager: 3, burner: 4 };
      return (rank[a.role] || 0) - (rank[b.role] || 0) || a.key.localeCompare(b.key);
    });
    var html = '';
    sorted.forEach(function (a) {
      var icon = ROLE_ICONS[a.role] || '\u{1F916}';
      var hue = hueFor(a.key);
      var liveCls = agentLiveClass(a);
      var badge = agentLiveBadgeText(a);
      html += '<div class="agent-card ' + esc(liveCls) + '">' +
        '<span class="agent-icon" style="--ring:hsl(' + hue + ',65%,55%)">' + icon + '</span>' +
        '<span><span class="agent-name">' + esc(agentDisplayName(a)) + '</span>' +
        '<div class="agent-sub">' + (a.lastEventTs ? esc(fmtAgo(a.lastEventTs)) : 'no events') + ' · ' + a.eventCount + ' events</div>' +
        (badge ? '<span class="agent-live-badge">' + esc(badge) + '</span>' : '') +
        '</span></div>';
    });
    row.innerHTML = html;
  }

  function renderSteps(session) {
    var panel = el('steps-panel');
    if (!session) { panel.innerHTML = ''; return; }
    if (session.kind === 'probe') {
      var html = '<div class="panel-title">Angles</div>';
      if (session.angles.length === 0) { html += '<div class="empty-note">No angles planned yet</div>'; }
      session.angles.forEach(function (ang) {
        var done = session.completedAngleIds.indexOf(ang.id) >= 0;
        var blocked = session.blockedAngleIds.indexOf(ang.id) >= 0;
        var icon = done ? '\u{2705}' : blocked ? '\u{26D4}' : '\u{25CB}';
        html += '<div class="step-item' + (done ? ' done' : '') + '">' +
          '<div class="step-head"><span class="step-state">' + icon + '</span>' +
          '<span class="step-title">' + esc(ang.title || ang.id) + '</span>' +
          '<span class="commit-count">' + esc(ang.source) + '</span></div>' +
          '<div class="step-id">' + esc(ang.id) + '</div></div>';
      });
      panel.innerHTML = html;
      return;
    }
    var html = '<div class="panel-title">Steps</div>';
    if (session.steps.length === 0) { html += '<div class="empty-note">No PLAN.md steps yet</div>'; }
    session.steps.forEach(function (s) {
      var icon = s.done ? '\u{2705}' : s.active ? '\u{25B6}\u{FE0F}' : '\u{25CB}';
      var commits = (session.stepCommits[s.id] || []).length;
      html += '<div class="step-item' + (s.done ? ' done' : '') + (s.active ? ' active' : '') + '">' +
        '<div class="step-head"><span class="step-state">' + icon + '</span>' +
        '<span class="step-title">' + esc(s.title || s.id) + '</span>' +
        (commits > 0 ? '<span class="commit-count">' + commits + ' commits</span>' : '') + '</div>' +
        '<div class="step-id">' + esc(s.id) + '</div>' +
        (s.dependsOn.length ? '<div class="step-deps">depends_on: ' + esc(s.dependsOn.join(', ')) + '</div>' : '') +
        '</div>';
    });
    panel.innerHTML = html;
  }

  function renderTabs(session) {
    var tabs = el('tabs');
    if (!session) { tabs.innerHTML = ''; return; }
    var defs = session.kind === 'probe'
      ? [['chat', 'Conversation'], ['feed', 'Kitchen feed']]
      : [['chat', 'Conversation'], ['feed', 'Kitchen feed']];
    var html = '';
    defs.forEach(function (d) {
      html += '<button class="tab' + (state.tab === d[0] ? ' selected' : '') + '" data-tab="' + d[0] + '">' + d[1] + '</button>';
    });
    tabs.innerHTML = html;
    tabs.querySelectorAll('.tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        state.tab = btn.getAttribute('data-tab');
        renderDetail(session);
        renderTabs(session);
      });
    });
  }

  function renderEventMessage(ev) {
    var when = fmtTime(ev.ts);
    var head = '<div class="msg-head"><span>' + esc(when) + '</span>' +
      (ev.phase ? '<span class="badge ' + esc(ev.phase) + '">' + esc(ev.phase) + '</span>' : '') + '</div>';
    if (ev.kind === 'thinking') {
      return '<div class="msg msg-thinking">' + head + '<div class="msg-body">\u{1F4AD} ' + esc(breakAfterSentences(ev.text || '')) + '</div></div>';
    }
    if (ev.kind === 'assistant') {
      return '<div class="msg msg-assistant">' + head + '<div class="msg-body">' + esc(breakAfterSentences(ev.text || '')) + '</div></div>';
    }
    if (ev.kind === 'tool_call') {
      return '<div class="msg msg-tool">' + head + '<div class="msg-body">\u{1F527} ' + esc(ev.toolName || 'tool') + ' — ' + esc(ev.toolStatus || '') + '</div></div>';
    }
    if (ev.kind === 'status') {
      return '<div class="msg msg-status"><div class="msg-body">— ' + esc(ev.text || '') + ' —</div></div>';
    }
    if (ev.kind === 'commits') {
      var n = (ev.commits || []).length;
      return '<div class="msg msg-commits">' + head + '<div class="msg-body">\u{1F4E6} shipped ' + n + ' commit' + (n === 1 ? '' : 's') + '</div></div>';
    }
    return '';
  }

  function renderConversation(session) {
    var body = el('detail-body');
    var html = '';
    if (session.events.length === 0) {
      html = '<div class="empty-note">No events yet — thoughts, messages and tool calls appear here as agents work.</div>';
    } else {
      coalesceConversationEvents(session.events).forEach(function (ev) { html += renderEventMessage(ev); });
    }
    body.innerHTML = html;
    body.scrollTop = body.scrollHeight;
  }

  function renderFeed(session) {
    var body = el('detail-body');
    var html = '<div id="feed">';
    if (session.runLog.length === 0) {
      html += '<div class="empty-note">run.log is empty</div>';
    }
    session.runLog.forEach(function (line) {
      var m = line.match(/^\\[cook ([^\]]+)\\] (.*)$/);
      if (m) {
        html += '<div class="feed-line"><span class="ts">' + esc(fmtTime(m[1])) + '</span>' + esc(m[2]) + '</div>';
      } else {
        html += '<div class="feed-line">' + esc(line) + '</div>';
      }
    });
    html += '</div>';
    body.innerHTML = html;
    body.scrollTop = body.scrollHeight;
  }

  function renderDetail(session) {
    if (!session) { el('detail-body').innerHTML = ''; return; }
    if (state.tab === 'chat') renderConversation(session);
    else renderFeed(session);
  }

  function render() {
    var session = currentSession();
    renderSidebar();
    renderAwakeStatus();
    if (!session) {
      el('header').innerHTML = '';
      el('agents-row').innerHTML = '';
      el('steps-panel').innerHTML = '';
      el('tabs').innerHTML = '';
      el('detail-body').innerHTML = '<div id="empty-state"><div class="big">\u{1F373}</div><div>The kitchen is quiet.</div><div style="font-size:12px">Run a cook or an investigate and this board lights up.</div></div>';
      return;
    }
    renderHeader(session);
    renderAgents(session);
    renderSteps(session);
    renderTabs(session);
    renderDetail(session);
  }

  function applySnapshot(snap) {
    state.snapshot = snap;
    el('cwd').textContent = snap.cwd;
    render();
  }

  function connect() {
    var es = new EventSource('/api/events');
    es.addEventListener('snapshot', function (ev) {
      var c = el('conn');
      c.textContent = '● live';
      c.className = 'live';
      try { applySnapshot(JSON.parse(ev.data)); } catch (e) { }
    });
    es.onerror = function () {
      var c = el('conn');
      c.textContent = '○ reconnecting…';
      c.className = 'off';
    };
  }

  fetch('/api/snapshot')
    .then(function (r) { return r.json(); })
    .then(function (snap) { applySnapshot(snap); })
    .catch(function () { });

  connect();

  setInterval(function () {
    if (!state.snapshot) return;
    renderAwakeStatus();
    var session = currentSession();
    if (session) renderAgents(session);
  }, 5000);
})();
</script>
</body>
</html>`;
}
