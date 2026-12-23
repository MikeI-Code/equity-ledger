// @ts-check
// How a feature adds itself to the app. A feature module exports a function that takes the page context and
// returns a Feature; listing it in features.js is all it takes, so main.js does not change for a new feature.

/**
 * @typedef {{
 *   fields: Record<string, string>,
 *   form: HTMLFormElement,
 *   error: (message: string) => void,
 *   event: SubmitEvent,
 * }} Submission
 *
 * @typedef {import('./pageContext.js').AppEvent} AppEvent
 *
 * @typedef {{ group: string, page: string, label: string, after?: string | null }} NavEntry
 *
 * @typedef {{ title: string, group: string, run: () => void, keywords?: string, idle?: boolean }} Command
 *
 * @typedef {object} Feature
 * @property {Record<string, (arg: string) => string>} [pages] route name to the HTML of the page
 * @property {Record<string, string>} [parents] detail page to the navigation entry it lights up
 * @property {NavEntry[]} [nav] sidebar and palette entries, placed after the page named (null: first in the group)
 * @property {Record<string, (button: HTMLElement, event: Event) => unknown>} [actions] by data-act
 * @property {Record<string, (button: HTMLElement, event: Event) => unknown>} [actionPrefixes] by start of data-act
 * @property {Record<string, (submission: Submission) => unknown>} [forms] by data-form; see settleSubmit for
 *   what to return
 * @property {Record<string, string>} [saved] data-form to the text confirming that it was saved
 * @property {Partial<Record<'click' | 'change' | 'input', (event: AppEvent) => void>>} [listeners]
 * @property {() => Command[]} [commands] entries for the command palette
 * @property {() => void} [reset] forget what was typed or chosen for the company that was open
 */

const TABLES = /** @type {const} */ (['pages', 'parents', 'actions', 'actionPrefixes', 'forms', 'saved']);

/**
 * @returns an empty registry
 */
export function createRegistry() {
  const tables = {
    pages: /** @type {NonNullable<Feature['pages']>} */ ({}),
    parents: /** @type {Record<string, string>} */ ({}),
    actions: /** @type {NonNullable<Feature['actions']>} */ ({}),
    actionPrefixes: /** @type {NonNullable<Feature['actions']>} */ ({}),
    forms: /** @type {NonNullable<Feature['forms']>} */ ({}),
    saved: /** @type {Record<string, string>} */ ({}),
  };
  /** @type {Feature[]} */
  const features = [];
  /** @type {(table: object, key: string) => boolean} */
  const has = (table, key) => Object.prototype.hasOwnProperty.call(table, key);

  return {
    /**
     * Adds a feature. Two features may not claim the same page, action, form or message.
     * @param {Feature} feature
     */
    register(feature) {
      for (const table of TABLES) {
        for (const key of Object.keys(feature[table] || {})) {
          if (has(tables[table], key)) throw new Error(`${table} "${key}" is registered twice`);
        }
      }
      for (const table of TABLES) Object.assign(tables[table], feature[table]);
      features.push(feature);
    },
    pages: () => ({ ...tables.pages }),
    parents: () => ({ ...tables.parents }),
    /** @param {string} name */
    action(name) {
      if (has(tables.actions, name)) return tables.actions[name];
      const prefix = Object.keys(tables.actionPrefixes).find((start) => name.startsWith(start));
      return prefix ? tables.actionPrefixes[prefix] : null;
    },
    /** @param {string} name */
    form: (name) => (has(tables.forms, name) ? tables.forms[name] : null),
    /** @param {string} name */
    savedText: (name) => (has(tables.saved, name) ? tables.saved[name] : ''),
    /**
     * @param {'click' | 'change' | 'input'} type
     * @param {AppEvent} event
     */
    emit(type, event) {
      for (const feature of features) feature.listeners?.[type]?.(event);
    },
    commands: () => features.flatMap((feature) => feature.commands?.() || []),
    /** Called when another company is opened or the user signs out. */
    reset() {
      for (const feature of features) feature.reset?.();
    },
    /**
     * The sidebar with the registered entries put in their places.
     * @param {[string, [string, string][]][]} groups name and [page, label] of the built-in entries
     * @returns {[string, [string, string][]][]}
     */
    navigation(groups) {
      const result = groups.map(([name, pages]) => /** @type {[string, [string, string][]]} */ ([name, [...pages]]));
      for (const { group, page, label, after } of features.flatMap((feature) => feature.nav || [])) {
        let target = result.find(([name]) => name === group);
        if (!target) {
          target = [group, []];
          result.push(target);
        }
        const pages = target[1];
        let index = pages.length;
        if (after === null) index = 0;
        else if (after !== undefined) {
          index = pages.findIndex(([existing]) => existing === after) + 1;
          if (!index) throw new Error(`navigation entry "${page}" follows "${after}", which is not in ${group}`);
        }
        pages.splice(index, 0, [page, label]);
      }
      return result;
    },
  };
}

/**
 * Redraws and confirms after a form, going by what its handler returned. A handler that saves at once returns
 * anything but false. One that answers with a promise redraws and reports for itself, and resolves to true only
 * when it saved and leaves the confirmation to this; so nothing claims a save that was refused or declined, and
 * the page is not redrawn over a message while the work is still running.
 * @param {unknown} result what the handler returned
 * @param {() => void} saved redraws and confirms
 * @param {(message: string) => void} failed
 * @returns {Promise<void>}
 */
export async function settleSubmit(result, saved, failed) {
  const later = typeof (/** @type {any} */ (result))?.then === 'function';
  if (!later) {
    if (result !== false) saved();
    return;
  }
  try {
    if (await result === true) saved();
  } catch (e) {
    failed(e instanceof Error ? e.message : String(e));
  }
}

/**
 * A context whose values are looked up each time they are used, so that features always see the company that
 * is open now, and may be set up before everything they use has been declared.
 * @template {object} T
 * @param {() => T} current
 * @returns {T}
 */
export function liveContext(current) {
  const target = /** @type {T} */ ({});
  return new Proxy(target, { get: (_, key) => Reflect.get(current(), key) });
}
