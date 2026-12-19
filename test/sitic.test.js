import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  configureMarkdown,
  deepMerge,
  loadCollections,
} from "../src/common.js";
import { copyPagesToSite } from "../src/build.js";

// Every build test runs inside a throwaway sandbox: the bug under test is
// a recursive delete of the output path, so no case may point outside it.
const makeSite = async () => {
  const root = await mkdtemp(join(tmpdir(), "sitic-test-"));
  const pagesPath = join(root, "pages");
  const resourcesPath = join(root, "sitic");
  await mkdir(pagesPath, { recursive: true });
  await mkdir(resourcesPath, { recursive: true });
  await writeFile(join(pagesPath, "keep.md"), "---\ntitle: Keep\n---\nkeep\n");
  await writeFile(join(resourcesPath, "data.yaml"), "title: x\n");
  return { root, pagesPath, resourcesPath };
};

const guardCases = [
  ["output is the pages folder", (site) => site.pagesPath],
  ["output is a parent of the pages folder", (site) => site.root],
  ["output is inside the pages folder", (site) => join(site.pagesPath, "_site")],
  ["output is the resources folder", (site) => site.resourcesPath],
];

for (const [name, outputOf] of guardCases) {
  test(`build refuses when ${name}`, async () => {
    const site = await makeSite();
    await assert.rejects(
      copyPagesToSite({ ...site, outputPath: outputOf(site) }),
      /refusing to delete/i
    );
    assert.match(await readFile(join(site.pagesPath, "keep.md"), "utf8"), /keep/);
  });
}

test("build refuses when output is the current folder", async () => {
  const site = await makeSite();
  const cwd = process.cwd();
  process.chdir(site.root);
  try {
    await assert.rejects(
      copyPagesToSite({
        resourcesPath: "./sitic",
        pagesPath: "./pages",
        outputPath: ".",
      }),
      /refusing to delete/i
    );
  } finally {
    process.chdir(cwd);
  }
  assert.match(await readFile(join(site.pagesPath, "keep.md"), "utf8"), /keep/);
});

test("build refuses when output is a symlink to the pages folder", async () => {
  const site = await makeSite();
  const link = join(site.root, "link");
  await symlink(site.pagesPath, link);
  await assert.rejects(
    copyPagesToSite({ ...site, outputPath: link }),
    /refusing to delete/i
  );
  assert.match(await readFile(join(site.pagesPath, "keep.md"), "utf8"), /keep/);
});

test("a failed build rejects instead of resolving", async () => {
  const site = await makeSite();
  await assert.rejects(
    copyPagesToSite({
      resourcesPath: site.resourcesPath,
      pagesPath: join(site.root, "missing-pages"),
      outputPath: join(site.root, "_site"),
    })
  );
});

test("a normal build still copies pages to a sibling output folder", async () => {
  const site = await makeSite();
  await writeFile(join(site.pagesPath, "hello.txt"), "hello\n");
  const outputPath = join(site.root, "_site");
  await copyPagesToSite({ ...site, outputPath });
  assert.equal(await readFile(join(outputPath, "hello.txt"), "utf8"), "hello\n");
});

test("a --- block in the middle of a page is not frontmatter", async () => {
  const site = await makeSite();
  await writeFile(
    join(site.pagesPath, "post.md"),
    "# Heading\n\nintro text\n\n---\nfoo: bar\n---\nbody after\n"
  );
  const collections = await loadCollections(site.pagesPath);
  const post = collections.all.find((page) => page.url === "/post/");
  assert.equal(post.foo, undefined);
  assert.match(post.content, /^# Heading/);
  assert.match(post.content, /body after/);
});

test("frontmatter at the top of a page is still parsed", async () => {
  const site = await makeSite();
  const collections = await loadCollections(site.pagesPath);
  const keep = collections.all.find((page) => page.url === "/keep/");
  assert.equal(keep.title, "Keep");
  assert.equal(keep.content, "keep");
});

test("a nested folder repeating the pages name keeps its full URL", async () => {
  const site = await makeSite();
  await mkdir(join(site.pagesPath, "blog", "pages"), { recursive: true });
  await writeFile(
    join(site.pagesPath, "blog", "pages", "nested.md"),
    "---\ntitle: Nested\n---\nhi\n"
  );
  const cwd = process.cwd();
  process.chdir(site.root);
  try {
    // "./pages" is the CLI default, so test the relative form.
    const collections = await loadCollections("./pages");
    const nested = collections.all.find((page) => page.title === "Nested");
    assert.equal(nested.url, "/blog/pages/nested/");
  } finally {
    process.chdir(cwd);
  }
});

test("deepMerge does not share arrays with its inputs", () => {
  const target = { items: [1], nested: { arr: [1] } };
  const source = { extra: [9] };
  const merged = deepMerge(target, source);
  merged.items.push(2);
  merged.extra.push(10);
  merged.nested.arr.push(3);
  assert.deepEqual(target, { items: [1], nested: { arr: [1] } });
  const when = new Date(0);
  assert.equal(deepMerge({}, { when }).when.getTime(), 0);
  assert.deepEqual(source, { extra: [9] });
});

test("heading ids have no leading or trailing hyphen", async () => {
  const md = configureMarkdown({ yamlComponentRenderer: () => "" });
  const html = await md.renderAsync("# Hello !\n");
  assert.match(html, /id="hello"/);
});
