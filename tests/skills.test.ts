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
} from "node:fs";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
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
      expect.arrayContaining(["共通", "ハーネス別の設定", "Claude Code"])
    );
    expect(PLAIN).toContain("`<skill>/references/setup.md`");
    expect(RICH).toContain("`<base>/references/setup.md`");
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
  // `docs` tells it apart (SKILL.md「0. 準備」1), and step 2 has to replace it without --force.
  it("is restored over an older command of the same version by the two lines of 「0. 準備」", () => {
    const prep = (md: string): string => /## 0\. 準備[\s\S]*?\n## /.exec(md)?.[0] ?? "";
    expect(prep(PLAIN)).toMatch(/`motion-render docs` が成功し、`<skill>` の実体パス/);
    expect(prep(PLAIN)).toMatch(/`docs` が失敗するか別のフォルダを出す[\s\S]*版が同じでも/);
    expect(prep(RICH)).toMatch(/同じ版を出しても入れ直す/);

    const version = packageVersion("skills/motion-render/package.json");
    const old = tempDir();
    writeFileSync(
      join(old, "package.json"),
      JSON.stringify({ name: "motion-render", version, bin: { "motion-render": "cli.mjs" } })
    );
    writeFileSync(
      join(old, "cli.mjs"),
      `if (process.argv[2] === "--version") console.log(${JSON.stringify(version)});\n` +
        `else { console.error("unknown command or wrong arguments"); process.exit(2); }\n`
    );
    const prefix = tempDir();
    const install = (dir: string): void => {
      execFileSync(
        "npm",
        [
          "install",
          "-g",
          "--prefix",
          prefix,
          "--offline",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
          dir,
        ],
        { stdio: "pipe" }
      );
    };
    const run = (arg: string) =>
      spawnSync(process.execPath, [join(prefix, "bin", "motion-render"), arg], {
        encoding: "utf8",
      });

    install(old);
    expect(run("--version").stdout.trim()).toBe(version);
    expect(run("docs").status).toBe(2);

    install(join(SKILLS, "motion-render"));
    expect(run("--version").stdout.trim()).toBe(version);
    const docs = run("docs");
    expect(docs.status, docs.stderr).toBe(0);
    expect(docs.stdout).toBe(`${realpathSync(join(SKILLS, "motion-render"))}\n`);
  }, 60_000);
});
