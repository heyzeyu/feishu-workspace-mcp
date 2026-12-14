import {
  mkdir,
  realpath,
  lstat,
  mkdtemp,
  readdir,
  rm,
  copyFile,
  stat,
  chmod,
} from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { check } from "./runtime.mjs";
export const under = () =>
  process.env.FEISHU_BRIDGE_FILES_DIR || path.join(os.homedir(), "Downloads");
export function relative(name) {
  check(
    typeof name === "string" &&
      name.length > 0 &&
      name.length <= 500 &&
      !/[\x00-\x1f\\:*?"<>|]/.test(name) &&
      !name.startsWith("~") &&
      !name.startsWith("-"),
    "Use a safe relative file path",
  );
  const norm = name.replace(/^\.\//, "").replace(/\/$/, "");
  check(
    norm.split("/").every((s) => s && !s.startsWith(".") && s === s.trim()),
    "No hidden files, empty segments or traversal",
  );
  return norm;
}
export async function staged(inputFiles = [], fn) {
  check(
    Array.isArray(inputFiles) && inputFiles.length <= 40,
    "Use up to 40 explicit input_files",
  );
  const files = new Set(inputFiles.map(relative));
  const dir = await mkdtemp(path.join(os.tmpdir(), "fs-bridge-"));
  try {
    let bytes = 0;
    if (files.size) {
      const root = await realpath(under());
      for (const name of files) {
        const source = path.join(root, name);
        check(
          (await realpath(source)) === source,
          "Symlinks are not supported",
        );
        const s = await lstat(source);
        bytes += s.size;
        check(
          s.isFile() && bytes <= 50 * 1024 * 1024,
          "Use regular files totaling at most 50 MiB",
        );
        const dest = path.join(dir, name);
        await mkdir(path.dirname(dest), { recursive: true });
        await copyFile(source, dest, constants.COPYFILE_EXCL);
        await chmod(dest, 0o400);
      }
    }
    const value = await fn(dir);
    const saved = [];
    let total = 0,
      output;
    async function collect(base = "") {
      for (const item of await readdir(path.join(dir, base), {
        withFileTypes: true,
      })) {
        const name = base ? base + "/" + item.name : item.name;
        if (files.has(name) || item.name.startsWith(".")) continue;
        const src = path.join(dir, name);
        check(!item.isSymbolicLink(), "CLI returned an unsafe link");
        if (item.isDirectory()) {
          await collect(name);
          continue;
        }
        const info = await stat(src);
        total += info.size;
        check(
          item.isFile() &&
            info.nlink === 1 &&
            saved.length < 200 &&
            total <= 250 * 1024 * 1024,
          "Unexpected file type, number or size",
        );
        if (!output) {
          await mkdir(under(), { recursive: true });
          output = await mkdtemp(path.join(await realpath(under()), "Feishu-"));
        }
        const target = path.join(output, relative(name));
        await mkdir(path.dirname(target), { recursive: true });
        await copyFile(src, target, constants.COPYFILE_EXCL);
        await chmod(target, 0o600);
        const size = (await stat(target)).size;
        saved.push({
          path: target,
          size,
          verified_nonempty: size > 0 && size === info.size,
        });
      }
    }
    await collect();
    return { ...value, ...(saved.length ? { local_files: saved } : {}) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
