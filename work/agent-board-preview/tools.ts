import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const toolFamilies = [
  { id: "codex", commands: ["codex"], processes: ["codex", "codex desktop"], launchers: ["codex", "com.openai.codex"] },
  { id: "gemini", commands: ["gemini", "agy", "antigravity"], processes: ["gemini", "agy", "antigravity"], launchers: ["antigravity", "gemini"] },
  { id: "claude", commands: ["claude"], processes: ["claude", "claude desktop"], launchers: ["claude", "claude-desktop", "com.anthropic.claude"] },
  { id: "dsh", commands: ["dsh"], processes: ["dsh", "deepseek harness", "@deepseek-aidsh", "@deepseek-aidsh-desktop"], launchers: ["dsh-desktop", "deepseek-harness", "com.deepseek.harness"] },
];
const cacheLifetime = 12_000;
let cached: { checkedAt: number; tools: Map<string, readonly string[]> } | undefined;

async function executable(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function available(command: string): Promise<boolean> {
  if (isAbsolute(command)) return executable(command);
  if (!/^[a-z0-9_.+-]+$/i.test(command)) return false;
  const suffixes = process.platform === "win32" ? [".exe", ".cmd", ".bat"] : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const suffix of suffixes) {
      if (await executable(join(dir, command + suffix))) return true;
    }
  }
  return false;
}

async function desktopInstalled(names: string[]): Promise<boolean> {
  if (process.platform !== "linux") return false;
  const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local/share");
  const dataDirs = (process.env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":");
  for (const dir of [dataHome, ...dataDirs].filter(isAbsolute)) {
    for (const name of names) {
      try {
        const path = join(dir, "applications", name + ".desktop");
        const info = await stat(path);
        if (!info.isFile() || info.size > 64 * 1024) continue;
        const entry = (await readFile(path, "utf8")).split(/^\[/m)[1] ?? "";
        if (!entry.startsWith("Desktop Entry]") || /^Hidden=true\s*$/mi.test(entry)) continue;
        const match = /^TryExec\s*=\s*(?:"([^"]+)"|([^\s]+))/m.exec(entry)
          ?? /^Exec\s*=\s*(?:"([^"]+)"|([^\s]+))/m.exec(entry);
        const command = match?.[1] ?? match?.[2];
        if (command && !["env", "sh", "bash", "flatpak"].includes(basename(command)) && await available(command)) return true;
      } catch {
        // A missing launcher gives no installation evidence.
      }
    }
  }
  return false;
}

async function localProcessNames(): Promise<Set<string>> {
  if (!process.getuid) return new Set();
  try {
    const { stdout } = await run("ps", ["-u", String(process.getuid()), "-o", "comm="], {
      timeout: 1200, maxBuffer: 512 * 1024,
    });
    return new Set(stdout.split("\n").map((name) => basename(name.trim()).toLowerCase()));
  } catch {
    return new Set();
  }
}

export async function detectedTools(): Promise<Map<string, readonly string[]>> {
  if (cached && Date.now() - cached.checkedAt < cacheLifetime) return cached.tools;
  const names = await localProcessNames();
  const checks = await Promise.all(toolFamilies.map(async ({ id, commands, processes, launchers }) => {
    const commandChecks = await Promise.all(commands.map(available));
    const surfaces = new Set<string>();
    for (const [index, command] of commands.entries()) if (commandChecks[index] || names.has(command)) {
      surfaces.add(id === 'gemini' ? command === 'agy' ? 'Antigravity CLI' : command === 'gemini' ? 'Gemini CLI' : 'Antigravity 桌面端' : 'CLI');
    }
    if (processes.some(name => !commands.includes(name) && names.has(name)) || await desktopInstalled(launchers)) surfaces.add(id === 'gemini' ? 'Antigravity 桌面端' : '桌面端');
    return [id, [...surfaces]] as const;
  }));
  const tools = new Map(checks.filter(([, surfaces]) => surfaces.length > 0));
  cached = { checkedAt: Date.now(), tools };
  return tools;
}
