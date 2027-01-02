// Writes a .br and a .gz file next to every built script and stylesheet:
//   node scripts/precompress.mjs <directory>
// The server sends them in place of the original (apps/server/src/http/static.ts).
// Run it last: the files must not change afterwards.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const directory = process.argv[2];
if (!directory) throw new Error("Name the directory with the built files.");

const files = (await readdir(directory)).filter((name) => /\.(js|css|svg)$/.test(name));
await Promise.all(
  files.map(async (name) => {
    const file = path.join(directory, name);
    const source = await readFile(file);
    const [br, gz] = await Promise.all([
      promisify(brotliCompress)(source, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
          [constants.BROTLI_PARAM_SIZE_HINT]: source.length,
        },
      }),
      promisify(gzip)(source, { level: constants.Z_BEST_COMPRESSION }),
    ]);
    await Promise.all([writeFile(`${file}.br`, br), writeFile(`${file}.gz`, gz)]);
  }),
);
process.stdout.write(`Compressed ${files.length} files in ${directory}\n`);
