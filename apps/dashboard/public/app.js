const state = {
  overview: null,
  autonomyMode: "assisted",
  autoRoute: true,
  parallel: false,
  activeView: "terminal",
  terminals: [],
  terminalTabs: [],
  activeTerminalTabId: null,
  activeTerminalId: null,
  terminalCounter: 0,
  tabCounter: 0,
  terminalLayout: "2x2",
  activePersistentSessionId: null,
};

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const toast = $("toast");
  toast.textContent = msg;
  toast.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toast.classList.add("hidden"), 3200);
}

function formatTime(iso) {
  if (!iso) return "--:--";
  const d = new Date(iso);
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

async function api(path, method = "GET", body = null) {
  const opts = { method, headers: {} };
  if (body !== null) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function renderOverview(data) {
  state.overview = data;

  // Topbar
  $("versionTag").textContent = `v${data.version}`;
  const installedCount = data.providers.filter((p) => p.installed).length;
  $("activeAisLabel").textContent = `${installedCount}/${data.providers.length} IAs ativas`;

  // Telemetry stats map
  const statsByProv = new Map((data.telemetry.by_provider || []).map((s) => [s.provider, s]));

  // Sidebar Provider Cards (optional if section exists)
  const provContainer = $("providerCards");
  if (provContainer) {
    provContainer.innerHTML = "";
    for (const p of data.providers) {
      const stat = statsByProv.get(p.provider);
      const modelGroup = data.models.find((m) => m.provider === p.provider);
      const pct = stat ? Math.round(stat.avg_score) : p.installed ? 100 : 0;
      const color =
        p.provider === "gemini" ? "var(--endorse)" : p.provider === "claude" ? "var(--accent)" : "var(--primary)";
      const dotClass = p.installed ? (p.provider === "gemini" ? "gold" : "cyan") : "fail";
      const activeModel = modelGroup?.activeModel || modelGroup?.models?.[0]?.id || p.cliName;

      const el = document.createElement("div");
      el.className = "provider-card";
      el.innerHTML = `
        <div class="provider-head">
          <span class="provider-name-wrap">
            <span class="status-dot ${dotClass}"></span>
            <span>${p.provider.charAt(0).toUpperCase() + p.provider.slice(1)}</span>
          </span>
          <span class="mono" style="color:${color}">${pct}%</span>
        </div>
        <div class="provider-bar">
          <div class="provider-bar-fill" style="width:${pct}%; background:${color}"></div>
        </div>
        <div class="provider-meta">${p.installed ? `CLI ${p.cliName} · ${activeModel}` : "Não instalada"}</div>
      `;
      provContainer.appendChild(el);
    }
  }

  // Model selector dropdown
  const select = $("modelSelect");
  const prevVal = select.value;
  select.innerHTML = `<option value="">Modelo: Auto (Router)</option>`;
  for (const group of data.models) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = group.displayName;
    for (const m of group.models) {
      const opt = document.createElement("option");
      opt.value = `${group.provider}::${m.id}`;
      opt.textContent = `${group.provider}: ${m.id}${m.isDefault ? " (default)" : ""}`;
      optgroup.appendChild(opt);
    }
    select.appendChild(optgroup);
  }
  if (prevVal) select.value = prevVal;

  // Sessions List (Persistent Multi-Day Memory)
  const sessList = $("sessionList");
  const savedSessions = data.sessions || [];
  sessList.innerHTML =
    savedSessions.length === 0
      ? `<div class="muted" style="font-size:11.5px;padding:0 4px">Nenhuma sessão salva ainda.</div>`
      : savedSessions
          .slice(0, 6)
          .map(
            (s) => `
          <div class="session-item ${state.activePersistentSessionId === s.id ? "active" : ""}" data-open-session="${s.id}">
            <div class="session-item-main">
              <div class="session-item-title">${s.title}</div>
              <div class="session-item-meta">${s.last_provider || "ia"} · ${s.message_count} msgs · ${formatTime(s.updated_at)}</div>
            </div>
            <button class="session-del-btn" data-del-session="${s.id}" title="Remover sessão">×</button>
          </div>`
          )
          .join("");

  sessList.querySelectorAll("[data-open-session]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-del-session]")) return;
      const sid = el.getAttribute("data-open-session");
      if (sid && window.__ultronLoadSession) window.__ultronLoadSession(sid);
    });
  });

  sessList.querySelectorAll("[data-del-session]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const sid = btn.getAttribute("data-del-session");
      try {
        await api(`/api/sessions/${encodeURIComponent(sid)}`, "DELETE");
        if (state.activePersistentSessionId === sid) {
          state.activePersistentSessionId = null;
        }
        showToast(`Sessão removida: ${sid}`);
        refresh();
      } catch (err) {
        showToast(`Erro ao remover sessão: ${err.message}`);
      }
    });
  });

  // Checkpoints
  const cpList = $("checkpointList");
  const checkpoints = data.memory.checkpoints || [];
  cpList.innerHTML =
    checkpoints.length === 0
      ? `<div class="muted" style="font-size:12px">Nenhum checkpoint salvo.</div>`
      : checkpoints
          .slice(0, 4)
          .map(
            (cp) => `
          <div class="checkpoint-item">
            <div class="checkpoint-title">${cp.summary.slice(0, 42)}${cp.summary.length > 42 ? "…" : ""}</div>
            <div class="checkpoint-sub">${cp.provider} · ${formatTime(cp.created_at)}</div>
          </div>`
          )
          .join("");

  // DAG Workers
  const dagWorkers = $("dagWorkers");
  const workerConfigs = [
    {
      id: "claude",
      label: "Claude",
      branch: "wt/architecture",
      desc: "Arquitetura, refatoração estrutural e síntese",
      dot: "cyan",
    },
    {
      id: "codex",
      label: "Codex",
      branch: "wt/tests-impl",
      desc: "Implementação focada, testes e verificação",
      dot: "cyan",
    },
    {
      id: "gemini",
      label: "Gemini",
      branch: "fallback · large-ctx",
      desc: "Contexto amplo, auditoria DLP e fallback rápido",
      dot: "gold",
      goldBorder: true,
    },
  ];
  dagWorkers.innerHTML = workerConfigs
    .map((w) => {
      const st = statsByProv.get(w.id);
      const score = st ? Math.round(st.avg_score) : null;
      const badgeClass = score === null || score >= 80 ? "pass" : "warn";
      const scoreText = score !== null ? `✓ ${score}/100` : "Pronto";
      return `
        <div class="worker-card ${w.goldBorder ? "gold-border" : ""}">
          <div class="worker-top">
            <div class="worker-id">
              <span class="status-dot ${w.dot}"></span>
              <span>${w.label}</span>
              <span class="worker-branch">${w.branch}</span>
            </div>
            <span class="worker-score ${badgeClass}">${scoreText}</span>
          </div>
          <div class="worker-desc">${w.desc}</div>
        </div>`;
    })
    .join("");

  // Overall Quality Gate Score (from recent telemetry)
  const recent = data.telemetry.recent_events || [];
  const latest = recent[0];
  const avgTotal = latest ? Math.round(latest.total_score) : 95;
  const n1 = latest ? Math.round(latest.level1_score) : 100;
  const n2 = latest ? Math.round(latest.level2_score) : 92;

  $("dagAvgScore").textContent = avgTotal;
  $("heroScore").textContent = avgTotal;
  $("n1Pct").textContent = `${n1}%`;
  $("n1Bar").style.width = `${n1}%`;
  $("n2Pct").textContent = `${n2}%`;
  $("n2Bar").style.width = `${n2}%`;

  const badge = $("heroDecision");
  if (avgTotal >= 80) {
    badge.className = "score-badge pass";
    badge.textContent = "✓ APTO P/ MERGE";
    $("dagAvgStatus").textContent = "Aprovado no Quality Gate";
  } else if (avgTotal >= 50) {
    badge.className = "score-badge warn";
    badge.textContent = "▲ REFINAR";
    $("dagAvgStatus").textContent = "Requer refinamento";
  } else {
    badge.className = "score-badge fail";
    badge.textContent = "✕ ESCALAR";
    $("dagAvgStatus").textContent = "Bloqueado pelo Gate";
  }

  // Timeline (from real telemetry events)
  const tl = $("timelineList");
  tl.innerHTML =
    recent.length === 0
      ? `<div class="muted" style="font-size:12px">Nenhuma execução registrada ainda.</div>`
      : recent
          .slice(0, 6)
          .map((ev) => {
            const isFb = Boolean(ev.fallback_used);
            const tagClass = isFb ? "fallback" : ev.decision === "approve" ? "validate" : "router";
            const tagLabel = isFb ? "Fallback" : ev.decision === "approve" ? "Validate" : "Escalate";
            return `
              <div class="timeline-row ${isFb ? "highlight-warn" : ""}">
                <span class="tl-time">${formatTime(ev.timestamp)}</span>
                <span class="tl-tag ${tagClass}">${tagLabel}</span>
                <div>
                  <div class="tl-text">
                    <strong>${ev.provider.toUpperCase()}</strong> executou categoria <code>${ev.category}</code> — Score <strong>${ev.total_score}/100</strong> (${ev.decision.toUpperCase()})
                  </div>
                  <div class="tl-sub">N1=${ev.level1_score} · N2=${ev.level2_score} · ${ev.duration_ms}ms ${isFb ? "· Fallback acionado sem perda de contexto" : ""}</div>
                </div>
              </div>`;
          })
          .join("");

  // Meta-Harness Insight Card
  const calStats = data.calibration.provider_stats || [];
  if (calStats.length > 0) {
    const top = [...calStats].sort((a, b) => b.recommended_boost - a.recommended_boost)[0];
    $("metaHeadline").textContent = `${top.provider.toUpperCase()} lidera em "${top.category}" (${top.avg_score}/100 · boost +${top.recommended_boost}).`;
    $("metaSub").textContent = `Pesos do Router calibrados com base em ${data.telemetry.total_events} execuções deste projeto.`;
  }

  // Inspector Memory Tab
  const decisions = data.memory.decisions || [];
  $("inspectorDecisions").innerHTML =
    decisions.length === 0
      ? `<div class="muted">Nenhuma decisão registrada.</div>`
      : decisions
          .map(
            (d) => `<div class="inspector-item"><strong>${d.title}</strong><div class="muted">${d.rationale}</div></div>`
          )
          .join("");

  const tasks = data.memory.tasks || [];
  $("inspectorTasks").innerHTML =
    tasks.length === 0
      ? `<div class="muted">Nenhuma tarefa registrada.</div>`
      : tasks
          .map(
            (t) => `<div class="inspector-item">[${t.status}] ${t.title}</div>`
          )
          .join("");

  // Inspector Diffs Tab
  $("gitBranchLabel").textContent = `branch: ${data.project.git.branch}`;
  const changed = data.project.git.changedFiles || [];
  $("gitDiffBox").textContent =
    changed.length === 0
      ? "Working tree limpa (nenhuma alteração pendente)."
      : `${changed.join("\n")}\n\n${data.project.git.diffPreview || ""}`;
}

