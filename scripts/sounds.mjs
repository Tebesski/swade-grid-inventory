import {EVENTS, ID, settings} from "./model.mjs";

const wildcardFiles = new Map();
const bufferLoads = new Map();
const failedLoads = new Map();
const pendingCues = new Map();
const preloadQueue = new Map();
const warming = new Set();
const extensions = [".ogg", ".mp3", ".wav", ".flac", ".webm", ".m4a", ".aac", ".opus"];
const cueLifetime = 700;
const loadTimeout = 12000;
let preloading = 0;

const soundsEnabled = () => game.settings.get(ID, "soundsEnabled");
const soundEngine = () => game.modules?.get("swade-sound-engine")?.api;
const choose = files => files[Math.floor(Math.random() * files.length)];

// Older worlds saved one path for all three actions.
export const normalizeSoundDefaults = value => typeof value === "string"
  ? Object.fromEntries(EVENTS.map(event => [event, value]))
  : value ?? {};

const compiledSoundRules = new WeakMap();
const soundEvents = new Map();
const cleanPath = value => typeof value === "string" ? value.trim() : "";

function wildcardMatcher(pattern) {
  const parts = pattern.split(/\*+/);
  const prefix = parts.shift();
  const suffix = parts.pop();
  return value => {
    if (!value.startsWith(prefix) || !value.endsWith(suffix)) return false;
    const end = value.length - suffix.length;
    let offset = prefix.length;
    for (const part of parts) {
      const match = value.indexOf(part, offset);
      if (match < 0) return false;
      offset = match + part.length;
      if (offset > end) return false;
    }
    return offset <= end;
  };
}

function compileSoundRules(rules, effects) {
  const cached = compiledSoundRules.get(rules);
  if (cached && cached.effects === effects) return cached;
  const selectors = new Map();
  const compiled = [];
  const fallbacks = {};
  for (const rule of rules) {
    const paths = Object.fromEntries(Object.entries(rule).filter(([key, value]) => key !== "flag" && cleanPath(value)));
    if (!Object.keys(paths).length) continue;
    const expression = rule.flag?.trim();
    if (!expression) {
      for (const [event, path] of Object.entries(paths)) fallbacks[event] ??= cleanPath(path);
      continue;
    }
    const branches = [];
    for (const raw of expression.split(";")) {
      const terms = [...new Set(raw.split(",").map(value => value.trim().toLowerCase()))];
      if (terms.includes("")) continue;
      const group = terms.map(term => {
        if (selectors.has(term)) return selectors.get(term);
        const tag = term.startsWith("#");
        const wildcard = term.includes("*");
        const flag = tag ? term.slice(1) : term;
        // Use Better Effects' flag spelling while preserving wildcard characters.
        const effectPattern = !tag && wildcard ? term.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
          .replace(/[^a-z0-9*]+/g, "-").replace(/^-+|-+$/g, "") : null;
        const selector = {tag, flag, type: term, wildcard,
          match: wildcard ? wildcardMatcher(flag) : null,
          effect: effectPattern ? wildcardMatcher(effectPattern) : effects?.normalizeFlag?.(term)};
        selectors.set(term, selector);
        return selector;
      });
      branches.push({group, required: group.length, exact: group.filter(selector => !selector.wildcard).length});
    }
    compiled.push({branches, paths});
  }
  const result = {effects, compiled, fallbacks};
  compiledSoundRules.set(rules, result);
  return result;
}

function outranks(candidate, current) {
  if (!current) return true;
  for (let index = 0; index < candidate.length; index++) {
    if (candidate[index] !== current[index]) return candidate[index] > current[index];
  }
  return false;
}

