import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';
import { appError } from './common.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function safePath(root, target) {
  const base = path.resolve(root);
  const resolved = path.resolve(base, String(target || ''));
  const rel = path.relative(base, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw appError('E-PATH-UNSAFE', '路径越界', '仅允许访问工作目录内的文件');
  return resolved;
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

export async function atomicWrite(file, content) {
  await ensureDir(path.dirname(file));
  const tmp = file + '.tmp';
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, file);
}

export async function readJson(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

export function workDirFor(root, sourcePath) {
  const key = path.basename(sourcePath).replace(/[^A-Za-z0-9._-]/g, '_') + '-' + hash(sourcePath);
  return path.join(root, '.cutgrid', key);
}

export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