function renderSecondaryView(view) {
  const data = state.overview;
  if (!data) return;
  const content = $("secondaryContent");
  $("secondaryEyebrow").textContent = `ULTRON · ${view.toUpperCase()}`;

  if (view === "dag") {
    $("secondaryTitle").textContent = "Orquestração Paralela (DAG & Worktrees)";
    content.innerHTML = `
      <div class="card">
        <div class="card-title">DISPARAR DEMONSTRAÇÃO PARALELA (CLAUDE + GEMINI)</div>
        <p class="muted" style="margin:8px 0 14px">Use o campo de prompt no Workspace com <strong>Parallel: ON</strong> para disparar análise paralela multi-provedor com Quality Gate automático.</p>
        <pre class="code-output">${JSON.stringify(data.guardrails, null, 2)}</pre>
      </div>`;
  } else if (view === "memory") {
    $("secondaryTitle").textContent = "Memória Compartilhada & RAG Híbrido (MCP)";
    content.innerHTML = `
      <div class="card">
        <div class="card-title">CONTEXTO COMPLETO DO PROJETO (.ultron/memory.sqlite)</div>
        <pre class="code-output" style="margin-top:10px;max-height:480px">${JSON.stringify(data.memory, null, 2)}</pre>
      </div>`;
  } else if (view === "quality") {
    $("secondaryTitle").textContent = "Quality Gate & Histórico de Scores";
    content.innerHTML = `
      <div class="card">
        <div class="card-title">TELEMETRIA POR PROVEDOR</div>
        <pre class="code-output" style="margin-top:10px;max-height:480px">${JSON.stringify(data.telemetry, null, 2)}</pre>
      </div>`;
  } else if (view === "meta") {
    $("secondaryTitle").textContent = "Meta-Harness · Calibração Automática do Router";
    content.innerHTML = `
      <div class="card">
        <div class="card-title">BOOSTS CALCULADOS POR (CATEGORIA, PROVEDOR)</div>
        <pre class="code-output" style="margin-top:10px;max-height:480px">${JSON.stringify(data.calibration, null, 2)}</pre>
      </div>`;
  } else if (view === "providers") {
    $("secondaryTitle").textContent = "Configuração de Provedores (OAuth & Variáveis de Ambiente)";
    const guides = data.providerGuides || [];
    content.innerHTML = `
      <div class="providers-setup-grid">
        ${guides
          .map((g) => {
            const badgeClass = g.configured ? "pass" : "warn";
            const badgeLabel = g.configured ? "✓ ATIVO" : "NÃO CONFIGURADO";
            const oauthHtml = g.supportsOAuth
              ? `<div class="setup-row">
                  <div class="card-title">VIA OAUTH (ASSINATURA)</div>
                  <div class="mono" style="font-size:12px">
                    ${g.oauth.installed ? `<span class="pass-text">✓ CLI instalada:</span> ${g.oauth.cliName} (${g.oauth.version || "ok"})` : `<span class="gold-text">CLI não instalada</span>`}
                  </div>
                  <div class="mono muted" style="font-size:11px">Login: <code>ultron auth login ${g.provider}</code></div>
                  ${!g.oauth.installed && g.oauth.installCommand ? `<div class="mono muted" style="font-size:11px">Instalar: <code>${g.oauth.installCommand}</code></div>` : ""}
                </div>`
              : `<div class="setup-row">
                  <div class="card-title">VIA OAUTH</div>
                  <div class="muted" style="font-size:12px">Este provedor usa apenas Variável de Ambiente (API Key).</div>
                </div>`;

            const envRows = g.envVars
              .map(
                (v) => `
                  <div class="setup-row">
                    <div style="display:flex;justify-content:space-between;align-items:center">
                      <code style="color:var(--accent)">${v.name}</code>
                      <span class="mono" style="font-size:11px;color:${v.isSet ? "var(--pass)" : "var(--muted)"}">
                        ${v.isSet ? `SET (${v.maskedPreview})` : "NÃO DEFINIDA"}
                      </span>
                    </div>
                    <div class="muted" style="font-size:11.5px">${v.purpose}</div>
                    <div class="env-form">
                      <input type="password" placeholder="Cole ${v.name} para salvar no usuário Windows..." data-env-input="${v.name}" />
                      <button class="btn-secondary" data-save-env="${v.name}">Salvar</button>
                    </div>
                  </div>`
              )
              .join("");

            return `
              <div class="card setup-card">
                <div class="card-header" style="margin-bottom:4px">
                  <strong>${g.displayName}</strong>
                  <span class="worker-score ${badgeClass}">${badgeLabel}</span>
                </div>
                ${oauthHtml}
                ${envRows}
                <div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px">
                  <span class="mono muted" style="font-size:11px">Modelo opcional: <code>${g.modelEnvVar}</code></span>
                  <a class="portal-link" href="${g.apiKeyPortalUrl}" target="_blank" rel="noreferrer">Gerar chave ↗</a>
                </div>
              </div>`;
          })
          .join("")}
      </div>`;

    content.querySelectorAll("button[data-save-env]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const varName = btn.getAttribute("data-save-env");
        const inputEl = content.querySelector(`input[data-env-input="${varName}"]`);
        const value = inputEl?.value?.trim();
        if (!value) {
          showToast(`Cole um valor para ${varName} antes de salvar.`);
          return;
        }
        btn.disabled = true;
        try {
          const res = await api("/api/providers/env", "POST", { varName, value });
          inputEl.value = "";
          showToast(res.message || `${varName} salva com sucesso!`);
          refresh();
        } catch (err) {
          showToast(`Erro ao salvar ${varName}: ${err.message}`);
        } finally {
          btn.disabled = false;
        }
      });
    });
  }
}

