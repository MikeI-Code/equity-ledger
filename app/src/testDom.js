// @ts-check
// A very small DOM stand-in, enough to load main.js in Node, read the HTML each page renders and fire the
// events its handlers listen for. It is test support only and is never bundled.
import { registerHooks } from 'node:module';

/** 2026-12-23T10:00Z is the same calendar day in every time zone the test runner uses. */
export const NOW = Date.UTC(2026, 11, 23, 10, 0, 0);

const EMAIL = 'ada@example.test';

/** @typedef {(event: Record<string, any>) => unknown} Listener */

/**
 * @typedef {object} FakeElement
 * @property {string} tagName
 * @property {string} innerHTML
 * @property {string} textContent
 * @property {string} className
 * @property {string} value
 * @property {Record<string, string>} dataset
 * @property {Record<string, string>} style
 * @property {FakeElement[]} children
 * @property {Record<string, Listener[]>} listeners
 * @property {Record<string, string | string[]>} [fields] what FormData reads from a form
 * @property {(element: FakeElement) => void} [onClick]
 * @property {(selector: string) => FakeElement | null} querySelector
 * @property {(selector: string) => FakeElement | null} closest
 * @property {(selector: string) => boolean} matches
 * @property {(type: string, listener: Listener) => void} addEventListener
 */

/** @typedef {{ downloads: string[], blobs: Blob[] }} Recorded */

/**
 * @typedef {object} ChangeEvent
 * @property {Record<string, string>} [dataset]
 * @property {{ dataset: Record<string, string>, fields?: Record<string, string | string[]> } | null} [form]
 * @property {string} [value]
 * @property {string} [name]
 * @property {boolean} [checked]
 */

/**
 * @typedef {object} BootedApp
 * @property {FakeElement} app
 * @property {Recorded} record
 * @property {() => string} formError
 * @property {(hash: string) => string} show
 * @property {(dataset: Record<string, string>) => Promise<void>} click
 * @property {(dataset: Record<string, string>, fields?: Record<string, string | string[]>,
 *   extra?: Record<string, unknown>) => Promise<void>} submit
 * @property {(event: ChangeEvent) => Promise<FakeElement>} change resolves to the form the event came from
 * @property {(target: { name: string, value: string }) => Promise<void>} input an input event, as from a slider
 * @property {() => string[]} toasts the HTML of every message shown so far
 * @property {() => void} decline answers the next yes/no question with no
 * @property {(happens: () => void) => void} meanwhile runs while each later question is open, before its answer
 * @property {(text: string) => void} answer the text typed into the next questions that ask for some
 * @property {() => any} data the saved company file
 * @property {(next: unknown) => void} load
 */

/**
 * Replaces the clock and the random source so two runs render the same bytes.
 * @returns {() => void} restarts the random sequence
 */
export function freezeTimeAndRandom() {
  // pages print local dates and times; the zone tests live elsewhere, this one only compares bytes
  process.env.TZ = 'UTC';
  const RealDate = Date;
  class FrozenDate extends RealDate {
    /** @param {any[]} args */
    constructor(...args) {
      super(.../** @type {[number]} */ (args.length ? args : [NOW]));
    }

    static now() {
      return NOW;
    }
  }
  globalThis.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (FrozenDate));
  let seed = 1;
  Math.random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  // the two-step sign-in secret comes from here
  Object.defineProperty(crypto, 'getRandomValues', {
    value: (/** @type {Uint8Array} */ array) => array.fill(7),
    configurable: true,
  });
  return () => {
    seed = 1;
  };
}

/**
 * Does a dataset satisfy a `[data-x]` or `[data-x="v"]` selector (or a list of them)?
 * @param {Record<string, string>} dataset
 * @param {string} selector
 */
function datasetMatches(dataset, selector) {
  return selector.split(',').some((part) => {
    const found = /^\s*(?:form)?\[data-([\w-]+)(?:="([^"]*)")?\]\s*$/.exec(part);
    if (!found) return false;
    const key = found[1].replace(/-(\w)/g, (_, /** @type {string} */ letter) => letter.toUpperCase());
    return key in dataset && (found[2] === undefined || dataset[key] === found[2]);
  });
}

/**
 * An element that remembers what was written to it and hands out the same child for the same selector.
 * @returns {FakeElement}
 */
