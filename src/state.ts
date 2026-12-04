/**
 * Small persistent state (JSON, atomic rename):
 *  - channels bound at runtime with `!bind`
 *  - per-binding pointers: Slack channel to post into + pi session file to resume
 *  - per-binding extra system prompts set with `!prompt` (text in `prompts/<key>.md`)
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Logger } from "./log.ts";

export interface SessionPointer {
  /** Slack channel the binding posts into (DM channel for DM bindings). */
  channelId: string;
  /** Last known pi session file; resumed with `--session` on (re)start. */
  sessionFile?: string;
  updatedAt: string;
}

export interface DynamicBinding {
  cwd: string;
  boundBy: string;
  boundAt: string;
}

/**
 * Extra system prompt for one binding, set with `!prompt`. The text lives in
 * `bindingPromptFile(key)`, not here, so pi gets a path in argv (argv is world-readable).
 */
export interface BindingPrompt {
  setBy: string;
  setAt: string;
}

interface StateFile {
  version: 1;
  channels: Record<string, DynamicBinding>;
  sessions: Record<string, SessionPointer>;
  /** Keyed like `sessions`: the binding key (`dm:<userId>` / `ch:<channelId>`). */
  bindingPrompts: Record<string, BindingPrompt>;
}

/** File name for a binding key: `ch:C123` → `ch_C123.md`. Never contains `/` or `..`. */
export function bindingPromptFileName(key: string): string {
  return `${key.replace(/[^A-Za-z0-9_-]/g, "_")}.md`;
}

export class StateStore {
  readonly path: string;
  private readonly promptDir: string;
  private data: StateFile;
  private readonly log: Logger;

  constructor(stateDir: string, log: Logger) {
    this.path = join(stateDir, "state.json");
    this.promptDir = join(stateDir, "prompts");
    this.log = log;
    this.data = this.read();
  }

  private read(): StateFile {
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<StateFile>;
      return { version: 1, channels: parsed.channels ?? {}, sessions: parsed.sessions ?? {}, bindingPrompts: parsed.bindingPrompts ?? {} };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") this.log.warn("could not read state, starting empty", { path: this.path, error: e });
      return { version: 1, channels: {}, sessions: {}, bindingPrompts: {} };
    }
  }

  private write(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  get channels(): Readonly<Record<string, DynamicBinding>> {
    return this.data.channels;
  }

  get sessions(): Readonly<Record<string, SessionPointer>> {
    return this.data.sessions;
  }

  get bindingPrompts(): Readonly<Record<string, BindingPrompt>> {
    return this.data.bindingPrompts;
  }

  /** Path of the binding's extra system prompt, or undefined when none is set. */
  bindingPromptFile(key: string): string | undefined {
    if (!this.data.bindingPrompts[key]) return undefined;
    const file = join(this.promptDir, bindingPromptFileName(key));
    return existsSync(file) ? file : undefined;
  }

  /** Current extra system prompt text for the binding, or undefined. */
  bindingPromptText(key: string): string | undefined {
    const file = this.bindingPromptFile(key);
    return file ? readFileSync(file, "utf8") : undefined;
  }

  /** Write the binding's extra system prompt (mode 0600) and record it; returns the file path. */
  setBindingPrompt(key: string, text: string, userId: string): string {
    mkdirSync(this.promptDir, { recursive: true, mode: 0o700 });
    const file = join(this.promptDir, bindingPromptFileName(key));
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, file);
    this.data.bindingPrompts[key] = { setBy: userId, setAt: new Date().toISOString() };
    this.write();
    return file;
  }

  /** Remove the binding's extra system prompt. Returns false when none was set. */
  clearBindingPrompt(key: string): boolean {
    const had = this.data.bindingPrompts[key] !== undefined;
    rmSync(join(this.promptDir, bindingPromptFileName(key)), { force: true });
    if (had) {
      delete this.data.bindingPrompts[key];
      this.write();
    }
    return had;
  }

  bindChannel(channelId: string, cwd: string, userId: string): void {
    this.data.channels[channelId] = { cwd, boundBy: userId, boundAt: new Date().toISOString() };
    this.write();
  }

  unbindChannel(channelId: string, sessionKey: string): void {
    delete this.data.channels[channelId];
    delete this.data.sessions[sessionKey];
    this.write();
  }

  setSession(key: string, patch: Partial<Omit<SessionPointer, "updatedAt">> & { channelId: string }): void {
    const prev = this.data.sessions[key];
    const next: SessionPointer = { ...prev, ...patch, updatedAt: new Date().toISOString() };
    if (prev && prev.channelId === next.channelId && prev.sessionFile === next.sessionFile) return;
    this.data.sessions[key] = next;
    this.write();
  }
}