async function refresh() {
  try {
    const data = await api("/api/overview");
    renderOverview(data);
    if (state.activeView !== "workspace" && state.activeView !== "terminal") {
      renderSecondaryView(state.activeView);
    }
  } catch (err) {
    showToast(`Erro ao carregar dados: ${err.message}`);
  }
}

// Event Wiring
document.addEventListener("DOMContentLoaded", () => {
  refresh();
  ensureAtLeastOneTerminal();
  setTimeout(() => focusInlineTerminalInput(), 50);

  // Autonomy Mode Switch
  $("autonomySwitch").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-mode]");
    if (!btn) return;
    state.autonomyMode = btn.dataset.mode;
    document.querySelectorAll("#autonomySwitch button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const labels = {
      safe: "Modo safe: toda edição e comando pede aprovação",
      assisted: "Modo assisted: merge aguarda aprovação humana",
      autonomous: "Modo auto: auto-merge se N1 OK e Score >= 85",
    };
    $("guardrailModeFoot").textContent = labels[state.autonomyMode];
    $("terminalTitle").textContent = `ultron-cli · ${state.autonomyMode} mode`;
    showToast(`Autonomia alterada para: ${state.autonomyMode}`);
  });

  // Sidebar Navigation
  function switchView(view) {
    state.activeView = view;
    document.querySelectorAll("#navList .nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
    });
    $("view-workspace").classList.toggle("hidden", view !== "workspace");
    $("view-terminal").classList.toggle("hidden", view !== "terminal");
    $("view-secondary").classList.toggle("hidden", view === "workspace" || view === "terminal");

    if (view === "terminal") {
      ensureAtLeastOneTerminal();
      renderActiveTerminal();
      setTimeout(() => focusInlineTerminalInput(), 30);
    } else if (view !== "workspace") {
      renderSecondaryView(view);
    }
  }

  $("navList").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-view]");
    if (!btn) return;
    switchView(btn.dataset.view);
  });

  $("backToWorkspaceBtn").addEventListener("click", () => switchView("terminal"));
  if ($("openProvidersSetupBtn")) {
    $("openProvidersSetupBtn").addEventListener("click", () => switchView("providers"));
  }
  $("openTerminalQuickBtn").addEventListener("click", () => switchView("terminal"));

  // Multi-Terminal Matrix Grid (1x1, 2-split, 3-grid, 2x2) + Auto-Tabs above 4

  function getActiveTab() {
    return state.terminalTabs.find((tab) => tab.id === state.activeTerminalTabId) || state.terminalTabs[0] || null;
  }

  function getActiveTerminal() {
    return state.terminals.find((t) => t.id === state.activeTerminalId) || state.terminals[0] || null;
  }

  function getTerminalById(id) {
    return state.terminals.find((t) => t.id === id) || null;
  }

  function getTabTerminals(tab) {
    if (!tab) return [];
    return tab.terminalIds.map((id) => getTerminalById(id)).filter(Boolean);
  }

  function createTerminalTab() {
    state.tabCounter += 1;
    const tab = {
      id: `tab_${state.tabCounter}`,
      name: `Aba ${state.tabCounter}`,
      terminalIds: [],
    };
    state.terminalTabs.push(tab);
    state.activeTerminalTabId = tab.id;
    return tab;
  }

  function toGitBashPath(winPath) {
    if (!winPath) return "/d/workspace/git/projetos/Ultron";
    const norm = winPath.replace(/\\/g, "/");
    const m = norm.match(/^([A-Za-z]):\/(.*)$/);
    if (m) {
      return `/${m[1].toLowerCase()}/${m[2]}`.replace(/\/+$/, "") || `/${m[1].toLowerCase()}`;
    }
    return norm;
  }

  function getLayoutCapacity(layout = state.terminalLayout) {
    if (layout === "1x1") return 1;
    if (layout === "1x2") return 2;
    return 4;
  }

  function reorganizeTerminalTabs() {
    const cap = getLayoutCapacity();
    const allIds = state.terminals.map((t) => t.id);
    const newTabs = [];
    for (let i = 0; i < allIds.length; i += cap) {
      const slice = allIds.slice(i, i + cap);
      const tabNum = newTabs.length + 1;
      const tabId = `tab_${tabNum}`;
      newTabs.push({ id: tabId, name: `Aba ${tabNum}`, terminalIds: slice });
      for (const tid of slice) {
        const term = getTerminalById(tid);
        if (term) term.tabId = tabId;
      }
    }
    state.terminalTabs = newTabs;
    state.tabCounter = newTabs.length;
    const ownerTab = newTabs.find((tab) => tab.terminalIds.includes(state.activeTerminalId)) || newTabs[0];
    state.activeTerminalTabId = ownerTab ? ownerTab.id : null;
  }

  function createTerminalInstance(customTitle) {
    const cap = getLayoutCapacity();
    let targetTab = getActiveTab();
    if (!targetTab || targetTab.terminalIds.length >= cap) {
      targetTab = createTerminalTab();
    }

    state.terminalCounter += 1;
    const id = `term_${state.terminalCounter}_${Math.random().toString(36).slice(2, 5)}`;
    const sessionId = `web_${Date.now().toString(36)}_${state.terminalCounter}`;
    const initialCwd = toGitBashPath(state.overview?.project?.rootPath);
    const inst = {
      id,
      tabId: targetTab.id,
      title: customTitle || `Terminal ${state.terminalCounter}`,
      sessionId,
      eventSource: null,
      persistentSessionId: null,
      ultronActive: false,
      cwdDisplay: initialCwd,
      history: [],
      historyIdx: -1,
      chatActive: false,
      chatProvider: null,
      activeAgent: "all",
      agents: {},
      draft: "",
      entries: [
        {
          isEvent: false,
          agentId: "main",
          cmdText: null,
          outText: [
            `Git Bash · ${customTitle || `Terminal ${state.terminalCounter}`}`,
            "Digite comandos Bash (ls -la, cd + Tab, git status) ou 'ultron' para entrar na IA.",
          ].join("\n"),
          kind: "normal",
        },
      ],
      busy: false,
    };

    const es = new EventSource(`/api/terminal/stream?sessionId=${encodeURIComponent(sessionId)}`);
    es.onmessage = (msg) => {
      try {
        const ev = JSON.parse(msg.data);
        if (ev.agentId && ev.agentId !== "main") {
          inst.agents[ev.agentId] = {
            title: ev.title || inst.agents[ev.agentId]?.title || ev.agentId,
            provider: ev.provider || inst.agents[ev.agentId]?.provider,
            status: ev.status || "running",
            score: ev.score ?? inst.agents[ev.agentId]?.score,
          };
        }
        inst.entries.push({
          isEvent: true,
          agentId: ev.agentId || "main",
          badge: ev.agentId && ev.agentId !== "main" ? ev.agentId : ev.type || "event",
          status: ev.status || "running",
          text: ev.text || "",
          output: ev.output || "",
        });
        const curTab = getActiveTab();
        if (curTab && curTab.terminalIds.includes(inst.id)) {
          if (state.activeTerminalId === inst.id) renderSubagentTabs();
          renderPaneScreen(inst);
        }
      } catch {
        // Ignore malformed SSE event
      }
    };
    inst.eventSource = es;

    state.terminals.push(inst);
    targetTab.terminalIds.push(inst.id);
    state.activeTerminalTabId = targetTab.id;
    state.activeTerminalId = inst.id;
    state.activePersistentSessionId = inst.persistentSessionId;
    renderActiveTerminal();
    return inst;
  }

  function closeTerminalInstance(id) {
    if (state.terminals.length <= 1) {
      showToast("Pelo menos 1 terminal deve permanecer aberto.");
      return;
    }
    const idx = state.terminals.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const [removed] = state.terminals.splice(idx, 1);
    if (removed.eventSource) {
      try {
        removed.eventSource.close();
      } catch {
        // Ignore
      }
    }

    const parentTab = state.terminalTabs.find((tab) => tab.terminalIds.includes(id));
    if (parentTab) {
      parentTab.terminalIds = parentTab.terminalIds.filter((tid) => tid !== id);
      if (parentTab.terminalIds.length === 0 && state.terminalTabs.length > 1) {
        const tabIdx = state.terminalTabs.findIndex((t) => t.id === parentTab.id);
        state.terminalTabs.splice(tabIdx, 1);
        const fallbackTab = state.terminalTabs[Math.max(0, tabIdx - 1)] || state.terminalTabs[0];
        state.activeTerminalTabId = fallbackTab.id;
      }
    }

    const activeTab = getActiveTab();
    if (state.activeTerminalId === id && activeTab) {
      const nextId = activeTab.terminalIds[activeTab.terminalIds.length - 1] || state.terminals[0]?.id;
      state.activeTerminalId = nextId;
      const nextTerm = getTerminalById(nextId);
      state.activePersistentSessionId = nextTerm ? nextTerm.persistentSessionId : null;
    }
    renderActiveTerminal();
  }

  function ensureAtLeastOneTerminal() {
    if (state.terminals.length === 0) {
      createTerminalInstance();
    }
  }

  function renderTerminalInstanceTabs() {
    const bar = $("terminalInstancesBar");
    if (!bar) return;
    const cap = getLayoutCapacity();
    const tabsHtml = state.terminalTabs
      .map((tab) => {
        const isActive = tab.id === state.activeTerminalTabId;
        const terms = getTabTerminals(tab);
        const anyBusy = terms.some((t) => t.busy);
        const dotClass = anyBusy ? "gold" : "pass";
        return `
          <div class="term-instance-tab ${isActive ? "active" : ""}" data-select-tab="${tab.id}">
            <span class="status-dot ${dotClass}"></span>
            <span class="term-instance-title">${tab.name} (${terms.length}/${cap})</span>
          </div>`;
      })
      .join("");

    const layoutIcons = {
      "1x1": `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="2" y="2" width="12" height="12" rx="2"/></svg>`,
      "1x2": `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.75" y="2" width="5.25" height="12" rx="1.5"/><rect x="9" y="2" width="5.25" height="12" rx="1.5"/></svg>`,
      "2x2": `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.75" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="1.75" width="5.25" height="5.25" rx="1.2"/><rect x="1.75" y="9" width="5.25" height="5.25" rx="1.2"/><rect x="9" y="9" width="5.25" height="5.25" rx="1.2"/></svg>`,
    };

    const layoutButtons = ["1x1", "1x2", "2x2"]
      .map(
        (mode) =>
          `<button class="layout-btn ${state.terminalLayout === mode ? "active" : ""}" data-layout-mode="${mode}" title="Layout ${mode.replace("x", "×")}" aria-label="Layout ${mode.replace("x", "×")}">${layoutIcons[mode]}</button>`
      )
      .join("");

    bar.innerHTML = `
      <div class="terminal-tabs-left">
        ${tabsHtml}
        <button class="term-instance-add" id="addTerminalBtn" title="Novo Terminal (+)">+ Novo Terminal</button>
      </div>
      <div class="layout-switcher" role="group" aria-label="Layout da matriz de terminais">
        ${layoutButtons}
      </div>`;

    bar.querySelectorAll("[data-select-tab]").forEach((el) => {
      el.addEventListener("click", () => {
        const tabId = el.getAttribute("data-select-tab");
        state.activeTerminalTabId = tabId;
        const tab = getActiveTab();
        if (tab && !tab.terminalIds.includes(state.activeTerminalId)) {
          state.activeTerminalId = tab.terminalIds[0] || state.activeTerminalId;
        }
        const active = getActiveTerminal();
        state.activePersistentSessionId = active ? active.persistentSessionId : null;
        renderActiveTerminal();
        setTimeout(() => focusInlineTerminalInput(), 20);
      });
    });

    bar.querySelectorAll("[data-layout-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextLayout = btn.getAttribute("data-layout-mode");
        if (!nextLayout || nextLayout === state.terminalLayout) return;
        state.terminalLayout = nextLayout;
        reorganizeTerminalTabs();
        renderActiveTerminal();
        setTimeout(() => focusInlineTerminalInput(), 20);
      });
    });

    const addBtn = $("addTerminalBtn");
    if (addBtn) {
      addBtn.addEventListener("click", () => {
        createTerminalInstance();
        setTimeout(() => focusInlineTerminalInput(), 20);
      });
    }
  }

  function renderSubagentTabs() {
    const term = getActiveTerminal();
    if (!term) return;
    const bar = $("subagentTabs");
    const agentIds = Object.keys(term.agents);
    const tabs = [
      `<button class="subagent-tab ${term.activeAgent === "all" ? "active" : ""}" data-agent="all">
        <span class="status-dot pass"></span> All Feed (${term.title})
      </button>`,
      ...agentIds.map((id) => {
        const a = term.agents[id];
        const dot = a.status === "running" ? "gold" : a.status === "error" ? "fail" : "pass";
        const scoreTag = typeof a.score === "number" ? ` · ${a.score}` : "";
        return `<button class="subagent-tab ${term.activeAgent === id ? "active" : ""}" data-agent="${id}">
          <span class="status-dot ${dot}"></span> ${a.title || id}${scoreTag}
        </button>`;
      }),
    ];
    bar.innerHTML = tabs.join("");
    bar.querySelectorAll(".subagent-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        term.activeAgent = btn.getAttribute("data-agent") || "all";
        renderSubagentTabs();
        renderPaneScreen(term);
      });
    });
  }

  function focusInlineTerminalInput(targetTermId) {
    const tid = targetTermId || state.activeTerminalId;
    const el = document.querySelector(`input[data-term-input="${tid}"]`);
    if (el && !el.disabled) {
      el.focus();
    }
  }

  function getPromptText(term) {
    return term.ultronActive
      ? `ultron (${(term.chatProvider || "claude").toUpperCase()}) ❯`
      : `${term.cwdDisplay || "/d/workspace/git/projetos/Ultron"} $`;
  }

  function setActiveTerminal(termId) {
    if (state.activeTerminalId === termId) return;
    state.activeTerminalId = termId;
    const term = getTerminalById(termId);
    state.activePersistentSessionId = term ? term.persistentSessionId : null;
    document.querySelectorAll(".terminal-pane").forEach((p) => {
      p.classList.toggle("active", p.getAttribute("data-pane-id") === termId);
    });
    renderSubagentTabs();
  }

  function renderPaneScreen(term) {
    const screen = document.querySelector(`.terminal-screen[data-screen-id="${term.id}"]`);
    if (!screen) return;
    const existingInput = screen.querySelector(`input[data-term-input="${term.id}"]`);
    if (existingInput) term.draft = existingInput.value;

    screen.innerHTML = "";
    const filtered =
      term.activeAgent === "all"
        ? term.entries
        : term.entries.filter((e) => e.agentId === term.activeAgent);

    for (const entry of filtered) {
      if (entry.isEvent) {
        const row = document.createElement("div");
        row.className = "term-event-line";
        const badgeClass =
          entry.status === "done" ? "done" : entry.status === "warn" ? "warn" : entry.status === "error" ? "error" : "";
        row.innerHTML = `<span class="term-event-badge ${badgeClass}">${entry.badge}</span><div class="term-entry-out">${entry.text}</div>`;
        screen.appendChild(row);
        if (entry.output) {
          const outEl = document.createElement("div");
          outEl.className = "term-entry-out chat";
          outEl.textContent = entry.output;
          screen.appendChild(outEl);
        }
      } else {
        if (entry.cmdText) {
          const cmdEl = document.createElement("div");
          cmdEl.className = "term-entry-cmd";
          cmdEl.textContent = entry.cmdText;
          screen.appendChild(cmdEl);
        }
        if (entry.outText) {
          const outEl = document.createElement("div");
          outEl.className = `term-entry-out ${entry.kind || "normal"}`;
          outEl.textContent = entry.outText;
          screen.appendChild(outEl);
        }
      }
    }

    if (term.activeAgent === "all") {
      const promptRow = document.createElement("div");
      promptRow.className = "term-inline-prompt-row";

      const promptSpan = document.createElement("span");
      promptSpan.className = `terminal-prompt ${term.ultronActive ? "chat-mode" : ""}`;
      promptSpan.textContent = getPromptText(term);
      promptRow.appendChild(promptSpan);

      if (term.busy) {
        if (term.ultronActive) {
          const busySpan = document.createElement("span");
          busySpan.className = "term-inline-busy";
          busySpan.textContent = "⠋ pensando...";
          promptRow.appendChild(busySpan);
        } else {
          promptRow.innerHTML = "";
        }
      } else {
        const inputEl = document.createElement("input");
        inputEl.type = "text";
        inputEl.setAttribute("data-term-input", term.id);
        inputEl.className = "term-inline-input";
        inputEl.autocomplete = "off";
        inputEl.spellcheck = false;
        inputEl.value = term.draft || "";
        inputEl.addEventListener("focus", () => setActiveTerminal(term.id));
        inputEl.addEventListener("input", () => {
          term.draft = inputEl.value;
        });
        inputEl.addEventListener("keydown", async (e) => {
          if (e.key === "Tab") {
            e.preventDefault();
            const currentVal = inputEl.value;
            try {
              const res = await api("/api/terminal/complete", "POST", {
                input: currentVal,
                sessionId: term.sessionId,
                ultronActive: term.ultronActive,
              });
              if (res.completedInput && res.completedInput !== currentVal) {
                inputEl.value = res.completedInput;
                term.draft = res.completedInput;
              } else if (res.candidates && res.candidates.length > 1) {
                term.draft = currentVal;
                appendTermBlock(term, currentVal, res.candidates.join("   "), "muted");
                focusInlineTerminalInput(term.id);
              }
            } catch {
              // Ignore completion errors
            }
          } else if (e.key === "Enter") {
            const val = inputEl.value;
            inputEl.value = "";
            term.draft = "";
            runTerminalCommand(val, term.id);
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (term.historyIdx > 0) {
              term.historyIdx--;
              inputEl.value = term.history[term.historyIdx] || "";
              term.draft = inputEl.value;
            }
          } else if (e.key === "ArrowDown") {
            e.preventDefault();
            if (term.historyIdx < term.history.length - 1) {
              term.historyIdx++;
              inputEl.value = term.history[term.historyIdx] || "";
              term.draft = inputEl.value;
            } else {
              term.historyIdx = term.history.length;
              inputEl.value = "";
              term.draft = "";
            }
          }
        });
        promptRow.appendChild(inputEl);
      }
      screen.appendChild(promptRow);
    }

    screen.scrollTop = screen.scrollHeight;
  }

  function renderTerminalGrid() {
    const grid = $("terminalGrid");
    const activeTab = getActiveTab();
    if (!grid || !activeTab) return;
    const terms = getTabTerminals(activeTab);

    grid.className = `terminal-grid grid-${Math.min(4, Math.max(1, terms.length))}`;
    grid.innerHTML = "";

    for (const term of terms) {
      const pane = document.createElement("div");
      pane.className = `terminal-pane ${term.id === state.activeTerminalId ? "active" : ""}`;
      pane.setAttribute("data-pane-id", term.id);

      const dotClass = term.busy ? "gold" : term.ultronActive ? "cyan" : "pass";
      const closeBtn =
        state.terminals.length > 1
          ? `<button class="term-instance-close" data-close-pane="${term.id}" title="Fechar painel">×</button>`
          : "";

      pane.innerHTML = `
        <div class="terminal-pane-header">
          <div class="terminal-pane-left">
            <span class="status-dot ${dotClass}"></span>
            <span>${term.title}</span>
            <span class="muted">${term.ultronActive ? "· ultron" : "· bash"}</span>
          </div>
          ${closeBtn}
        </div>
        <div class="terminal-screen" data-screen-id="${term.id}"></div>
      `;

      pane.addEventListener("click", (e) => {
        if (e.target.closest("[data-close-pane]")) return;
        setActiveTerminal(term.id);
        const sel = window.getSelection();
        if (sel && sel.toString().length > 0) return;
        focusInlineTerminalInput(term.id);
      });

      const closeEl = pane.querySelector("[data-close-pane]");
      if (closeEl) {
        closeEl.addEventListener("click", (e) => {
          e.stopPropagation();
          closeTerminalInstance(term.id);
        });
      }

      grid.appendChild(pane);
      renderPaneScreen(term);
    }
  }

  function renderActiveTerminal() {
    renderTerminalInstanceTabs();
    renderSubagentTabs();
    renderTerminalGrid();
  }

  function appendTermBlock(term, cmdText, outText, kind = "normal", agentId = "main") {
    const promptPrefix = getPromptText(term);
    term.entries.push({
      isEvent: false,
      agentId,
      cmdText: cmdText ? `${promptPrefix} ${cmdText}` : null,
      outText,
      kind,
    });
    renderPaneScreen(term);
  }

  async function runTerminalCommand(cmd, targetTermId) {
    const term = targetTermId ? getTerminalById(targetTermId) : getActiveTerminal();
    if (!term || term.busy) return;
    const trimmed = cmd.trim();
    if (!trimmed) return;

    if (trimmed === "clear" || trimmed === "cls") {
      term.entries = [];
      term.agents = {};
      term.activeAgent = "all";
      term.draft = "";
      renderPaneScreen(term);
      if (state.activeTerminalId === term.id) renderSubagentTabs();
      focusInlineTerminalInput(term.id);
      return;
    }

    term.history.push(trimmed);
    term.historyIdx = term.history.length;
    term.busy = true;
    term.draft = "";
    const curInput = document.querySelector(`input[data-term-input="${term.id}"]`);
    if (curInput) curInput.value = "";

    appendTermBlock(term, trimmed, null, "normal");
    renderTerminalInstanceTabs();
    renderPaneScreen(term);

    try {
      const res = await api("/api/terminal/exec", "POST", {
        command: trimmed,
        sessionId: term.sessionId,
        persistentSessionId: term.persistentSessionId,
        ultronActive: term.ultronActive,
        autonomyMode: state.autonomyMode,
      });

      if (res.persistentSessionId) {
        term.persistentSessionId = res.persistentSessionId;
        if (state.activeTerminalId === term.id) {
          state.activePersistentSessionId = res.persistentSessionId;
        }
      }
      if (res.cwd) {
        term.cwdDisplay = toGitBashPath(res.cwd);
      }
      const kind = res.blockedByGuardrail
        ? "guardrail"
        : !res.ok
          ? "error"
          : res.ultronActive
            ? "chat"
            : "normal";
      if (res.output) {
        appendTermBlock(term, null, res.output, kind);
      }
      term.ultronActive = Boolean(res.ultronActive);
      term.chatActive = Boolean(res.ultronActive);
      term.chatProvider = res.chatProvider || term.chatProvider;
      refresh();
    } catch (err) {
      appendTermBlock(term, null, `Erro: ${err.message}`, "error");
    } finally {
      term.busy = false;
      renderTerminalInstanceTabs();
      // Update pane header dot/mode without rebuilding other panes
      const paneEl = document.querySelector(`.terminal-pane[data-pane-id="${term.id}"]`);
      if (paneEl) {
        const dotEl = paneEl.querySelector(".terminal-pane-header .status-dot");
        if (dotEl) dotEl.className = `status-dot ${term.ultronActive ? "cyan" : "pass"}`;
        const modeEl = paneEl.querySelector(".terminal-pane-header .muted");
        if (modeEl) modeEl.textContent = term.ultronActive ? "· ultron" : "· bash";
      }
      renderPaneScreen(term);
      if (state.activeTerminalId === term.id) {
        focusInlineTerminalInput(term.id);
      }
    }
  }

  window.__ultronLoadSession = async (sid) => {
    try {
      const existing = state.terminals.find((t) => t.persistentSessionId === sid);
      if (existing) {
        state.activeTerminalTabId = existing.tabId;
        state.activeTerminalId = existing.id;
        state.activePersistentSessionId = sid;
        switchView("terminal");
        renderActiveTerminal();
        focusInlineTerminalInput(existing.id);
        return;
      }

      const ctx = await api(`/api/sessions/${encodeURIComponent(sid)}`);
      const term = getActiveTerminal() || createTerminalInstance(ctx.session.title.slice(0, 22));
      term.persistentSessionId = ctx.session.id;
      term.ultronActive = true;
      term.chatActive = true;
      term.chatProvider = ctx.session.last_provider || "claude";
      term.title = ctx.session.title.slice(0, 22);
      term.entries = [];
      term.activeAgent = "all";
      state.activePersistentSessionId = ctx.session.id;
      switchView("terminal");
      appendTermBlock(
        term,
        null,
        `◆ Sessão retomada: ${ctx.session.title} (${ctx.session.id} · ${ctx.total_messages} msgs)`,
        "normal"
      );
      if (ctx.summary) {
        appendTermBlock(term, null, `[Resumo Compactado]\n${ctx.summary}`, "guardrail");
      }
      for (const m of ctx.recent_messages || []) {
        if (m.role === "user") {
          appendTermBlock(term, m.content, null, "normal");
        } else {
          appendTermBlock(term, null, m.content, "chat");
        }
      }
      renderActiveTerminal();
      focusInlineTerminalInput(term.id);
      refresh();
      showToast(`Sessão "${ctx.session.title}" carregada!`);
    } catch (err) {
      showToast(`Erro ao carregar sessão: ${err.message}`);
    }
  };

  $("newSessionBtn").addEventListener("click", () => {
    createTerminalInstance();
    switchView("terminal");
    refresh();
  });

  $("compactSessionBtn").addEventListener("click", async () => {
    const term = getActiveTerminal();
    if (!term || !term.persistentSessionId) {
      return showToast("Nenhuma sessão persistida ativa neste terminal para compactar.");
    }
    try {
      const res = await api(`/api/sessions/${encodeURIComponent(term.persistentSessionId)}/compact`, "POST");
      showToast(`Sessão compactada (${res.compacted_messages} turnos antigos condensados).`);
      refresh();
    } catch (err) {
      showToast(`Erro ao compactar: ${err.message}`);
    }
  });

  document.querySelectorAll(".term-chip[data-term-cmd]").forEach((chip) => {
    chip.addEventListener("click", () => {
      runTerminalCommand(chip.getAttribute("data-term-cmd"));
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === "`") {
      e.preventDefault();
      switchView(state.activeView === "terminal" ? "workspace" : "terminal");
    }
  });

  // Inspector Tabs
  $("inspectorTabs").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-tab]");
    if (!btn) return;
    const tab = btn.dataset.tab;
    document.querySelectorAll("#inspectorTabs .tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    ["quality", "memory", "diffs"].forEach((t) => {
      $(`tab-${t}`).classList.toggle("hidden", t !== tab);
    });
  });

  // Global Search (Enter or Ctrl+K)
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      $("globalSearch").focus();
    }
  });

  $("globalSearch").addEventListener("keydown", async (e) => {
    if (e.key !== "Enter") return;
    const query = e.target.value.trim();
    if (!query) return;
    try {
      const res = await api("/api/rag/search", "POST", { query, limit: 5 });
      $("searchResultsPanel").classList.remove("hidden");
      $("searchResultsBody").innerHTML = `<pre class="code-output">${JSON.stringify(res, null, 2)}</pre>`;
    } catch (err) {
      showToast(`Erro na busca: ${err.message}`);
    }
  });

  $("closeSearchBtn").addEventListener("click", () => $("searchResultsPanel").classList.add("hidden"));
  $("closeLiveOutputBtn").addEventListener("click", () => $("liveOutputCard").classList.add("hidden"));

  // Reindex RAG
  $("reindexRagBtn").addEventListener("click", async () => {
    const btn = $("reindexRagBtn");
    btn.disabled = true;
    try {
      const stats = await api("/api/rag/index", "POST");
      showToast(`RAG reindexado: ${stats.files_indexed} arquivos / ${stats.chunks_indexed} chunks (${stats.dlp_redactions} redações DLP).`);
      refresh();
    } catch (err) {
      showToast(`Erro ao indexar: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  // Validate Quality Gate
  $("runValidateBtn").addEventListener("click", async () => {
    const btn = $("runValidateBtn");
    btn.disabled = true;
    try {
      const score = await api("/api/validate", "POST", {
        task: "Validação rápida via Ultron Dashboard",
        checkCommands: ["npm.cmd test"],
      });
      showToast(`Quality Gate: ${score.total}/100 (${score.decision.toUpperCase()})`);
      refresh();
    } catch (err) {
      showToast(`Erro na validação: ${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  // Copy Handoff Pack
  $("copyHandoffBtn").addEventListener("click", async () => {
    const task = $("promptInput").value.trim() || "Continuar desenvolvimento do projeto";
    try {
      const res = await api("/api/handoff", "POST", { targetProvider: "gemini", task });
      await navigator.clipboard.writeText(res.markdown);
      showToast(`Handoff Pack copiado! (${res.dlp_redactions_count} redações DLP)`);
    } catch (err) {
      showToast(`Erro ao gerar handoff: ${err.message}`);
    }
  });

  // Toggles
  $("autoRouteToggle").addEventListener("click", () => {
    state.autoRoute = !state.autoRoute;
    $("autoRouteToggle").classList.toggle("active", state.autoRoute);
    $("autoRouteToggle").innerHTML = `<span class="status-dot ${state.autoRoute ? "cyan" : "fail"}"></span> Auto-Route: ${state.autoRoute ? "ON" : "OFF"}`;
  });

  $("parallelToggle").addEventListener("click", () => {
    state.parallel = !state.parallel;
    $("parallelToggle").classList.toggle("active", state.parallel);
    $("parallelToggle").textContent = state.parallel ? "Parallel: ON (2x)" : "Parallel: OFF";
  });

  // Route Only
  $("routeOnlyBtn").addEventListener("click", async () => {
    const task = $("promptInput").value.trim();
    if (!task) return showToast("Digite uma tarefa no campo de prompt primeiro.");
    try {
      const rec = await api("/api/route", "POST", { task });
      $("liveOutputTitle").textContent = "RECOMENDAÇÃO DO TASK ROUTER (CALIBRADO PELO META-HARNESS)";
      $("liveOutputPre").textContent = JSON.stringify(rec, null, 2);
      $("liveOutputCard").classList.remove("hidden");
    } catch (err) {
      showToast(`Erro ao rotear: ${err.message}`);
    }
  });

  // Run Task
  $("sendTaskBtn").addEventListener("click", async () => {
    const task = $("promptInput").value.trim();
    if (!task) return showToast("Digite um objetivo para executar.");
    const btn = $("sendTaskBtn");
    btn.disabled = true;
    btn.textContent = "Executando...";
    try {
      const selected = $("modelSelect").value;
      const [provider, model] = selected ? selected.split("::") : [undefined, undefined];
      const res = await api("/api/run", "POST", {
        task,
        provider: state.autoRoute && !provider ? undefined : provider,
        model,
        parallel: state.parallel,
        autonomyMode: state.autonomyMode,
      });
      $("liveOutputTitle").textContent =
        res.mode === "parallel"
          ? `ORQUESTRAÇÃO PARALELA CONCLUÍDA (RUN ${res.report.runId})`
          : `RESPOSTA (${res.run.provider.toUpperCase()} · SCORE ${res.score.total}/100)`;
      $("liveOutputPre").textContent =
        res.mode === "parallel"
          ? res.report.results
              .map((r) => `[${r.subtaskId} · ${r.providerUsed.toUpperCase()} · ${r.validationScore?.total}/100]\n${r.output}`)
              .join("\n\n---\n\n")
          : res.run.output || res.run.stderr;
      $("liveOutputCard").classList.remove("hidden");
      showToast("Execução finalizada e registrada na telemetria!");
      refresh();
    } catch (err) {
      showToast(`Erro na execução: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "Enviar ↵";
    }
  });
});