function element(tag = 'div') {
  /** @type {Map<string, FakeElement>} */
  const found = new Map();
  /** @type {Record<string, Listener[]>} */
  const listeners = {};
  /** @type {Map<string, string>} */
  const attributes = new Map();
  const self = {
    tagName: tag.toUpperCase(),
    innerHTML: '',
    textContent: '',
    className: '',
    value: '',
    dataset: /** @type {Record<string, string>} */ ({}),
    style: {},
    children: /** @type {FakeElement[]} */ ([]),
    listeners,
    classList: { add() {}, remove() {}, toggle: () => false, contains: () => false },
    addEventListener: (/** @type {string} */ type, /** @type {Listener} */ handler) => {
      (listeners[type] ||= []).push(handler);
    },
    removeEventListener() {},
    setAttribute: (/** @type {string} */ name, /** @type {unknown} */ value) => {
      attributes.set(name, String(value));
    },
    getAttribute: (/** @type {string} */ name) => attributes.get(name) ?? null,
    removeAttribute: (/** @type {string} */ name) => attributes.delete(name),
    appendChild: (/** @type {FakeElement} */ child) => {
      self.children.push(child);
      return child;
    },
    querySelector: (/** @type {string} */ selector) => {
      const child = found.get(selector) || element();
      found.set(selector, child);
      return child;
    },
    querySelectorAll: () => [],
    closest: (/** @type {string} */ _selector) => /** @type {FakeElement | null} */ (null),
    matches: (/** @type {string} */ _selector) => false,
    remove() {},
    before() {},
    focus() {},
    scrollIntoView() {},
    onClick: /** @type {FakeElement['onClick']} */ (undefined),
    click: () => self.onClick?.(self),
    firstElementChild: null,
  };
  return self;
}

/** A Web Storage stand-in. */
function storage() {
  const values = new Map();
  return {
    getItem: (/** @type {string} */ key) => values.get(key) ?? null,
    setItem: (/** @type {string} */ key, /** @type {unknown} */ value) => values.set(key, String(value)),
    removeItem: (/** @type {string} */ key) => values.delete(key),
    clear: () => values.clear(),
  };
}

/**
 * Runs the listeners of one event type in order, honouring stopImmediatePropagation.
 * @param {Record<string, Listener[]>} listeners
 * @param {string} type
 * @param {Record<string, any>} event
 * @param {() => Promise<void>} settle
 */
async function dispatch(listeners, type, event, settle) {
  let stopped = false;
  event.preventDefault = () => {};
  event.stopPropagation = () => {};
  event.stopImmediatePropagation = () => {
    stopped = true;
  };
  const running = [];
  for (const handler of listeners[type] || []) {
    running.push(handler(event));
    if (stopped) break;
  }
  await settle();
  await Promise.all(running);
}

/**
 * Puts the browser globals in place.
 * @param {FakeElement} app
 * @param {FakeElement} body
 * @param {Recorded} record
 */
function installGlobals(app, body, record) {
  const documentStub = element('document');
  Object.assign(documentStub, {
    body,
    documentElement: element('html'),
    activeElement: null,
    visibilityState: 'visible',
    title: '',
    querySelector: () => null,
    getElementById: (/** @type {string} */ id) => (id === 'app' ? app : null),
    createElement: (/** @type {string} */ tag) => {
      const made = element(tag);
      if (tag === 'a') made.onClick = (link) => {
        record.downloads.push(String(Reflect.get(link, 'download')));
      };
      // plain() reads the text of a fragment of HTML
      if (tag === 'div') {
        let html = '';
        Object.defineProperty(made, 'innerHTML', {
          get: () => html,
          set: (/** @type {string} */ value) => {
            html = value;
            made.textContent = value.replace(/<[^>]*>/g, '');
          },
        });
      }
      return made;
    },
  });
  const windowStub = element('window');
  const location = { hash: '', href: '' };
  Object.assign(windowStub, {
    location,
    scrollTo() {},
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    open: () => ({}),
    dispatchEvent() {},
  });
  const globals = {
    document: documentStub,
    window: windowStub,
    location,
    localStorage: storage(),
    sessionStorage: storage(),
    fetch: () => Promise.reject(new TypeError('offline in tests')),
    setInterval: () => 1,
    setTimeout: (/** @type {() => void} */ handler, /** @type {number} */ ms) => (ms ? 0 : setImmediate(handler)),
    CSS: { escape: String },
    FormData: class {
      /** @param {FakeElement} form */
      constructor(form) {
        this.pairs = Object.entries(form.fields || {}).flatMap(([key, value]) => [value].flat().map((v) => [key, v]));
      }

      /** @param {string} key */
      get(key) {
        return this.pairs.find((pair) => pair[0] === key)?.[1] ?? null;
      }

      /** @param {string} key */
      getAll(key) {
        return this.pairs.filter((pair) => pair[0] === key).map((pair) => pair[1]);
      }

      /** @param {string} key */
      has(key) {
        return this.pairs.some((pair) => pair[0] === key);
      }

      [Symbol.iterator]() {
        return this.pairs[Symbol.iterator]();
      }
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'navigator', { value: { platform: 'Linux' }, configurable: true });
  URL.createObjectURL = (blob) => {
    record.blobs.push(/** @type {Blob} */ (blob));
    return 'blob:test';
  };
  URL.revokeObjectURL = () => {};
}

/**
 * Lets pending promises run and answers any yes/no dialog with yes.
 * @param {FakeElement} body
 */
async function answerDialogs(body) {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    const layer = body.children.find((child) => child.className.includes('confirm-layer'));
    if (!layer) continue;
    // what a test wants typed into a question that asks for text
    if (body.dataset.answer) Reflect.set(layer.querySelector('input') || {}, 'value', body.dataset.answer);
    body.children.splice(body.children.indexOf(layer), 1);
    Reflect.get(body, 'meanwhile')?.();
    if (body.dataset.decline) {
      delete body.dataset.decline;
      Reflect.get(layer, '_dismiss')();
      continue;
    }
    for (const handler of layer.querySelector('form')?.listeners.submit || []) {
      handler({ preventDefault() {}, stopPropagation() {} });
    }
  }
}

