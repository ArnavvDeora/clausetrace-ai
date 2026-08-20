// Downloads the quantised all-MiniLM-L6-v2 ONNX model into models/, laid out the
// way @huggingface/transformers expects a local model root. Idempotent: a file that
// already exists is left alone, so this is cheap to run on every build and in CI.
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const BASE = `https://huggingface.co/${MODEL_ID}/resolve/main`;
const FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_quantized.onnx'];

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'models', MODEL_ID);

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

for (const file of FILES) {
  const target = join(root, file);
  if (await exists(target)) {
    console.log(`skip ${file}`);
    continue;
  }
  await mkdir(dirname(target), { recursive: true });
  const res = await fetch(`${BASE}/${file}`);
  if (!res.ok) {
    console.error(`failed to download ${file}: ${res.status}`);
    process.exit(1);
  }
  await writeFile(target, Buffer.from(await res.arrayBuffer()));
  console.log(`fetched ${file}`);
}
console.log(`model ready at ${root}`);
