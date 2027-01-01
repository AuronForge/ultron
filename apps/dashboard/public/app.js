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
  terminalLayout: (typeof localStorage !== "undefined" && localStorage.getItem("ultronTerminalLayout")) || "2x2",
  activePersistentSessionId: null,
  activeSettingsTab: "providers",
  selectedProjectId: null,
  activeWorkspaceId: null,
  activeWorkspacePath: null,
  workspaceStates: {},
  broadcastMode: false,
};

const TERMINAL_STORAGE_KEY = "ultronWorkspaceTerminalsV1";
const SIDEBAR_WIDTH_KEY = "ultronSidebarWidth";

function readPersistedTerminalMap() {
  try {
    const raw = localStorage.getItem(TERMINAL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedTerminalMap(map) {
  try {
    localStorage.setItem(TERMINAL_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota/storage errors
  }
}

function persistCurrentWorkspaceTerminals() {
  const wsId = state.activeWorkspaceId || "default";
  const map = readPersistedTerminalMap();
  map[wsId] = {
    terminals: state.terminals.map((t) => ({
      id: t.id,
      tabId: t.tabId,
      title: t.title,
      cwd: t.cwd || state.activeWorkspacePath || "",
      persistentSessionId: t.persistentSessionId || null,
    })),
    terminalTabs: state.terminalTabs.map((tab) => ({
      id: tab.id,
      name: tab.name,
      terminalIds: [...tab.terminalIds],
    })),
    activeTerminalTabId: state.activeTerminalTabId,
    activeTerminalId: state.activeTerminalId,
    terminalCounter: state.terminalCounter,
    tabCounter: state.tabCounter,
  };
  writePersistedTerminalMap(map);
}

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

function renderWorkspaceSwitcher(data) {
  const activeWs = data?.activeWorkspace;
  const list = data?.workspaces || [];
  if (!activeWs) return;

  state.activeWorkspaceId = activeWs.id;
  state.activeWorkspacePath = activeWs.path;

  const dotEl = $("activeWorkspaceDot");
  const nameEl = $("activeWorkspaceName");
  const branchEl = $("activeWorkspaceBranch");
  if (dotEl) dotEl.style.background = activeWs.color || "#00A6E2";
  if (nameEl) nameEl.textContent = activeWs.name;
  if (branchEl) branchEl.textContent = activeWs.branch || "";

  const menu = $("workspaceMenu");
  if (!menu) return;

  const itemsHtml = list
    .map(
      (ws) => `
      <div class="workspace-menu-item ${ws.id === activeWs.id ? "active" : ""}" data-select-ws="${ws.id}">
        <div class="workspace-menu-main">
          <div class="workspace-menu-title-row">
            <span class="project-dot" style="background:${ws.color || "#00A6E2"}"></span>
            <span data-ws-name="${ws.id}"></span>
            ${ws.branch ? `<span class="workspace-branch-pill">${ws.branch}</span>` : ""}
          </div>
          <div class="workspace-menu-path" data-ws-path="${ws.id}"></div>
        </div>
        ${
          list.length > 1
            ? `<button class="session-del-btn" data-remove-ws="${ws.id}" title="Remover da lista (não apaga arquivos)">×</button>`
            : ""
        }
      </div>`
    )
    .join("");

  menu.innerHTML = `
    ${itemsHtml}
    <div class="quick-action-divider"></div>
    <button class="quick-action-item highlight" id="openAddWorkspaceBtn" type="button">
      <span>+ Adicionar Pasta / Repositório</span>
      <span class="quick-action-hint">Disco local</span>
    </button>`;

  const wsMap = new Map(list.map((w) => [w.id, w]));
  menu.querySelectorAll("[data-ws-name]").forEach((el) => {
    const w = wsMap.get(el.getAttribute("data-ws-name"));
    if (w) el.textContent = w.name;
  });
  menu.querySelectorAll("[data-ws-path]").forEach((el) => {
    const w = wsMap.get(el.getAttribute("data-ws-path"));
    if (w) el.textContent = w.path;
  });

  menu.querySelectorAll("[data-select-ws]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-remove-ws]")) return;
      const wsId = el.getAttribute("data-select-ws");
      if (wsId && window.__ultronSwitchWorkspace) {
        window.__ultronSwitchWorkspace(wsId);
      }
    });
  });

  menu.querySelectorAll("[data-remove-ws]").forEach((btn) => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const wsId = btn.getAttribute("data-remove-ws");
      try {
        await api(`/api/workspaces/${encodeURIComponent(wsId)}`, "DELETE");
        delete state.workspaceStates[wsId];
        showToast("Workspace removido da lista (arquivos preservados).");
        await refresh(true);
      } catch (err) {
        showToast(`Erro ao remover workspace: ${err.message}`);
      }
    });
  });

  const addBtn = $("openAddWorkspaceBtn");
  if (addBtn) {
    addBtn.addEventListener("click", () => {
      menu.classList.add("hidden");
      if (window.__ultronOpenAddWorkspace) window.__ultronOpenAddWorkspace();
    });
  }
}

