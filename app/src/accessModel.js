// @ts-check
// Custom roles: what may be granted, and what a role reaches. Shared by the server, which decides, and the role
// editor, which only draws. Every combination listed here does something on the server; no other can be saved.

/** @typedef {'view'|'change'|'approve'} Action */
/**
 * @typedef {object} RoleDef
 * @property {string} name
 * @property {Record<string, Action[]>} permissions area to actions
 * @property {string[]} departments empty with no cost centres: the whole company
 * @property {string[]} costCenters
 */

/**
 * @type {Record<string, {label: string, companyWide?: Action[], actions: Partial<Record<Action, string>>}>}
 * companyWide: actions on things that belong to no one person, refused for a role limited to departments.
 */
export const AREAS = {
  captable: { label: 'Cap table', actions: { view: 'See holdings and totals' } },
  people: { label: 'People', actions: { view: 'See person records', change: 'Add people and edit their details' } },
  awards: {
    label: 'Awards',
    actions: { view: 'See awards', change: 'Draft option grants', approve: 'Approve draft option grants' },
  },
  exercises: { label: 'Exercises', actions: { view: 'See exercises', change: 'Record a cash exercise' } },
  documents: { label: 'Documents', companyWide: ['view'], actions: { view: 'Read every uploaded document' } },
  reports: { label: 'Reports', actions: { view: 'Download what this role sees as a CSV file' } },
  fundraising: { label: 'Fundraising', companyWide: ['view'], actions: { view: 'See SAFEs and notes' } },
  valuation: { label: 'Valuation', actions: { view: 'See fair market values' } },
  settings: {
    label: 'Settings',
    companyWide: ['change'],
    actions: { view: 'See the company profile', change: 'Edit the company address and phone' },
  },
  team: { label: 'Team', companyWide: ['view'], actions: { view: 'See who has access' } },
};

/** The narrow saves a custom role may make, with the permission each needs. */
export const OPERATIONS = /** @type {Record<string, [string, Action]>} */ ({
  'person.add': ['people', 'change'],
  'person.update': ['people', 'change'],
  'draft.create': ['awards', 'change'],
  'draft.approve': ['awards', 'approve'],
  'exercise.record': ['exercises', 'change'],
  'company.update': ['settings', 'change'],
});

const MAX_NAME = 80;
const MAX_UNITS = 50;

const fold = (/** @type {unknown} */ v) => String(v ?? '').trim().toLowerCase();

/** @returns {string[]} trimmed, without blanks or repeats */
function units(/** @type {unknown} */ value) {
  const items = Array.isArray(value) ? value : [];
  const seen = new Map();
  for (const item of items) {
    const text = String(item ?? '').trim().slice(0, MAX_NAME);
    if (text && !seen.has(fold(text))) seen.set(fold(text), text);
  }
  return [...seen.values()].slice(0, MAX_UNITS);
}

/**
 * Whether a limit is one: a list of names, or nothing at all. Anything else is a mistake in whoever sent it, and
 * reading it as "no limit" would open the whole company.
 */
const isLimit = (/** @type {unknown} */ value) => value === undefined || value === null || (Array.isArray(value)
  && value.every((item) => typeof item === 'string' && !!item.trim()));

/**
 * Whether a role is limited to some people.
 * @param {Pick<RoleDef, 'departments'|'costCenters'>} role
 * @returns {boolean}
 */
export const isScoped = (role) => role.departments.length > 0 || role.costCenters.length > 0;

/** What stops a role from holding these actions in an area, or ''. */
function areaProblem(/** @type {string} */ area, /** @type {unknown} */ list, /** @type {boolean} */ scoped) {
  const spec = Object.hasOwn(AREAS, area) ? AREAS[area] : null;
  if (!spec || !Array.isArray(list)) return 'That role names an area that does not exist.';
  const labels = /** @type {Record<string, string>} */ (spec.actions);
  for (const action of list) {
    if (!Object.hasOwn(labels, action)) return `${spec.label} has no permission of that kind.`;
    if (scoped && spec.companyWide?.includes(action)) {
      return `${spec.label}: "${labels[action]}" covers the whole company, so it cannot be given to a role limited `
        + 'to departments or cost centres.';
    }
  }
  return '';
}

/**
 * A role definition as it may be stored, or what is wrong with it. Unknown areas and actions are refused, not
 * dropped, so that nobody believes a role grants something it does not.
 * @param {any} input
 * @returns {{role: RoleDef, problem: ''} | {role: null, problem: string}}
 */
export function parseRole(input) {
  const fail = (/** @type {string} */ problem) => ({ role: null, problem });
  const name = String(input?.name ?? '').trim().slice(0, MAX_NAME);
  if (!name) return fail('Give the role a name.');
  if (!isLimit(input?.departments) || !isLimit(input?.costCenters)) {
    return fail('Give the departments and cost centres as lists of names, or leave them out for the whole company.');
  }
  const departments = units(input?.departments);
  const costCenters = units(input?.costCenters);
  const scoped = departments.length > 0 || costCenters.length > 0;
  /** @type {Record<string, Action[]>} */
  const permissions = {};
  for (const [area, list] of Object.entries(input?.permissions || {})) {
    const problem = areaProblem(area, list, scoped);
    if (problem) return fail(problem);
    // changing or approving something one cannot see makes no sense
    const actions = new Set(/** @type {Action[]} */ (list));
    if (actions.size) permissions[area] = [...actions.add('view')].sort();
  }
  if (!Object.keys(permissions).length) return fail('Choose at least one permission.');
  return { role: { name, permissions, departments, costCenters }, problem: '' };
}

/**
 * Whether a custom role holds a permission.
 * @param {RoleDef | null | undefined} role
 * @param {string} area
 * @param {Action} action
 * @returns {boolean}
 */
export const grants = (role, area, action) => !!role && Object.hasOwn(role.permissions, area)
  && role.permissions[area].includes(action);

/**
 * Whether a person is one the role reaches: in any of its departments or cost centres. A person with neither
 * recorded is outside every limited role.
 * @param {RoleDef} role
 * @param {{department?: unknown, costCenter?: unknown} | null | undefined} person
 * @returns {boolean}
 */
export function inScope(role, person) {
  if (!person) return false;
  if (!isScoped(role)) return true;
  const among = (/** @type {string[]} */ list, /** @type {unknown} */ value) => (
    !!fold(value) && list.some((item) => fold(item) === fold(value))
  );
  return among(role.departments, person.department) || among(role.costCenters, person.costCenter);
}
