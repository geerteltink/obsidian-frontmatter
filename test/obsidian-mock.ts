export const notices: { message: string; timeout?: number }[] = [];

export function resetNotices(): void {
  notices.length = 0;
}

export class Notice {
  constructor(message: string, timeout?: number) {
    notices.push({ message, timeout });
  }
}

export class TAbstractFile {
  path: string;
  parent: { path: string } | null;

  constructor(path: string) {
    this.path = path;
    const lastSlash = path.lastIndexOf("/");
    this.parent = {
      path: lastSlash === -1 ? "/" : path.slice(0, lastSlash) || "/",
    };
  }
}

export class TFile extends TAbstractFile {
  extension: string;
  stat: { ctime: number; mtime: number; size: number };

  constructor(
    path: string,
    stat: { ctime: number; mtime: number; size?: number } = {
      ctime: 0,
      mtime: 0,
      size: 0,
    },
  ) {
    super(path);
    const dot = path.lastIndexOf(".");
    this.extension = dot === -1 ? "" : path.slice(dot + 1).toLowerCase();
    this.stat = { ctime: stat.ctime, mtime: stat.mtime, size: stat.size ?? 0 };
  }
}

export class Plugin {
  app: unknown;
  protected registeredEvents: unknown[] = [];

  constructor(app: unknown) {
    this.app = app;
  }

  registerEvent(eventRef: unknown): void {
    this.registeredEvents.push(eventRef);
  }
}

export function parseYaml(yaml: string): Record<string, unknown> | null {
  const trimmed = yaml.trim();
  if (trimmed === "") {
    return null;
  }

  const result: Record<string, unknown> = {};
  for (const rawLine of yaml.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#")) {
      continue;
    }

    const colonIndex = line.indexOf(":");
    if (colonIndex === -1) {
      const error = new Error(`Invalid YAML line: ${rawLine}`);
      error.name = "YAMLParseError";
      throw error;
    }

    const key = line.slice(0, colonIndex).trim();
    let value = line.slice(colonIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else if (
      (value.startsWith('"') && !value.endsWith('"')) ||
      (value.startsWith("'") && !value.endsWith("'"))
    ) {
      const error = new Error(`Unterminated quote in YAML line: ${rawLine}`);
      error.name = "YAMLParseError";
      throw error;
    }

    result[key] = value;
  }

  return result;
}
