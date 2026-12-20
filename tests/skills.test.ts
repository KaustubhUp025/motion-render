// Two skills on one CLI: motion-render (a plain explainer in one pass) and motion-render-rich
// (beat-synced). Each is an Agent Skill that an installer may put anywhere on its own, so neither
// reaches into the other's folder: rich finds motion-render's guides with `motion-render docs`.
// Both guides point into each other's sections and into html-film.md by name, so a renamed section
// or command would leave them pointing at nothing.
import { describe, expect, it } from "vitest";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { tempDir } from "./helpers.ts";

const ROOT = join(import.meta.dirname, "..");
const SKILLS = join(ROOT, "skills");
const PLAIN = readFileSync(join(SKILLS, "motion-render", "SKILL.md"), "utf8");
const RICH = readFileSync(join(SKILLS, "motion-render-rich", "SKILL.md"), "utf8");
const FILM = readFileSync(join(SKILLS, "motion-render", "references", "html-film.md"), "utf8");
const CLI = join(SKILLS, "motion-render", "scripts", "cli.ts");
// Every folder of skills/ with a SKILL.md: what the skills CLI offers to install.
const ALL = readdirSync(SKILLS).filter((d) => existsSync(join(SKILLS, d, "SKILL.md")));

// Headings, and the bold labels that open a paragraph (**語りの決まり:**), which the guides also name.
const headings = (md: string): string[] => [
  ...[...md.matchAll(/^#+ (.+)$/gm)].map((m) => m[1]!.trim()),
  ...[...md.matchAll(/^\*\*([^*]+?):?\*\*/gm)].map((m) => m[1]!.trim()),
];

// 「0. 準備」 names the heading "0. 準備（毎回、最初に確かめる）" too.
const hasSection = (md: string, name: string): boolean =>
  headings(md).some((h) => h === name || h.startsWith(`${name}（`));

// The 「…」 names on the lines of `md` that mention `marker`.
function sectionsNamed(md: string, marker: string): string[] {
  return md
    .split("\n")
    .filter((line) => line.includes(marker))
    .flatMap((line) => [...line.matchAll(/「([^」]+)」/g)].map((m) => m[1]!));
}

const missing = (md: string, names: string[]): string[] => names.filter((n) => !hasSection(md, n));

interface Frontmatter {
  fields: Record<string, string>; // top-level keys; a map's own line has an empty value
  maps: Record<string, Record<string, string>>; // the indented "key: value" lines under a key
}

const unquote = (v: string): string => v.replace(/^"(.*)"$/, "$1");

// The flat YAML the skills use: top-level "key: value", and one level of "  key: value" maps.
function frontmatter(md: string): Frontmatter {
  const block = /^---\n([\s\S]*?)\n---/.exec(md)?.[1] ?? "";
  const fm: Frontmatter = { fields: {}, maps: {} };
  let last = "";
  for (const line of block.split("\n")) {
    const at = line.indexOf(":");
    const key = line.slice(0, at).trim(),
      value = unquote(line.slice(at + 1).trim());
    if (/^\s/.test(line)) (fm.maps[last] ??= {})[key] = value;
    else fm.fields[(last = key)] = value;
  }
  return fm;
}

const usage = (): string => execFileSync(process.execPath, [CLI, "--help"], { encoding: "utf8" });
const packageVersion = (file: string): string =>
  JSON.parse(readFileSync(join(ROOT, file), "utf8")).version;

describe("the two skills", () => {
  it("are named after their folders, so the plugin offers /motion-render and /motion-render:motion-render-rich", () => {
    expect(ALL.sort()).toEqual(["motion-render", "motion-render-rich"]);
    expect(frontmatter(PLAIN).fields.name).toBe("motion-render");
    expect(frontmatter(RICH).fields.name).toBe("motion-render-rich");
  });

  it("each send the other's requests to the other", () => {
    expect(frontmatter(PLAIN).fields.description).toMatch(/motion-render-rich スキルを使う/);
    expect(frontmatter(RICH).fields.description).toMatch(/motion-render スキルを使う/);
  });

  it("point only at sections that exist in html-film.md", () => {
    const names = [...sectionsNamed(PLAIN, "html-film.md"), ...sectionsNamed(RICH, "html-film.md")];
    expect(names.length).toBeGreaterThan(5);
    expect(missing(FILM, names)).toEqual([]);
  });

  it("point only at sections that exist in each other", () => {
    const fromRich = sectionsNamed(RICH, "<base>/SKILL.md");
    expect(fromRich).toContain("0. 準備");
    expect(missing(PLAIN, fromRich)).toEqual([]);
    expect(missing(PLAIN, sectionsNamed(RICH, "motion-render スキルの"))).toEqual([]);
    expect(missing(RICH, sectionsNamed(FILM, "motion-render-rich スキルの"))).toEqual([]);
  });

  it("point only at their own sections when they say 下の", () => {
    for (const md of [PLAIN, RICH]) {
      const names = [...md.matchAll(/下の「([^」]+)」/g)].map((m) => m[1]!);
      expect(missing(md, names)).toEqual([]);
    }
  });

  it("run only commands the CLI has", () => {
    const help = usage();
    for (const md of [PLAIN, RICH]) {
      const commands = new Set([...md.matchAll(/motion-render (\w+) </g)].map((m) => m[1]!));
      expect(commands.size).toBeGreaterThan(5);
      expect([...commands].filter((c) => !help.includes(`motion-render ${c} `))).toEqual([]);
    }
  });

  it("keep the beat-sync fields out of the plain script.json", () => {
    const shape = /```json\n([\s\S]*?)```/.exec(PLAIN)?.[1] ?? "";
    expect(shape).not.toMatch(/"bpm"|"section"|"score"/);
  });
});

describe("the Agent Skills format", () => {
  // The frontmatter keys the Agent Skills specification allows; skills-ref rejects any other.
  const ALLOWED = ["name", "description", "license", "compatibility", "metadata", "allowed-tools"];

  it.each(ALL)("%s has only the specification's keys, within their limits", (dir) => {
    const { fields, maps } = frontmatter(readFileSync(join(SKILLS, dir, "SKILL.md"), "utf8"));
    expect(Object.keys(fields).filter((k) => !ALLOWED.includes(k))).toEqual([]);
    expect(fields.name).toBe(dir);
    expect(fields.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(fields.name!.length).toBeLessThanOrEqual(64);
    expect(fields.description!.length).toBeGreaterThan(0);
    expect(fields.description!.length).toBeLessThanOrEqual(1024);
    expect((fields.compatibility ?? "").length).toBeLessThanOrEqual(500);
    // metadata is a map of strings, and nothing else is a map
    expect(Object.keys(maps).filter((k) => k !== "metadata")).toEqual([]);
    expect(fields.metadata ?? "").toBe("");
  });

  // The paths a guide names inside its own skill: relative Markdown links, and `<skill>/…`,
  // `references/…` and `scripts/…` in backquotes. motion-render-rich names motion-render's
  // references through <base> instead (below).
  function ownPaths(md: string): string[] {
    const links = [...md.matchAll(/\]\(([^)#]+)\)/g)].map((m) => m[1]!);
    const quoted = [...md.matchAll(/`(<skill>\/[^`]+|(?:references|scripts)\/[^`\s]+)`/g)].map(
      (m) => m[1]!.replace(/^<skill>\//, "")
    );
    return [...links, ...quoted].filter((p) => !/^[a-z]+:/.test(p));
  }

  it.each(ALL)("%s works copied on its own, with nothing outside its folder", (dir) => {
    const alone = join(tempDir(), dir);
    cpSync(join(SKILLS, dir), alone, { recursive: true });
    const md = readFileSync(join(alone, "SKILL.md"), "utf8");
    expect(md).not.toMatch(/Base directory|\.\.\//);
    const paths =
      dir === "motion-render"
        ? ownPaths(md)
        : ownPaths(md).filter((p) => !p.startsWith("references/"));
    expect(paths.filter((p) => !existsSync(join(alone, p)))).toEqual([]);
  });

  it("names, in motion-render-rich and html-film.md, only files that motion-render docs' folder has", () => {
    const base = execFileSync(process.execPath, [CLI, "docs"], { encoding: "utf8" }).trim();
    const named = [...`${RICH}\n${FILM}`.matchAll(/<base>\/([\w./-]+[\w])/g)].map((m) => m[1]!);
    expect(named).toContain("references/pipeline.md");
    expect(named.filter((p) => !existsSync(join(base, p)))).toEqual([]);
    // rich's references/… are <base>/references/… (its own folder has none)
    const quoted = [...RICH.matchAll(/(?<!<base>\/)`?references\/([\w.-]+\.md)/g)].map(
      (m) => m[1]!
    );
    expect(quoted.filter((f) => !existsSync(join(base, "references", f)))).toEqual([]);
  });

  it("gives motion-render-rich the version of the command it was written for", () => {
    const version = frontmatter(RICH).maps.metadata?.version;
    expect(version).toBe(packageVersion("skills/motion-render/package.json"));
    expect(version).toBe(packageVersion("package.json"));
    expect(version).toBe(packageVersion(".claude-plugin/plugin.json"));
  });
});

describe("the guides, for any agent harness", () => {
  // Every Markdown file of the skills: the SKILL.md files and motion-render's references.
  const guides = ALL.flatMap((dir) => {
    const refs = join(SKILLS, dir, "references");
    const files = existsSync(refs) ? readdirSync(refs).map((f) => join("references", f)) : [];
    return ["SKILL.md", ...files].map((f) => join(dir, f));
  });
  const read = (file: string): string => readFileSync(join(SKILLS, file), "utf8");

  // The lines that mention `word`, outside the sections whose heading (at any level above the
  // line) passes `allowed`.
  function linesOutside(md: string, word: string, allowed: (h: string) => boolean): string[] {
    const open: string[] = [];
    const hits: string[] = [];
    for (const line of md.split("\n")) {
      const h = /^(#+) (.+)$/.exec(line);
      if (h) {
        open.length = h[1]!.length - 1;
        open[h[1]!.length - 1] = h[2]!.trim();
      } else if (line.includes(word) && !open.some((s) => s && allowed(s))) hits.push(line);
    }
    return hits;
  }

  it.each(guides)("%s names no tool or folder that only one harness has", (file) => {
    const md = read(file);
    for (const word of ["run_in_background", "Agent ツール", "scratchpad", "Base directory"])
      expect(md, word).not.toContain(word);
    expect(md).not.toMatch(/Claude ?[がは]/);
  });

  // Claude Code and its settings file belong to 「0. 準備」, the Claude-only sections, and
  // setup.md's section for Claude Code; the other harnesses get sections of their own there.
  it.each(guides)("%s speaks of Claude Code only where it sets Claude Code up", (file) => {
    const body = read(file).replace(/^---\n[\s\S]*?\n---\n/, "");
    const setup = (h: string): boolean =>
      h.startsWith("0. 準備") || h.endsWith("（Claude 専用）") || h === "Claude Code";
    for (const word of ["Claude Code", "~/.claude"])
      expect(linesOutside(body, word, setup), word).toEqual([]);
  });

  it("tells the agent what to do without subagents, background runs or images", () => {
    expect(hasSection(FILM, "サブエージェントが使えないとき")).toBe(true);
    expect(hasSection(FILM, "サブエージェントが使えないときの場面の書き方")).toBe(true);
    for (const md of [PLAIN, FILM])
      expect(md).toContain("静止画は目視していない（画像を読めない環境）");
    for (const md of [PLAIN, RICH]) expect(md).toMatch(/裏で動かせな/);
  });

  it("keeps the settings to give the user in setup.md, under a section per harness", () => {
    const setup = read(join("motion-render", "references", "setup.md"));
    expect(headings(setup)).toEqual(
      expect.arrayContaining(["共通", "ハーネス別の設定", "Claude Code", "Codex CLI"])
    );
    expect(PLAIN).toContain("`<skill>/references/setup.md`");
    expect(RICH).toContain("`<base>/references/setup.md`");
  });

  // The Codex rule that runs motion-render outside the sandbox is written out in three places for
  // three readers (the agent, and the two READMEs); a copy that drifts would leave one of them wrong.
  it("gives the same Codex rule in setup.md and both READMEs", () => {
    const rule = (file: string): string[] =>
      [
        ...readFileSync(join(ROOT, file), "utf8").matchAll(
          /```python\n(prefix_rule\([\s\S]*?\))\n```/g
        ),
      ].map((m) => m[1]!);
    const rules = ["skills/motion-render/references/setup.md", "README.md", "README.ja.md"].map(
      rule
    );
    for (const found of rules) expect(found).toHaveLength(1);
    expect(rules[0]![0]).toContain('pattern = ["motion-render"]');
    expect(rules[1]).toEqual(rules[0]);
    expect(rules[2]).toEqual(rules[0]);
  });

  // Deleting the one file named for uninstall must remove the permission, so no guide may
  // suggest putting the rule anywhere else.
  it("puts the Codex rule only in motion-render.rules", () => {
    for (const file of ["skills/motion-render/references/setup.md", "README.md", "README.ja.md"]) {
      const text = readFileSync(join(ROOT, file), "utf8");
      const paths = [...text.matchAll(/~\/\.codex\/rules\/[\w.-]+/g)].map((m) => m[0]);
      expect(paths.length, file).toBeGreaterThan(0);
      expect(new Set(paths), file).toEqual(new Set(["~/.codex/rules/motion-render.rules"]));
    }
  });
});

describe("the Claude Code plugin", () => {
  // /motion-render:rich, the name the plugin gave the rich skill before it was motion-render-rich.
  it("keeps /motion-render:rich as a command that hands its arguments to motion-render-rich", () => {
    const md = readFileSync(join(ROOT, "commands", "rich.md"), "utf8");
    const { fields } = frontmatter(md);
    expect(fields["disable-model-invocation"]).toBe("true");
    expect(fields["argument-hint"]).toBe(frontmatter(RICH).maps.metadata?.["argument-hint"]);
    const body = md.replace(/^---\n[\s\S]*?\n---\n/, "");
    expect(body).toMatch(/motion-render-rich スキル/);
    expect(body).toContain("$ARGUMENTS");
  });
});

describe("motion-render docs", () => {
  // The links `npm install -g <skill>` makes: lib/node_modules/motion-render -> <skill>, and
  // bin/motion-render -> lib/node_modules/motion-render/scripts/cli.ts.
  function globalLink(): string {
    const prefix = tempDir();
    mkdirSync(join(prefix, "lib", "node_modules"), { recursive: true });
    mkdirSync(join(prefix, "bin"));
    symlinkSync(
      join(SKILLS, "motion-render"),
      join(prefix, "lib", "node_modules", "motion-render")
    );
    const bin = join(prefix, "bin", "motion-render");
    symlinkSync(join("..", "lib", "node_modules", "motion-render", "scripts", "cli.ts"), bin);
    return bin;
  }

  it("prints only the real folder of the guides, one line, run directly or through the global link", () => {
    const real = realpathSync(join(SKILLS, "motion-render"));
    for (const cli of [CLI, globalLink()]) {
      const r = spawnSync(process.execPath, [cli, "docs"], { encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stderr).toBe("");
      expect(r.stdout).toBe(`${real}\n`);
      for (const file of ["SKILL.md", "references/html-film.md", "references/pipeline.md"])
        expect(existsSync(join(r.stdout.trim(), file)), file).toBe(true);
    }
  });

  // 1.7.0 shipped without docs: it answers --version with the same version as this one, so only
  // `docs` tells it apart (SKILL.md「0. 準備」1). An older command stands in for it here.
  const version = packageVersion("skills/motion-render/package.json");
  const skill = join(SKILLS, "motion-render");
  const real = realpathSync(skill);

  // A command of this version whose `docs` fails as 1.7.0's did (exit 2), or prints `elsewhere`.
  function olderCommand(elsewhere?: string): string {
    const dir = tempDir();
    const docs = elsewhere
      ? `console.log(${JSON.stringify(elsewhere)});`
      : `{ console.error("unknown command or wrong arguments"); process.exit(2); }`;
    const cli = join(dir, "motion-render");
    writeFileSync(
      cli,
      `#!/usr/bin/env node\n` +
        `if (process.argv[2] === "--version") console.log(${JSON.stringify(version)});\n` +
        `else if (process.argv[2] === "docs") ${docs}\n` +
        `else process.exit(2);\n`
    );
    chmodSync(cli, 0o755);
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "motion-render", version, bin: { "motion-render": "motion-render" } })
    );
    return dir;
  }

  // npm and the commands run asynchronously: a worker blocked in execFileSync for long misses
  // Vitest's own messages ("Timeout calling onTaskUpdate") on a busy CI runner.
  const run = promisify(execFile);

  // Step 2's `npm install -g "<skill>"`, into a prefix of its own.
  async function install(prefix: string, dir: string): Promise<void> {
    const args = ["install", "-g", "--prefix", prefix, "--offline", "--ignore-scripts"];
    await run("npm", [...args, "--no-audit", "--no-fund", dir]);
  }

  interface Ran {
    status: number;
    stdout: string;
    stderr: string;
  }

  // The bare `motion-render` the guides run: whichever the PATH finds first.
  async function bare(path: string[], arg: string): Promise<Ran> {
    const env = { ...process.env, PATH: [...path, process.env.PATH ?? ""].join(delimiter) };
    try {
      const { stdout, stderr } = await run("motion-render", [arg], { encoding: "utf8", env });
      return { status: 0, stdout, stderr };
    } catch (e: unknown) {
      // execFile rejects on a non-zero exit, with the exit code and the output on the error
      if (!(e instanceof Error && "code" in e && "stdout" in e && "stderr" in e)) throw e;
      const text = (v: unknown): string => (typeof v === "string" ? v : "");
      const status = typeof e.code === "number" ? e.code : -1;
      return { status, stdout: text(e.stdout), stderr: text(e.stderr) };
    }
  }

  it("replaces an older command of the same version in the same npm prefix, without --force", async () => {
    const prefix = tempDir();
    const bin = join(prefix, "bin");
    await install(prefix, olderCommand());
    expect((await bare([bin], "--version")).stdout.trim()).toBe(version);
    expect((await bare([bin], "docs")).status).toBe(2);

    await install(prefix, skill);
    expect((await bare([bin], "--version")).stdout.trim()).toBe(version);
    const docs = await bare([bin], "docs");
    expect(docs.status, docs.stderr).toBe(0);
    expect(docs.stdout).toBe(`${real}\n`);
  }, 60_000);

  it.each([
    ["whose docs fails", undefined],
    ["whose docs prints another folder", "/elsewhere/motion-render"],
  ])(
    "stays hidden behind an older command earlier on the PATH %s, until the PATH puts npm's bin first",
    async (_name, elsewhere) => {
      const old = olderCommand(elsewhere);
      const prefix = tempDir();
      await install(prefix, skill);
      const bin = join(prefix, "bin");

      // the older one first: the version matches, docs does not, so 「0. 準備」 has to stop here
      expect((await bare([old, bin], "--version")).stdout.trim()).toBe(version);
      const hidden = await bare([old, bin], "docs");
      if (elsewhere) expect(hidden.stdout).toBe(`${elsewhere}\n`);
      else expect(hidden.status).toBe(2);

      // after the user puts "$(npm prefix -g)/bin" first
      expect((await bare([bin, old], "--version")).stdout.trim()).toBe(version);
      const docs = await bare([bin, old], "docs");
      expect(docs.status, docs.stderr).toBe(0);
      expect(docs.stdout).toBe(`${real}\n`);
    },
    60_000
  );

  // The way out of a hidden command is the user's: the guides stop and say what to change.
  it("tells the agent to stop, not to go on, when docs fails or points elsewhere after reinstalling", () => {
    const prep = (md: string): string => /## 0\. 準備[\s\S]*?\n## /.exec(md)?.[0] ?? "";
    for (const md of [prep(PLAIN), prep(RICH)]) {
      expect(md).toMatch(/前後に何も付けない `motion-render/);
      expect(md).toMatch(/版が同じでも/);
      expect(md).toMatch(/先へ進まずに止まり/);
      expect(md).toContain("`command -v motion-render`");
      expect(md).toContain('`"$(npm prefix -g)/bin"`');
      expect(md).not.toMatch(/そのまま進めてよい|進んでよい/);
      // PATH=… before the command breaks the sandbox's prefix match, and export lasts one command
      expect(md).not.toMatch(/\bPATH=|export PATH/);
      expect(md).not.toMatch(/--force(?!` は使わない)/);
    }
    expect(prep(PLAIN)).toMatch(/`motion-render docs` が成功し、`<skill>` の実体パス/);
    expect(prep(PLAIN)).toContain('`npm install -g "<skill>"`');
    expect(prep(RICH)).toMatch(/motion-render スキルのフォルダ[\s\S]*?の\s*実体パス/);
  });
});
