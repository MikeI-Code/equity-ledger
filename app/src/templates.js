import { priceDigits } from './fmt.js';
// Agreement templates. Each one asks for a few terms, fills in the company and the other party
// from the records, and returns a printable first draft. The wording is plain and generic, written
// for this app; every draft should be reviewed by a lawyer before anyone signs it.
import { page } from './docs.js';
import { SERIES_SEED_TEMPLATES } from './forms/seriesSeed.js';
import { multiplyMoney } from './money.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const usd = (x) => '$' + Number(x || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: priceDigits(x) });
const n = (x) => Math.round(+x || 0).toLocaleString('en-US');
const sig = (a, b) => `<div class="sig"><div>${a}</div><div>${b}</div></div>`;

// field: { name, label, type: party|text|number|date|select, options?, value? }
export const TEMPLATES = [
  {
    id: 'nda', name: 'Mutual confidentiality agreement', category: 'Agreements',
    blurb: 'Both sides keep each other\'s non-public information private while exploring a deal.',
    fields: [{ name: 'party', label: 'Other party', type: 'party' }, { name: 'purpose', label: 'Purpose', type: 'text', value: 'evaluating a possible business relationship' }, { name: 'years', label: 'Years confidentiality lasts', type: 'number', value: 3 }, { name: 'date', label: 'Effective date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Mutual Confidentiality Agreement</h1><p class="sub">${esc(co.name)} and ${esc(party)} · effective ${esc(v.date)}</p>
    <h2>1. What is covered</h2><p>"Confidential information" is anything one side shares with the other for the purpose of ${esc(v.purpose)} that is marked confidential or that a reasonable person would understand to be confidential. It does not include information that is public through no fault of the receiver, was already known to the receiver, is received from someone free to share it, or is developed independently.</p>
    <h2>2. Obligations</h2><p>Each side will use the other's confidential information only for that purpose, share it only with its own people who need it and are bound by similar duties, and protect it with at least reasonable care.</p>
    <h2>3. Required disclosure</h2><p>If the law or a court requires disclosure, the receiver may disclose what is required after giving prompt notice where allowed.</p>
    <h2>4. Term and return</h2><p>These duties last ${n(v.years)} years from the effective date (trade secrets for as long as they remain secret). On request, each side returns or destroys the other's information.</p>
    <h2>5. General</h2><p>No licence or obligation to do a deal is created. Either side may seek an injunction for a breach. This agreement is governed by the laws of the State of ${esc(co.state || '________')}.</p>${sig(esc(co.name), esc(party))}`,
  },
  {
    id: 'advisor', name: 'Advisor agreement with equity', category: 'Equity',
    blurb: 'An advisor helps the company and earns options or shares that vest monthly.',
    fields: [{ name: 'party', label: 'Advisor', type: 'party' }, { name: 'shares', label: 'Shares or options', type: 'number', value: 10000 }, { name: 'form', label: 'Paid as', type: 'select', options: ['Non-qualified stock options', 'Restricted stock'] }, { name: 'months', label: 'Vesting months', type: 'number', value: 24 }, { name: 'hours', label: 'Hours per month', type: 'number', value: 4 }, { name: 'date', label: 'Start date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Advisor Agreement</h1><p class="sub">${esc(co.name)} and ${esc(party)} · starting ${esc(v.date)}</p>
    <h2>1. Services</h2><p>The advisor will give advice in their area of expertise, attend meetings when reasonably asked, and make introductions where useful, expected to take about ${n(v.hours)} hours a month.</p>
    <h2>2. Equity</h2><p>Subject to board approval, the company will grant the advisor ${n(v.shares)} shares of common stock as ${esc(v.form.toLowerCase())}, vesting in equal monthly instalments over ${n(v.months)} months from the start date while the advisor continues to serve. ${v.form.startsWith('Non') ? 'The exercise price will equal the fair market value of the common stock on the grant date.' : 'Unvested shares may be repurchased by the company at the price paid if the relationship ends.'}</p>
    <h2>3. Independent status</h2><p>The advisor is not an employee and is responsible for their own taxes.</p>
    <h2>4. Confidentiality and ideas</h2><p>The advisor keeps the company's information confidential and assigns to the company any work product created for it under this agreement.</p>
    <h2>5. Ending</h2><p>Either side may end this agreement at any time with written notice; vesting stops on that date.</p>${sig(esc(co.name), esc(party))}`,
  },
  {
    id: 'ip', name: 'Invention and IP assignment', category: 'Agreements',
    blurb: 'A founder, employee or contractor confirms the company owns what they create for it.',
    fields: [{ name: 'party', label: 'Person', type: 'party' }, { name: 'prior', label: 'Prior inventions kept (or "None")', type: 'text', value: 'None' }, { name: 'date', label: 'Effective date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Confidential Information and Invention Assignment Agreement</h1><p class="sub">${esc(co.name)} and ${esc(party)} · effective ${esc(v.date)}</p>
    <h2>1. Assignment</h2><p>${esc(party)} assigns to the company all rights in inventions, code, designs, works and know-how that they create, alone or with others, while working with the company that relate to its business or come from its resources, including anything created before this date for the company.</p>
    <h2>2. Excluded prior inventions</h2><p>The following remain the person's own: ${esc(v.prior)}. If any is used in company work, the company receives a free, permanent, worldwide licence to use it.</p>
    <h2>3. Confidentiality</h2><p>The person keeps the company's non-public information confidential during and after the relationship and returns company property when it ends.</p>
    <h2>4. Help with filings</h2><p>The person will sign documents needed to register or protect the company's rights, at the company's expense.</p>
    <h2>5. Limits</h2><p>This doesn't cover inventions made entirely on the person's own time and equipment that don't relate to the company's business, where state law protects them.</p>${sig(esc(co.name), esc(party))}`,
  },
  {
    id: 'contractor', name: 'Independent contractor agreement', category: 'Agreements',
    blurb: 'Scope, fees and ownership of work for an outside contractor.',
    fields: [{ name: 'party', label: 'Contractor', type: 'party' }, { name: 'scope', label: 'Work to be done', type: 'text', value: 'software development services' }, { name: 'rate', label: 'Fee', type: 'number', value: 100 }, { name: 'unit', label: 'Per', type: 'select', options: ['hour', 'month', 'project'] }, { name: 'days', label: 'Days to pay invoices', type: 'number', value: 30 }, { name: 'date', label: 'Start date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Independent Contractor Agreement</h1><p class="sub">${esc(co.name)} and ${esc(party)} · starting ${esc(v.date)}</p>
    <h2>1. Work</h2><p>The contractor will provide ${esc(v.scope)}, deciding how and when the work is done.</p>
    <h2>2. Payment</h2><p>The company will pay ${usd(v.rate)} per ${esc(v.unit)} within ${n(v.days)} days of receiving each invoice. The contractor pays their own expenses and taxes unless agreed otherwise in writing.</p>
    <h2>3. Ownership</h2><p>Work product made for the company belongs to the company once paid for, and the contractor assigns all rights in it.</p>
    <h2>4. Confidentiality</h2><p>The contractor keeps the company's information confidential.</p>
    <h2>5. Status and ending</h2><p>The contractor is not an employee and receives no benefits. Either side may end this agreement with 14 days' written notice; the company pays for work done up to then.</p>${sig(esc(co.name), esc(party))}`,
  },
  {
    id: 'founderstock', name: 'Founder stock purchase with vesting', category: 'Equity',
    blurb: 'A founder buys common stock; unvested shares can be bought back if they leave. Includes an 83(b) reminder.',
    fields: [{ name: 'party', label: 'Founder', type: 'party' }, { name: 'shares', label: 'Shares', type: 'number', value: 4000000 }, { name: 'price', label: 'Price per share', type: 'number', value: 0.0001 }, { name: 'months', label: 'Vesting months', type: 'number', value: 48 }, { name: 'cliff', label: 'Cliff months', type: 'number', value: 12 }, { name: 'date', label: 'Purchase date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Common Stock Purchase Agreement</h1><p class="sub">${esc(co.name)} and ${esc(party)} · ${esc(v.date)}</p>
    <h2>1. Purchase</h2><p>${esc(party)} buys ${n(v.shares)} shares of common stock at ${usd(v.price)} per share, ${usd(multiplyMoney(v.shares, v.price))} in total, paid in cash or by assignment of technology.</p>
    <h2>2. Vesting and repurchase right</h2><p>The shares vest over ${n(v.months)} months: ${v.cliff ? `${Math.round(v.cliff / v.months * 100)}% after ${n(v.cliff)} months, then` : ''} monthly instalments, while the founder keeps working with the company. If service ends, the company may buy back unvested shares at the original price within 90 days.</p>
    <h2>3. Transfer limits</h2><p>Unvested shares can't be sold or transferred. Vested shares remain subject to the company's bylaws and any right of first refusal.</p>
    <h2>4. Taxes</h2><p>The founder should consider filing a Section 83(b) election with the IRS <b>within 30 days of ${esc(v.date)}</b>, so that tax is based on today's value rather than the value when shares vest. The company doesn't give tax advice.</p>${sig(esc(co.name), esc(party))}`,
  },
  {
    id: 'warrant', name: 'Warrant to buy shares', category: 'Equity',
    blurb: 'A lender or partner gets the right to buy shares at a fixed price before a date.',
    fields: [{ name: 'party', label: 'Holder', type: 'party' }, { name: 'shares', label: 'Shares', type: 'number', value: 50000 }, { name: 'cls', label: 'Class', type: 'class' }, { name: 'price', label: 'Exercise price per share', type: 'number', value: 1 }, { name: 'years', label: 'Years until it expires', type: 'number', value: 10 }, { name: 'date', label: 'Issue date', type: 'date' }],
    render: ({ co, v, party, cls }) => `<h1>Warrant to Purchase Stock</h1><p class="sub">${esc(co.name)} · issued to ${esc(party)} on ${esc(v.date)}</p>
    <h2>1. Right to buy</h2><p>The holder may buy up to ${n(v.shares)} shares of ${esc(cls)} at ${usd(v.price)} per share, in whole or in part, at any time until ${esc(v.years)} years after the issue date.</p>
    <h2>2. How to exercise</h2><p>The holder gives written notice and pays the exercise price, or elects a net exercise in which shares worth the exercise price are withheld.</p>
    <h2>3. Adjustments</h2><p>The number of shares and the price adjust proportionally for stock splits, dividends paid in stock and similar changes. In a merger or sale, the warrant is exercised, assumed or ends as the board decides with notice to the holder.</p>
    <h2>4. Securities law</h2><p>The warrant and shares are not registered and may be transferred only with an exemption.</p>${sig(esc(co.name), esc(party))}`,
  },
  {
    id: 'promissory', name: 'Promissory note (loan)', category: 'Debt',
    blurb: 'A simple loan to the company with interest and a repayment date.',
    fields: [{ name: 'party', label: 'Lender', type: 'party' }, { name: 'amount', label: 'Principal', type: 'number', value: 100000 }, { name: 'rate', label: 'Interest % per year', type: 'number', value: 8 }, { name: 'due', label: 'Repayment date', type: 'date' }, { name: 'secured', label: 'Security', type: 'select', options: ['Unsecured', 'Secured by company assets'] }, { name: 'date', label: 'Loan date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Promissory Note</h1><p class="sub">${usd(v.amount)} · ${esc(v.date)}</p>
    <p>For value received, ${esc(co.name)} promises to pay ${esc(party)} the principal of ${usd(v.amount)} with simple interest at ${(+v.rate).toFixed(2)}% per year, on or before ${esc(v.due)}.</p>
    <h2>1. Payment</h2><p>The company may prepay all or part at any time without penalty. Payments are applied first to interest, then to principal.</p>
    <h2>2. Default</h2><p>If the company doesn't pay within 15 days of the due date, or becomes insolvent, the whole balance becomes payable at once.</p>
    <h2>3. Security</h2><p>${v.secured === 'Unsecured' ? 'This note is unsecured.' : 'This note is secured by the company\'s assets under a separate security agreement.'}</p>
    <h2>4. General</h2><p>Governed by the laws of the State of ${esc(co.state || '________')}. Changes require the written agreement of both parties.</p>${sig(esc(co.name), esc(party))}`,
  },
  {
    id: 'consent', name: 'Board written consent (general)', category: 'Corporate',
    blurb: 'Record any board decision without a meeting.',
    fields: [{ name: 'resolution', label: 'What the board approves', type: 'text', value: 'opening a bank account with ________' }, { name: 'date', label: 'Date', type: 'date' }],
    render: ({ co, v }) => `<h1>Action by Written Consent of the Board of Directors</h1><p class="sub">${esc(co.name)} · ${esc(v.date)}</p>
    <p>The undersigned, being all the directors of the company, adopt the following resolution without a meeting:</p>
    <p><b>Resolved</b>, that the company approves ${esc(v.resolution)}; and that the officers are authorized to sign all documents and take all actions needed to carry it out.</p>
    <p>This consent may be signed in counterparts and electronically.</p>${sig('Director', 'Director')}`,
  },
  {
    id: 'escrow', name: 'Joint escrow instructions', category: 'Equity',
    blurb: 'The company secretary holds a founder\'s signed stock assignment so unvested shares can be bought back. Goes with the stock purchase agreement.',
    fields: [{ name: 'party', label: 'Holder', type: 'party' }, { name: 'agent', label: 'Escrow agent (usually the secretary)', type: 'text', value: 'the Secretary of the company' }, { name: 'shares', label: 'Shares held in escrow', type: 'number', value: 4000000 }, { name: 'date', label: 'Date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Joint Escrow Instructions</h1><p class="sub">${esc(co.name)}, ${esc(party)} and ${esc(v.agent)} · ${esc(v.date)}</p>
    <p>${esc(party)} (the "holder") has bought ${n(v.shares)} shares of common stock from ${esc(co.name)} (the "company") under a stock purchase agreement of this date. That agreement lets the company buy back shares that have not vested if the holder stops working with the company. These instructions make sure the company can do that. ${esc(v.agent)} is the "escrow agent".</p>
    <h2>1. What goes into escrow</h2><p>The holder gives the escrow agent the stock certificate or a record of the shares, together with a stock assignment separate from certificate, signed by the holder and with the date, number of shares and buyer left blank. The agent holds these for the holder and the company.</p>
    <h2>2. If the company buys shares back</h2><p>If the company exercises its repurchase right, it gives the agent and the holder written notice and delivers the repurchase price. The agent then fills in the blanks in the assignment for the shares being bought back, delivers those shares to the company, and delivers the price to the holder. Each side accepts the agent's good-faith reading of the notice.</p>
    <h2>3. As shares vest</h2><p>When shares vest, the agent releases them to the holder within 10 days of the holder's written request, once the company confirms the vesting. All remaining shares are released when the last of them vests, unless the company has given notice of a repurchase.</p>
    <h2>4. Holder's rights while in escrow</h2><p>The holder can vote the shares and receives any dividends paid on them. Any stock received because of a split or similar change is added to the escrow and treated the same way.</p>
    <h2>5. The agent</h2><p>The agent acts only as these instructions say, is not liable for anything done in good faith, and may resign on 10 days' written notice, after which the company names a replacement. The agent is not paid extra for this role. If the company and the holder disagree, the agent may hold the shares until they agree or a court decides.</p>
    <h2>6. Ending</h2><p>These instructions end when all escrowed shares have been released or bought back. Notices go to the addresses each party has given in writing.</p>
    <p class="note">General template. Have a lawyer review it, and the stock purchase agreement it supports, before anyone signs.</p>${sig(esc(co.name), esc(party))}<div class="sig"><div>${esc(v.agent)} (escrow agent)</div><div></div></div>`,
  },
  {
    id: 'stockassign', name: 'Stock assignment separate from certificate', category: 'Equity',
    blurb: 'A signed blank transfer power the company can use to take back repurchased shares without chasing the holder.',
    fields: [{ name: 'party', label: 'Holder', type: 'party' }, { name: 'shares', label: 'Shares assigned (leave 0 to fill in later)', type: 'number', value: 0 }, { name: 'cls', label: 'Class', type: 'class' }, { name: 'date', label: 'Date signed', type: 'date' }],
    render: ({ co, v, party, cls }) => `<h1>Stock Assignment Separate from Certificate</h1><p class="sub">${esc(co.name)} · signed ${esc(v.date)}</p>
    <p>For value received, <b>${esc(party)}</b> assigns and transfers to <b>${esc(co.name)}</b> ${+v.shares ? `<b>${n(v.shares)}</b>` : '________'} shares of ${esc(cls)} of the company standing in the holder's name on the company's books, and appoints the company's secretary as attorney-in-fact to transfer those shares on the company's books, with power to substitute another.</p>
    <p>This assignment is delivered under the joint escrow instructions and the stock purchase agreement between the holder and the company. It may be completed and used only to transfer shares that the company is entitled to buy back, or that must be returned to it, under those documents. The number of shares and the date are filled in only at that time.</p>
    <p>Holder's address: ________________________________</p>
    <p class="note">Sign and leave the share count and date blank unless this is being completed for a specific repurchase. General template; review with a lawyer.</p>
    <div class="sig"><div>${esc(party)}, holder</div><div>Date: ${esc(v.date)}</div></div>`,
  },
  {
    id: 'election83b', name: 'Section 83(b) election, cover letter and company copy', category: 'Tax',
    blurb: 'Fill-in 83(b) election for any restricted stock grant, a cover letter to the IRS, and the statement for the company. Must be mailed within 30 days.',
    fields: [{ name: 'party', label: 'Taxpayer', type: 'party' }, { name: 'address', label: 'Taxpayer address', type: 'text', value: '________________' }, { name: 'tin', label: 'Taxpayer ID (leave as placeholder; fill in by hand)', type: 'text', value: '_____-____-_______' }, { name: 'shares', label: 'Shares', type: 'number', value: 4000000 }, { name: 'cls', label: 'Class', type: 'class' }, { name: 'date', label: 'Date shares were transferred', type: 'date' }, { name: 'year', label: 'Tax year', type: 'text', value: String(new Date().getFullYear()) }, { name: 'restrictions', label: 'Restrictions', type: 'text', value: 'the shares vest over 48 months with a 12-month cliff, and the company may buy back unvested shares at the original price if service ends' }, { name: 'fmv', label: 'Fair market value per share', type: 'number', value: 0.0001 }, { name: 'price', label: 'Amount paid per share', type: 'number', value: 0.0001 }, { name: 'irs', label: 'IRS office address (for your state)', type: 'text', value: '________________' }],
    render: ({ co, v, party, cls: name }) => {
      const cls = /stock|share/i.test(name) ? name : name + ' stock';
      const total = multiplyMoney(v.shares, v.fmv), paid = multiplyMoney(v.shares, v.price), inc = Math.max(0, total - paid);
      // Election text: sample language from IRS Rev. Proc. 2012-29, section 6.02 (public domain); only the blanks are filled.
      return `<h1>Section 83(b) Election</h1>
    <p>The undersigned taxpayer hereby elects, pursuant to § 83(b) of the Internal Revenue Code of 1986, as amended, to include in gross income as compensation for services the excess (if any) of the fair market value of the shares described below over the amount paid for those shares.</p>
    <ol><li>The name, taxpayer identification number, address of the undersigned, and the taxable year for which this election is being made are:<br>Taxpayer’s name: ${esc(party)}<br>Taxpayer’s Social Security number: ${esc(v.tin)}<br>Address: ${esc(v.address)}<br>Taxable year: calendar year ${esc(v.year)}</li>
    <li>The property which is the subject of this election is ${n(v.shares)} shares of ${esc(cls)} of ${esc(co.name).replace(/\.$/, '')}.</li>
    <li>The property was transferred to the undersigned on ${esc(v.date)}.</li>
    <li>The property is subject to the following restrictions: ${esc(v.restrictions)}.</li>
    <li>The fair market value of the property at the time of transfer (determined without regard to any restriction other than a nonlapse restriction as defined in § 1.83-3(h) of the Income Tax Regulations) is: ${usd(v.fmv)} per share x ${n(v.shares)} shares = ${usd(total)}.</li>
    <li>For the property transferred, the undersigned paid ${usd(v.price)} per share x ${n(v.shares)} shares = ${usd(paid)}.</li>
    <li>The amount to include in gross income is ${usd(inc)}. [The result of the amount reported in Item 5 minus the amount reported in Item 6.]</li></ol>
    <p>The undersigned taxpayer will file this election with the Internal Revenue Service office with which taxpayer files his or her annual income tax return not later than 30 days after the date of transfer of the property. A copy of the election also will be furnished to the person for whom the services were performed. Additionally, the undersigned will include a copy of the election with his or her income tax return for the taxable year in which the property is transferred. The undersigned is the person performing the services in connection with which the property was transferred.</p>
    <div class="sig" data-sign="signature date"><div>Taxpayer: ${esc(party)}</div><div>Date</div></div>
    <div style="page-break-before:always"></div>
    <h1>Cover letter to the IRS</h1><p>Internal Revenue Service<br>${esc(v.irs)}</p>
    <p>Re: Section 83(b) election of ${esc(party)}, taxpayer ID ${esc(v.tin)}, tax year ${esc(v.year)}</p>
    <p>Enclosed is an election under Section 83(b) for ${n(v.shares)} shares of ${esc(cls)} of ${esc(co.name)} transferred on ${esc(v.date)}. Please file it and return the enclosed extra copy, stamped as received, in the self-addressed envelope.</p>
    <p>Sincerely,</p>
    <div class="sig" data-sign="signature date"><div>${esc(party)}<br>${esc(v.address)}</div><div>Date</div></div>
    <div style="page-break-before:always"></div>
    <h1>Statement to the company</h1><p class="sub">${esc(co.name)}</p>
    <p>${esc(party)} gives notice that they are filing an election under Section 83(b) for ${n(v.shares)} shares of ${esc(cls)} of ${esc(co.name)}, transferred on ${esc(v.date)}, and attach a copy of the election. The company is asked to keep it with its records of this issuance.</p>
    <div class="sig" data-sign="signature date"><div>${esc(party)}</div><div>Date</div></div>
    <p>Received for the company: ________________________________</p>
    <div style="page-break-before:always"></div>
    <h1>How to file</h1><p class="sub">Instructions for ${esc(party)}. Do not send this page to the IRS.</p>
    <p><b>The election must be mailed within 30 days of the transfer date, ${esc(v.date)}. The deadline cannot be extended.</b></p>
    <ol><li>Check every figure against your signed agreement.</li>
    <li>Print the election and the cover letter. Write your taxpayer ID on both by hand, and any address left blank. Sign and date them if you have not already.</li>
    <li>Mail them to the IRS office where you file your return, by certified mail with return receipt requested, with an extra copy and a stamped envelope addressed to you.</li>
    <li>Keep the signed copy, the mailing receipt and the return receipt as proof.</li>
    <li>Give the company the statement and a copy of the election, and tell it the mailing date and tracking number.</li></ol>
    <p>The IRS also has its own version, Form 15620, at irs.gov. Use one or the other, not both.</p>
    <p class="note">The election uses the sample wording in IRS Rev. Proc. 2012-29, section 6, https://www.irs.gov/irb/2012-28_IRB (U.S. government work, public domain). Review with a lawyer before signing.</p>
    <p class="note">General information, not tax advice. Ask a tax adviser before filing; mistakes or a missed deadline cannot be fixed later.</p>`;
    },
  },
  {
    id: 'offer', name: 'Employee offer letter with optional equity', category: 'Employment',
    blurb: 'A plain offer: title, pay, start date, at-will employment, and an optional stock option or RSU grant that depends on signing the IP agreement.',
    fields: [{ name: 'party', label: 'Candidate', type: 'party' }, { name: 'title', label: 'Job title', type: 'text', value: 'Software Engineer' }, { name: 'manager', label: 'Reports to', type: 'text', value: 'the CEO' }, { name: 'salary', label: 'Annual salary', type: 'number', value: 150000 }, { name: 'start', label: 'Start date', type: 'date' }, { name: 'equity', label: 'Equity', type: 'select', options: ['None', 'Stock options', 'Restricted stock units'] }, { name: 'shares', label: 'Shares (options or RSUs)', type: 'number', value: 20000 }, { name: 'months', label: 'Vesting months', type: 'number', value: 48 }, { name: 'cliff', label: 'Cliff months', type: 'number', value: 12 }, { name: 'expires', label: 'Offer open until', type: 'date' }],
    render: ({ co, v, party }) => { const eq = v.equity !== 'None'; return `<h1>Offer of Employment</h1><p class="sub">${esc(co.name)} to ${esc(party)}</p>
    <p>Dear ${esc(party)}, we are pleased to offer you a job at ${esc(co.name)}. This letter sets out the main terms.</p>
    <h2>1. Role</h2><p>You will be ${esc(v.title)}, reporting to ${esc(v.manager)}, starting on ${esc(v.start)}. You will work full time and follow company policies.</p>
    <h2>2. Pay and benefits</h2><p>Your salary is ${usd(v.salary)} a year, paid on the company's regular pay dates and subject to tax withholding. You may join the benefit plans offered to employees on the terms of those plans.</p>
    ${eq ? `<h2>3. Equity</h2><p>Subject to board approval, the company will recommend granting you ${n(v.shares)} ${v.equity === 'Stock options' ? 'stock options at an exercise price equal to the fair market value of the common stock on the grant date' : 'restricted stock units'}. The grant vests over ${n(v.months)} months from your start date${v.cliff ? `, with nothing vesting before ${n(v.cliff)} months` : ''}, as long as you keep working for the company. The grant is governed by the company's equity plan and a separate grant agreement, which control if they differ from this letter. Nothing here promises a particular value.</p>` : ''}
    <h2>${eq ? 4 : 3}. At-will employment</h2><p>Employment is at will. You or the company may end it at any time, with or without cause or notice. This letter is not a promise of employment for any set period, and only a written agreement signed by an officer can change this.</p>
    <h2>${eq ? 5 : 4}. Conditions</h2><p>This offer depends on you signing the company's confidential information and invention assignment agreement before your first day${eq ? ' (the equity grant depends on it too)' : ''}, proving you may work in the United States, and any background check you have agreed to. You confirm you are not bound by agreements that would stop you doing this job and will not bring anyone else's confidential information.</p>
    <h2>${eq ? 6 : 5}. Accepting</h2><p>This offer is open until ${esc(v.expires)}. To accept, sign and return a copy of this letter. This letter and the agreement above are the whole agreement about your employment and replace earlier discussions.</p>
    <p class="note">General template. Pay, equity and at-will wording vary by state; have a lawyer review it before sending.</p>${sig(esc(co.name), `${esc(party)}<br>Date: ________`)}`; },
  },
  {
    id: 'consulting-individual', name: 'Consulting agreement (individual consultant)', category: 'Agreements',
    blurb: 'The company engages an individual as a consultant: services, fees, expenses, ownership, and independent status.',
    fields: [{ name: 'party', label: 'Consultant', type: 'party' }, { name: 'scope', label: 'Services', type: 'text', value: 'product design consulting' }, { name: 'rate', label: 'Fee', type: 'number', value: 150 }, { name: 'unit', label: 'Per', type: 'select', options: ['hour', 'month', 'project'] }, { name: 'days', label: 'Days to pay invoices', type: 'number', value: 30 }, { name: 'notice', label: 'Days notice to end', type: 'number', value: 14 }, { name: 'date', label: 'Start date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Consulting Agreement</h1><p class="sub">${esc(co.name)} and ${esc(party)}, an individual · starting ${esc(v.date)}</p>
    <h2>1. Services</h2><p>${esc(party)} will provide ${esc(v.scope)} to ${esc(co.name)}, choosing the methods, tools and hours, and meeting reasonable deadlines the company sets.</p>
    <h2>2. Fees and expenses</h2><p>The company will pay ${usd(v.rate)} per ${esc(v.unit)} within ${n(v.days)} days of each invoice. It will repay pre-approved expenses with receipts. The consultant is responsible for their own taxes, insurance and equipment.</p>
    <h2>3. Independent status</h2><p>The consultant is not an employee, may work for others, and is not entitled to benefits. The consultant will not say they can bind the company.</p>
    <h2>4. Ownership</h2><p>Everything created for the company under this agreement belongs to the company once paid for, and the consultant assigns all rights in it, including a promise to sign any papers needed. Tools the consultant owned beforehand stay theirs, with a free, permanent licence to the company to use them as part of the work.</p>
    <h2>5. Confidentiality</h2><p>The consultant keeps the company's non-public information confidential during and after the agreement, and uses it only for the services.</p>
    <h2>6. Ending</h2><p>Either side may end this agreement with ${n(v.notice)} days' written notice; the company pays for work done up to then. Sections 4 and 5 continue afterwards.</p>
    <p class="note">General template. Worker classification rules differ by state; review with a lawyer.</p>${sig(esc(co.name), esc(party))}`,
  },
  {
    id: 'consulting-company', name: 'Consulting agreement (consultant is a company)', category: 'Agreements',
    blurb: 'The company engages a consulting firm or the person\'s own entity, with a named lead person on the work.',
    fields: [{ name: 'party', label: 'Lead person at the consultant', type: 'party' }, { name: 'entity', label: 'Consultant company name', type: 'text', value: '________ LLC' }, { name: 'scope', label: 'Services', type: 'text', value: 'product design consulting' }, { name: 'rate', label: 'Fee', type: 'number', value: 150 }, { name: 'unit', label: 'Per', type: 'select', options: ['hour', 'month', 'project'] }, { name: 'days', label: 'Days to pay invoices', type: 'number', value: 30 }, { name: 'notice', label: 'Days notice to end', type: 'number', value: 14 }, { name: 'date', label: 'Start date', type: 'date' }],
    render: ({ co, v, party }) => `<h1>Consulting Agreement</h1><p class="sub">${esc(co.name)} and ${esc(v.entity)} · starting ${esc(v.date)}</p>
    <h2>1. Services</h2><p>${esc(v.entity)} (the "consultant") will provide ${esc(v.scope)} to ${esc(co.name)}. ${esc(party)} will lead the work and may be replaced only with the company's consent. The consultant chooses the methods and hours and meets reasonable deadlines.</p>
    <h2>2. Fees and expenses</h2><p>The company will pay ${usd(v.rate)} per ${esc(v.unit)} to the consultant within ${n(v.days)} days of each invoice, plus pre-approved expenses with receipts. The consultant pays its own people, taxes and insurance.</p>
    <h2>3. Independent status</h2><p>The consultant and its people are not company employees. The consultant is responsible for its staff and guarantees each person working on the services is bound by terms at least as protective of the company as this agreement.</p>
    <h2>4. Ownership</h2><p>Everything created for the company under this agreement belongs to the company once paid for. The consultant assigns, and will have each of its people assign to it, all rights in that work. Tools the consultant owned beforehand stay its own, with a free, permanent licence to the company to use them as part of the work.</p>
    <h2>5. Confidentiality</h2><p>The consultant keeps the company's non-public information confidential during and after the agreement, shares it only with people who need it, and uses it only for the services.</p>
    <h2>6. Ending</h2><p>Either side may end this agreement with ${n(v.notice)} days' written notice; the company pays for work done up to then. Sections 4 and 5 continue afterwards.</p>
    <p class="note">General template. Review with a lawyer, especially if the consultant is a one-person company.</p>${sig(esc(co.name), `${esc(v.entity)}<br>By: ${esc(party)}`)}`,
  },
  ...SERIES_SEED_TEMPLATES,
];

export function renderTemplate(data, t, values) {
  const v = { ...values };
  const co = data.company;
  const party = data.stakeholders.find(s => s.id === v.party)?.name || '________';
  const cls = data.classes.find(c => c.id === v.cls)?.name || 'common stock';
  for (const f of t.fields) {
    if (v[f.name] == null || v[f.name] === '') v[f.name] = f.value ?? (f.type === 'select' ? f.options[0] : f.type === 'date' ? '________' : '');
    if (f.type === 'number') v[f.name] = +v[f.name] || 0;
  }
  return page(t.name, t.render({ co, v, party, cls }));
}
