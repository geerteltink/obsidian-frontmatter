import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { App } from "obsidian";
import FrontMatterPlugin, {
  formatTimestamp,
  getErrorMessage,
  hashContent,
  ignoreFile,
  isBlake3Hash,
  isFrontMatterUpToDate,
  isYamlParseError,
  normalizeBody,
  splitFrontMatter,
} from "../main";
import {
  TAbstractFile,
  TFile,
  notices,
  resetNotices,
} from "./obsidian-mock";

type VaultHandler = (file: TAbstractFile) => unknown;

function createMockApp(options: {
  content: string;
  frontmatter?: Record<string, unknown>;
  cachedReadError?: Error;
  processFrontMatterError?: Error;
}) {
  const handlers: Record<string, VaultHandler[]> = {};
  let layoutReadyCallback: (() => void) | undefined;
  let processFrontMatterCalls = 0;
  const frontmatter: Record<string, unknown> = {
    ...(options.frontmatter ?? {}),
  };

  const app = {
    workspace: {
      onLayoutReady(cb: () => void) {
        layoutReadyCallback = cb;
      },
    },
    vault: {
      on(event: string, cb: VaultHandler) {
        handlers[event] = handlers[event] ?? [];
        handlers[event].push(cb);
        return { event, cb };
      },
      async cachedRead() {
        if (options.cachedReadError) {
          throw options.cachedReadError;
        }
        return options.content;
      },
    },
    fileManager: {
      async processFrontMatter(
        _file: TFile,
        cb: (fm: Record<string, unknown>) => void,
      ) {
        processFrontMatterCalls += 1;
        if (options.processFrontMatterError) {
          throw options.processFrontMatterError;
        }
        cb(frontmatter);
      },
    },
  };

  return {
    app: app as unknown as App,
    frontmatter,
    getProcessFrontMatterCalls: () => processFrontMatterCalls,
    getHandlers: (event: string) => handlers[event] ?? [],
    triggerLayoutReady: () => layoutReadyCallback?.(),
  };
}

function createPlugin(app: App): FrontMatterPlugin {
  return new (FrontMatterPlugin as unknown as new (
    app: App,
    manifest: unknown,
  ) => FrontMatterPlugin)(app, {});
}

describe("hashContent", () => {
  it("matches official BLAKE3 test vectors", () => {
    assert.equal(
      hashContent(""),
      "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262",
    );
    assert.equal(
      hashContent("hello"),
      "ea8f163db38682925e4491c5e58d4bb3506ef8c14eb78a86e908c5624a67200f",
    );
  });

  it("handles UTF-8 content deterministically with 64-char hex output", () => {
    const first = hashContent("café 🚀");
    const second = hashContent("café 🚀");
    assert.equal(first, second);
    assert.match(first, /^[0-9a-f]{64}$/);
  });
});

describe("isBlake3Hash", () => {
  it("matches 64-char ASCII hexadecimal BLAKE3 strings", () => {
    const digest = hashContent("hello");
    assert.equal(isBlake3Hash(digest), true);
    assert.equal(isBlake3Hash(digest.toUpperCase()), true);
  });

  it("rejects SHA-1 hashes, wrong lengths, non-hex strings, and non-strings", () => {
    assert.equal(isBlake3Hash("aaf4c61ddcc5e8a2dabede0f3b482cd9aea9434d"), false);
    assert.equal(isBlake3Hash("aaf4c61d"), false);
    assert.equal(isBlake3Hash("a".repeat(63)), false);
    assert.equal(isBlake3Hash("a".repeat(65)), false);
    assert.equal(isBlake3Hash("z".repeat(64)), false);
    assert.equal(isBlake3Hash(123), false);
    assert.equal(isBlake3Hash(undefined), false);
  });
});