export function soundPaths(item, events, rules = [], defaults) {
  const itemSettings = settings(item);
  const result = {};
  const unresolved = events.filter(event => {
    const override = cleanPath(itemSettings.sounds?.[event]);
    if (override) result[event] = override;
    return !override;
  });
  if (!unresolved.length) return result;

  const effects = globalThis.game?.modules?.get("swade-better-effects")?.api;
  const {compiled, fallbacks} = compileSoundRules(rules, effects);
  const matches = new Map();
  const ranks = {};
  let flags;
  function matchesSelector(selector) {
    const previous = matches.get(selector);
    if (previous !== undefined) return previous;
    const {tag, flag, match, effect, type, wildcard} = selector;
    if (!tag && effects?.getFlags) flags ??= effects.getFlags(item);
    const flagMatch = tag ? (wildcard ? itemSettings.tags?.some(match) : itemSettings.tags?.includes(flag))
      : (wildcard ? effect && flags?.some(effect) : flags?.includes(effect));
    const typeMatch = !tag && (wildcard ? item.type && match(item.type) : item.type === type);
    const rank = flagMatch ? 1 : typeMatch ? 0 : -1;
    matches.set(selector, rank);
    return rank;
  }

  for (const {branches, paths} of compiled) {
    if (!unresolved.some(event => paths[event])) continue;
    let best;
    for (const {group, required, exact} of branches) {
      let flagTier = 0;
      let matched = true;
      for (const selector of group) {
        const tier = matchesSelector(selector);
        if (tier < 0) { matched = false; break; }
        flagTier = Math.max(flagTier, tier);
      }
      if (!matched) continue;
      const rank = [flagTier, required, exact];
      if (outranks(rank, best)) best = rank;
    }
    if (!best) continue;
    for (const event of unresolved) {
      if (!paths[event] || !outranks(best, ranks[event])) continue;
      ranks[event] = best;
      result[event] = cleanPath(paths[event]);
    }
  }
  const defaultPaths = normalizeSoundDefaults(defaults);
  for (const event of unresolved) result[event] ??= fallbacks[event] ?? (cleanPath(defaultPaths[event]) || undefined);
  return result;
}

export function soundPath(item, event, rules, defaults) {
  if (!soundEvents.has(event)) soundEvents.set(event, [event]);
  return soundPaths(item, soundEvents.get(event), rules, defaults)[event];
}

export async function playSound(item, event) {
  if (!soundsEnabled()) return;
  const path = soundPath(item, event, game.settings.get(ID, "soundRules"), game.settings.get(ID, "soundDefault"));
  if (!path) return;
  const known = settings(item).soundMatches?.[event];
  return playFileSound(path, {files: known?.path === path ? known?.files : undefined});
}

export async function playFileSound(path, {loop = false, signal, files} = {}) {
  if (typeof path !== "string" || !path || !soundsEnabled() || signal?.aborted) return;
  const cues = soundEngine();
  if (cues?.play) {
    try {
      return await cues.play(path, {loop, signal, files, coalesce: !loop, enabled: soundsEnabled});
    } catch (error) {
      console.warn(`${ID} | Could not play ${path}`, error);
      return;
    }
  }
  const timeout = AbortSignal.timeout(loop ? loadTimeout : cueLifetime);
  const lifetime = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const deadline = performance.now() + (loop ? loadTimeout : cueLifetime);
  let src, ticket;
  try {
    const audio = game.audio;
    if (path.includes("*")) {
      const matches = await untilAbort(sources(path, files), lifetime);
      if (!matches?.length) return;
      src = choose(matches);
      // Start loading a new variant while a ready variation can play immediately.
      if (!audio.buffers.has(src)) {
        const ready = choose(matches.filter(file => audio.buffers.has(file)));
        if (ready) {
          preloadSounds([src]);
          src = ready;
        }
      }
    } else src = path;
    if (!loop && !audio.buffers.has(src)) {
      ticket = Symbol();
      pendingCues.set(src, ticket);
    }
    await untilAbort(loadBuffer(src), lifetime);
    const context = audio.interface;
    if (context && context.state !== "running" && globalThis.navigator?.userActivation?.isActive && !lifetime.aborted) {
      await untilAbort(context.resume(), lifetime);
    }
    if (lifetime.aborted || performance.now() >= deadline || !soundsEnabled() || context?.state !== "running"
      || !audio.buffers.has(src) || (ticket && pendingCues.get(src) !== ticket)) return;

    const sound = new foundry.audio.Sound(src, {context});
    await sound.load();
    if (lifetime.aborted || performance.now() >= deadline || context.state !== "running" || !sound.loaded
      || (ticket && pendingCues.get(src) !== ticket)) return;
    await sound.play({loop});
    if (signal?.aborted) {
      await sound.stop();
      return;
    }
    return sound;
  } catch (error) {
    if (!lifetime.aborted) console.warn(`${ID} | Could not play ${path}`, error);
  } finally {
    if (ticket && pendingCues.get(src) === ticket) pendingCues.delete(src);
  }
}

