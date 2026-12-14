import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareCutoutInput } from "@/lib/capture/serverCutout";
import { loadCutoutEngine } from "../photos/local-tools";

async function main() {
  const [root, out, tools] = process.argv.slice(2);
  const engine = await loadCutoutEngine("birefnet", tools);
  await mkdir(out, { recursive: true });
  for (const dir of (await readdir(root)).sort()) {
    try {
      const input = await prepareCutoutInput(await readFile(join(root, dir, "detail.jpg")));
      const png = await engine(input);
      const id = dir.slice(0, 3);
      await writeFile(join(out, `${id}.jpg`), input);
      await writeFile(join(out, `${id}.png`), new Uint8Array(png));
      console.log(id, "ok");
    } catch (e) {
      console.log(dir, "skip", (e as Error).message.slice(0, 60));
    }
  }
}
main();
