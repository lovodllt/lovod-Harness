import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, posix, win32 } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const toolFamilies = [
  { id: "codex", commands: ["codex"], processes: ["codex", "codex desktop"], launchers: ["codex", "com.openai.codex"], shortcuts: ["Codex", "Codex Desktop"] },
  { id: "gemini", commands: ["gemini", "agy", "antigravity"], processes: ["gemini", "agy", "antigravity", "antigravity ide"], launchers: ["antigravity", "gemini"], shortcuts: ["Antigravity", "Antigravity IDE"] },
  { id: "claude", commands: ["claude"], processes: ["claude", "claude desktop"], launchers: ["claude", "claude-desktop", "com.anthropic.claude"], shortcuts: ["Claude", "Claude Desktop"] },
  { id: "dsh", commands: ["dsh"], processes: ["dsh", "dsh next", "deepseek harness", "@deepseek-aidsh", "@deepseek-aidsh-desktop"], launchers: ["dsh-desktop", "deepseek-harness", "com.deepseek.harness"], shortcuts: ["DSH", "DSH NEXT", "DeepSeek Harness"] },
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

function windowsEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  // The Windows main thread looks up env keys case-insensitively, but Workers don't.
  return env[name] || Object.entries(env).find(([key, value]) => value && key.toUpperCase() === name)?.[1];
}

export function commandPaths(command: string, env = process.env, platform = process.platform): string[] {
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  if (path.isAbsolute(command)) return [command];
  if (!/^[a-z0-9_.+-]+$/i.test(command)) return [];
  const searchPath = windows ? windowsEnv(env, "PATH") : env.PATH;
  const directories = (searchPath ?? "").split(path.delimiter)
    .map(dir => windows ? dir.trim().replace(/^"(.*)"$/, "$1") : dir);
  const suffixes = windows ? [".exe", ".cmd", ".bat"] : [""];
  return directories.filter(Boolean).flatMap(dir => suffixes.map(suffix => path.join(dir, command + suffix)));
}

async function available(command: string): Promise<boolean> {
  for (const path of commandPaths(command)) if (await executable(path)) return true;
  return false;
}

export function windowsShortcutPaths(names: string[], env = process.env): string[] {
  return ["APPDATA", "PROGRAMDATA"].flatMap(key => {
    const dir = windowsEnv(env, key);
    if (!dir || !win32.isAbsolute(dir)) return [];
    const programs = win32.join(dir, "Microsoft", "Windows", "Start Menu", "Programs");
    return names.flatMap(name => [
      win32.join(programs, name + ".lnk"),
      win32.join(programs, name, name + ".lnk"),
    ]);
  });
}

async function desktopInstalled(names: string[], shortcuts: string[]): Promise<boolean> {
  if (process.platform === "win32") {
    const installed = await Promise.all(windowsShortcutPaths(shortcuts).map(executable));
    return installed.some(Boolean);
  }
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

export function windowsProcessNames(csv: string): Set<string> {
  const names = new Set<string>();
  for (const line of csv.split(/\r?\n/)) {
    const image = /^\s*"([^"]+)",/.exec(line)?.[1];
    if (image) names.add(win32.basename(image).toLowerCase().replace(/\.exe$/, ""));
  }
  return names;
}

async function localProcessNames(): Promise<Set<string>> {
  try {
    if (process.platform === "win32") {
      const root = windowsEnv(process.env, "SYSTEMROOT") ?? windowsEnv(process.env, "WINDIR");
      if (!root || !win32.isAbsolute(root)) return new Set();
      const { stdout } = await run(win32.join(root, "System32", "tasklist.exe"), ["/FO", "CSV", "/NH"], {
        timeout: 2500, maxBuffer: 512 * 1024, windowsHide: true,
      });
      return windowsProcessNames(stdout);
    }
    if (!process.getuid) return new Set();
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
  const checks = await Promise.all(toolFamilies.map(async ({ id, commands, processes, launchers, shortcuts }) => {
    const commandChecks = await Promise.all(commands.map(available));
    const surfaces = new Set<string>();
    // Codex.exe and Claude.exe can be desktop or CLI processes on Windows.
    const ambiguousProcess = process.platform === "win32" && (id === "codex" || id === "claude");
    for (const [index, command] of commands.entries()) if (commandChecks[index] || (!ambiguousProcess && names.has(command))) {
      surfaces.add(id === 'gemini' ? command === 'agy' ? 'Antigravity CLI' : command === 'gemini' ? 'Gemini CLI' : 'Antigravity 桌面端' : 'CLI');
    }
    if (processes.some(name => !commands.includes(name) && names.has(name)) || await desktopInstalled(launchers, shortcuts)) surfaces.add(id === 'gemini' ? 'Antigravity 桌面端' : '桌面端');
    const present = surfaces.size > 0 || processes.some(name => names.has(name));
    return { id, surfaces: [...surfaces], present };
  }));
  const tools = new Map(checks.filter(({ present }) => present).map(({ id, surfaces }) => [id, surfaces]));
  cached = { checkedAt: Date.now(), tools };
  return tools;
}