async function untilAbort(promise, signal) {
  let cancel;
  try {
    return await Promise.race([promise, new Promise(resolve => {
      cancel = () => resolve(undefined);
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, {once: true});
    })]);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

function sources(path, known) {
  if (Array.isArray(known) && known.length) return known;
  const cached = wildcardFiles.get(path);
  if (cached && cached.expires > Date.now()) return cached.files;
  const picker = CONFIG.ux.FilePicker;
  const forge = globalThis.ForgeVTT;
  const source = forge?.ASSETS_LIBRARY_URL_PREFIX && path.startsWith(forge.ASSETS_LIBRARY_URL_PREFIX) ? "forgevtt" : "data";
  const request = {expires: Infinity};
  request.files = untilAbort(picker.browse(source, path, {wildcard: true, extensions}), AbortSignal.timeout(loadTimeout))
    .then(result => result?.files ?? []).finally(() => { request.expires = Date.now() + 30000; });
  wildcardFiles.set(path, request);
  return request.files;
}

async function loadBuffer(src) {
  const audio = game.audio;
  if (audio.buffers.has(src) || (failedLoads.get(src) ?? 0) > Date.now()) return;
  failedLoads.delete(src);
  if (!bufferLoads.has(src)) {
    // Fetch short effects once. Foundry can then play them from its buffer cache
    // without requesting a separate media stream just to read its metadata.
    const loading = (async () => {
      const response = await fetch(src, {signal: AbortSignal.timeout(loadTimeout)});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.arrayBuffer();
      if (audio.locked) await audio.unlock;
      const buffer = await audio.interface.decodeAudioData(data);
      audio.buffers.setBuffer(src, buffer);
    })().catch(error => {
      failedLoads.set(src, Date.now() + 5000);
      throw error;
    }).finally(() => bufferLoads.delete(src));
    bufferLoads.set(src, loading);
  }
  return bufferLoads.get(src);
}

function drainPreloads() {
  while (preloadQueue.size && soundsEnabled() && preloading < 3) {
    const [path, known] = preloadQueue.entries().next().value;
    preloadQueue.delete(path);
    warming.add(path);
    preloading++;
    void (async () => {
      const files = path.includes("*") ? await sources(path, known) : [path];
      for (const src of files.slice(0, 4)) await loadBuffer(src).catch(() => {});
    })().catch(() => {}).finally(() => {
      warming.delete(path);
      preloading--;
      drainPreloads();
    });
  }
}

export function preloadSounds(paths) {
  if (!soundsEnabled()) return;
  const cues = soundEngine();
  if (cues?.preload) return cues.preload(paths);
  for (const path of paths) queuePreload(path);
  drainPreloads();
}

function queuePreload(value) {
  const source = typeof value === "string" ? value : value?.path;
  const path = typeof source === "string" ? source.trim() : "";
  if (path && preloadQueue.size < 24 && !warming.has(path) && !bufferLoads.has(path) && !game.audio.buffers.has(path)) {
    preloadQueue.set(path, value?.files);
  }
}

export function preloadItemSounds(item) {
  if (!soundsEnabled()) return;
  const {sounds, soundMatches} = settings(item);
  preloadSounds(Object.entries(sounds ?? {}).map(([event, path]) => {
    const known = soundMatches?.[event];
    return {path, files: known?.path === path ? known?.files : undefined};
  }));
}

export function preloadInventorySounds() {
  const defaults = normalizeSoundDefaults(game.settings.get(ID, "soundDefault"));
  const rules = game.settings.get(ID, "soundRules");
  preloadSounds([...EVENTS.map(event => defaults[event]), ...rules.flatMap(rule => EVENTS.map(event => rule[event]))]);
}

export function installInventoryAudio() {
  if (!soundEngine()?.play) for (const event of ["pointerdown", "pointerup", "keydown"]) document.addEventListener(event, gesture => {
    const context = game.audio.interface;
    if (gesture.isTrusted && context?.state === "suspended") void context.resume().catch(() => {});
  }, {capture: true});
  preloadInventorySounds();
}
