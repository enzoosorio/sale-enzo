import { type Stats } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { extname, join, posix } from "node:path";
import { buffer } from "node:stream/consumers";
import { open, type ZipFile, type Entry } from "yauzl";

export const IMAGE_NAME = /\.(avif|gif|hei[cf]|jpe?g|png|tiff?|webp)$/i;
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;

export interface SourceEntry {
  path: string;
  modifiedAt: Date;
  read(): Promise<Buffer>;
}

export interface BatchSource {
  kind: "zip" | "folder";
  entries(): AsyncIterable<SourceEntry>;
}

function checkSize(size: number) {
  if (size > MAX_IMAGE_BYTES) throw new Error(`La foto supera ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
}

async function* folderEntries(root: string, prefix = ""): AsyncIterable<SourceEntry> {
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  for (const child of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = posix.join(prefix, child.name);
    if (child.isDirectory()) {
      yield* folderEntries(root, path);
    } else if (child.isFile()) {
      const absolute = join(root, path);
      const file = await lstat(absolute);
      yield {
        path,
        modifiedAt: file.mtime,
        async read() {
          const current = await lstat(absolute);
          if (!current.isFile() || current.isSymbolicLink()) throw new Error("La entrada cambió durante el inventario.");
          checkSize(current.size);
          return readFile(absolute);
        },
      };
    }
  }
}

function openZip(path: string) {
  return new Promise<ZipFile>((resolve, reject) => open(path, {
    lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true,
  }, (error, zip) => error ? reject(error) : resolve(zip)));
}

function nextZipEntry(zip: ZipFile) {
  return new Promise<Entry | null>((resolve, reject) => {
    function cleanup() {
      zip.off("entry", entry);
      zip.off("end", end);
      zip.off("error", error);
    }
    function entry(value: Entry) { cleanup(); resolve(value); }
    function end() { cleanup(); resolve(null); }
    function error(cause: Error) { cleanup(); reject(cause); }
    zip.once("entry", entry).once("end", end).once("error", error);
    zip.readEntry();
  });
}

async function* zipEntries(path: string): AsyncIterable<SourceEntry> {
  const zip = await openZip(path);
  try {
    for (let entry = await nextZipEntry(zip); entry; entry = await nextZipEntry(zip)) {
      if (entry.fileName.endsWith("/")) continue;
      const file = entry;
      yield {
        path: file.fileName,
        modifiedAt: file.getLastModDate(),
        async read() {
          checkSize(file.uncompressedSize);
          return new Promise<Buffer>((resolve, reject) => {
            zip.openReadStream(file, (error, stream) => {
              if (error) reject(error);
              else buffer(stream).then(resolve, reject);
            });
          });
        },
      };
    }
  } finally {
    zip.close();
  }
}

export function batchSource(path: string, stat: Stats): BatchSource {
  if (stat.isDirectory()) return { kind: "folder", entries: () => folderEntries(path) };
  if (stat.isFile() && extname(path).toLowerCase() === ".zip") return { kind: "zip", entries: () => zipEntries(path) };
  throw new Error("La entrada debe ser una carpeta o un ZIP.");
}
