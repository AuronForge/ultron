import { stdin as input, stdout as output } from "node:process";
import readline from "node:readline/promises";
import { ProviderId } from "@ultron/shared";
import {
  getProviderSetupGuides,
  launchProviderOAuthLogin,
  persistUserEnvVar,
} from "@ultron/harness";

export function printAuthStatus(): void {
  const guides = getProviderSetupGuides();
  console.log("\nStatus dos Provedores de IA (OAuth CLI + Variáveis de Ambiente):\n");
  for (const g of guides) {
    const badge = g.configured ? "[ATIVO]" : "[NAO CONFIGURADO]";
    console.log(`  ${badge} ${g.displayName} (${g.provider})`);
    if (g.supportsOAuth) {
      if (g.oauth.installed) {
        console.log(`    OAuth CLI:  [OK] ${g.oauth.resolvedPath}${g.oauth.version ? ` (${g.oauth.version})` : ""}`);
        console.log(`    Login CLI:  ultron auth login ${g.provider}`);
      } else {
        console.log(`    OAuth CLI:  [NAO INSTALADA] Instalar: ${g.oauth.installCommand}`);
      }
    } else {
      console.log(`    OAuth CLI:  Não aplicável (configuração via Variável de Ambiente)`);
    }

    for (const v of g.envVars) {
      const status = v.isSet ? `[SET: ${v.maskedPreview}]` : "[NAO DEFINIDA]";
      console.log(`    Env Var:    ${v.name} ${status}`);
    }
    console.log(`    Modelo env: ${g.modelEnvVar} (opcional)`);
    console.log("");
  }
  console.log("Dicas:");
  console.log("  • Ver guia de variáveis de ambiente: ultron auth env");
  console.log("  • Assistente interativo de setup:    ultron auth setup\n");
}

export function printEnvVarsGuide(): void {
  const guides = getProviderSetupGuides();
  console.log("\n=== Variáveis de Ambiente Suportadas pelo Ultron ===\n");
  for (const g of guides) {
    console.log(`${g.displayName} [${g.provider}]`);
    console.log(`  Portal de chaves: ${g.apiKeyPortalUrl}`);
    for (const v of g.envVars) {
      const state = v.isSet ? `CONFIGURADA (${v.maskedPreview})` : "NÃO CONFIGURADA";
      const req = v.required ? "obrigatória p/ modo API" : "opcional";
      console.log(`  - ${v.name} (${req}) -> ${state}`);
      console.log(`    ${v.purpose}`);
      if (!v.isSet) {
        console.log(`    PowerShell (sessão):     $env:${v.name} = "sua-chave-aqui"`);
        console.log(`    Windows (permanente):    setx ${v.name} "sua-chave-aqui"`);
      }
    }
    console.log(`  - ${g.modelEnvVar} (opcional) -> define o modelo padrão deste provedor`);
    console.log("");
  }
}

export async function runInteractiveAuthSetup(): Promise<void> {
  const guides = getProviderSetupGuides();
  const rl = readline.createInterface({ input, output });

  try {
    console.log("\n=== Assistente de Configuração de Provedores — Ultron ===\n");
    guides.forEach((g, idx) => {
      const via = g.configured ? `ativo via ${g.configuredVia.join(", ")}` : "não configurado";
      console.log(`  ${idx + 1}. ${g.displayName} [${g.provider}] — ${via}`);
    });
    console.log("");

    const choice = (await rl.question("Qual provedor deseja configurar (1-4 ou nome, Enter para sair)? ")).trim().toLowerCase();
    if (!choice) return;

    const index = Number(choice) - 1;
    const selected =
      !Number.isNaN(index) && guides[index]
        ? guides[index]
        : guides.find((g) => g.provider === choice);

    if (!selected) {
      console.log("Provedor inválido.");
      return;
    }

    console.log(`\nConfigurando: ${selected.displayName}`);
    let mode = "2";
    if (selected.supportsOAuth) {
      console.log("  1. OAuth via CLI oficial (usa sua assinatura, sem precisar de API Key)");
      console.log(`  2. Variável de Ambiente (${selected.envVars[0].name})`);
      mode = (await rl.question("Escolha o método (1 ou 2): ")).trim();
    } else {
      console.log(`Este provedor utiliza Variável de Ambiente (${selected.envVars[0].name}).`);
    }

    if (mode === "1" && selected.supportsOAuth) {
      const res = launchProviderOAuthLogin(selected.provider);
      console.log(`\n${res.message}\n`);
      return;
    }

    const primaryVar = selected.envVars[0];
    console.log(`\nVariável necessária: ${primaryVar.name}`);
    console.log(`Portal para gerar a chave: ${selected.apiKeyPortalUrl}`);
    const keyVal = (await rl.question(`Cole o valor para ${primaryVar.name} (ou Enter para apenas ver o comando): `)).trim();

    if (!keyVal) {
      console.log(`\nPara configurar manualmente no Windows:`);
      console.log(`  setx ${primaryVar.name} "sua-chave-aqui"\n`);
      return;
    }

    const saved = persistUserEnvVar(primaryVar.name, keyVal);
    console.log(`\n${saved.message}\n`);
  } finally {
    rl.close();
  }
}

export function runOAuthLoginCommand(providerRaw?: string): void {
  const provider = providerRaw as ProviderId | undefined;
  if (!provider) {
    console.error("Uso: ultron auth login <claude|codex|gemini>");
    process.exitCode = 1;
    return;
  }
  const res = launchProviderOAuthLogin(provider);
  console.log(res.message);
  if (!res.ok) {
    process.exitCode = 1;
  }
}
