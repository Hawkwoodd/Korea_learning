import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '..', '..');

// 测试时可用 KO_DATA_DIR 环境变量指向临时目录
export function dataDir() {
  return process.env.KO_DATA_DIR ? path.resolve(process.env.KO_DATA_DIR) : path.join(ROOT, 'data');
}

export function dataFile(name) {
  return path.join(dataDir(), `${name}.json`);
}