describe("splitFrontMatter", () => {
  it("splits LF frontmatter and body", () => {
    const result = splitFrontMatter("---\ntitle: Test\n---\nHello world");
    assert.deepEqual(result, { yaml: "title: Test", body: "Hello world" });
  });

  it("splits CRLF frontmatter and body", () => {
    const result = splitFrontMatter("---\r\ntitle: Test\r\n---\r\nHello");
    assert.deepEqual(result, { yaml: "title: Test", body: "Hello" });
  });

  it("preserves frontmatter ending at EOF without a trailing newline", () => {
    const result = splitFrontMatter("---\ntitle: Test\n---");
    assert.deepEqual(result, { yaml: "title: Test", body: "" });
  });

  it("handles empty frontmatter blocks", () => {
    assert.deepEqual(splitFrontMatter("---\n---\nBody"), {
      yaml: "",
      body: "Body",
    });
    assert.deepEqual(splitFrontMatter("---\n\n---\nBody"), {
      yaml: "",
      body: "Body",
    });
  });

  it("returns null yaml when frontmatter is absent", () => {
    assert.deepEqual(splitFrontMatter("Just body"), {
      yaml: null,
      body: "Just body",
    });
    assert.deepEqual(splitFrontMatter("\uFEFFJust body"), {
      yaml: null,
      body: "Just body",
    });
  });

  it("strips a leading UTF-8 BOM and drops one newline after closing ---", () => {
    assert.deepEqual(splitFrontMatter("\uFEFF---\nid: 1\n---\n\n# Title\n"), {
      yaml: "id: 1",
      body: "# Title\n",
    });
    assert.deepEqual(splitFrontMatter("---\nid: 1\n---\n\n\n# Title\n"), {
      yaml: "id: 1",
      body: "\n# Title\n",
    });
    assert.deepEqual(splitFrontMatter("---\r\nid: 1\r\n---\r\n\r\n# Title\r\n"), {
      yaml: "id: 1",
      body: "# Title\r\n",
    });
  });

  it("throws when frontmatter has no closing delimiter", () => {
    assert.throws(
      () => splitFrontMatter("---\nid: 1\n"),
      /frontmatter has no closing delimiter/,
    );
    assert.throws(
      () => splitFrontMatter("---\nunclosed"),
      /frontmatter has no closing delimiter/,
    );
    assert.throws(
      () => splitFrontMatter("\uFEFF---\nid: 1\n"),
      /frontmatter has no closing delimiter/,
    );
  });
});

describe("normalizeBody", () => {
  it("converts CRLF to LF, strips trailing newlines, and appends a single trailing LF", () => {
    assert.equal(
      normalizeBody("# Title\r\nLine 1\r\n\r\n"),
      "# Title\nLine 1\n",
    );
    assert.equal(normalizeBody("# Title"), "# Title\n");
  });

  it("returns empty string for newline-only bodies", () => {
    assert.equal(normalizeBody("\n\n"), "");
    assert.equal(normalizeBody("\r\n\r\n"), "");
  });

  it("preserves leading newlines", () => {
    assert.equal(normalizeBody("\n# Title\n"), "\n# Title\n");
  });
});

describe("isFrontMatterUpToDate", () => {
  const hash = hashContent("hello");

  it("returns true when all required fields are present and hash matches", () => {
    assert.equal(
      isFrontMatterUpToDate(
        {
          id: "custom-id-123",
          hash,
          created: "2026-01-01T10:00",
          modified: "2026-01-02T11:00",
        },
        hash,
      ),
      true,
    );
  });

  it("returns false when hash differs or any required field is missing", () => {
    const base = {
      id: "abc",
      hash,
      created: "2026-01-01T10:00",
      modified: "2026-01-02T11:00",
    };
    assert.equal(isFrontMatterUpToDate({ ...base, hash: "other" }, hash), false);
    assert.equal(isFrontMatterUpToDate({ ...base, id: "" }, hash), false);
    assert.equal(isFrontMatterUpToDate({ ...base, created: "" }, hash), false);
    assert.equal(isFrontMatterUpToDate({ ...base, modified: "" }, hash), false);
    assert.equal(
      isFrontMatterUpToDate({ ...base, updated: "2026-01-03T12:00" }, hash),
      false,
    );
    assert.equal(isFrontMatterUpToDate(null, hash), false);
    assert.equal(isFrontMatterUpToDate([], hash), false);
    assert.equal(isFrontMatterUpToDate("str", hash), false);
  });
});

describe("ignoreFile", () => {
  it("ignores non-markdown files and root-level notes", () => {
    assert.equal(ignoreFile(new TFile("notes/image.png") as never), true);
    assert.equal(ignoreFile(new TFile("root.md") as never), true);
  });

  it("ignores excluded folders and their subfolders", () => {
    for (const path of [
      ".git/note.md",
      ".obsidian/note.md",
      ".obsidian/plugins/note.md",
      "archive/note.md",
      "archive/2026/note.md",
      "assets/note.md",
      "templates/daily.md",
    ]) {
      assert.equal(ignoreFile(new TFile(path) as never), true, path);
    }
  });

  it("does not ignore folders that only share a prefix", () => {
    for (const path of [
      ".github/note.md",
      "archives/note.md",
      "archive-notes/note.md",
      "assets-raw/note.md",
      "templates-old/note.md",
      "notes/hello.md",
    ]) {
      assert.equal(ignoreFile(new TFile(path) as never), false, path);
    }
  });
});