/**
 * Loads main.js against the stand-in, signed in to a browser-only account.
 * @param {object | null} company the company data to start with (null shows onboarding)
 * @returns {Promise<BootedApp>} helpers to show pages and fire events
 */
export async function bootApp(company) {
  const app = element('div');
  // Only the form error line exists on the page; every other lookup finds nothing, as on a page without it.
  const formError = element('p');
  app.querySelector = (selector) => (selector === '#formerr' ? formError : null);
  const body = element('body');
  const record = { downloads: [], blobs: [] };
  installGlobals(app, body, record);
  const users = { [EMAIL]: { name: 'Ada Example' } };
  const dataKey = 'el_data_' + EMAIL;
  localStorage.setItem('el_users', JSON.stringify(users));
  sessionStorage.setItem('el_session', EMAIL);
  if (company) localStorage.setItem(dataKey, JSON.stringify(company));
  registerHooks({
    load: (url, context, nextLoad) =>
      url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context),
  });
  // by address, so that the type checker does not follow this into the unchecked entry point
  await import(new URL('./main.js', import.meta.url).href);
  const settle = () => answerDialogs(body);
  await settle();

  /** @type {BootedApp['show']} */
  const show = (hash) => {
    location.hash = hash;
    const listeners = /** @type {FakeElement} */ (/** @type {unknown} */ (window)).listeners;
    for (const handler of listeners.hashchange) handler({});
    return app.innerHTML;
  };

  /** @type {BootedApp['click']} */
  const click = async (dataset) => {
    const target = element('button');
    target.dataset = dataset;
    target.closest = (selector) => (datasetMatches(dataset, selector) ? target : null);
    await dispatch(app.listeners, 'click', { target }, settle);
  };

  /** @type {BootedApp['submit']} */
  const submit = async (dataset, fields = {}, extra = {}) => {
    const form = element('form');
    form.dataset = dataset;
    form.fields = fields;
    form.closest = (selector) => (selector === 'form' || datasetMatches(dataset, selector) ? form : null);
    await dispatch(app.listeners, 'submit', { target: form, ...extra }, settle);
  };

  /** @type {BootedApp['change']} */
  const change = async ({ dataset = {}, form = null, ...props }) => {
    const target = element('input');
    Object.assign(target, props, { dataset });
    const parent = element('form');
    parent.dataset = form?.dataset || {};
    parent.fields = form?.fields || {};
    target.matches = (selector) => datasetMatches(dataset, selector);
    target.closest = (selector) => {
      if (datasetMatches(dataset, selector)) return target;
      if (selector === 'form' || datasetMatches(parent.dataset, selector)) return parent;
      return null;
    };
    await dispatch(app.listeners, 'change', { target }, settle);
    return parent;
  };

  /** @type {BootedApp['input']} */
  const input = async (props) => {
    const target = element('input');
    Object.assign(target, props);
    await dispatch(app.listeners, 'input', { target }, settle);
  };

  const toasts = () => body.children.filter((box) => Reflect.get(box, 'id') === 'toasts')
    .flatMap((box) => box.children.map((shown) => shown.innerHTML));

  return {
    app,
    record,
    formError: () => formError.textContent,
    show,
    click,
    submit,
    change,
    input,
    toasts,
    answer: (/** @type {string} */ text) => {
      body.dataset.answer = text;
    },
    meanwhile: (/** @type {() => void} */ happens) => {
      Reflect.set(body, 'meanwhile', happens);
    },
    /** The next yes/no question is answered no. */
    decline: () => {
      body.dataset.decline = 'yes';
    },
    data: () => JSON.parse(localStorage.getItem(dataKey) || 'null'),
    load: (/** @type {unknown} */ next) => localStorage.setItem(dataKey, JSON.stringify(next)),
  };
}