function formatCompactNumber(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

function renderEconomyPill(usage) {
  const pill = $("economyPillBtn");
  const label = $("economyPillLabel");
  if (!pill || !label) return;
  const alerts = usage?.active_quota_alerts || [];
  const saved = usage?.totals?.total_tokens_saved || 0;

  if (alerts.length > 0) {
    pill.classList.add("alert");
    label.textContent = `⚠ Quota (${alerts.map((a) => a.provider.toUpperCase()).join(", ")})`;
  } else {
    pill.classList.remove("alert");
    label.textContent = `${formatCompactNumber(saved)} tok economizados`;
  }
}

function renderOverview(data) {
  state.overview = data;
  renderWorkspaceSwitcher(data);
  renderEconomyPill(data.usage);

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

  // Projects, Favorites & Sessions List (Persistent Multi-Day Memory)
  const savedSessions = data.sessions || [];
  const savedProjects = data.projects || [];
  const projectMap = new Map(savedProjects.map((p) => [p.id, p]));
  const sessionMap = new Map(savedSessions.map((s) => [s.id, s]));

  // Reset filter if selected project was deleted
  if (state.selectedProjectId && !projectMap.has(state.selectedProjectId)) {
    state.selectedProjectId = null;
  }

  const projectsListEl = $("projectsList");
  if (projectsListEl) {
    const allItem = `
      <div class="project-item ${!state.selectedProjectId ? "active" : ""}" data-filter-project="">
        <div class="project-item-left">
          <span class="project-dot" style="background:#64748B"></span>
          <span class="project-name">Todos os chats</span>
        </div>
        <div class="project-item-right">
          <span class="project-count">${savedSessions.length}</span>
        </div>
      </div>`;

    const projectItems = savedProjects
      .map(
        (p) => `
        <div class="project-item ${state.selectedProjectId === p.id ? "active" : ""}" data-filter-project="${p.id}">
          <div class="project-item-left">
            <span class="project-dot" style="background:${p.color || "#00A6E2"}"></span>
            <span class="project-name" data-project-name="${p.id}"></span>
          </div>
          <div class="project-item-right">
            <span class="project-count">${p.session_count ?? 0}</span>
            <button class="session-del-btn" data-del-project="${p.id}" title="Remover projeto (mantém os chats)">×</button>
          </div>
        </div>`
      )
      .join("");

    projectsListEl.innerHTML = allItem + projectItems;
    projectsListEl.querySelectorAll("[data-project-name]").forEach((el) => {
      const proj = projectMap.get(el.getAttribute("data-project-name"));
      if (proj) el.textContent = proj.name;
    });

    projectsListEl.querySelectorAll("[data-filter-project]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-del-project]")) return;
        const pid = el.getAttribute("data-filter-project") || null;
        state.selectedProjectId = pid;
        renderOverview(state.overview);
      });
    });

    projectsListEl.querySelectorAll("[data-del-project]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const pid = btn.getAttribute("data-del-project");
        const proj = projectMap.get(pid);
        try {
          await api(`/api/projects/${encodeURIComponent(pid)}`, "DELETE");
          if (state.selectedProjectId === pid) state.selectedProjectId = null;
          showToast(`Projeto "${proj?.name || pid}" removido (sessões mantidas).`);
          refresh();
        } catch (err) {
          showToast(`Erro ao remover projeto: ${err.message}`);
        }
      });
    });
  }

  const sessionPencilSvg = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2-8 8H3.5v-2l8-8z"/></svg>`;
  const startInlineSessionRename = (session, titleEl) => {
    if (!titleEl || titleEl.dataset.editing === "1") return;
    titleEl.dataset.editing = "1";
    const original = session.title || "Sessão sem título";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "session-rename-input";
    input.value = original;
    input.maxLength = 80;
    input.setAttribute("aria-label", "Renomear sessão");

    titleEl.textContent = "";
    titleEl.appendChild(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = async (save) => {
      if (finished) return;
      finished = true;
      delete titleEl.dataset.editing;
      const next = input.value.trim();
      if (!save || !next || next === original) {
        titleEl.textContent = original;
        return;
      }
      titleEl.textContent = next;
      try {
        await api(`/api/sessions/${encodeURIComponent(session.id)}`, "PATCH", { title: next });
        session.title = next;
        showToast("Sessão renomeada!");
        renderOverview(state.overview);
      } catch (err) {
        titleEl.textContent = original;
        showToast(`Erro ao renomear sessão: ${err.message}`);
      }
    };

    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        void finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        void finish(false);
      }
    });
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("blur", () => void finish(true));
  };

  const renderSessionCardList = (container, list, emptyMsg) => {
    if (!container) return;
    container.innerHTML =
      list.length === 0
        ? `<div class="muted" style="font-size:11.5px;padding:0 4px">${emptyMsg}</div>`
        : list
            .map((s) => {
              const proj = s.project_id ? projectMap.get(s.project_id) : null;
              const projBadge = proj
                ? `<div class="session-project-badge" data-assign-project="${s.id}" title="Clique para mover de projeto"><span class="project-dot" style="background:${proj.color}"></span><span></span></div>`
                : savedProjects.length > 0
                  ? `<div class="session-project-badge muted" data-assign-project="${s.id}" title="Associar a um projeto">+ projeto</div>`
                  : "";
              return `
            <div class="session-item ${state.activePersistentSessionId === s.id ? "active" : ""}" data-open-session="${s.id}">
              <div class="session-item-main">
                <div class="session-item-title" data-session-title="${s.id}" title="Clique duas vezes para renomear"></div>
                <div class="session-item-meta">${s.last_provider || "ia"} · ${s.message_count} msgs · ${formatTime(s.updated_at)}</div>
                ${projBadge}
              </div>
              <div class="session-item-actions">
                <button class="session-fav-btn ${s.is_favorite ? "favorited" : ""}" data-fav-session="${s.id}" title="${s.is_favorite ? "Remover dos favoritos" : "Favoritar chat"}" aria-label="Favoritar">${s.is_favorite ? "★" : "☆"}</button>
                <button class="session-rename-btn" data-rename-session="${s.id}" title="Renomear sessão" aria-label="Renomear sessão">${sessionPencilSvg}</button>
                <button class="session-del-btn" data-del-session="${s.id}" title="Remover sessão">×</button>
              </div>
            </div>`;
            })
            .join("");

    container.querySelectorAll("[data-session-title]").forEach((titleEl) => {
      const sid = titleEl.getAttribute("data-session-title");
      const sess = sessionMap.get(sid);
      if (!sess) return;
      titleEl.textContent = sess.title;
      titleEl.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        startInlineSessionRename(sess, titleEl);
      });
    });

    container.querySelectorAll("[data-assign-project]").forEach((badge) => {
      const sid = badge.getAttribute("data-assign-project");
      const sess = sessionMap.get(sid);
      const proj = sess?.project_id ? projectMap.get(sess.project_id) : null;
      if (proj) {
        const nameSpan = badge.querySelector("span:last-child");
        if (nameSpan) nameSpan.textContent = proj.name;
      }
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!sess) return;
        const selectEl = document.createElement("select");
        selectEl.className = "session-project-select";
        const noneOpt = document.createElement("option");
        noneOpt.value = "";
        noneOpt.textContent = "Sem projeto";
        selectEl.appendChild(noneOpt);
        for (const p of savedProjects) {
          const opt = document.createElement("option");
          opt.value = p.id;
          opt.textContent = p.name;
          if (sess.project_id === p.id) opt.selected = true;
          selectEl.appendChild(opt);
        }
        badge.replaceWith(selectEl);
        selectEl.focus();

        const commit = async () => {
          const nextPid = selectEl.value || null;
          if (nextPid === (sess.project_id || null)) {
            renderOverview(state.overview);
            return;
          }
          try {
            await api(`/api/sessions/${encodeURIComponent(sess.id)}`, "PATCH", { project_id: nextPid });
            showToast(nextPid ? "Chat movido para o projeto!" : "Chat removido do projeto.");
            refresh();
          } catch (err) {
            showToast(`Erro ao mover chat: ${err.message}`);
            renderOverview(state.overview);
          }
        };
        selectEl.addEventListener("click", (ev) => ev.stopPropagation());
        selectEl.addEventListener("change", () => void commit());
        selectEl.addEventListener("blur", () => renderOverview(state.overview));
      });
    });

    container.querySelectorAll("[data-open-session]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (
          e.target.closest("[data-del-session]") ||
          e.target.closest("[data-rename-session]") ||
          e.target.closest("[data-fav-session]") ||
          e.target.closest("[data-assign-project]") ||
          e.target.closest(".session-rename-input") ||
          e.target.closest(".session-project-select")
        ) {
          return;
        }
        const sid = el.getAttribute("data-open-session");
        if (sid && window.__ultronLoadSession) window.__ultronLoadSession(sid);
      });
    });

    container.querySelectorAll("[data-fav-session]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute("data-fav-session");
        const sess = sessionMap.get(sid);
        if (!sess) return;
        const nextFav = !sess.is_favorite;
        try {
          await api(`/api/sessions/${encodeURIComponent(sid)}`, "PATCH", { is_favorite: nextFav });
          sess.is_favorite = nextFav;
          showToast(nextFav ? "Adicionado aos favoritos ★" : "Removido dos favoritos");
          renderOverview(state.overview);
        } catch (err) {
          showToast(`Erro ao favoritar: ${err.message}`);
        }
      });
    });

    container.querySelectorAll("[data-rename-session]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const sid = btn.getAttribute("data-rename-session");
        const sess = sessionMap.get(sid);
        const titleEl = container.querySelector(`[data-session-title="${sid}"]`);
        if (sess && titleEl) startInlineSessionRename(sess, titleEl);
      });
    });

    container.querySelectorAll("[data-del-session]").forEach((btn) => {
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
  };

  // Favorites section (visible when >= 1 starred chat)
  const favSection = $("favoritesSection");
  const favList = $("favoritesList");
  const favoriteSessions = savedSessions.filter((s) => s.is_favorite);
  if (favSection && favList) {
    favSection.classList.toggle("hidden", favoriteSessions.length === 0);
    if (favoriteSessions.length > 0) {
      renderSessionCardList(favList, favoriteSessions, "");
    }
  }

  // Recent sessions (filtered by active project if selected)
  const sessList = $("sessionList");
  const sectionLabel = $("sessionsSectionLabel");
  const activeProj = state.selectedProjectId ? projectMap.get(state.selectedProjectId) : null;
  if (sectionLabel) {
    sectionLabel.textContent = activeProj ? `PROJETO · ${activeProj.name.toUpperCase()}` : "SESSÕES RECENTES";
  }
  const filteredSessions = state.selectedProjectId
    ? savedSessions.filter((s) => s.project_id === state.selectedProjectId)
    : savedSessions;
  renderSessionCardList(
    sessList,
    filteredSessions.slice(0, 25),
    activeProj ? "Nenhuma sessão neste projeto ainda." : "Nenhuma sessão salva ainda."
  );

  // Checkpoints (optional if present in sidebar)
  const cpList = $("checkpointList");
  if (cpList) {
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
  }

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

  $("dagAvgScore").textContent = avgTotal;
  if (avgTotal >= 80) {
    $("dagAvgStatus").textContent = "Aprovado no Quality Gate";
  } else if (avgTotal >= 50) {
    $("dagAvgStatus").textContent = "Requer refinamento";
  } else {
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

function renderSessionsLoading() {
  const sessList = $("sessionList");
  if (!sessList) return;
  sessList.innerHTML = `
    <div class="session-loading" role="status" aria-live="polite">
      <div class="session-loading-head">
        <span class="ultron-spinner"></span>
        <span>Carregando sessões...</span>
      </div>
      <div class="skeleton-row"></div>
      <div class="skeleton-row short"></div>
    </div>`;
}

function setFullScreenLoading(visible) {
  const overlay = $("appLoadingOverlay");
  if (!overlay) return;
  if (visible) {
    overlay.classList.remove("hidden", "fade-out");
  } else {
    overlay.classList.add("fade-out");
    setTimeout(() => {
      if (overlay.classList.contains("fade-out")) {
        overlay.classList.add("hidden");
      }
    }, 240);
  }
}

function isFullPageNonTerminalRoute() {
  const p = window.location.pathname || "/";
  return p === "/docs" || p.startsWith("/docs/") || p === "/settings" || p.startsWith("/settings/");
}

async function refresh(showLoading = false) {
  const useFullLoading = (showLoading || !state.overview) && !isFullPageNonTerminalRoute();
  if (useFullLoading) {
    setFullScreenLoading(true);
    renderSessionsLoading();
  }
  try {
    const data = await api("/api/overview");
    renderOverview(data);
    if (state.activeView === "settings" && window.__ultronRefreshSettingsTab) {
      window.__ultronRefreshSettingsTab();
    } else if (state.activeView !== "workspace" && state.activeView !== "terminal" && state.activeView !== "docs") {
      renderSecondaryView(state.activeView);
    }
  } catch (err) {
    if (!state.overview && $("sessionList")) {
      $("sessionList").innerHTML = `<div class="muted" style="font-size:11.5px;padding:4px">Erro ao carregar sessões.</div>`;
    }
    showToast(`Erro ao carregar dados: ${err.message}`);
  } finally {
    if (useFullLoading) {
      setFullScreenLoading(false);
    }
  }
}

const XTERM_THEME = {
  background: "#0B0F14",
  foreground: "#F5F6F8",
  cursor: "#00A6E2",
  cursorAccent: "#0B0F14",
  selectionBackground: "rgba(0, 166, 226, 0.28)",
  black: "#101419",
  red: "#EF4444",
  green: "#10B981",
  yellow: "#FFC400",
  blue: "#00A6E2",
  magenta: "#C084FC",
  cyan: "#71D1F6",
  white: "#F5F6F8",
  brightBlack: "#64748B",
  brightRed: "#F87171",
  brightGreen: "#34D399",
  brightYellow: "#FDE047",
  brightBlue: "#38BDF8",
  brightMagenta: "#D8B4FE",
  brightCyan: "#A5F3FC",
  brightWhite: "#FFFFFF",
};

// Event Wiring
document.addEventListener("DOMContentLoaded", () => {
  // Restore saved sidebar width immediately before paint
  try {
    const savedWidth = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (savedWidth >= 220 && savedWidth <= 560) {
      document.documentElement.style.setProperty("--sidebar-width", `${savedWidth}px`);
    }
  } catch {
    // Ignore storage errors
  }

  // Render /docs or /settings immediately without waiting for recent sessions overlay
  if (isFullPageNonTerminalRoute()) {
    syncRouteFromLocation();
  }

  // Load overview so we know activeWorkspaceId, then hydrate & reconnect live ConPTY terminals
  (async () => {
    await refresh();
    await hydrateTerminalsForWorkspace(state.activeWorkspaceId || "default", true);
    if (!isFullPageNonTerminalRoute()) {
      syncRouteFromLocation();
    }
    if (state.activeView === "terminal") {
      setTimeout(() => focusInlineTerminalInput(), 60);
    }
  })();

  // Autonomy Mode Switch
  $("autonomySwitch").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-mode]");
    if (!btn) return;
    state.autonomyMode = btn.dataset.mode;
    document.querySelectorAll("#autonomySwitch button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    $("terminalTitle").textContent = `ultron-cli · ${state.autonomyMode} mode`;
    showToast(`Autonomia alterada para: ${state.autonomyMode}`);
  });

  // Sidebar & Route Navigation
  function switchView(view, opts = {}) {
    state.activeView = view;
    document.querySelectorAll("#navList .nav-item").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
    });
    $("view-workspace").classList.toggle("hidden", view !== "workspace");
    $("view-terminal").classList.toggle("hidden", view !== "terminal");
    const docsView = $("view-docs");
    if (docsView) docsView.classList.toggle("hidden", view !== "docs");
    const settingsView = $("view-settings");
    if (settingsView) settingsView.classList.toggle("hidden", view !== "settings");
    $("view-secondary").classList.toggle(
      "hidden",
      view === "workspace" || view === "terminal" || view === "docs" || view === "settings"
    );

    const appShell = document.querySelector(".app-shell");
    if (appShell) appShell.classList.toggle("fullpage-mode", view === "docs" || view === "settings");

    const openDocsBtnEl = $("openDocsBtn");
    if (openDocsBtnEl) openDocsBtnEl.classList.toggle("active", view === "docs");
    const openSettingsBtnEl = $("openSettingsBtn");
    if (openSettingsBtnEl) openSettingsBtnEl.classList.toggle("active", view === "settings");

    if (view === "terminal") {
      if (state.terminals.length === 0) {
        ensureAtLeastOneTerminal();
      } else {
        setTimeout(() => fitVisibleTerminals(), 30);
      }
      setTimeout(() => focusInlineTerminalInput(), 50);
      if (!opts.skipHistory && window.location.pathname !== "/") {
        window.history.pushState({ view: "terminal" }, "", "/");
      }
    } else if (view === "docs") {
      renderDocsView(docsSearchInput ? docsSearchInput.value : "");
      const targetPath = activeDocsId && activeDocsId !== "overview" ? `/docs/${activeDocsId}` : "/docs";
      if (!opts.skipHistory && window.location.pathname !== targetPath) {
        window.history.pushState({ view: "docs", sectionId: activeDocsId }, "", targetPath);
      }
    } else if (view === "settings") {
      const tab = state.activeSettingsTab || "providers";
      document.querySelectorAll("#settingsTabs [data-settings-tab]").forEach((b) => {
        b.classList.toggle("active", b.dataset.settingsTab === tab);
      });
      void renderSettingsTab(tab);
      const targetPath = tab !== "providers" ? `/settings/${tab}` : "/settings";
      if (!opts.skipHistory && window.location.pathname !== targetPath) {
        window.history.pushState({ view: "settings", tab }, "", targetPath);
      }
    } else if (view !== "workspace") {
      renderSecondaryView(view);
    }
  }

  const navListEl = $("navList");
  if (navListEl) {
    navListEl.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-view]");
      if (!btn) return;
      switchView(btn.dataset.view);
    });
  }

  $("backToWorkspaceBtn").addEventListener("click", () => switchView("terminal"));
  if ($("openProvidersSetupBtn")) {
    $("openProvidersSetupBtn").addEventListener("click", () => switchView("providers"));
  }
  $("openTerminalQuickBtn").addEventListener("click", () => {
    closeSettingsModal();
    switchView("terminal");
  });

  // Multi-Terminal Real ConPTY + xterm.js Matrix Grid (1x1, 1x2, 2x2) + Auto-Tabs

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

  function getLayoutCapacity(layout = state.terminalLayout) {
    if (layout === "1x1") return 1;
    if (layout === "1x2") return 2;
    return 4;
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

  function disposeXtermUi(term) {
    if (term.ws) {
      try {
        term.ws.close();
      } catch {
        // Ignore
      }
      term.ws = null;
    }
    if (term.xterm) {
      try {
        term.xterm.dispose();
      } catch {
        // Ignore
      }
      term.xterm = null;
      term.fitAddon = null;
    }
  }

  function createTerminalInstance(customTitle) {
    const cap = getLayoutCapacity();
    let targetTab = getActiveTab();
    if (!targetTab || targetTab.terminalIds.length >= cap) {
      targetTab = createTerminalTab();
    }

    state.terminalCounter += 1;
    const wsPrefix = (state.activeWorkspaceId || "ws").replace(/[^a-zA-Z0-9_-]/g, "");
    const id = `pty_${wsPrefix}_${Date.now().toString(36)}_${state.terminalCounter}`;
    const inst = {
      id,
      tabId: targetTab.id,
      title: customTitle || `Terminal ${state.terminalCounter}`,
      cwd: state.activeWorkspacePath || undefined,
      persistentSessionId: null,
      xterm: null,
      fitAddon: null,
      ws: null,
      busy: false,
    };

    state.terminals.push(inst);
    targetTab.terminalIds.push(inst.id);
    state.activeTerminalTabId = targetTab.id;
    state.activeTerminalId = inst.id;
    renderActiveTerminal();
    return inst;
  }

  function confirmAction(title, message, confirmLabel = "Fechar") {
    return new Promise((resolve) => {
      const modal = $("confirmModal");
      const titleEl = $("confirmModalTitle");
      const msgEl = $("confirmModalMessage");
      const cancelBtn = $("confirmModalCancel");
      const okBtn = $("confirmModalOk");
      if (!modal || !titleEl || !msgEl || !cancelBtn || !okBtn) {
        resolve(window.confirm(message));
        return;
      }

      titleEl.textContent = title;
      msgEl.textContent = message;
      okBtn.textContent = confirmLabel;
      modal.classList.remove("hidden");
      okBtn.focus();

      const cleanup = (result) => {
        modal.classList.add("hidden");
        cancelBtn.removeEventListener("click", onCancel);
        okBtn.removeEventListener("click", onOk);
        modal.removeEventListener("click", onBackdrop);
        document.removeEventListener("keydown", onKey);
        resolve(result);
      };

      const onCancel = () => cleanup(false);
      const onOk = () => cleanup(true);
      const onBackdrop = (e) => {
        if (e.target === modal) cleanup(false);
      };
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          cleanup(false);
        } else if (e.key === "Enter") {
          e.preventDefault();
          cleanup(true);
        }
      };

      cancelBtn.addEventListener("click", onCancel);
      okBtn.addEventListener("click", onOk);
      modal.addEventListener("click", onBackdrop);
      document.addEventListener("keydown", onKey);
    });
  }

  async function closeTerminalInstance(id) {
    const idx = state.terminals.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const target = state.terminals[idx];
    const isLast = state.terminals.length <= 1;
    const msg = isLast
      ? `Deseja realmente fechar "${target.title}"? O processo em execução será encerrado e um novo terminal limpo será aberto.`
      : `Deseja realmente fechar "${target.title}"? Qualquer processo em execução neste terminal será encerrado.`;

    const confirmed = await confirmAction("Fechar terminal", msg, "Fechar terminal");
    if (!confirmed) return;

    const currentIdx = state.terminals.findIndex((t) => t.id === id);
    if (currentIdx === -1) return;
    const [removed] = state.terminals.splice(currentIdx, 1);
    disposeXtermUi(removed);
    // Kill underlying ConPTY process cleanly
    api(`/api/pty/${encodeURIComponent(id)}`, "DELETE").catch(() => {});

    const parentTab = state.terminalTabs.find((tab) => tab.terminalIds.includes(id));
    if (parentTab) {
      parentTab.terminalIds = parentTab.terminalIds.filter((tid) => tid !== id);
      if (parentTab.terminalIds.length === 0) {
        const tabIdx = state.terminalTabs.findIndex((t) => t.id === parentTab.id);
        state.terminalTabs.splice(tabIdx, 1);
        const fallbackTab = state.terminalTabs[Math.max(0, tabIdx - 1)] || state.terminalTabs[0] || null;
        state.activeTerminalTabId = fallbackTab ? fallbackTab.id : null;
      }
    }

    if (state.terminals.length === 0) {
      createTerminalInstance();
      return;
    }

    const activeTab = getActiveTab();
    if (state.activeTerminalId === id && activeTab) {
      const nextId = activeTab.terminalIds[activeTab.terminalIds.length - 1] || state.terminals[0]?.id;
      state.activeTerminalId = nextId;
    }
    renderActiveTerminal();
  }

  async function closeTerminalTab(tabId) {
    const tabIdx = state.terminalTabs.findIndex((t) => t.id === tabId);
    if (tabIdx === -1) return;
    const tab = state.terminalTabs[tabIdx];
    const count = tab.terminalIds.length;
    const isLastTab = state.terminalTabs.length <= 1;
    const termLabel = count === 1 ? "1 terminal em execução" : `${count} terminais em execução`;
    const msg = isLastTab
      ? `Deseja realmente fechar "${tab.name}" e encerrar ${termLabel}? Uma nova aba limpa será aberta em seguida.`
      : `Deseja realmente fechar "${tab.name}" e encerrar ${termLabel}?`;

    const confirmed = await confirmAction("Fechar aba", msg, "Fechar aba");
    if (!confirmed) return;

    const freshIdx = state.terminalTabs.findIndex((t) => t.id === tabId);
    if (freshIdx === -1) return;
    const [removedTab] = state.terminalTabs.splice(freshIdx, 1);

    for (const tid of removedTab.terminalIds) {
      const idx = state.terminals.findIndex((t) => t.id === tid);
      if (idx !== -1) {
        const [removedTerm] = state.terminals.splice(idx, 1);
        disposeXtermUi(removedTerm);
        api(`/api/pty/${encodeURIComponent(tid)}`, "DELETE").catch(() => {});
      }
    }

    if (state.terminals.length === 0 || state.terminalTabs.length === 0) {
      state.terminalTabs = [];
      state.activeTerminalTabId = null;
      state.activeTerminalId = null;
      createTerminalInstance();
      return;
    }

    if (state.activeTerminalTabId === tabId) {
      const fallbackTab = state.terminalTabs[Math.max(0, freshIdx - 1)] || state.terminalTabs[0];
      state.activeTerminalTabId = fallbackTab.id;
      state.activeTerminalId = fallbackTab.terminalIds[0] || state.terminals[0]?.id;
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
        return `
          <div class="term-instance-tab ${isActive ? "active" : ""}" data-select-tab="${tab.id}">
            <span class="status-dot pass"></span>
            <span class="term-instance-title">${tab.name} (${terms.length}/${cap})</span>
            <button class="term-instance-close" data-close-tab="${tab.id}" title="Fechar aba e seus terminais" aria-label="Fechar ${tab.name}">×</button>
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
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-close-tab]")) return;
        const tabId = el.getAttribute("data-select-tab");
        state.activeTerminalTabId = tabId;
        const tab = getActiveTab();
        if (tab && !tab.terminalIds.includes(state.activeTerminalId)) {
          state.activeTerminalId = tab.terminalIds[0] || state.activeTerminalId;
        }
        renderActiveTerminal();
        setTimeout(() => focusInlineTerminalInput(), 50);
      });
    });

    bar.querySelectorAll("[data-close-tab]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const tabId = btn.getAttribute("data-close-tab");
        if (tabId) void closeTerminalTab(tabId);
      });
    });

    bar.querySelectorAll("[data-layout-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextLayout = btn.getAttribute("data-layout-mode");
        if (!nextLayout || nextLayout === state.terminalLayout) return;
        state.terminalLayout = nextLayout;
        reorganizeTerminalTabs();
        renderActiveTerminal();
        setTimeout(() => focusInlineTerminalInput(), 50);
      });
    });

    const addBtn = $("addTerminalBtn");
    if (addBtn) {
      addBtn.addEventListener("click", () => {
        createTerminalInstance();
        setTimeout(() => focusInlineTerminalInput(), 50);
      });
    }
  }

  function renderSubagentTabs() {
    const bar = $("subagentTabs");
    if (bar) bar.classList.add("hidden");
  }

  function focusInlineTerminalInput(targetTermId) {
    const term = targetTermId ? getTerminalById(targetTermId) : getActiveTerminal();
    if (term && term.xterm) {
      term.xterm.focus();
    }
  }

  function setActiveTerminal(termId) {
    if (state.activeTerminalId === termId) return;
    state.activeTerminalId = termId;
    document.querySelectorAll(".terminal-pane").forEach((p) => {
      p.classList.toggle("active", p.getAttribute("data-pane-id") === termId);
    });
    persistCurrentWorkspaceTerminals();
  }

  function fitVisibleTerminals() {
    const activeTab = getActiveTab();
    if (!activeTab) return;
    for (const term of getTabTerminals(activeTab)) {
      if (term.fitAddon && term.xterm) {
        try {
          term.fitAddon.fit();
          if (term.ws && term.ws.readyState === WebSocket.OPEN) {
            term.ws.send(JSON.stringify({ type: "resize", cols: term.xterm.cols, rows: term.xterm.rows }));
          }
        } catch {
          // Ignore fit errors when hidden
        }
      }
    }
  }

  function mountXtermIntoPane(term, container) {
    disposeXtermUi(term);

    const xterm = new window.Terminal({
      theme: XTERM_THEME,
      fontFamily: '"JetBrains Mono", Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.3,
      cursorBlink: true,
      scrollback: 3000,
    });
    const fitAddon = new window.FitAddon.FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.open(container);
    fitAddon.fit();

    const wsProto = window.location.protocol === "https:" ? "wss" : "ws";
    const cwdParam = term.cwd || state.activeWorkspacePath || "";
    const wsUrl = `${wsProto}://${window.location.host}/ws/pty?id=${encodeURIComponent(term.id)}&cols=${xterm.cols}&rows=${xterm.rows}${cwdParam ? `&cwd=${encodeURIComponent(cwdParam)}` : ""}`;
    const ws = new WebSocket(wsUrl);

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "output" && typeof msg.data === "string") {
          xterm.write(msg.data);
        } else if (msg.type === "exit") {
          xterm.write(`\r\n\x1b[33m[processo encerrado com código ${msg.code}]\x1b[0m\r\n`);
        } else if (msg.type === "quota_alert" && msg.provider) {
          if (window.__ultronOnLiveQuotaAlert) {
            window.__ultronOnLiveQuotaAlert(msg);
          }
        }
      } catch {
        // Ignore
      }
    };

    xterm.onData((data) => {
      if (state.broadcastMode) {
        const activeTab = getActiveTab();
        const targets = activeTab ? getTabTerminals(activeTab) : [term];
        for (const t of targets) {
          if (t.ws && t.ws.readyState === WebSocket.OPEN) {
            t.ws.send(JSON.stringify({ type: "input", data }));
          }
        }
      } else if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    });

    ws.onopen = () => {
      try {
        fitAddon.fit();
        ws.send(JSON.stringify({ type: "resize", cols: xterm.cols, rows: xterm.rows }));
      } catch {
        // Ignore
      }
    };

    term.xterm = xterm;
    term.fitAddon = fitAddon;
    term.ws = ws;
  }

  function startInlineTerminalRename(term, titleEl) {
    if (!titleEl || titleEl.dataset.editing === "1") return;
    titleEl.dataset.editing = "1";
    const original = term.title;

    const input = document.createElement("input");
    input.type = "text";
    input.className = "terminal-rename-input";
    input.value = original;
    input.maxLength = 48;
    input.setAttribute("aria-label", "Renomear terminal");

    titleEl.textContent = "";
    titleEl.appendChild(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (save) => {
      if (finished) return;
      finished = true;
      delete titleEl.dataset.editing;
      const next = input.value.trim();
      if (save && next) {
        term.title = next;
        persistCurrentWorkspaceTerminals();
      }
      titleEl.textContent = term.title;
      if (term.xterm) {
        setTimeout(() => term.xterm.focus(), 20);
      }
    };

    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("mousedown", (e) => e.stopPropagation());
    input.addEventListener("blur", () => finish(true));
  }

  function renderTerminalGrid() {
    const grid = $("terminalGrid");
    const activeTab = getActiveTab();
    if (!grid || !activeTab) return;

    // Clean up existing UI handles before rebuilding grid (backend ConPTY stays alive!)
    for (const t of state.terminals) {
      disposeXtermUi(t);
    }

    const terms = getTabTerminals(activeTab);
    grid.className = `terminal-grid grid-${Math.min(4, Math.max(1, terms.length))}${state.broadcastMode ? " broadcast-active" : ""}`;
    grid.innerHTML = "";

    const pencilSvg = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M11.5 2.5l2 2-8 8H3.5v-2l8-8z"/></svg>`;

    for (const term of terms) {
      const pane = document.createElement("div");
      pane.className = `terminal-pane ${term.id === state.activeTerminalId ? "active" : ""}`;
      pane.setAttribute("data-pane-id", term.id);

      const closeBtn = `<button class="term-instance-close" data-close-pane="${term.id}" title="Fechar terminal">×</button>`;

      pane.innerHTML = `
        <div class="terminal-pane-header">
          <div class="terminal-pane-left">
            <span class="status-dot pass"></span>
            <span class="terminal-pane-title" data-title-pane="${term.id}" title="Clique duas vezes para renomear"></span>
            <button class="terminal-rename-btn" data-rename-pane="${term.id}" title="Renomear terminal" aria-label="Renomear terminal">${pencilSvg}</button>
            <span class="muted">· git-bash (ConPTY)</span>
          </div>
          ${closeBtn}
        </div>
        <div class="terminal-screen" data-screen-id="${term.id}"></div>
      `;

      const titleEl = pane.querySelector("[data-title-pane]");
      if (titleEl) {
        titleEl.textContent = term.title;
        titleEl.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          startInlineTerminalRename(term, titleEl);
        });
      }

      const renameBtn = pane.querySelector("[data-rename-pane]");
      if (renameBtn && titleEl) {
        renameBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          startInlineTerminalRename(term, titleEl);
        });
      }

      pane.addEventListener("mousedown", (e) => {
        if (e.target.closest("[data-close-pane]") || e.target.closest("[data-rename-pane]") || e.target.closest(".terminal-rename-input")) return;
        setActiveTerminal(term.id);
      });

      const closeEl = pane.querySelector("[data-close-pane]");
      if (closeEl) {
        closeEl.addEventListener("click", (e) => {
          e.stopPropagation();
          closeTerminalInstance(term.id);
        });
      }

      grid.appendChild(pane);
      const hostEl = pane.querySelector(".terminal-screen");
      mountXtermIntoPane(term, hostEl);
    }

    setTimeout(() => {
      fitVisibleTerminals();
      focusInlineTerminalInput();
    }, 60);
  }

  function renderActiveTerminal() {
    renderTerminalInstanceTabs();
    renderSubagentTabs();
    renderTerminalGrid();
    persistCurrentWorkspaceTerminals();
  }

  async function hydrateTerminalsForWorkspace(wsId, checkActiveOnServer = false) {
    const savedMap = readPersistedTerminalMap();
    const saved = savedMap[wsId];
    if (saved && Array.isArray(saved.terminals) && saved.terminals.length > 0) {
      let aliveIds = new Set();
      if (checkActiveOnServer) {
        try {
          const res = await api("/api/pty/active");
          aliveIds = new Set(res.ids || []);
        } catch {
          // Non-blocking
        }
      }

      state.terminals = saved.terminals.map((t) => ({
        id: t.id,
        tabId: t.tabId,
        title: t.title || "Terminal",
        cwd: t.cwd || state.activeWorkspacePath || undefined,
        persistentSessionId: t.persistentSessionId || null,
        xterm: null,
        fitAddon: null,
        ws: null,
        busy: false,
      }));
      state.terminalTabs = Array.isArray(saved.terminalTabs) && saved.terminalTabs.length > 0
        ? saved.terminalTabs
        : [{ id: "tab_1", name: "Aba 1", terminalIds: state.terminals.map((t) => t.id) }];
      state.activeTerminalTabId = saved.activeTerminalTabId || state.terminalTabs[0]?.id || null;
      state.activeTerminalId = saved.activeTerminalId || state.terminals[0]?.id || null;
      state.terminalCounter = Number(saved.terminalCounter) || state.terminals.length;
      state.tabCounter = Number(saved.tabCounter) || state.terminalTabs.length;

      renderActiveTerminal();

      const reconnected = state.terminals.filter((t) => aliveIds.has(t.id)).length;
      if (checkActiveOnServer && reconnected > 0) {
        showToast(`${reconnected} terminal(is) reconectado(s) sem perda de sessão!`);
      }
      return;
    }
    ensureAtLeastOneTerminal();
  }

  // Auto-refit all xterm panes whenever grid size changes
  const gridEl = $("terminalGrid");
  if (gridEl && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => fitVisibleTerminals());
    ro.observe(gridEl);
  }

  function runTerminalCommand(cmd) {
    const trimmed = cmd.trim();
    if (!trimmed) return;
    if (state.broadcastMode) {
      const activeTab = getActiveTab();
      const targets = activeTab ? getTabTerminals(activeTab) : [];
      for (const t of targets) {
        if (t.ws && t.ws.readyState === WebSocket.OPEN) {
          t.ws.send(JSON.stringify({ type: "input", data: `${trimmed}\r` }));
        }
      }
      focusInlineTerminalInput();
      return;
    }
    const term = getActiveTerminal();
    if (!term || !term.ws || term.ws.readyState !== WebSocket.OPEN) return;
    term.ws.send(JSON.stringify({ type: "input", data: `${trimmed}\r` }));
    focusInlineTerminalInput(term.id);
  }

  // Broadcast Mode Toggle
  const broadcastToggleBtn = $("broadcastToggleBtn");
  if (broadcastToggleBtn) {
    broadcastToggleBtn.addEventListener("click", () => {
      state.broadcastMode = !state.broadcastMode;
      broadcastToggleBtn.classList.toggle("active", state.broadcastMode);
      broadcastToggleBtn.innerHTML = `<span>📡 Broadcast: ${state.broadcastMode ? "ON" : "OFF"}</span>`;
      const grid = $("terminalGrid");
      if (grid) grid.classList.toggle("broadcast-active", state.broadcastMode);
      showToast(
        state.broadcastMode
          ? "Broadcast ON: tudo que você digitar será enviado para todos os terminais visíveis na aba."
          : "Broadcast OFF: entrada voltou apenas para o terminal focado."
      );
      focusInlineTerminalInput();
    });
  }

  // Draggable Left Sidebar Resizer
  const sidebarResizer = $("sidebarResizer");
  if (sidebarResizer) {
    let dragging = false;
    sidebarResizer.addEventListener("mousedown", (e) => {
      e.preventDefault();
      dragging = true;
      sidebarResizer.classList.add("dragging");
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
    });
    document.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const nextWidth = Math.min(560, Math.max(220, Math.round(e.clientX)));
      document.documentElement.style.setProperty("--sidebar-width", `${nextWidth}px`);
    });
    document.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      sidebarResizer.classList.remove("dragging");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      const currentVal = parseInt(
        getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"),
        10
      );
      if (currentVal >= 220 && currentVal <= 560) {
        try {
          localStorage.setItem(SIDEBAR_WIDTH_KEY, String(currentVal));
        } catch {
          // Ignore
        }
      }
      setTimeout(() => fitVisibleTerminals(), 30);
    });
    sidebarResizer.addEventListener("dblclick", () => {
      document.documentElement.style.setProperty("--sidebar-width", "340px");
      try {
        localStorage.setItem(SIDEBAR_WIDTH_KEY, "340");
      } catch {
        // Ignore
      }
      setTimeout(() => fitVisibleTerminals(), 30);
    });
  }

  window.__ultronLoadSession = async (sid) => {
    switchView("terminal");
    ensureAtLeastOneTerminal();
    setTimeout(() => {
      runTerminalCommand(`ultron resume ${sid}`);
    }, 150);
  };

  $("newSessionBtn").addEventListener("click", () => {
    createTerminalInstance();
    switchView("terminal");
    refresh();
  });

  const quickActionsBtn = $("quickActionsBtn");
  const quickActionsMenu = $("quickActionsMenu");
  const closeQuickActionsMenu = () => {
    if (!quickActionsMenu || !quickActionsBtn) return;
    quickActionsMenu.classList.add("hidden");
    quickActionsBtn.setAttribute("aria-expanded", "false");
  };

  if (quickActionsBtn && quickActionsMenu) {
    quickActionsBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = quickActionsMenu.classList.contains("hidden");
      quickActionsMenu.classList.toggle("hidden", !willOpen);
      quickActionsBtn.setAttribute("aria-expanded", String(willOpen));
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#quickActionsDropdown")) {
        closeQuickActionsMenu();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeQuickActionsMenu();
    });
  }

  $("compactSessionBtn").addEventListener("click", async () => {
    closeQuickActionsMenu();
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

  document.querySelectorAll("[data-term-cmd]").forEach((btn) => {
    btn.addEventListener("click", () => {
      closeQuickActionsMenu();
      runTerminalCommand(btn.getAttribute("data-term-cmd"));
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key === "`") {
      e.preventDefault();
      switchView(state.activeView === "terminal" ? "workspace" : "terminal");
    }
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

  // SETTINGS ROUTE (/settings & /settings/:tab)
  const settingsBody = $("settingsBody");
  window.__ultronRefreshSettingsTab = () => {
    if (state.activeView === "settings") {
      void renderSettingsTab(state.activeSettingsTab || "providers");
    }
  };

  function openSettingsModal(tab = state.activeSettingsTab || "providers") {
    state.activeSettingsTab = tab;
    switchView("settings");
  }

  function closeSettingsModal() {
    if (state.activeView === "settings") {
      switchView("terminal");
    }
  }

  async function renderSettingsTab(tab) {
    if (!settingsBody) return;
    const data = state.overview;

    if (tab === "providers") {
      const guides = data?.providerGuides || [];
      settingsBody.innerHTML = `
        <div class="muted" style="font-size:12.5px">
          Configure <strong>Claude</strong>, <strong>ChatGPT/Codex</strong> e <strong>Gemini/Antigravity</strong> via OAuth ou Variáveis de Ambiente. Nenhuma chave é gravada no código do projeto.
        </div>
        <div class="providers-setup-grid">
          ${guides
            .map((g) => {
              const authLabel = Array.isArray(g.configuredVia) && g.configuredVia.length > 0
                ? g.configuredVia.join(" + ")
                : "Configurado";
              const loginCmd = g.oauth?.loginCommand || g.oauth?.cliName || "";
              const oauthStatus = g.oauth?.installed
                ? `CLI instalada (${g.oauth.version || g.oauth.cliName})`
                : `CLI não instalada — instale com: ${g.oauth?.installCommand || ""}`;
              return `
            <div class="card setup-card">
              <div class="card-header">
                <span class="card-title">${g.displayName}</span>
                <span class="chip ${g.configured ? "chip-cyan" : ""}">${g.configured ? `✓ ${authLabel}` : "Não configurado"}</span>
              </div>
              <div class="setup-row">
                <div class="muted" style="font-size:11.5px"><strong>1. OAuth (recomendado):</strong> ${oauthStatus}</div>
                ${
                  loginCmd
                    ? `<div class="oauth-cmd-row">
                        <code class="mono">${loginCmd}</code>
                        <button class="btn-secondary small-btn" data-copy-cmd="${loginCmd}">Copiar</button>
                      </div>`
                    : ""
                }
              </div>
              <div class="setup-row">
                <div class="muted" style="font-size:11.5px"><strong>2. Variável de Ambiente:</strong> ${(g.envVars || []).map((e) => `<code>${e.name}</code>${e.isSet ? " ✓" : ""}`).join(", ")}</div>
                ${(g.envVars || [])
                  .map(
                    (e) => `
                  <div class="env-input-row">
                    <input type="password" class="env-input" id="settings-env-${e.name}" placeholder="${e.isSet ? `${e.name} configurada (substituir...)` : `Cole ${e.name}...`}" autocomplete="off" />
                    <button class="btn-primary small-btn" data-settings-save-env="${e.name}">Salvar</button>
                  </div>`
                  )
                  .join("")}
              </div>
            </div>`;
            })
            .join("")}
        </div>`;

      settingsBody.querySelectorAll("[data-copy-cmd]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const cmd = btn.getAttribute("data-copy-cmd");
          try {
            await navigator.clipboard.writeText(cmd);
            showToast(`Comando copiado: ${cmd}`);
          } catch {
            showToast(`Execute no terminal: ${cmd}`);
          }
        });
      });

      settingsBody.querySelectorAll("[data-settings-save-env]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const varName = btn.getAttribute("data-settings-save-env");
          const inputEl = $(`settings-env-${varName}`);
          const value = inputEl ? inputEl.value.trim() : "";
          if (!value) return showToast(`Cole o valor para ${varName} antes de salvar.`);
          btn.disabled = true;
          try {
            const res = await api("/api/providers/env", "POST", { varName, value });
            inputEl.value = "";
            showToast(res.message || `${varName} salva com sucesso!`);
            await refresh();
            void renderSettingsTab("providers");
          } catch (err) {
            showToast(`Erro ao salvar ${varName}: ${err.message}`);
          } finally {
            btn.disabled = false;
          }
        });
      });
      return;
    }

    if (tab === "general") {
      const cfg = data?.config || { interactionStyle: "auto", autonomyMode: state.autonomyMode, defaultProvider: "claude" };
      settingsBody.innerHTML = `
        <div class="settings-grid">
          <div class="settings-field">
            <label for="cfgInteraction">Estilo de interação padrão</label>
            <select id="cfgInteraction">
              <option value="auto" ${cfg.interactionStyle === "auto" ? "selected" : ""}>auto (detectar ambiguidade automaticamente)</option>
              <option value="direct" ${cfg.interactionStyle === "direct" ? "selected" : ""}>direct (sempre resposta imediata)</option>
              <option value="conversational" ${cfg.interactionStyle === "conversational" ? "selected" : ""}>conversational (sempre perguntas de clarificação)</option>
            </select>
            <span class="muted" style="font-size:11px">No modo auto, pedidos claros vão direto e pedidos abertos fazem 1–3 perguntas antes.</span>
          </div>

          <div class="settings-field">
            <label for="cfgAutonomy">Modo de autonomia padrão</label>
            <select id="cfgAutonomy">
              <option value="safe" ${(cfg.autonomyMode || state.autonomyMode) === "safe" ? "selected" : ""}>safe (aprovação para cada ação)</option>
              <option value="assisted" ${(cfg.autonomyMode || state.autonomyMode) === "assisted" ? "selected" : ""}>assisted (merge aguarda aprovação)</option>
              <option value="autonomous" ${(cfg.autonomyMode || state.autonomyMode) === "autonomous" ? "selected" : ""}>auto (auto-merge se N1 OK e Score >= 85)</option>
            </select>
            <span class="muted" style="font-size:11px">Sincronizado com o seletor da barra superior.</span>
          </div>

          <div class="settings-field">
            <label for="cfgProvider">Provedor padrão</label>
            <select id="cfgProvider">
              <option value="claude" ${cfg.defaultProvider === "claude" ? "selected" : ""}>Claude (Anthropic)</option>
              <option value="codex" ${cfg.defaultProvider === "codex" ? "selected" : ""}>ChatGPT / Codex (OpenAI)</option>
              <option value="gemini" ${cfg.defaultProvider === "gemini" ? "selected" : ""}>Gemini / Antigravity (Google)</option>
            </select>
            <span class="muted" style="font-size:11px">Usado quando o roteamento automático não sobrescreve.</span>
          </div>

          <div class="settings-field">
            <label for="cfgLayout">Layout inicial dos terminais</label>
            <select id="cfgLayout">
              <option value="1x1" ${state.terminalLayout === "1x1" ? "selected" : ""}>1×1 (1 terminal por aba)</option>
              <option value="1x2" ${state.terminalLayout === "1x2" ? "selected" : ""}>1×2 (2 terminais lado a lado)</option>
              <option value="2x2" ${state.terminalLayout === "2x2" ? "selected" : ""}>2×2 (matriz até 4 terminais)</option>
            </select>
            <span class="muted" style="font-size:11px">Aplicado imediatamente e salvo neste navegador.</span>
          </div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:10px">
          <button class="btn-primary" id="saveGeneralSettingsBtn" type="button">Salvar Configurações</button>
        </div>`;

      $("saveGeneralSettingsBtn").addEventListener("click", async () => {
        const btn = $("saveGeneralSettingsBtn");
        btn.disabled = true;
        try {
          const interactionStyle = $("cfgInteraction").value;
          const autonomyMode = $("cfgAutonomy").value;
          const defaultProvider = $("cfgProvider").value;
          const layout = $("cfgLayout").value;

          const res = await api("/api/config", "POST", { interactionStyle, autonomyMode, defaultProvider, scope: "global" });
          if (state.overview) state.overview.config = res.config;

          state.autonomyMode = autonomyMode;
          document.querySelectorAll("#autonomySwitch button").forEach((b) => {
            b.classList.toggle("active", b.dataset.mode === autonomyMode);
          });
          $("terminalTitle").textContent = `ultron-cli · ${autonomyMode} mode`;

          try {
            localStorage.setItem("ultronTerminalLayout", layout);
          } catch {
            // Ignore storage errors
          }
          if (layout !== state.terminalLayout) {
            state.terminalLayout = layout;
            reorganizeTerminalTabs();
            renderActiveTerminal();
          }

          showToast("Configurações salvas com sucesso!");
        } catch (err) {
          showToast(`Erro ao salvar configurações: ${err.message}`);
        } finally {
          btn.disabled = false;
        }
      });
      return;
    }

    if (tab === "bridge") {
      settingsBody.innerHTML = `<div class="session-loading-head"><span class="ultron-spinner"></span><span>Verificando status dos MCPs em Claude, Codex e Gemini/Antigravity...</span></div>`;
      try {
        const st = await api("/api/bridge/status");
        const pill = (ok) => (ok ? `<span class="status-pill-ok">✓ ATIVO</span>` : `<span class="status-pill-off">não configurado</span>`);
        settingsBody.innerHTML = `
          <div class="muted" style="font-size:12.5px">
            Conecta os dois servidores MCP do Ultron (<code>ultron-memory-rag</code> + <code>ultron-meta-harness</code>) dentro de cada CLI para compartilhar memória, sessões e economizar tokens.
          </div>
          <div class="settings-grid">
            <div class="bridge-provider-card">
              <strong>Claude CLI</strong>
              <div class="bridge-row"><span>ultron-memory-rag</span>${pill(st.claude.memoryMcp)}</div>
              <div class="bridge-row"><span>ultron-meta-harness</span>${pill(st.claude.metaMcp)}</div>
              <div class="bridge-row"><span>Hooks SessionStart/End</span>${pill(st.claude.hooks)}</div>
            </div>
            <div class="bridge-provider-card">
              <strong>ChatGPT / Codex CLI</strong>
              <div class="bridge-row"><span>ultron-memory-rag</span>${pill(st.codex.memoryMcp)}</div>
              <div class="bridge-row"><span>ultron-meta-harness</span>${pill(st.codex.metaMcp)}</div>
            </div>
            <div class="bridge-provider-card">
              <strong>Gemini / Antigravity (agy)</strong>
              <div class="bridge-row"><span>ultron-memory-rag</span>${pill(st.gemini.memoryMcp)}</div>
              <div class="bridge-row"><span>ultron-meta-harness</span>${pill(st.gemini.metaMcp)}</div>
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap">
            <button class="btn-secondary" data-bridge-install="claude" type="button">Atualizar Claude</button>
            <button class="btn-secondary" data-bridge-install="codex" type="button">Atualizar Codex</button>
            <button class="btn-secondary" data-bridge-install="gemini" type="button">Atualizar Gemini (agy)</button>
            <button class="btn-primary" data-bridge-install="all" type="button">Instalar / Atualizar Todos</button>
          </div>`;

        settingsBody.querySelectorAll("[data-bridge-install]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const target = btn.getAttribute("data-bridge-install");
            btn.disabled = true;
            const orig = btn.textContent;
            btn.textContent = "Instalando...";
            try {
              const res = await api("/api/bridge/install", "POST", { target });
              showToast(res.ok ? `Bridge atualizada (${target})!` : `Falha ao atualizar bridge (${target}).`);
              void renderSettingsTab("bridge");
            } catch (err) {
              showToast(`Erro na bridge: ${err.message}`);
              btn.disabled = false;
              btn.textContent = orig;
            }
          });
        });
      } catch (err) {
        settingsBody.innerHTML = `<div class="muted">Erro ao consultar bridge: ${err.message}</div>`;
      }
      return;
    }

    if (tab === "meta") {
      const calStats = data?.calibration?.provider_stats || [];
      const totalEvents = data?.telemetry?.total_events ?? 0;
      const guardrails = data?.guardrails || {};
      settingsBody.innerHTML = `
        <div class="card">
          <div class="card-header">
            <span class="card-title">ÍNDICE RAG HÍBRIDO (FTS5 + TF-IDF)</span>
            <button class="btn-primary small-btn" id="settingsReindexRagBtn" type="button">Reindexar RAG agora</button>
          </div>
          <div class="muted" style="font-size:12px">
            Projeto: <code>${data?.project?.root || "--"}</code> · Memória compartilhada ativa em <code>.ultron/memory.sqlite</code>.
          </div>
        </div>

        <div class="card">
          <div class="card-header">
            <span class="card-title">META-HARNESS · TELEMETRIA &amp; CALIBRAÇÃO</span>
            <span class="chip chip-cyan">${totalEvents} avaliações registradas</span>
          </div>
          ${
            calStats.length === 0
              ? `<div class="muted" style="font-size:12px">Ainda sem amostras suficientes para recalibrar pesos.</div>`
              : `<pre class="code-output small">${JSON.stringify(calStats, null, 2)}</pre>`
          }
        </div>

        <div class="card">
          <div class="card-header">
            <span class="card-title">GUARDRAILS &amp; DLP ATIVOS</span>
          </div>
          <pre class="code-output small">${JSON.stringify(guardrails, null, 2)}</pre>
        </div>`;

      $("settingsReindexRagBtn").addEventListener("click", async () => {
        const btn = $("settingsReindexRagBtn");
        btn.disabled = true;
        btn.textContent = "Indexando...";
        try {
          const res = await api("/api/rag/index", "POST");
          showToast(`RAG reindexado: ${res.files_indexed} arquivos, ${res.chunks_indexed} chunks!`);
          refresh();
        } catch (err) {
          showToast(`Erro ao reindexar RAG: ${err.message}`);
        } finally {
          btn.disabled = false;
          btn.textContent = "Reindexar RAG agora";
        }
      });
    }

    if (tab === "observability") {
      body.innerHTML = `<div class="muted" style="padding:12px">Carregando observabilidade, latência e circuit breakers...</div>`;
      try {
        const snap = await api("/api/observability");
        const t = snap.totals || {};
        const provRows = (snap.byProvider || [])
          .map(
            (p) => `<tr>
              <td><code>${escapeHtml(String(p.provider).toUpperCase())}</code></td>
              <td>${p.total}</td>
              <td>${(p.p50Ms / 1000).toFixed(2)}s</td>
              <td>${(p.p95Ms / 1000).toFixed(2)}s</td>
              <td>${p.errorRatePct}%</td>
            </tr>`
          )
          .join("");
        const cbRows = (snap.circuits || [])
          .map((c) => {
            const color = c.state === "OPEN" ? "#f87171" : c.state === "HALF_OPEN" ? "#FFC400" : "#10B981";
            return `<tr>
              <td><code>${escapeHtml(c.key)}</code></td>
              <td><span style="color:${color};font-weight:600">${escapeHtml(c.state)}</span></td>
              <td>${c.totalSuccesses} / ${c.totalFailures}</td>
              <td class="muted" style="font-size:11px">${escapeHtml(c.lastError || "—")}</td>
              <td><button class="btn-secondary small-btn obs-reset-cb-btn" data-cb-key="${escapeHtml(c.key)}" type="button">Reset</button></td>
            </tr>`;
          })
          .join("");
        const traceRows = (snap.recentTraces || [])
          .slice(0, 8)
          .map(
            (tr) => `<tr>
              <td><code>${escapeHtml(String(tr.traceId).slice(0, 12))}</code></td>
              <td>${escapeHtml(tr.rootName)}</td>
              <td>${(tr.durationMs / 1000).toFixed(2)}s</td>
              <td>${tr.spanCount}</td>
              <td><span style="color:${tr.status === "ok" ? "#10B981" : "#f87171"}">${escapeHtml(tr.status)}</span></td>
            </tr>`
          )
          .join("");
        const logLines = (snap.recentLogs || [])
          .slice(0, 20)
          .map((l) => `[${String(l.timestamp).slice(11, 19)}] ${String(l.level).toUpperCase().padEnd(5)} ${l.component}${l.traceId ? ` [${String(l.traceId).slice(0, 8)}]` : ""} ${l.message}`)
          .join("\n");

        body.innerHTML = `
          <div class="card">
            <div class="card-header">
              <span class="card-title">OBSERVABILIDADE &amp; SAÚDE EM TEMPO REAL</span>
              <div style="display:flex;gap:8px;align-items:center">
                <a class="btn-secondary small-btn" href="/metrics" target="_blank" rel="noopener">Prometheus /metrics</a>
                <button class="btn-secondary small-btn" id="obsRefreshBtn" type="button">Atualizar</button>
              </div>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-top:8px">
              <div class="stat-box"><div class="muted" style="font-size:11px">Spans</div><div style="font-size:18px;font-weight:700">${t.spans ?? 0}</div></div>
              <div class="stat-box"><div class="muted" style="font-size:11px">Taxa de Erro</div><div style="font-size:18px;font-weight:700">${t.errorRatePct ?? 0}%</div></div>
              <div class="stat-box"><div class="muted" style="font-size:11px">Fallbacks</div><div style="font-size:18px;font-weight:700">${t.fallbacks ?? 0}</div></div>
              <div class="stat-box"><div class="muted" style="font-size:11px">Timeouts</div><div style="font-size:18px;font-weight:700">${t.timeouts ?? 0}</div></div>
              <div class="stat-box"><div class="muted" style="font-size:11px">Watchdog Ativos</div><div style="font-size:18px;font-weight:700">${t.activeChildren ?? 0}</div></div>
              <div class="stat-box"><div class="muted" style="font-size:11px">OTLP Export</div><div style="font-size:13px;font-weight:600;color:${snap.otlpEnabled ? "#10B981" : "#94a3b8"}">${snap.otlpEnabled ? "ATIVO" : "Local"}</div></div>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <span class="card-title">LATÊNCIA POR PROVEDOR (P50 / P95)</span>
            </div>
            ${
              provRows
                ? `<table class="docs-table"><thead><tr><th>Provedor</th><th>Execuções</th><th>p50</th><th>p95</th><th>Erro %</th></tr></thead><tbody>${provRows}</tbody></table>`
                : `<div class="muted" style="font-size:12px">Nenhuma execução registrada ainda neste workspace.</div>`
            }
          </div>

          <div class="card">
            <div class="card-header">
              <span class="card-title">CIRCUIT BREAKERS (PROVEDORES &amp; MCPS)</span>
              <button class="btn-secondary small-btn" id="obsResetAllCbBtn" type="button">Resetar Todos</button>
            </div>
            ${
              cbRows
                ? `<table class="docs-table"><thead><tr><th>Alvo</th><th>Estado</th><th>OK / Falhas</th><th>Último erro</th><th>Ação</th></tr></thead><tbody>${cbRows}</tbody></table>`
                : `<div class="muted" style="font-size:12px;color:#10B981">● Todos os circuitos saudáveis (CLOSED).</div>`
            }
          </div>

          <div class="card">
            <div class="card-header"><span class="card-title">TRACES RECENTES (W3C TRACE ID)</span></div>
            ${
              traceRows
                ? `<table class="docs-table"><thead><tr><th>Trace ID</th><th>Operação</th><th>Duração</th><th>Spans</th><th>Status</th></tr></thead><tbody>${traceRows}</tbody></table>`
                : `<div class="muted" style="font-size:12px">Nenhum trace gravado ainda.</div>`
            }
          </div>

          <div class="card">
            <div class="card-header">
              <span class="card-title">LOGS ESTRUTURADOS JSONL (COM DLP)</span>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
                <select id="obsLogLevel" class="env-input" style="width:auto;padding:4px 8px;font-size:12px">
                  <option value="">Todos níveis</option>
                  <option value="error">ERROR</option>
                  <option value="warn">WARN</option>
                  <option value="info">INFO</option>
                  <option value="debug">DEBUG</option>
                </select>
                <select id="obsLogComp" class="env-input" style="width:auto;padding:4px 8px;font-size:12px">
                  <option value="">Todos módulos</option>
                  <option value="runner">runner</option>
                  <option value="mcp-hub">mcp-hub</option>
                  <option value="tui">tui</option>
                  <option value="dashboard">dashboard</option>
                </select>
                <input id="obsLogSearch" class="env-input" type="text" placeholder="Filtrar texto/trace..." style="width:160px;padding:4px 8px;font-size:12px" />
                <a class="btn-secondary small-btn" href="/api/logs/download">Baixar .jsonl</a>
                <button class="btn-secondary small-btn" id="obsClearLogsBtn" type="button">Limpar</button>
              </div>
            </div>
            <pre id="obsLogsPre" class="code-output small" style="max-height:300px;overflow:auto">${escapeHtml(logLines || "Nenhum log estruturado gravado ainda em .ultron/logs/ultron.jsonl.")}</pre>
          </div>`;

        const reloadFilteredLogs = async () => {
          const lvl = $("obsLogLevel")?.value || "";
          const comp = $("obsLogComp")?.value || "";
          const q = $("obsLogSearch")?.value || "";
          const qs = new URLSearchParams({ limit: "60" });
          if (lvl) qs.set("level", lvl);
          if (comp) qs.set("component", comp);
          if (q) qs.set("search", q);
          const data = await api(`/api/logs?${qs.toString()}`);
          const pre = $("obsLogsPre");
          if (!pre) return;
          const text = (data.logs || [])
            .map((l) => `[${String(l.timestamp).slice(11, 19)}] ${String(l.level).toUpperCase().padEnd(5)} ${l.component}${l.traceId ? ` [${String(l.traceId).slice(0, 8)}]` : ""} ${l.message}`)
            .join("\n");
          pre.textContent = text || "Nenhum log encontrado para o filtro selecionado.";
        };

        $("obsLogLevel")?.addEventListener("change", () => void reloadFilteredLogs());
        $("obsLogComp")?.addEventListener("change", () => void reloadFilteredLogs());
        $("obsLogSearch")?.addEventListener("input", () => void reloadFilteredLogs());
        $("obsClearLogsBtn")?.addEventListener("click", async () => {
          await api("/api/logs", "DELETE");
          showToast("Logs estruturados limpos.");
          void reloadFilteredLogs();
        });
        $("obsRefreshBtn")?.addEventListener("click", () => void renderSettingsTab("observability"));
        $("obsResetAllCbBtn")?.addEventListener("click", async () => {
          await api("/api/resilience/reset", "POST", { key: "all" });
          showToast("Todos os Circuit Breakers foram resetados.");
          void renderSettingsTab("observability");
        });
        body.querySelectorAll(".obs-reset-cb-btn").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const key = btn.getAttribute("data-cb-key") || "all";
            await api("/api/resilience/reset", "POST", { key });
            showToast(`Circuit Breaker "${key}" resetado.`);
            void renderSettingsTab("observability");
          });
        });
      } catch (err) {
        body.innerHTML = `<div class="card"><div class="muted">Erro ao carregar observabilidade: ${escapeHtml(err.message)}</div></div>`;
      }
    }
  }

  const openSettingsBtn = $("openSettingsBtn");
  if (openSettingsBtn) {
    openSettingsBtn.addEventListener("click", () => {
      if (state.activeView === "settings") {
        switchView("terminal");
      } else {
        openSettingsModal();
      }
    });
  }
  const settingsTabsEl = $("settingsTabs");
  if (settingsTabsEl) {
    settingsTabsEl.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-settings-tab]");
      if (!btn) return;
      openSettingsModal(btn.dataset.settingsTab);
    });
  }

  // CREATE PROJECT MODAL
  const createProjectModal = $("createProjectModal");
  const projectNameInput = $("projectNameInput");
  const projectColorSwatches = $("projectColorSwatches");
  let chosenProjectColor = "#00A6E2";

  function openCreateProjectModal() {
    if (!createProjectModal || !projectNameInput) return;
    projectNameInput.value = "";
    createProjectModal.classList.remove("hidden");
    projectNameInput.focus();
  }

  function closeCreateProjectModal() {
    if (createProjectModal) createProjectModal.classList.add("hidden");
  }

  if (projectColorSwatches) {
    projectColorSwatches.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-color]");
      if (!btn) return;
      chosenProjectColor = btn.getAttribute("data-color") || "#00A6E2";
      projectColorSwatches.querySelectorAll(".color-swatch").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    });
  }

  async function submitCreateProject() {
    const name = projectNameInput ? projectNameInput.value.trim() : "";
    if (!name) return showToast("Digite um nome para o projeto.");
    const btn = $("saveProjectBtn");
    if (btn) btn.disabled = true;
    try {
      const created = await api("/api/projects", "POST", { name, color: chosenProjectColor });
      closeCreateProjectModal();
      state.selectedProjectId = created.id;
      showToast(`Projeto "${created.name}" criado!`);
      refresh();
    } catch (err) {
      showToast(`Erro ao criar projeto: ${err.message}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  const newProjectBtn = $("newProjectBtn");
  if (newProjectBtn) newProjectBtn.addEventListener("click", openCreateProjectModal);
  const cancelProjectBtn = $("cancelProjectBtn");
  if (cancelProjectBtn) cancelProjectBtn.addEventListener("click", closeCreateProjectModal);
  const saveProjectBtn = $("saveProjectBtn");
  if (saveProjectBtn) saveProjectBtn.addEventListener("click", () => void submitCreateProject());
  if (projectNameInput) {
    projectNameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        void submitCreateProject();
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeCreateProjectModal();
      }
    });
  }
  if (createProjectModal) {
    createProjectModal.addEventListener("click", (e) => {
      if (e.target === createProjectModal) closeCreateProjectModal();
    });
  }

  // SOLUTION DOCUMENTATION ROUTE (/docs & /docs/:section)
  const docsNav = $("docsNav");
  const docsContent = $("docsContent");
  const docsSearchInput = $("docsSearchInput");
  let activeDocsId = "overview";

  function renderDocsView(filterText = "") {
    const sections = Array.isArray(window.ULTRON_DOCS_SECTIONS) ? window.ULTRON_DOCS_SECTIONS : [];
    const q = filterText.trim().toLowerCase();
    const visible = q
      ? sections.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            s.subtitle.toLowerCase().includes(q) ||
            s.html.toLowerCase().includes(q)
        )
      : sections;

    if (visible.length > 0 && !visible.some((s) => s.id === activeDocsId)) {
      activeDocsId = visible[0].id;
    }

    if (docsNav) {
      docsNav.innerHTML =
        visible.length === 0
          ? `<div class="muted" style="font-size:12px;padding:8px">Nenhum tópico encontrado.</div>`
          : visible
              .map(
                (s) =>
                  `<button class="docs-nav-btn ${s.id === activeDocsId ? "active" : ""}" data-doc-id="${s.id}" type="button">${s.title}</button>`
              )
              .join("");

      docsNav.querySelectorAll("[data-doc-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          activeDocsId = btn.getAttribute("data-doc-id");
          const nextUrl = activeDocsId && activeDocsId !== "overview" ? `/docs/${activeDocsId}` : "/docs";
          if (window.location.pathname !== nextUrl) {
            window.history.pushState({ view: "docs", sectionId: activeDocsId }, "", nextUrl);
          }
          renderDocsView(docsSearchInput ? docsSearchInput.value : "");
        });
      });
    }

    const active = visible.find((s) => s.id === activeDocsId) || visible[0];
    if (docsContent) {
      if (!active) {
        docsContent.innerHTML = `<div class="muted">Nenhum conteúdo corresponde à busca "${filterText}".</div>`;
        return;
      }
      docsContent.innerHTML = `
        <div class="eyebrow">${active.kicker}</div>
        <h3>${active.title}</h3>
        <div class="docs-subtitle">${active.subtitle}</div>
        ${active.html}
      `;
      docsContent.scrollTop = 0;

      docsContent.querySelectorAll("[data-copy]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const text = btn.getAttribute("data-copy");
          try {
            await navigator.clipboard.writeText(text);
            showToast(`Copiado: ${text}`);
          } catch {
            showToast(`Comando: ${text}`);
          }
        });
      });
    }
  }

  function syncRouteFromLocation() {
    const pathname = window.location.pathname || "/";
    if (pathname === "/docs" || pathname.startsWith("/docs/")) {
      const slug = pathname.replace(/^\/docs\/?/, "").trim();
      if (slug) activeDocsId = slug;
      switchView("docs", { skipHistory: true });
    } else if (pathname === "/settings" || pathname.startsWith("/settings/")) {
      const tab = pathname.replace(/^\/settings\/?/, "").trim();
      if (["providers", "general", "bridge", "meta", "observability"].includes(tab)) {
        state.activeSettingsTab = tab;
      }
      switchView("settings", { skipHistory: true });
    } else {
      switchView("terminal", { skipHistory: true });
    }
  }

  const openDocsBtn = $("openDocsBtn");
  if (openDocsBtn) {
    openDocsBtn.addEventListener("click", () => {
      if (state.activeView === "docs") {
        switchView("terminal");
      } else {
        switchView("docs");
      }
    });
  }
  const backFromDocsBtn = $("backFromDocsBtn");
  if (backFromDocsBtn) backFromDocsBtn.addEventListener("click", () => switchView("terminal"));
  const brandHomeBtn = $("brandHomeBtn");
  if (brandHomeBtn) brandHomeBtn.addEventListener("click", () => switchView("terminal"));
  if (docsSearchInput) {
    docsSearchInput.addEventListener("input", () => renderDocsView(docsSearchInput.value));
  }
  window.addEventListener("popstate", () => syncRouteFromLocation());

  // MULTI-WORKSPACE SWITCHER & FOLDER BROWSER
  const workspaceSwitcherBtn = $("workspaceSwitcherBtn");
  const workspaceMenu = $("workspaceMenu");
  const addWorkspaceModal = $("addWorkspaceModal");
  const workspacePathInput = $("workspacePathInput");
  const workspaceNameInput = $("workspaceNameInput");
  const workspaceColorSwatches = $("workspaceColorSwatches");
  const folderBrowserBox = $("folderBrowserBox");
  const folderBrowserCurrent = $("folderBrowserCurrent");
  const folderBrowserList = $("folderBrowserList");
  const folderBrowserUpBtn = $("folderBrowserUpBtn");
  let chosenWorkspaceColor = "#00A6E2";
  let currentBrowseParent = null;

  function saveCurrentWorkspaceTerminalState() {
    if (!state.activeWorkspaceId) return;
    // Detach UI handles without killing backend ConPTY processes
    for (const t of state.terminals) {
      disposeXtermUi(t);
    }
    state.workspaceStates[state.activeWorkspaceId] = {
      terminals: state.terminals,
      terminalTabs: state.terminalTabs,
      activeTerminalTabId: state.activeTerminalTabId,
      activeTerminalId: state.activeTerminalId,
      terminalCounter: state.terminalCounter,
      tabCounter: state.tabCounter,
    };
  }

  function restoreWorkspaceTerminalState(wsId) {
    const saved = state.workspaceStates[wsId];
    if (saved && saved.terminals.length > 0) {
      state.terminals = saved.terminals;
      state.terminalTabs = saved.terminalTabs;
      state.activeTerminalTabId = saved.activeTerminalTabId;
      state.activeTerminalId = saved.activeTerminalId;
      state.terminalCounter = saved.terminalCounter;
      state.tabCounter = saved.tabCounter;
      renderActiveTerminal();
    } else {
      state.terminals = [];
      state.terminalTabs = [];
      state.activeTerminalTabId = null;
      state.activeTerminalId = null;
      state.terminalCounter = 0;
      state.tabCounter = 0;
      void hydrateTerminalsForWorkspace(wsId, false);
    }
  }

  window.__ultronSwitchWorkspace = async (wsId) => {
    if (workspaceMenu) workspaceMenu.classList.add("hidden");
    if (!wsId || wsId === state.activeWorkspaceId) return;
    try {
      saveCurrentWorkspaceTerminalState();
      await api("/api/workspaces/select", "POST", { id: wsId });
      state.selectedProjectId = null;
      await refresh(true);
      restoreWorkspaceTerminalState(wsId);
      showToast(`Workspace ativo: ${state.overview?.activeWorkspace?.name || wsId}`);
    } catch (err) {
      showToast(`Erro ao trocar workspace: ${err.message}`);
    }
  };

  async function loadFolderBrowser(targetDir) {
    if (!folderBrowserBox || !folderBrowserList) return;
    folderBrowserBox.classList.remove("hidden");
    folderBrowserList.innerHTML = `<div class="muted" style="font-size:11.5px;padding:6px">Carregando pastas...</div>`;
    try {
      const qs = targetDir ? `?dir=${encodeURIComponent(targetDir)}` : "";
      const res = await api(`/api/workspaces/browse${qs}`);
      currentBrowseParent = res.parent;
      if (folderBrowserCurrent) folderBrowserCurrent.textContent = res.current;
      if (workspacePathInput) workspacePathInput.value = res.current;
      if (folderBrowserUpBtn) folderBrowserUpBtn.disabled = !res.parent;

      folderBrowserList.innerHTML =
        res.directories.length === 0
          ? `<div class="muted" style="font-size:11.5px;padding:6px">Nenhuma subpasta encontrada.</div>`
          : res.directories
              .map(
                (d) => `
              <button type="button" class="folder-row" data-browse-dir="${d.path}">
                <span>📁 ${d.name}</span>
                ${d.isGitRepo ? `<span class="git-badge">git</span>` : ""}
              </button>`
              )
              .join("");

      folderBrowserList.querySelectorAll("[data-browse-dir]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const nextDir = btn.getAttribute("data-browse-dir");
          if (nextDir) void loadFolderBrowser(nextDir);
        });
      });
    } catch (err) {
      folderBrowserList.innerHTML = `<div class="muted" style="font-size:11.5px;padding:6px">Erro: ${err.message}</div>`;
    }
  }

  window.__ultronOpenAddWorkspace = () => {
    if (!addWorkspaceModal) return;
    if (workspacePathInput) workspacePathInput.value = state.activeWorkspacePath || "";
    if (workspaceNameInput) workspaceNameInput.value = "";
    if (folderBrowserBox) folderBrowserBox.classList.add("hidden");
    addWorkspaceModal.classList.remove("hidden");
    if (workspacePathInput) workspacePathInput.focus();
  };

  function closeAddWorkspaceModal() {
    if (addWorkspaceModal) addWorkspaceModal.classList.add("hidden");
  }

  if (workspaceSwitcherBtn && workspaceMenu) {
    workspaceSwitcherBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = workspaceMenu.classList.contains("hidden");
      workspaceMenu.classList.toggle("hidden", !willOpen);
      workspaceSwitcherBtn.setAttribute("aria-expanded", String(willOpen));
    });
    document.addEventListener("click", (e) => {
      if (!e.target.closest("#workspaceSwitcher")) {
        workspaceMenu.classList.add("hidden");
        workspaceSwitcherBtn.setAttribute("aria-expanded", "false");
      }
    });
  }

  if (workspaceColorSwatches) {
    workspaceColorSwatches.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-color]");
      if (!btn) return;
      chosenWorkspaceColor = btn.getAttribute("data-color") || "#00A6E2";
      workspaceColorSwatches.querySelectorAll(".color-swatch").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
    });
  }

  const browseWorkspaceBtn = $("browseWorkspaceBtn");
  if (browseWorkspaceBtn) {
    browseWorkspaceBtn.addEventListener("click", () => {
      void loadFolderBrowser(workspacePathInput ? workspacePathInput.value.trim() : "");
    });
  }
  if (folderBrowserUpBtn) {
    folderBrowserUpBtn.addEventListener("click", () => {
      if (currentBrowseParent) void loadFolderBrowser(currentBrowseParent);
    });
  }

  async function submitAddWorkspace() {
    const dirPath = workspacePathInput ? workspacePathInput.value.trim() : "";
    if (!dirPath) return showToast("Informe o caminho de uma pasta válida.");
    const btn = $("saveAddWorkspaceBtn");
    if (btn) btn.disabled = true;
    try {
      saveCurrentWorkspaceTerminalState();
      const res = await api("/api/workspaces", "POST", {
        path: dirPath,
        name: workspaceNameInput ? workspaceNameInput.value.trim() : undefined,
        color: chosenWorkspaceColor,
      });
      closeAddWorkspaceModal();
      state.selectedProjectId = null;
      await refresh(true);
      restoreWorkspaceTerminalState(res.activeWorkspace.id);
      showToast(`Workspace "${res.activeWorkspace.name}" aberto!`);
    } catch (err) {
      showToast(`Erro ao adicionar workspace: ${err.message}`);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  const saveAddWorkspaceBtn = $("saveAddWorkspaceBtn");
  if (saveAddWorkspaceBtn) saveAddWorkspaceBtn.addEventListener("click", () => void submitAddWorkspace());
  const cancelAddWorkspaceBtn = $("cancelAddWorkspaceBtn");
  if (cancelAddWorkspaceBtn) cancelAddWorkspaceBtn.addEventListener("click", closeAddWorkspaceModal);
  const closeAddWorkspaceBtn = $("closeAddWorkspaceBtn");
  if (closeAddWorkspaceBtn) closeAddWorkspaceBtn.addEventListener("click", closeAddWorkspaceModal);
  if (addWorkspaceModal) {
    addWorkspaceModal.addEventListener("click", (e) => {
      if (e.target === addWorkspaceModal) closeAddWorkspaceModal();
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && addWorkspaceModal && !addWorkspaceModal.classList.contains("hidden")) {
      closeAddWorkspaceModal();
    }
  });

  // TOKEN ECONOMY & QUOTA GUARD MODAL
  const economyModal = $("economyModal");
  const economyModalBody = $("economyModalBody");

  async function triggerOneClickHandoff(fromProvider, targetProvider) {
    try {
      const res = await api("/api/usage/handoff-now", "POST", {
        fromProvider,
        targetProvider,
        task: `Continuar trabalho no workspace ${state.overview?.activeWorkspace?.name || ""} após limite em ${fromProvider}`,
      });
      try {
        await navigator.clipboard.writeText(res.markdown);
      } catch {
        // Clipboard optional
      }
      closeEconomyModal();
      switchView("terminal");
      const term = createTerminalInstance(`Handoff → ${res.targetProvider.toUpperCase()}`);
      setTimeout(() => {
        if (term && term.ws && term.ws.readyState === WebSocket.OPEN) {
          term.ws.send(JSON.stringify({ type: "input", data: `${res.launchCommand}\r` }));
        }
      }, 650);
      showToast(
        `Handoff pronto (${res.dlp_redactions_count} redações DLP)! Context Pack copiado e ${res.launchCommand} aberto.`
      );
      refresh();
    } catch (err) {
      showToast(`Erro no handoff: ${err.message}`);
    }
  }

  async function renderEconomyModal() {
    if (!economyModalBody) return;
    economyModalBody.innerHTML = `<div class="session-loading-head"><span class="ultron-spinner"></span><span>Carregando métricas de economia e Quota Guard...</span></div>`;
    try {
      const usage = await api("/api/usage");
      if (state.overview) state.overview.usage = usage;
      renderEconomyPill(usage);

      const totals = usage.totals || {};
      const alerts = usage.active_quota_alerts || [];
      const providers = usage.by_provider || [];
      const recent = usage.recent_events || [];

      const alertsHtml = alerts
        .map(
          (a) => `
          <div class="quota-banner">
            <div class="quota-banner-text">
              <strong>⚠ Alerta de Quota em ${a.provider.toUpperCase()}</strong>
              <span class="muted">${a.reason} · Fallback recomendado: <strong>${a.recommended_fallback.toUpperCase()}</strong></span>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn-primary small-btn" data-handoff-from="${a.provider}" data-handoff-to="${a.recommended_fallback}" type="button">⚡ Handoff em 1 clique → ${a.recommended_fallback.toUpperCase()}</button>
              <button class="btn-secondary small-btn" data-clear-quota="${a.provider}" type="button">Limpar alerta</button>
            </div>
          </div>`
        )
        .join("");

      const providerNames = {
        claude: "Claude (Anthropic)",
        codex: "ChatGPT / Codex (OpenAI)",
        gemini: "Gemini / Antigravity (Google)",
      };

      const cardsHtml = providers
        .map((p) => {
          const isAlert = Boolean(p.quota_alert_active);
          const fallback = p.provider === "claude" ? "gemini" : p.provider === "gemini" ? "codex" : "claude";
          return `
            <div class="economy-provider-card ${isAlert ? "quota-hit" : ""}">
              <div class="card-header" style="margin:0">
                <strong>${providerNames[p.provider] || p.provider}</strong>
                <span class="${isAlert ? "fail-text" : "status-pill-ok"}" style="font-size:11px">${isAlert ? "⚠ QUOTA EXCEDIDA" : "✓ OK"}</span>
              </div>
              <div class="bridge-row"><span class="muted">Execuções</span><span>${p.runs}</span></div>
              <div class="bridge-row"><span class="muted">Tokens estimados</span><span>${formatCompactNumber(p.tokens_est)}</span></div>
              <div class="bridge-row"><span class="muted">Tokens economizados</span><span class="pass-text">${formatCompactNumber(p.tokens_saved)}</span></div>
              <div class="bridge-row"><span class="muted">Último modelo</span><span>${p.last_model || "—"}</span></div>
              <div class="economy-provider-actions">
                <button class="btn-secondary small-btn" data-handoff-from="${p.provider}" data-handoff-to="${fallback}" type="button">Handoff → ${fallback.toUpperCase()}</button>
                ${
                  isAlert
                    ? `<button class="btn-secondary small-btn" data-clear-quota="${p.provider}" type="button">Limpar alerta</button>`
                    : `<button class="btn-secondary small-btn" data-flag-quota="${p.provider}" type="button">Sinalizar Quota</button>`
                }
              </div>
            </div>`;
        })
        .join("");

      const recentHtml =
        recent.length === 0
          ? `<div class="muted" style="font-size:12px">Nenhum evento de economia registrado ainda neste workspace. Use <code>ultron claude</code> ou os MCPs para começar a contabilizar.</div>`
          : recent
              .map(
                (ev) => `
                <div class="usage-event-row">
                  <div>
                    <strong class="mono">${ev.provider.toUpperCase()}</strong>
                    <span class="muted">· ${ev.action}${ev.model ? ` (${ev.model})` : ""}</span>
                    ${ev.note ? `<div class="muted" style="font-size:10.5px">${ev.note}</div>` : ""}
                  </div>
                  <div class="mono" style="text-align:right;white-space:nowrap">
                    ${ev.tokens_saved_est > 0 ? `<span class="pass-text">+${formatCompactNumber(ev.tokens_saved_est)} econ.</span>` : ""}
                    ${ev.quota_hit ? `<span class="fail-text">⚠ QUOTA</span>` : ""}
                    <div class="muted" style="font-size:10px">${formatTime(ev.timestamp)}</div>
                  </div>
                </div>`
              )
              .join("");

      economyModalBody.innerHTML = `
        ${alertsHtml}
        <div class="economy-kpi-grid">
          <div class="economy-kpi-card">
            <span class="card-title">TOKENS ECONOMIZADOS (EST.)</span>
            <span class="economy-kpi-value pass">${formatCompactNumber(totals.total_tokens_saved || 0)}</span>
            <span class="muted" style="font-size:11px">${totals.savings_pct || 0}% de economia via Haiku, compact_brief e delegação</span>
          </div>
          <div class="economy-kpi-card">
            <span class="card-title">OTIMIZAÇÕES APLICADAS</span>
            <span class="economy-kpi-value">${(totals.compact_brief_count || 0) + (totals.smart_launch_count || 0) + (totals.delegation_count || 0)}</span>
            <span class="muted" style="font-size:11px">${totals.compact_brief_count || 0} compact_brief · ${totals.smart_launch_count || 0} ultron claude · ${totals.delegation_count || 0} delegações</span>
          </div>
          <div class="economy-kpi-card">
            <span class="card-title">CONSUMO RASTREADO</span>
            <span class="economy-kpi-value">${formatCompactNumber(totals.total_tokens_est || 0)}</span>
            <span class="muted" style="font-size:11px">${totals.total_events || 0} eventos neste workspace</span>
          </div>
        </div>

        <div class="settings-grid">${cardsHtml}</div>

        <div class="card">
          <div class="card-header">
            <span class="card-title">HISTÓRICO RECENTE DE ECONOMIA &amp; QUOTA</span>
          </div>
          <div class="usage-event-list">${recentHtml}</div>
        </div>`;

      economyModalBody.querySelectorAll("[data-handoff-from]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const fromP = btn.getAttribute("data-handoff-from");
          const toP = btn.getAttribute("data-handoff-to");
          void triggerOneClickHandoff(fromP, toP);
        });
      });

      economyModalBody.querySelectorAll("[data-flag-quota]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const prov = btn.getAttribute("data-flag-quota");
          await api("/api/usage/quota-alert", "POST", {
            provider: prov,
            active: true,
            reason: "Limite de quota sinalizado manualmente pelo usuário",
          });
          showToast(`Alerta de quota ativado para ${prov.toUpperCase()}.`);
          void renderEconomyModal();
        });
      });

      economyModalBody.querySelectorAll("[data-clear-quota]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const prov = btn.getAttribute("data-clear-quota");
          await api("/api/usage/quota-alert", "POST", { provider: prov, active: false });
          showToast(`Alerta de quota limpo para ${prov.toUpperCase()}.`);
          void renderEconomyModal();
        });
      });
    } catch (err) {
      economyModalBody.innerHTML = `<div class="muted">Erro ao carregar métricas: ${err.message}</div>`;
    }
  }

  function openEconomyModal() {
    if (!economyModal) return;
    economyModal.classList.remove("hidden");
    void renderEconomyModal();
  }

  function closeEconomyModal() {
    if (economyModal) economyModal.classList.add("hidden");
  }

  const economyPillBtn = $("economyPillBtn");
  if (economyPillBtn) economyPillBtn.addEventListener("click", openEconomyModal);
  const closeEconomyBtn = $("closeEconomyBtn");
  if (closeEconomyBtn) closeEconomyBtn.addEventListener("click", closeEconomyModal);
  const refreshEconomyBtn = $("refreshEconomyBtn");
  if (refreshEconomyBtn) refreshEconomyBtn.addEventListener("click", () => void renderEconomyModal());
  if (economyModal) {
    economyModal.addEventListener("click", (e) => {
      if (e.target === economyModal) closeEconomyModal();
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && economyModal && !economyModal.classList.contains("hidden")) {
      closeEconomyModal();
    }
  });

  // LIVE QUOTA GUARD FLOATING BANNER (Assisted Mode — Option A)
  const liveQuotaBanner = $("liveQuotaBanner");
  const liveQuotaTitle = $("liveQuotaTitle");
  const liveQuotaReason = $("liveQuotaReason");
  const liveQuotaHandoffBtn = $("liveQuotaHandoffBtn");
  const liveQuotaOpenPanelBtn = $("liveQuotaOpenPanelBtn");
  const closeLiveQuotaBtn = $("closeLiveQuotaBtn");
  let lastLiveQuotaEvent = null;

  function hideLiveQuotaBanner() {
    if (liveQuotaBanner) liveQuotaBanner.classList.add("hidden");
  }

  window.__ultronOnLiveQuotaAlert = (msg) => {
    lastLiveQuotaEvent = msg;
    const prov = String(msg.provider || "claude").toUpperCase();
    const fb = String(msg.recommendedFallback || "gemini").toUpperCase();

    // Update topbar pill immediately without page refresh
    const pill = $("economyPillBtn");
    const label = $("economyPillLabel");
    if (pill && label) {
      pill.classList.add("alert");
      label.textContent = `⚠ Quota (${prov})`;
    }

    if (liveQuotaTitle) liveQuotaTitle.textContent = `⚠ Quota Guard · Limite em ${prov}`;
    if (liveQuotaReason) liveQuotaReason.textContent = msg.reason || `Limite de uso detectado no ${prov}.`;
    if (liveQuotaHandoffBtn) liveQuotaHandoffBtn.textContent = `⚡ Handoff em 1 clique → ${fb}`;
    if (liveQuotaBanner) liveQuotaBanner.classList.remove("hidden");
  };

  if (closeLiveQuotaBtn) closeLiveQuotaBtn.addEventListener("click", hideLiveQuotaBanner);
  if (liveQuotaOpenPanelBtn) {
    liveQuotaOpenPanelBtn.addEventListener("click", () => {
      hideLiveQuotaBanner();
      openEconomyModal();
    });
  }
  if (liveQuotaHandoffBtn) {
    liveQuotaHandoffBtn.addEventListener("click", () => {
      hideLiveQuotaBanner();
      if (lastLiveQuotaEvent) {
        void triggerOneClickHandoff(lastLiveQuotaEvent.provider, lastLiveQuotaEvent.recommendedFallback);
      }
    });
  }
});
