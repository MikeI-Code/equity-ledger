// @ts-check
// What the holder's page does with the exercise forms. portalMain.js passes its request functions in.

/** @typedef {Record<string, any>} Row */
/**
 * @typedef {object} Portal
 * @property {(path: string, body: Row) => Promise<Row>} api
 * @property {(file: File, note: string) => Promise<Row>} sendFile returns the upload
 */

/** The terms being read, and what was asked to get them. */
let reading = /** @type {{ quote: Row, ask: Row } | null} */ (null);

export const currentQuote = () => reading?.quote || null;
export const closeQuote = () => {
  reading = null;
};

/** What the first form asks for. */
function askFrom(/** @type {Row} */ dataset, /** @type {Row} */ fields) {
  return {
    grantId: dataset.grant, shares: Number(fields.shares), kind: dataset.kind === 'cashout' ? 'cashout' : 'exercise',
    method: fields.method === 'net' ? 'net' : 'cash', early: !!fields.early,
  };
}

/**
 * @param {Portal} portal
 * @param {string} kind the form's data-portal-form
 * @param {Row} dataset the form's data attributes
 * @param {Row} fields what it holds
 * @returns {Promise<string | null>} what to tell the holder; '' for nothing; null when the form is not one of these
 */
export async function submitExerciseForm({ api, sendFile }, kind, dataset, fields) {
  if (kind === 'exercise-quote') {
    const ask = askFrom(dataset, fields);
    const out = await api('/requests/quote', ask);
    reading = { quote: out.quote, ask };
    return '';
  }
  if (kind === 'exercise-sign') {
    if (!reading) return '';
    await api('/requests', { ...reading.ask, name: fields.name, note: fields.note,
      termsHash: reading.quote.termsHash });
    reading = null;
    return 'Signed and sent. The company will review it.';
  }
  if (kind === 'exercise-payment') {
    // the receipt goes first, so that a report never names a file that did not arrive
    const file = fields.receipt;
    const upload = file?.size ? await sendFile(file, 'Payment receipt') : null;
    await api(`/requests/${encodeURIComponent(dataset.id)}/payment`, {
      reference: fields.reference, paidOn: fields.paidOn || '', uploadId: upload?.id || '',
    });
    return 'Thank you. The company will confirm when the money arrives.';
  }
  return null;
}
