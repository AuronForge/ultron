// Ultron — Interactive Solution Documentation (loaded by apps/dashboard/public/index.html)
window.ULTRON_DOCS_SECTIONS = [
  {
    id: "overview",
    title: "1. Visão Geral",
    kicker: "VISÃO GERAL & PROPOSTA",
    subtitle: "Todas as suas IAs. Um único contexto. Economia real de tokens.",
    html: `
      <p>O <strong>Ultron</strong> (<em>by AuronForge</em>) unifica suas assinaturas de <strong>Claude (Anthropic)</strong>, <strong>ChatGPT / Codex (OpenAI)</strong> e <strong>Gemini / Antigravity (Google)</strong> sobre uma única camada local de <strong>Memória Persistente, RAG Híbrido, Meta-Harness e Quality Gate</strong>.</p>
      <div class="docs-callout">
        <strong>Problemas resolvidos no dia a dia:</strong>
        <ul>
          <li><strong>Fim da perda de contexto:</strong> atingiu o limite de tokens no Claude? Continue no Codex ou Gemini no painel ao lado com o mesmo histórico, decisões arquiteturais e checkpoints.</li>
          <li><strong>Escolha inteligente de modelo (economia de tokens):</strong> o Meta-Harness seleciona automaticamente <code>haiku</code>, <code>sonnet</code> ou <code>opus</code> (e o melhor provedor) conforme a complexidade da tarefa e o histórico real de scores.</li>
          <li><strong>100% local e seguro:</strong> banco SQLite em <code>.ultron/memory.sqlite</code>, DLP Secret Scanner bloqueando chaves/tokens e <code>.env</code> antes de qualquer envio.</li>
        </ul>
      </div>
    `,
  },
  {
    id: "architecture",
    title: "2. Arquitetura",
    kicker: "ARQUITETURA MODULAR POLIGLOTA",
    subtitle: "TypeScript no Harness/CLI/Dashboard + Python zero-dependency nos servidores MCP.",
    html: `
      <pre class="docs-diagram">┌─────────────────────────────────────────────────────────────────────────┐
│                    ULTRON DASHBOARD WEB (:4310)                         │
│   Matriz ConPTY (1×1 · 1×2 · 2×2) · xterm.js · Favoritos & Projetos     │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ WebSocket (/ws/pty) + REST (/api/*)
┌───────────────────────────────▼─────────────────────────────────────────┐
│             ULTRON HARNESS & CLI (@ultron/harness · @ultron/cli)        │
│   Task Router · Guardrails DLP · Git Worktrees · Parallel Orchestrator  │
└──────────────┬─────────────────────────────────────────┬────────────────┘
               │ MCP (JSON-RPC 2.0 / stdio)              │ MCP (JSON-RPC 2.0 / stdio)
┌──────────────▼────────────────────┐   ┌────────────────▼────────────────┐
│   MCP: ultron-memory-rag (Py)     │   │  MCP: ultron-meta-harness (Py)  │
│  • SQLite FTS5 + RAG TF-IDF (RRF) │   │  • Router calibrado (telemetry) │
│  • Sessões multi-dia & Compact    │   │  • Quality Gate (N1 + N2 + N3)  │
│  • Favoritos, Projetos & DLP      │   │  • Calibração & Delegação       │
└──────────────┬────────────────────┘   └────────────────┬────────────────┘
               └────────────────────┬────────────────────┘
                                    ▼
         ┌─────────────────────────────────────────────────────┐
         │   CLIs Nativas:  claude  ·  codex  ·  agy (Gemini)  │
         └─────────────────────────────────────────────────────┘</pre>
      <table class="docs-table">
        <thead><tr><th>Módulo</th><th>Stack</th><th>Responsabilidade</th></tr></thead>
        <tbody>
          <tr><td><code>packages/shared</code></td><td>TypeScript</td><td>Tipos compartilhados e DLP Secret Scanner</td></tr>
          <tr><td><code>packages/harness</code></td><td>TypeScript</td><td>Router, Guardrails, Providers, Models, Sessions, Worktrees e Orchestrator</td></tr>
          <tr><td><code>packages/cli</code></td><td>TypeScript</td><td>CLI <code>ultron</code>, TUI Devin-style, Bridge installer e launcher <code>ultron claude</code></td></tr>
          <tr><td><code>apps/dashboard</code></td><td>TS + ConPTY + xterm.js</td><td>Servidor HTTP/WS local e SPA Web com matriz de terminais Git Bash reais</td></tr>
          <tr><td><code>services/memory-rag</code></td><td>Python (stdlib)</td><td>Servidor MCP <code>ultron-memory-rag</code> (SQLite FTS5, RAG híbrido, sessões e projetos)</td></tr>
          <tr><td><code>services/evaluator-meta</code></td><td>Python (stdlib)</td><td>Servidor MCP <code>ultron-meta-harness</code> (Quality Gate N1+N2, telemetria e calibração)</td></tr>
        </tbody>
      </table>
    `,
  },
  {
    id: "usage",
    title: "3. Guia de Uso",
    kicker: "FLUXOS PRÁTICOS DO DIA A DIA",
    subtitle: "Como extrair o máximo do Ultron na Web, na CLI e rodando múltiplas IAs juntas.",
    html: `
      <h4>A. Iniciando o Ultron Dashboard Web</h4>
      <div class="docs-code-block"><pre><code>ultron ui --port 4310</code></pre><button class="docs-copy-btn" data-copy="ultron ui --port 4310">Copiar</button></div>
      <ul>
        <li><strong>Multi-Repositório (Workspaces):</strong> use o seletor ao lado da logo <strong>Ultron</strong> na topbar para alternar entre projetos reais do disco (ou clique em <em>+ Adicionar Pasta / Repositório → Explorar</em>). Cada repositório mantém seu próprio <code>.ultron/memory.sqlite</code>, RAG e terminais vivos em segundo plano.</li>
        <li><strong>Matriz de terminais &amp; Reconexão pós-<code>F5</code>:</strong> alterne entre <code>1×1</code>, <code>1×2</code> e <code>2×2</code>. Acima de 4 terminais, novas abas são criadas automaticamente. Ao dar <code>F5</code>, abas, nomes personalizados e processos ConPTY vivos (<code>claude</code>, <code>codex</code>, <code>agy</code>) são reconectados automaticamente!</li>
        <li><strong>Broadcast Mode &amp; Sidebar Redimensionável:</strong> clique em <code>📡 Broadcast: OFF/ON</code> para enviar um comando a todos os terminais visíveis na aba ao mesmo tempo, e arraste a divisória vertical da barra lateral para ajustar a largura (duplo clique reseta para <code>340px</code>).</li>
        <li><strong>Favoritos &amp; Projetos:</strong> clique na estrela (<code>☆</code>) para fixar chats em <em>★ FAVORITOS</em>, crie pastas em <em>PROJETOS (+ Novo)</em>, mova chats clicando em <code>+ projeto</code> e renomeie com duplo clique ou ícone de lápis.</li>
        <li><strong>Ações rápidas:</strong> clique em <code>⚡ Ações rápidas ▾</code> para rodar <code>ultron claude</code>, <code>orchestrate --demo</code>, <code>bridge status</code>, <code>auth status</code>, <code>models</code> ou <code>git status</code> em 1 clique.</li>
      </ul>

      <h4>B. Fluxo Econômico com Claude + Meta-Harness + MCP</h4>
      <div class="docs-code-block"><pre><code># Abre o Claude nativo já escolhendo Haiku/Sonnet/Opus + contexto compacto DLP + 2 MCPs
ultron claude "corrigir typo na documentação"

# Ou abra no modo interativo padrão (Sonnet + 2 MCPs plugados)
ultron claude</code></pre><button class="docs-copy-btn" data-copy="ultron claude">Copiar</button></div>
      <p>Dentro do próprio Claude, você pode pedir:</p>
      <ul>
        <li><em>"Use o MCP do Ultron para buscar nossas decisões arquiteturais."</em></li>
        <li><em>"Delegue para o Gemini resumir os arquivos de docs usando <code>ultron_delegate</code>."</em></li>
        <li><em>"Avalie minha entrega com <code>ultron_evaluate</code> e salve um checkpoint."</em></li>
      </ul>

      <h4>C. Handoff sem Perda de Contexto (Claude → Codex → Gemini)</h4>
      <div class="docs-code-block"><pre><code># 1. Salvar checkpoint atual (ou automático pelo hook SessionEnd)
ultron checkpoint "Auth OAuth concluída; faltam testes E2E" --provider claude --next "Criar testes E2E no Codex"

# 2. Gerar Context Pack sanitizado (DLP) pronto para colar ou continuar
ultron handoff --to codex --task "Implementar testes E2E de OAuth" --copy

# 3. Ou retomar uma sessão multi-dia em qualquer terminal
ultron sessions
ultron resume</code></pre><button class="docs-copy-btn" data-copy="ultron sessions">Copiar</button></div>

      <h4>D. Execução Direta & Orquestração Paralela via CLI</h4>
      <div class="docs-code-block"><pre><code># Pergunta ou tarefa direta (respeita interactionStyle: direct | conversational)
ultron "Crie um script PowerShell para limpar logs antigos"

# Rodar tarefa com roteamento automático, fallback de quota e Quality Gate
ultron run "Refatorar camada de cache" --fallback --validate --cmd "npm.cmd test"

# Orquestração paralela multi-IA (com Git Worktrees isoladas)
ultron orchestrate --demo --judge</code></pre><button class="docs-copy-btn" data-copy="ultron orchestrate --demo --judge">Copiar</button></div>
    `,
  },
  {
    id: "mcp-standalone",
    title: "4. Usando Apenas os MCPs",
    kicker: "MODO HEADLESS / SEM INTERFACE WEB",
    subtitle: "Como instalar e usar somente os servidores MCP do Ultron no Claude, Codex, Gemini/Antigravity ou IDEs.",
    html: `
      <p>Você <strong>não precisa</strong> rodar a interface web (<code>ultron ui</code>) para aproveitar o cérebro do Ultron. Os dois servidores MCP são processos Python <strong>zero-dependency</strong> (usam apenas a biblioteca padrão do Python 3.10+) que se comunicam via <code>stdio</code> (JSON-RPC 2.0).</p>

      <h4>Pré-requisitos mínimos</h4>
      <ul>
        <li><strong>Python 3.10+</strong> disponível no <code>PATH</code> (<code>python --version</code>).</li>
        <li><strong>Node.js 20+</strong> apenas se quiser usar o instalador automático <code>ultron bridge</code> e a tool <code>ultron_delegate</code>.</li>
      </ul>

      <h4>Opção 1 — Instalação global em 1 comando (Recomendado)</h4>
      <p>O instalador registra os dois MCPs <strong>globalmente com <code>cwd</code> dinâmico</strong> (<code>--scope user</code> no Claude, além de Codex e Antigravity <code>agy</code>). Assim, basta abrir <code>claude</code>, <code>codex</code> ou <code>agy</code> em <strong>qualquer repositório da sua máquina</strong> e ambos os MCPs já conectam automaticamente ao <code>.ultron/memory.sqlite</code> daquele projeto!</p>
      <div class="docs-code-block"><pre><code># Instala ambos os MCPs globalmente no Claude, ChatGPT/Codex e Gemini/Antigravity
ultron bridge install all

# Ou escolha um provedor específico:
ultron bridge install claude
ultron bridge install codex
ultron bridge install gemini

# Verificar status em todos os provedores:
ultron bridge status</code></pre><button class="docs-copy-btn" data-copy="ultron bridge install all">Copiar</button></div>

      <h4>Opção 2 — Configuração Manual (sem usar o CLI do Ultron)</h4>
      <p><strong>1. Claude CLI / Cursor / VS Code / Windsurf</strong> — adicione ao arquivo <code>.mcp.json</code> na raiz do projeto (ajuste o caminho do repositório Ultron):</p>
      <div class="docs-code-block"><pre><code>{
  "mcpServers": {
    "ultron-memory-rag": {
      "command": "python",
      "args": ["-m", "ultron_memory.mcp_server", "--db", "./.ultron/memory.sqlite", "--project-root", "."],
      "env": {
        "PYTHONPATH": "D:/workspace/git/projetos/Ultron/services/memory-rag",
        "PYTHONIOENCODING": "utf-8"
      }
    },
    "ultron-meta-harness": {
      "command": "python",
      "args": ["-m", "ultron_eval.mcp_server", "--project-root", "."],
      "env": {
        "PYTHONPATH": "D:/workspace/git/projetos/Ultron/services/evaluator-meta",
        "PYTHONIOENCODING": "utf-8"
      }
    }
  }
}</code></pre><button class="docs-copy-btn" data-copy="ultron mcp-config">Copiar comando mcp-config</button></div>

      <p><strong>2. ChatGPT / Codex CLI (<code>codex</code>):</strong></p>
      <div class="docs-code-block"><pre><code>codex mcp add ultron-memory-rag --env PYTHONPATH=D:/workspace/git/projetos/Ultron/services/memory-rag --env PYTHONIOENCODING=utf-8 -- python -m ultron_memory.mcp_server --db ./.ultron/memory.sqlite --project-root .
codex mcp add ultron-meta-harness --env PYTHONPATH=D:/workspace/git/projetos/Ultron/services/evaluator-meta --env PYTHONIOENCODING=utf-8 -- python -m ultron_eval.mcp_server --project-root .</code></pre><button class="docs-copy-btn" data-copy="ultron bridge install codex">Copiar via bridge</button></div>

      <p><strong>3. Gemini / Antigravity CLI (<code>agy</code>):</strong></p>
      <div class="docs-code-block"><pre><code>agy mcp add --env PYTHONPATH=D:/workspace/git/projetos/Ultron/services/memory-rag --env PYTHONIOENCODING=utf-8 ultron-memory-rag -- python -m ultron_memory.mcp_server --db ./.ultron/memory.sqlite --project-root .
agy mcp add --env PYTHONPATH=D:/workspace/git/projetos/Ultron/services/evaluator-meta --env PYTHONIOENCODING=utf-8 ultron-meta-harness -- python -m ultron_eval.mcp_server --project-root .</code></pre><button class="docs-copy-btn" data-copy="ultron bridge install gemini">Copiar via bridge</button></div>

      <h4>Catálogo das Tools MCP disponíveis dentro da sua IA</h4>
      <table class="docs-table">
        <thead><tr><th>Servidor MCP</th><th>Tools</th><th>Função</th></tr></thead>
        <tbody>
          <tr><td><code>ultron-memory-rag</code></td><td><code>ultron_compact_brief</code>, <code>search_memory</code>, <code>search_codebase_rag</code>, <code>index_codebase</code>, <code>log_decision</code>, <code>save_checkpoint</code>, <code>prepare_handoff</code>, <code>list_sessions</code>, <code>create_project</code></td><td>Memória compartilhada, RAG híbrido, sessões multi-dia, favoritos e projetos (com DLP)</td></tr>
          <tr><td><code>ultron-meta-harness</code></td><td><code>ultron_route</code>, <code>ultron_evaluate</code>, <code>ultron_telemetry</code>, <code>ultron_calibrate</code>, <code>ultron_delegate</code>, <code>ultron_usage_report</code></td><td>Roteamento calibrado, escolha de modelo econômico, Quality Gate 0–100, delegação e relatório de economia/quota</td></tr>
        </tbody>
      </table>
    `,
  },
  {
    id: "economy-quota",
    title: "5. Economia & Quota Guard",
    kicker: "ECONOMIA DE TOKENS & QUOTA GUARD AO VIVO",
    subtitle: "Monitoramento em tempo real nos terminais ConPTY com Handoff em 1 clique.",
    html: `
      <p>O <strong>Painel de Economia &amp; Quota Guard</strong> (pílula <code>⚡ tok economizados</code> na topbar) acompanha o consumo estimado e os tokens poupados pelo Meta-Harness (<code>ultron_compact_brief</code>, seleção de <code>Haiku</code>/<code>Sonnet</code> via <code>ultron claude</code> e delegações via <code>ultron_delegate</code>).</p>
      <h4>Detecção Automática de Quota no ConPTY (Modo Assistido)</h4>
      <ul>
        <li><strong>Zero falsos positivos:</strong> o <code>pty-manager</code> rastreia qual CLI de IA está ativa em cada painel (<code>claude</code>, <code>codex</code> ou <code>agy</code>) — comandos normais no Git Bash nunca disparam alerta.</li>
        <li><strong>Push instantâneo via WebSocket:</strong> ao detectar mensagens reais de limite/429 (ex.: <em>hit your limit</em>, <em>insufficient_quota</em>, <em>RESOURCE_EXHAUSTED</em>), a pílula da topbar muda na hora para <code>⚠ Quota (PROVEDOR)</code> e exibe um banner discreto no canto inferior direito.</li>
        <li><strong>Handoff em 1 clique:</strong> salva automaticamente um checkpoint, copia o Context Pack sanitizado (DLP) para o clipboard e abre um novo painel já executando o provedor fallback saudável (<code>agy</code>, <code>codex</code> ou <code>ultron claude</code>).</li>
      </ul>
    `,
  },
  {
    id: "providers",
    title: "6. Provedores & Auth",
    kicker: "AUTENTICAÇÃO & MODELOS",
    subtitle: "Suporte oficial ao trio do MVP: Claude, ChatGPT/Codex e Gemini/Antigravity.",
    html: `
      <p>Nenhuma chave de API fica chumbada no código. Você pode autenticar via <strong>OAuth da CLI oficial</strong> (usando sua assinatura mensal) ou via <strong>Variáveis de Ambiente</strong> configuradas na tela <em>Configurações → Provedores & Auth</em> ou via <code>ultron auth setup</code>.</p>
      <table class="docs-table">
        <thead><tr><th>Provedor</th><th>CLI OAuth</th><th>Variáveis de Ambiente</th></tr></thead>
        <tbody>
          <tr><td><strong>Claude (Anthropic)</strong></td><td><code>claude</code></td><td><code>ANTHROPIC_API_KEY</code> · <code>ULTRON_CLAUDE_MODEL</code></td></tr>
          <tr><td><strong>ChatGPT / Codex (OpenAI)</strong></td><td><code>codex login</code></td><td><code>OPENAI_API_KEY</code> · <code>ULTRON_CODEX_MODEL</code></td></tr>
          <tr><td><strong>Gemini / Antigravity (Google)</strong></td><td><code>agy</code></td><td><code>GEMINI_API_KEY</code> / <code>GOOGLE_API_KEY</code> · <code>ULTRON_GEMINI_MODEL</code></td></tr>
        </tbody>
      </table>
      <div class="docs-code-block"><pre><code>ultron auth status    # Verifica OAuth + Env Vars ativas
ultron auth env       # Lista variáveis suportadas
ultron models         # Lista apenas modelos dos provedores configurados</code></pre><button class="docs-copy-btn" data-copy="ultron auth status">Copiar</button></div>
    `,
  },
  {
    id: "quality-guardrails",
    title: "7. Quality Gate & Guardrails",
    kicker: "VALIDAÇÃO, SEGURANÇA & META-HARNESS",
    subtitle: "Score composto 0–100, 5 pilares de proteção e aprendizado contínuo.",
    html: `
      <h4>Quality Gate em 3 Níveis</h4>
      <ul>
        <li><strong>N1 · Determinístico (50%):</strong> verifica build, lint, testes unitários, contrato de escopo e bloqueio de arquivos sensíveis.</li>
        <li><strong>N2 · Consistência MCP (25%):</strong> compara a entrega com o objetivo original e as decisões arquiteturais registradas em <code>.ultron/memory.sqlite</code>.</li>
        <li><strong>N3 · Cross-Model Judge (25%):</strong> revisão cruzada sob demanda (ex.: Gemini ou Codex revisando código gerado pelo Claude).</li>
      </ul>
      <h4>5 Pilares de Guardrails Ativos</h4>
      <ol>
        <li><strong>Secret Scanner (DLP local):</strong> mascara tokens, chaves privadas e senhas antes de salvar na memória ou enviar a outro provedor.</li>
        <li><strong>Proteção de arquivos sensíveis:</strong> bloqueia leitura/edição de <code>.env</code>, <code>*.pem</code>, <code>*.key</code>, <code>id_ed25519</code>.</li>
        <li><strong>Git Worktrees isoladas:</strong> subagentes de escrita trabalham em branches isoladas sem sujar sua branch ativa.</li>
        <li><strong>Circuit Breaker:</strong> máximo de 2 retries + 1 fallback automático em caso de quota excedida ou erro.</li>
        <li><strong>Modos de Autonomia:</strong> <code>safe</code> (aprovação manual), <code>assisted</code> (merge supervisionado) e <code>auto</code> (auto-merge se N1 OK e Score &ge; 85).</li>
      </ol>
      <h4>Meta-Harness (Calibração Automática)</h4>
      <p>Toda avaliação grava telemetria em <code>.ultron/telemetry.sqlite</code>. O comando <code>ultron calibrate</code> (ou a tool MCP <code>ultron_calibrate</code>) calcula boosts de <code>-10</code> a <code>+10</code> por categoria e provedor para melhorar o roteamento automaticamente.</p>
    `,
  },
  {
    id: "memory-rag",
    title: "8. Memória, Sessões & RAG",
    kicker: "CONTINUIDADE MULTI-DIA",
    subtitle: "Auto-save, compactação anti-context-rot e busca híbrida FTS5 + vetores.",
    html: `
      <ul>
        <li><strong>Auto-save de Sessões:</strong> toda conversa fica persistida no SQLite local com título editável, estrela de <strong>Favorito</strong> e vínculo opcional a um <strong>Projeto</strong>.</li>
        <li><strong>Compactação Híbrida:</strong> quando uma sessão passa de 12 turnos, turnos antigos são condensados em um resumo contínuo mantendo os 6 turnos mais recentes intactos — preservando qualidade de início de sessão e economizando tokens.</li>
        <li><strong>RAG Híbrido (RRF):</strong> combina busca lexical <code>SQLite FTS5</code> + similaridade vetorial <code>TF-IDF</code> respeitando <code>.ultronignore</code> e DLP.</li>
      </ul>
      <div class="docs-code-block"><pre><code>ultron index                     # Indexa o repositório no RAG híbrido
ultron rag "autenticação oauth"  # Busca trechos relevantes no código
ultron search "arquitetura"      # Busca decisões, tarefas e checkpoints</code></pre><button class="docs-copy-btn" data-copy="ultron index">Copiar</button></div>
    `,
  },
  {
    id: "shortcuts",
    title: "9. Atalhos & Dicas",
    kicker: "PRODUTIVIDADE & TROUBLESHOOTING",
    subtitle: "Atalhos de teclado e dicas rápidas para Windows / Git Bash / ConPTY.",
    html: `
      <table class="docs-table">
        <thead><tr><th>Atalho / Ação</th><th>O que faz</th></tr></thead>
        <tbody>
          <tr><td><code>Ctrl + K</code></td><td>Foca a busca global (memória, decisões e RAG)</td></tr>
          <tr><td><code>Ctrl + \`</code></td><td>Alterna entre Terminal Web e Workspace</td></tr>
          <tr><td><strong>Duplo clique</strong> no nome</td><td>Renomeia terminal ou sessão inline</td></tr>
          <tr><td><code>Esc</code></td><td>Fecha modais, menus ou cancela edição inline</td></tr>
          <tr><td><code>Ctrl + C</code> (2× na CLI)</td><td>Pede confirmação antes de sair do chat interativo</td></tr>
        </tbody>
      </table>
      <div class="docs-callout">
        <strong>Dicas para Windows:</strong>
        <ul>
          <li>Os terminais web rodam <strong>Git Bash real sobre Windows ConPTY</strong> (<code>isTTY === true</code>), então <code>claude</code>, <code>codex</code>, <code>agy</code>, <code>vim</code> e <code>Tab</code> autocomplete funcionam nativamente.</li>
          <li>No PowerShell com ExecutionPolicy restrita, prefira <code>npm.cmd</code>, <code>claude.cmd</code>, <code>codex.cmd</code> e <code>ultron.cmd</code>.</li>
          <li>Dentro do Claude CLI, digite <code>/mcp</code> para conferir se <code>ultron-memory-rag</code> e <code>ultron-meta-harness</code> estão conectados.</li>
        </ul>
      </div>
    `,
  },
  {
    id: "roadmap",
    title: "10. Roadmap",
    kicker: "EVOLUÇÃO DO PRODUTO (v0.1 → v1.0)",
    subtitle: "O que já está entregue na develop e os próximos ciclos planejados.",
    html: `
      <table class="docs-table">
        <thead><tr><th>Versão</th><th>Status</th><th>Principais Entregas</th></tr></thead>
        <tbody>
          <tr><td><code>v0.1 – v0.4</code></td><td><strong>✓ Concluído</strong></td><td>Monorepo poliglota, MCP Memory/RAG, Quality Gate N1–N3, Git Worktrees, Meta-Harness, CLI TUI, Sessões Multi-Dia e Dashboard Orbital Core.</td></tr>
          <tr><td><code>v0.5</code></td><td><strong>✓ Concluído</strong></td><td>Matriz ConPTY (<code>1×1</code>/<code>1×2</code>/<code>2×2</code>), Reconexão pós-<code>F5</code>, Broadcast Mode, Multi-Repositório, 2 MCPs globais dinâmicos, Economia &amp; Quota Guard Ao Vivo, Favoritos/Projetos, Configurações, Docs e Modo <code>auto</code>.</td></tr>
          <tr><td><code>v0.6</code></td><td><strong>◉ Próximo</strong></td><td><strong>Auto-Planner + Merge Visual de Worktrees</strong>, <strong>PWA + <code>ultron ui --daemon</code></strong> e <strong>Snippets/Macros personalizados</strong>.</td></tr>
          <tr><td><code>v0.7</code></td><td><strong>○ Planejado</strong></td><td><strong>RAG com AST Chunking</strong>, embeddings locais opcionais, gráficos de Analytics/Economia e Memória Cross-Repo.</td></tr>
          <tr><td><code>v1.0</code></td><td><strong>○ Visão</strong></td><td>App Desktop nativo (Tauri/Electron + system tray), suporte a LLMs locais (Ollama) e Playbooks/Plugins.</td></tr>
        </tbody>
      </table>
      <p class="muted">Roadmap completo em Markdown disponível em <code>docs/roadmap.md</code> no repositório.</p>
    `,
  },
];
