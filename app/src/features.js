// @ts-check
// Every feature module of the app. Add a feature by writing its module and listing it here; main.js stays as it is.
// The order matters where one navigation entry is placed after another.

import { antiDilutionFeature } from './antiDilutionPages.js';
import { awardFeature } from './awardPages.js';
import { complianceFeature } from './compliancePages.js';
import { departureFeature } from './departurePages.js';
import { documentFeature } from './documentPages.js';
import { equityEventFeature } from './equityEventPages.js';
import { governanceFeature } from './governancePages.js';
import { grantFeature } from './grantPages.js';
import { personFeature } from './personPages.js';
import { expenseFeature } from './expensePages.js';
import { planFeature } from './planPages.js';
import { proFormaFeature } from './proFormaPages.js';
import { reportFeature } from './reportPages.js';
import { scenarioFeature } from './scenarioPages.js';
import { statementsFeature } from './statementPages.js';
import { tagFeature } from './tagPages.js';

/**
 * @param {import('./pageContext.js').PageContext} context
 * @returns {import('./registry.js').Feature[]}
 */
export function appFeatures(context) {
  return [
    documentFeature(context),
    statementsFeature(context),
    complianceFeature(context),
    governanceFeature(context),
    scenarioFeature(context),
    reportFeature(context),
    departureFeature(context),
    equityEventFeature(context),
    planFeature(context),
    grantFeature(context),
    awardFeature(context),
    personFeature(context),
    tagFeature(context),
    antiDilutionFeature(context),
    proFormaFeature(context),
    expenseFeature(context),
  ];
}
