# Equity Ledger — combined requirements

Scope: the capabilities a full equity-management and company-formation platform is expected to offer,
checked against this app on 2026-12-03. Equity Ledger is its own product, with its own name, look and wording.

Status: ✅ already in the app · 🟡 partial · ❌ missing. Priority: P1 build now, P2 next, P3 later.

## 1. Cap table and ledger
| # | Requirement | Status | Pri |
|---|---|---|---|
| 1.1 | One append-only ledger; every view derived from it | ✅ | — |
| 1.2 | Cap table by stakeholder and by class, as of any date | ✅ | — |
| 1.3 | Securities table with filters, choosing columns, and per-security actions (cancel, transfer, repurchase) | 🟡 | P1 |
| 1.4 | Prepare issuances as draft sets, then issue | ✅ | — |
| 1.5 | Reusable vesting schedule templates (cliff, monthly/quarterly, acceleration) | ❌ | P1 |
| 1.6 | Share certificates, with surrender and reissue | ✅ | — |
| 1.7 | Scenarios: priced round, SAFE conversion, exit payout | ✅ | — |

## 2. Equity awards
| # | Requirement | Status | Pri |
|---|---|---|---|
| 2.1 | Stock options (ISO/NSO), plans and pools | ✅ | — |
| 2.2 | RSUs: vest then settle into shares (no exercise price) | 🟡 | P1 |
| 2.3 | RSAs: shares issued up front, unvested shares subject to repurchase | 🟡 | P1 |
| 2.4 | SARs: vested units exercised for the gain over base price (cash or shares) | ❌ | P1 |
| 2.5 | Warrants: issue, exercise and expiry | 🟡 | P1 |
| 2.6 | Exercises, and surrenders/forfeitures of awards, as their own screens | 🟡 | P1 |
| 2.7 | Stock-comp expense (ASC 718) report (see MODELLING-AND-EXPENSE.md; needs accountant review) | ✅ | P2 |

## 3. Reports
| # | Requirement | Status | Pri |
|---|---|---|---|
| 3.1 | Built-in report library | ✅ | — |
| 3.2 | Custom report builder: pick source, columns, filters; preview; save | ❌ | P1 |
| 3.3 | Open Cap Table Format (OCF) export | ❌ | P1 |
| 3.4 | Scheduled reports with run log | ❌ | P3 (needs a server) |

## 4. Documents and templates
| # | Requirement | Status | Pri |
|---|---|---|---|
| 4.1 | Co-founder packet: stock purchase agreement, board consent, IP assignment, 83(b), sent for signature | ✅ | — |
| 4.2 | Joint escrow instructions and stock assignment separate from certificate in the founder package | ❌ | P1 |
| 4.3 | Fill-in 83(b) election for any restricted grant, and a record of mailing proof (tracking number, date) | ✅ | — |
| 4.4 | Advisor agreement with equity | ✅ | — |
| 4.5 | Employee offer letter with optional equity grant | ❌ | P1 |
| 4.6 | Consulting agreement: company and individual versions | 🟡 | P1 |
| 4.7 | Indemnification agreement | ❌ | P2 |
| 4.8 | Sales and website: SaaS agreement, software license, beta agreement, terms of use, privacy policy | ❌ | P2 |
| 4.9 | Governance: name-change amendment, "doing business as" registration | ❌ | P3 |
| 4.10 | Data room and document vault by category (incorporation, tax ID, ownership) | 🟡 | P2 |
| 4.11 | SAFE drafting and sending | ✅ | — |

## 5. Compliance and tax
| # | Requirement | Status | Pri |
|---|---|---|---|
| 5.1 | 409A estimate and history | ✅ | — |
| 5.2 | QSBS check, Form 3921, Rule 701, Delaware franchise tax, deadlines | ✅ | — |
| 5.3 | 83(b) filings tracker across all holders | 🟡 | P1 |

## 6. People and access
| # | Requirement | Status | Pri |
|---|---|---|---|
| 6.1 | Stakeholder records and invites | ✅ | — |
| 6.2 | Holder portal: a holder signs in and sees only their own holdings, vesting and documents | ❌ | P2 |
| 6.3 | Tasks and notifications (signatures due, filings due) | ❌ | P2 |
| 6.4 | Communication hub: messages to holders | ❌ | P3 |

## 7. Liquidity and insights
| # | Requirement | Status | Pri |
|---|---|---|---|
| 7.1 | Tender offers / secondaries | ❌ | P3 |
| 7.2 | Market benchmarks for SAFE terms and comp | 🟡 | P3 |

## Out of scope
Incorporation filing, registered agent service, banking/payroll/insurance referrals;
emailed scheduled reports and real multi-user servers (this app stores data in the browser only).
