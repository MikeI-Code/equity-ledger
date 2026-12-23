// A very small DOM stand-in, enough to load main.js in Node, read the HTML each page renders and fire the
// events its handlers listen for. It is test support only and is never bundled.
import { registerHooks } from 'node:module';

/** 2026-12-23T10:00Z is the same calendar day in every time zone the test runner uses. */
export const NOW = Date.UTC(2026, 11, 23, 10, 0, 0);

const EMAIL = 'ada@example.test';

/**
 * Replaces the clock and the random source so two runs render the same bytes.
 * @returns {() => void} restarts the random sequence
 */
export function freezeTimeAndRandom() {
  // pages print local dates and times; the zone tests live elsewhere, this one only compares bytes
  process.env.TZ = 'UTC';
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) {
      if (args.length) super(...args);
      else super(NOW);
    }

    static now() {
      return NOW;
    }
  };
  let seed = 1;
  Math.random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
  // the two-step sign-in secret comes from here
  crypto.getRandomValues = (array) => array.fill(7);
  return () => {
    seed = 1;
  };
}

/** Does a dataset satisfy a `[data-x]` or `[data-x="v"]` selector (or a list of them)? */
function datasetMatches(dataset, selector) {
  return selector.split(',').some((part) => {
    const found = /^\s*(?:form)?\[data-([\w-]+)(?:="([^"]*)")?\]\s*$/.exec(part);
    if (!found) return false;
    const key = found[1].replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
    return key in dataset && (found[2] === undefined || dataset[key] === found[2]);
  });
}

/** An element that remembers what was written to it and hands out the same child for the same selector. */
function element(tag = 'div') {
  const found = new Map();
  const listeners = {};
  const attributes = {};
  const self = {
    tagName: tag.toUpperCase(),
    innerHTML: '',
    textContent: '',
    className: '',
    value: '',
    dataset: {},
    style: {},
    children: [],
    listeners,
    classList: { add() {}, remove() {}, toggle: () => false, contains: () => false },
    addEventListener: (type, handler) => (listeners[type] ||= []).push(handler),
    removeEventListener() {},
    setAttribute: (name, value) => {
      attributes[name] = String(value);
    },
    getAttribute: (name) => attributes[name] ?? null,
    removeAttribute: (name) => delete attributes[name],
    appendChild: (child) => {
      self.children.push(child);
      return child;
    },
    querySelector: (selector) => {
      if (!found.has(selector)) found.set(selector, element());
      return found.get(selector);
    },
    querySelectorAll: () => [],
    closest: () => null,
    matches: () => false,
    remove() {},
    before() {},
    focus() {},
    scrollIntoView() {},
    click: () => self.onClick?.(self),
  };
  self.firstElementChild = null;
  return self;
}

/** A Web Storage stand-in. */
function storage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
  };
}

/** Runs the listeners of one event type in order, honouring stopImmediatePropagation. */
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

/** Puts the browser globals in place. */
function installGlobals(app, body, record) {
  const documentStub = element('document');
  Object.assign(documentStub, {
    body,
    documentElement: element('html'),
    activeElement: null,
    visibilityState: 'visible',
    title: '',
    querySelector: () => null,
    getElementById: (id) => (id === 'app' ? app : null),
    createElement: (tag) => {
      const made = element(tag);
      if (tag === 'a') made.onClick = (link) => record.downloads.push(link.download);
      // plain() reads the text of a fragment of HTML
      if (tag === 'div') {
        let html = '';
        Object.defineProperty(made, 'innerHTML', {
          get: () => html,
          set: (value) => {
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
    setTimeout: (handler, ms) => (ms ? 0 : setImmediate(handler)),
    CSS: { escape: String },
    FormData: class {
      constructor(form) {
        this.pairs = Object.entries(form.fields || {}).flatMap(([key, value]) => [value].flat().map((v) => [key, v]));
      }

      get(key) {
        return this.pairs.find((pair) => pair[0] === key)?.[1] ?? null;
      }

      getAll(key) {
        return this.pairs.filter((pair) => pair[0] === key).map((pair) => pair[1]);
      }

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
    record.blobs.push(blob);
    return 'blob:test';
  };
  URL.revokeObjectURL = () => {};
}

/** Lets pending promises run and answers any yes/no dialog with yes. */
async function answerDialogs(body) {
  for (let turn = 0; turn < 5; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    const layer = body.children.find((child) => child.className.includes('confirm-layer'));
    if (!layer) continue;
    body.children.splice(body.children.indexOf(layer), 1);
    for (const handler of layer.querySelector('form').listeners.submit || []) {
      handler({ preventDefault() {}, stopPropagation() {} });
    }
  }
}

/**
 * Loads main.js against the stand-in, signed in to a browser-only account.
 * @param {object | null} company the company data to start with (null shows onboarding)
 * @returns {Promise<object>} helpers to show pages and fire events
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
  await import('./main.js');
  const settle = () => answerDialogs(body);
  await settle();

  const show = (hash) => {
    location.hash = hash;
    for (const handler of window.listeners.hashchange) handler();
    return app.innerHTML;
  };

  const click = async (dataset) => {
    const target = element('button');
    target.dataset = dataset;
    target.closest = (selector) => (datasetMatches(dataset, selector) ? target : null);
    await dispatch(app.listeners, 'click', { target }, settle);
  };

  const submit = async (dataset, fields = {}, extra = {}) => {
    const form = element('form');
    form.dataset = dataset;
    form.fields = fields;
    form.closest = (selector) => (selector === 'form' || datasetMatches(dataset, selector) ? form : null);
    await dispatch(app.listeners, 'submit', { target: form, ...extra }, settle);
  };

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
  };

  return {
    app,
    record,
    formError: () => formError.textContent,
    show,
    click,
    submit,
    change,
    data: () => JSON.parse(localStorage.getItem(dataKey)),
    load: (next) => localStorage.setItem(dataKey, JSON.stringify(next)),
  };
}
