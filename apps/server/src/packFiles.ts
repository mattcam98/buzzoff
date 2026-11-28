/**
 * Packs kept as files. Every `*.buzzoff.json` in the packs folder is loaded into the store when the
 * server starts, under an id taken from its file name, and written again only when the file has
 * changed. So the file is the pack: editing it and deploying is all it takes to change what is
 * played, and such a pack cannot be changed or deleted from the editor, where the next deploy
 * would only undo it. A game already created keeps its own copy of the questions, as always.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { PackFileSchema, type Pack } from '@buzzoff/shared';
import type { Store } from './store/types';
import { log, sha256 } from './util';

const KEY = 'pack_files';
const SUFFIX = '.buzzoff.json';

export class PackFiles {
  private constructor(private ids: Set<string>) {}

  /** Whether a pack comes from a file, and so is not the editor's to change. */
  has(id: string) {
    return this.ids.has(id);
  }

  /** `dir` is the packs folder; without one, or without the folder, no pack is managed. */
  static async sync(store: Store, dir: string | undefined): Promise<PackFiles> {
    const ids = new Set<string>();
    if (!dir) return new PackFiles(ids);
    let names: string[];
    try {
      names = (await readdir(dir)).filter((name) => name.endsWith(SUFFIX)).sort();
    } catch {
      log.warn('the packs folder could not be read; no pack is loaded from a file', { dir });
      return new PackFiles(ids);
    }
    let seen: Record<string, string> = {};
    try {
      seen = JSON.parse((await store.getSetting(KEY)) ?? '{}');
    } catch {
      /* unreadable: every file counts as changed */
    }
    const now: Record<string, string> = {};
    for (const name of names) {
      const id = name.slice(0, -SUFFIX.length);
      try {
        if (!/^[\w-]{1,64}$/.test(id)) throw new Error('its name may only use letters, digits, hyphens and underscores');
        const text = await readFile(path.join(dir, name), 'utf8');
        const hash = sha256(text);
        const existing = await store.getPack(id);
        if (!existing || seen[id] !== hash) {
          const { pack } = PackFileSchema.parse(JSON.parse(text));
          const at = Date.now();
          const next: Pack = { ...pack, id, createdAt: existing?.createdAt ?? at, updatedAt: at };
          await store.savePack(next);
          log.info(existing ? 'updated pack from its file' : 'installed pack from its file', { id, categories: pack.categories.length, surveys: pack.surveys.length });
        }
        // Managed from here on, and its file remembered, only once it is known to be in the store.
        ids.add(id);
        now[id] = hash;
      } catch (err) {
        // One bad file must not keep the server, or the other packs, from starting. What the store already holds stays.
        log.error('a pack file could not be loaded', { file: name, err });
      }
    }
    await store.setSetting(KEY, JSON.stringify(now));
    return new PackFiles(ids);
  }
}
