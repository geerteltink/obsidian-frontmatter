import { blake3 } from "@noble/hashes/blake3.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { Notice, Plugin, TAbstractFile, TFile, parseYaml } from "obsidian";

type FileChangeResult =
  | { status: "ok" }
  | { status: "error"; error: unknown }
  | { status: "ignored" };

const IGNORED_FOLDERS = [
  ".git",
  ".obsidian",
  "archive",
  "assets",
  "templates",
];

export default class FrontMatterPlugin extends Plugin {
  onload() {
    // As a part of Obsidian's vault initialization process, it will call create for every file.
    // We need to wait for the workspace to be ready first.
    // https://docs.obsidian.md/Plugins/Guides/Optimizing+plugin+load+time
    this.app.workspace.onLayoutReady(() => {
      this.registerEvents();
    });
  }

  registerEvents() {
    this.registerEvent(
      this.app.vault.on("create", (file: TAbstractFile) =>
        this.handleFileChange(file),
      ),
    );

    this.registerEvent(
      this.app.vault.on("modify", (file: TAbstractFile) =>
        this.handleFileChange(file),
      ),
    );
  }

  async handleFileChange(file: TAbstractFile): Promise<FileChangeResult> {
    if (!(file instanceof TFile) || ignoreFile(file)) {
      return { status: "ignored" };
    }

    try {
      const fileContent = await this.app.vault.cachedRead(file);
      const { yaml, body } = splitFrontMatter(fileContent);
      const trimmedBody = body.trim();
      if (trimmedBody.length === 0) {
        return { status: "ignored" };
      }

      const hash = hashContent(trimmedBody);
      if (yaml !== null && isFrontMatterUpToDate(parseYaml(yaml), hash)) {
        return { status: "ignored" };
      }

      await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
        const ctime = formatTimestamp(file.stat.ctime);
        const mtime = formatTimestamp(file.stat.mtime);

        if (!frontmatter["id"]) {
          frontmatter["id"] = crypto.randomUUID();
        }

        if (!frontmatter["created"]) {
          frontmatter["created"] = ctime;
        }

        if (!frontmatter["modified"]) {
          frontmatter["modified"] = mtime;
        }

        const existingHash = frontmatter["hash"];
        if (!isBlake3Hash(existingHash)) {
          frontmatter["hash"] = hash;
        } else if (existingHash !== hash) {
          frontmatter["hash"] = hash;
          frontmatter["modified"] = mtime;
        }
      });
    } catch (e: unknown) {
      if (isYamlParseError(e)) {
        const errorMessage = `Timestamp failed to update because of malformed frontmatter on this file: ${file.path} ${getErrorMessage(e)}`;
        new Notice(errorMessage, 4000);
        console.error(errorMessage);
      } else {
        console.error(`Failed to update frontmatter for ${file.path}`, e);
      }
      return {
        status: "error",
        error: e,
      };
    }

    return { status: "ok" };
  }
}

export function splitFrontMatter(content: string): {
  yaml: string | null;
  body: string;
} {
  const match = content.match(/^---\r?\n(?:([\s\S]*?)\r?\n)?---(?:\r?\n|$)/);
  if (!match) {
    return { yaml: null, body: content };
  }

  return {
    yaml: match[1] ?? "",
    body: content.slice(match[0].length),
  };
}

export function isFrontMatterUpToDate(parsed: unknown, hash: string): boolean {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return false;
  }

  const frontmatter = parsed as Record<string, unknown>;
  return (
    Boolean(frontmatter["id"]) &&
    frontmatter["hash"] === hash &&
    Boolean(frontmatter["created"]) &&
    Boolean(frontmatter["modified"])
  );
}

export function isYamlParseError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "YAMLParseError"
  );
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return String(error);
}

export function ignoreFile(file: TFile): boolean {
  const parentPath = file.parent?.path;
  return (
    file.extension !== "md" ||
    parentPath === "/" ||
    (parentPath !== undefined &&
      IGNORED_FOLDERS.some(
        (folder) => parentPath === folder || parentPath.startsWith(`${folder}/`),
      ))
  );
}

export function formatTimestamp(input: number): string {
  const date = new Date(input);
  const pad = (value: number) => (value < 10 ? `0${value}` : String(value));

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Returns `true` when `value` is a 64-character ASCII hex BLAKE3 digest.
 */
export function isBlake3Hash(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
}

export function hashContent(content: string): string {
  return bytesToHex(blake3(utf8ToBytes(content)));
}
