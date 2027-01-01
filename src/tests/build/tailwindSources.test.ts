import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();

/** First-level folders of `src/` that hold components, tests aside. */
const foldersWithComponents = (): string[] =>
  fs
    .readdirSync(path.join(ROOT, 'src'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== 'tests')
    .filter(entry =>
      fs
        .readdirSync(path.join(ROOT, 'src', entry.name), { recursive: true })
        .some(
          file => /\.[jt]sx$/.test(String(file)) && !/\.(test|spec|stories)\./.test(String(file))
        )
    )
    .map(entry => entry.name)
    .sort();

describe('Tailwind sources', () => {
  // Tailwind only generates the classes it reads (`source(none)` in index.css). A folder with
  // components that is not listed renders without the classes no other folder happens to use.
  it('reads every folder of src that holds components', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
    const read = [...css.matchAll(/^@source "\.\/([^/"]+)\/\*\*/gm)].map(match => match[1]);
    expect(read).toEqual(expect.arrayContaining(['components', 'features']));
    expect(foldersWithComponents().filter(folder => !read.includes(folder))).toEqual([]);
  });
});