describe("formatTimestamp", () => {
  it("formats local time as YYYY-MM-DDTHH:mm with zero-padding", () => {
    const timestamp = new Date(2026, 0, 5, 7, 9).getTime();
    assert.equal(formatTimestamp(timestamp), "2026-01-05T07:09");
  });
});

describe("error helpers", () => {
  it("detects YAMLParseError on Error instances and plain objects", () => {
    const err = new Error("bad yaml");
    err.name = "YAMLParseError";
    assert.equal(isYamlParseError(err), true);
    assert.equal(isYamlParseError({ name: "YAMLParseError" }), true);
    assert.equal(isYamlParseError(new Error("other")), false);
    assert.equal(isYamlParseError(null), false);
  });

  it("extracts messages from Error instances, objects, and primitives", () => {
    assert.equal(getErrorMessage(new Error("boom")), "boom");
    assert.equal(getErrorMessage({ message: "plain" }), "plain");
    assert.equal(getErrorMessage("raw"), "raw");
  });
});

describe("FrontMatterPlugin", () => {
  beforeEach(() => {
    resetNotices();
  });

  it("waits for onLayoutReady before registering vault listeners", () => {
    const mock = createMockApp({ content: "" });
    const plugin = createPlugin(mock.app);

    plugin.onload();
    assert.equal(mock.getHandlers("create").length, 0);
    assert.equal(mock.getHandlers("modify").length, 0);

    mock.triggerLayoutReady();
    assert.equal(mock.getHandlers("create").length, 1);
    assert.equal(mock.getHandlers("modify").length, 1);
  });

  it("ignores non-TFile items and excluded files", async () => {
    const mock = createMockApp({ content: "hello" });
    const plugin = createPlugin(mock.app);

    assert.deepEqual(
      await plugin.handleFileChange(new TAbstractFile("notes") as never),
      { status: "ignored" },
    );
    assert.deepEqual(
      await plugin.handleFileChange(new TFile("archive/old.md") as never),
      { status: "ignored" },
    );
    assert.equal(mock.getProcessFrontMatterCalls(), 0);
  });

  it("ignores empty and whitespace-only note bodies", async () => {
    const mock = createMockApp({ content: "---\ntitle: Empty\n---\n  \n\t\n" });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/empty.md") as never,
    );
    assert.deepEqual(result, { status: "ignored" });
    assert.equal(mock.getProcessFrontMatterCalls(), 0);
  });

  it("adds id, hash, created, and modified to a note without frontmatter", async () => {
    const ctime = new Date(2026, 2, 10, 8, 5).getTime();
    const mtime = new Date(2026, 2, 11, 14, 30).getTime();
    const mock = createMockApp({ content: "Hello world" });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/new.md", { ctime, mtime }) as never,
    );

    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.getProcessFrontMatterCalls(), 1);
    assert.match(String(mock.frontmatter["id"]), /^[0-9a-f-]{36}$/);
    assert.equal(mock.frontmatter["hash"], hashContent("Hello world\n"));
    assert.equal(mock.frontmatter["created"], "2026-03-10T08:05");
    assert.equal(mock.frontmatter["modified"], "2026-03-11T14:30");
  });

  it("skips updates when frontmatter is already up to date (even with non-v4 id)", async () => {
    const hash = hashContent("Hello world\n");
    const mock = createMockApp({
      content: [
        "---",
        "id: custom-id-1",
        `hash: ${hash}`,
        "created: 2026-01-01T10:00",
        "modified: 2026-01-02T11:00",
        "---",
        "Hello world",
      ].join("\n"),
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/up-to-date.md") as never,
    );
    assert.deepEqual(result, { status: "ignored" });
    assert.equal(mock.getProcessFrontMatterCalls(), 0);
  });

  it("does not skip when hash only appears in another field", async () => {
    const hash = hashContent("Hello world\n");
    const mock = createMockApp({
      content: [
        "---",
        "id: custom-id-1",
        `other_hash: ${hash}`,
        "created: 2026-01-01T10:00",
        "modified: 2026-01-02T11:00",
        "---",
        "Hello world",
      ].join("\n"),
      frontmatter: {
        id: "custom-id-1",
        other_hash: hash,
        created: "2026-01-01T10:00",
        modified: "2026-01-02T11:00",
      },
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/other-field.md") as never,
    );
    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.frontmatter["hash"], hash);
  });

  it("backfills missing timestamps even if id and hash already match", async () => {
    const hash = hashContent("Hello world\n");
    const ctime = new Date(2026, 4, 1, 9, 0).getTime();
    const mtime = new Date(2026, 4, 2, 10, 0).getTime();
    const mock = createMockApp({
      content: ["---", "id: custom-id-1", `hash: ${hash}`, "---", "Hello world"].join(
        "\n",
      ),
      frontmatter: {
        id: "custom-id-1",
        hash,
      },
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/missing-ts.md", { ctime, mtime }) as never,
    );
    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.frontmatter["created"], "2026-05-01T09:00");
    assert.equal(mock.frontmatter["modified"], "2026-05-02T10:00");
  });

  it("adds BLAKE3 hash without updating modified when hash is missing", async () => {
    const newHash = hashContent("Hello world\n");
    const mtime = new Date(2026, 6, 15, 16, 45).getTime();
    const mock = createMockApp({
      content: [
        "---",
        "id: custom-id-1",
        "created: 2026-01-01T10:00",
        "modified: 2026-01-02T11:00",
        "---",
        "Hello world",
      ].join("\n"),
      frontmatter: {
        id: "custom-id-1",
        created: "2026-01-01T10:00",
        modified: "2026-01-02T11:00",
      },
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/no-hash.md", { ctime: 0, mtime }) as never,
    );
    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.frontmatter["hash"], newHash);
    assert.equal(mock.frontmatter["modified"], "2026-01-02T11:00");
  });

  it("migrates a SHA-1 hash to BLAKE3 without updating modified", async () => {
    const sha1Hash = "0a4d55a8d778e5022fab701977c5d840bbc486d0";
    const blake3Hash = hashContent("Hello world\n");
    const mtime = new Date(2026, 6, 15, 16, 45).getTime();
    const mock = createMockApp({
      content: [
        "---",
        "id: custom-id-1",
        `hash: ${sha1Hash}`,
        "created: 2026-01-01T10:00",
        "modified: 2026-01-02T11:00",
        "---",
        "Hello world",
      ].join("\n"),
      frontmatter: {
        id: "custom-id-1",
        hash: sha1Hash,
        created: "2026-01-01T10:00",
        modified: "2026-01-02T11:00",
      },
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/sha1.md", { ctime: 0, mtime }) as never,
    );
    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.frontmatter["hash"], blake3Hash);
    assert.equal(mock.frontmatter["modified"], "2026-01-02T11:00");
  });

  it("lowercases a matching uppercase BLAKE3 hash without updating modified", async () => {
    const hash = hashContent("Hello world\n");
    const upperHash = hash.toUpperCase();
    const mtime = new Date(2026, 6, 15, 16, 45).getTime();
    const mock = createMockApp({
      content: [
        "---",
        "id: custom-id-1",
        `hash: ${upperHash}`,
        "created: 2026-01-01T10:00",
        "modified: 2026-01-02T11:00",
        "---",
        "Hello world",
      ].join("\n"),
      frontmatter: {
        id: "custom-id-1",
        hash: upperHash,
        created: "2026-01-01T10:00",
        modified: "2026-01-02T11:00",
      },
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/upper-hash.md", { ctime: 0, mtime }) as never,
    );
    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.frontmatter["hash"], hash);
    assert.equal(mock.frontmatter["modified"], "2026-01-02T11:00");
  });

  it("moves updated to modified and deletes updated when modified is missing", async () => {
    const hash = hashContent("Hello world\n");
    const mtime = new Date(2026, 6, 15, 16, 45).getTime();
    const mock = createMockApp({
      content: [
        "---",
        "id: custom-id-1",
        `hash: ${hash}`,
        "created: 2026-01-01T10:00",
        "updated: 2026-01-03T12:00",
        "---",
        "Hello world",
      ].join("\n"),
      frontmatter: {
        id: "custom-id-1",
        hash,
        created: "2026-01-01T10:00",
        updated: "2026-01-03T12:00",
      },
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/updated-only.md", { ctime: 0, mtime }) as never,
    );
    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.frontmatter["modified"], "2026-01-03T12:00");
    assert.equal("updated" in mock.frontmatter, false);
  });

  it("deletes leftover updated without overwriting existing modified", async () => {
    const hash = hashContent("Hello world\n");
    const mtime = new Date(2026, 6, 15, 16, 45).getTime();
    const mock = createMockApp({
      content: [
        "---",
        "id: custom-id-1",
        `hash: ${hash}`,
        "created: 2026-01-01T10:00",
        "modified: 2026-01-02T11:00",
        "updated: 2026-01-03T12:00",
        "---",
        "Hello world",
      ].join("\n"),
      frontmatter: {
        id: "custom-id-1",
        hash,
        created: "2026-01-01T10:00",
        modified: "2026-01-02T11:00",
        updated: "2026-01-03T12:00",
      },
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/both-ts.md", { ctime: 0, mtime }) as never,
    );
    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.frontmatter["modified"], "2026-01-02T11:00");
    assert.equal("updated" in mock.frontmatter, false);
  });

  it("updates hash and modified when body content changes", async () => {
    const oldHash = hashContent("Old content\n");
    const newHash = hashContent("New content\n");
    const mtime = new Date(2026, 6, 15, 16, 45).getTime();
    const mock = createMockApp({
      content: [
        "---",
        "id: custom-id-1",
        `hash: ${oldHash}`,
        "created: 2026-01-01T10:00",
        "modified: 2026-01-02T11:00",
        "---",
        "New content",
      ].join("\n"),
      frontmatter: {
        id: "custom-id-1",
        hash: oldHash,
        created: "2026-01-01T10:00",
        modified: "2026-01-02T11:00",
      },
    });
    const plugin = createPlugin(mock.app);

    const result = await plugin.handleFileChange(
      new TFile("notes/changed.md", { ctime: 0, mtime }) as never,
    );
    assert.deepEqual(result, { status: "ok" });
    assert.equal(mock.frontmatter["id"], "custom-id-1");
    assert.equal(mock.frontmatter["created"], "2026-01-01T10:00");
    assert.equal(mock.frontmatter["hash"], newHash);
    assert.equal(mock.frontmatter["modified"], "2026-07-15T16:45");
  });

  it("returns error without calling processFrontMatter on unclosed frontmatter", async () => {
    const mock = createMockApp({
      content: "---\nid: 1\n",
    });
    const plugin = createPlugin(mock.app);
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
      const result = await plugin.handleFileChange(
        new TFile("notes/unclosed.md") as never,
      );
      assert.equal(result.status, "error");
      assert.equal(mock.getProcessFrontMatterCalls(), 0);
      assert.equal(notices.length, 0);
    } finally {
      console.error = originalConsoleError;
    }
  });

  it("shows a Notice and returns error on malformed YAML", async () => {
    const mock = createMockApp({
      content: "---\ntitle: \"unterminated\n---\nHello",
    });
    const plugin = createPlugin(mock.app);
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
      const result = await plugin.handleFileChange(
        new TFile("notes/bad-yaml.md") as never,
      );
      assert.equal(result.status, "error");
      assert.equal(notices.length, 1);
      assert.match(
        notices[0].message,
        /malformed frontmatter on this file: notes\/bad-yaml\.md/,
      );
      assert.equal(notices[0].timeout, 4000);
    } finally {
      console.error = originalConsoleError;
    }
  });

  it("returns error instead of ok on non-YAML processFrontMatter failures", async () => {
    const boom = new Error("disk full");
    const mock = createMockApp({
      content: "Hello",
      processFrontMatterError: boom,
    });
    const plugin = createPlugin(mock.app);
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
      const result = await plugin.handleFileChange(
        new TFile("notes/fail.md") as never,
      );
      assert.deepEqual(result, { status: "error", error: boom });
      assert.equal(notices.length, 0);
    } finally {
      console.error = originalConsoleError;
    }
  });

  it("returns error when cachedRead throws", async () => {
    const readError = new Error("ENOENT");
    const mock = createMockApp({
      content: "",
      cachedReadError: readError,
    });
    const plugin = createPlugin(mock.app);
    const originalConsoleError = console.error;
    console.error = () => {};

    try {
      const result = await plugin.handleFileChange(
        new TFile("notes/deleted.md") as never,
      );
      assert.deepEqual(result, { status: "error", error: readError });
    } finally {
      console.error = originalConsoleError;
    }
  });
});
