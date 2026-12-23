// The domain types of Equity Ledger, read off model.js. Company data is one JSON document: lists of records
// plus one append-only ledger that model.js replays. Types only: nothing here exists at run time.
//
// Fields marked "contract" belong to the agreed ledger contract and are not written by the app yet.

/** 'YYYY-MM-DD'. */
export type Day = string;
/** A full ISO 8601 timestamp. */
export type Instant = string;

/** PHANTOM is cash-settled units: never shares, never in fully diluted totals or the reserve. */
export type AwardType = 'ISO' | 'NSO' | 'RSU' | 'RSA' | 'SAR' | 'WARRANT' | 'PHANTOM';
export type PlanAwardType = AwardType;
export type Acceleration = 'none' | 'single' | 'double';
export type TerminationReason =
  'without_cause' | 'good_reason' | 'for_cause' | 'resignation' | 'death' | 'disability' | 'other';
/** Calendar days after termination by reason; null runs until the award expires (contract). */
export type ExerciseWindow = Partial<Record<TerminationReason | 'default', number | null>>;

export interface Signatory {
  name: string;
  title: string;
  email?: string;
  signs?: string[];
}

export interface Company {
  name: string;
  country?: string;
  state?: string;
  incorporated?: Day;
  currency?: string;
  entityType?: string;
  ein?: string;
  address?: string;
  fileNumber?: string;
  representative?: string;
  phone?: string;
  admin?: { name: string; email: string; title?: string; phone?: string };
  signatories?: Signatory[];
  agent?: { name: string; address: string; through?: Day | '' };
  filings?: { id: string; year: number; filedOn: Day | ''; amount: number }[];
  protective?: { threshold: number; actions: string[] };
  infoTerms?: { annualDays: number; quarterlyDays: number; budget: boolean };
  infoSent?: Record<string, Day>;
  dissolution?: Record<string, Day>;
  charterAuthorized?: number;
}

export interface Stakeholder {
  id: string;
  name: string;
  email?: string;
  type?: string;
  relationship?: string;
  title?: string;
  employeeId?: string;
  costCenter?: string;
  address?: string;
  invitedOn?: Day;
  department?: string;
  /** Other details the company keeps, by name. */
  extra?: Record<string, string>;
}

export interface ShareClass {
  id: string;
  name: string;
  kind: 'common' | 'preferred';
  prefix?: string;
  /** The prefix made up from the first name when none was entered (certNumbers.js). */
  autoPrefix?: string;
  authorized: number;
  issuePrice: number;
  par?: number;
  liqPref?: number;
  participating?: boolean;
  participationCap?: number;
  seniority?: number;
  conversionRatio?: number;
  /** Price protection; absent means none. */
  antiDilution?: 'none' | 'broad' | 'narrow' | 'ratchet';
  proRata?: boolean;
  infoRights?: boolean;
  majorInvestorMin?: number;
  voting?: boolean;
}

/** An equity plan and its reserve (data.pools). The dates and rules after documentId are contract fields. */
export interface Pool {
  id: string;
  name: string;
  classId: string;
  documentId?: string;
  adoptedOn?: Day;
  boardApprovedOn?: Day;
  stockholderApprovedOn?: Day;
  expiresOn?: Day;
  awardTypes?: PlanAwardType[];
  vestingTemplateId?: string;
  exerciseWindow?: ExerciseWindow;
  allowEarlyExercise?: boolean;
  recycle?: boolean;
}

/** A pool as derived from the ledger. */
export interface PoolState extends Pool {
  reservedTotal: number;
  granted: number;
  returned: number;
  available: number;
}

export interface AccelerationTerms {
  acceleration?: Acceleration;
  accel?: Acceleration;
  accelPct?: number | '';
  doubleTriggerWindowMonths?: number | '';
  preWindowMonths?: number | '';
  accelIfNotAssumed?: boolean;
}

export interface VestingTerms extends AccelerationTerms {
  vestStart: Day;
  months: number;
  cliffMonths: number;
  every: number;
}

/** The vesting block of restricted stock. */
export interface Restriction extends VestingTerms {
  original: number;
  /** Units of the grant's schedule used before these, for shares bought early. */
  before?: number;
  terminatedOn?: Day | null;
  terminationReason?: TerminationReason;
}

export interface PerformanceCondition {
  id: string;
  name: string;
  kind: 'event' | 'target' | 'market';
  due: Day;
  units?: number;
  pct?: number;
  minPct?: number;
  maxPct?: number;
}

export interface GrantApproval {
  consentId?: string;
  approvedOn?: Day;
  ref?: string;
}

export interface GrantOffer {
  status: 'offered' | 'accepted' | 'declined' | 'expired';
  expiresOn?: Day;
  acceptedAt?: Instant;
  envelopeId?: string;
  decidedOn?: Day;
}

export interface FmvOverride {
  reason: string;
  by?: string;
  at?: Instant;
  [detail: string]: unknown;
}

/** What every ledger entry carries. */
export interface EntryBase {
  id: string;
  /** The day the event took effect. */
  date: Day;
  recorded?: Instant;
  by?: string;
  note?: string;
  importedFrom?: unknown;
  /** Short labels for finding and grouping entries. */
  tags?: string[];
}

/** What was agreed in another currency; the entry's own figure is it converted at `rate` (currency.js). */
export interface FxRecord {
  currency: string;
  original: number;
  /** Reporting units for one unit of `currency`. */
  rate: number;
  rateDate: Day;
}

export interface FxRate {
  id: string;
  currency: string;
  rate: number;
  date: Day;
  source: string;
  by: string;
  recorded: Instant;
}

export interface TenderOffer {
  id: string;
  name: string;
  classId: string;
  price: number;
  /** 'company', or the stakeholder id of the buyer. */
  buyer: string;
  opensOn: Day;
  closesOn: Day;
  maxShares: number;
  /** 0 for no limit. */
  perHolderLimit: number;
  /** Empty for everyone holding the class. */
  holderIds: string[];
  cancelled?: boolean;
}

export interface IssueEntry extends EntryBase {
  fx?: FxRecord;
  type: 'issue';
  holderId: string;
  classId: string;
  shares: number;
  price?: number;
  label?: string;
  source?: string;
  poolId?: string;
  /** The SAFE or note these shares were issued for. */
  safeId?: string;
  restricted?: Partial<VestingTerms>;
  vesting?: { months: number; cliff?: number; vestStart?: Day } & AccelerationTerms;
  fmvOverride?: FmvOverride;
}

export interface TransferEntry extends EntryBase {
  type: 'transfer';
  certId: string;
  toHolderId: string;
  shares: number;
  pricePerShare?: number;
  /** The tender offer this settles. */
  tenderId?: string;
}

export interface CancelCertEntry extends EntryBase {
  type: 'cancel_cert';
  certId: string;
}

export interface PoolEntry extends EntryBase {
  type: 'pool';
  poolId: string;
  shares: number;
}

export interface GrantEntry extends EntryBase, AccelerationTerms {
  type: 'grant';
  label: string;
  holderId: string;
  poolId: string;
  classId?: string;
  awardType?: PlanAwardType;
  optionType?: PlanAwardType;
  shares: number;
  strike: number;
  vestStart: Day;
  months: number;
  cliffMonths: number;
  every: number;
  vestingTemplateId?: string;
  expiresOn?: Day;
  settleIn?: 'cash' | 'shares';
  fmvOverride?: FmvOverride;
  exerciseWindow?: ExerciseWindow;
  approval?: GrantApproval;
  /** A grant without an offer counts as accepted. */
  offer?: GrantOffer;
  conditions?: PerformanceCondition[];
  allowEarlyExercise?: boolean;
}

export interface ExerciseEntry extends EntryBase {
  type: 'exercise';
  grantId: string;
  shares: number;
  /** Value per share, recorded for SARs and net exercises. */
  fmv?: number;
  settleIn?: 'cash' | 'shares';
  method?: 'cash' | 'net';
  withheldShares?: number;
  withheldToPool?: boolean;
  early?: boolean;
  /** Set by the request and payment workflow; the replay does not read them. */
  requestId?: string;
  payment?: Record<string, unknown>;
}

export interface SettleEntry extends EntryBase {
  type: 'settle';
  grantId: string;
  /** Absent means every vested unit. */
  shares?: number | null;
}

export interface ForfeitEntry extends EntryBase {
  type: 'forfeit';
  grantId: string;
  shares?: number | null;
  reason?: string;
}

export interface RepurchaseEntry extends EntryBase {
  type: 'repurchase';
  fx?: FxRecord;
  /** The tender offer this settles; it buys vested shares. */
  tenderId?: string;
  certId: string;
  shares?: number | null;
  price?: number | null;
  terminated?: boolean;
  terminationReason?: TerminationReason;
  reason?: string;
}

/** Ends service for one grant, one restricted certificate or every award of a holder. */
export interface TerminateEntry extends EntryBase {
  type: 'terminate';
  grantId?: string;
  certId?: string;
  holderId?: string;
  reason?: TerminationReason;
  /** The last day to exercise, instead of what the award and plan say. */
  exercisableUntil?: Day;
}

export interface VestingAmendEntry extends EntryBase {
  type: 'vesting_amend';
  certId: string;
  restricted?: Partial<VestingTerms>;
  vesting?: { months: number; cliff?: number; vestStart?: Day } & AccelerationTerms;
  acceleration?: Acceleration;
}

export interface ChangeOfControlEntry extends EntryBase {
  type: 'change_of_control';
  acquirerAssumes?: boolean;
}

/** A SAFE, or a convertible note when kind is 'note'. */
export interface SafeEntry extends EntryBase {
  type: 'safe';
  fx?: FxRecord;
  kind?: 'safe' | 'note';
  holderId: string;
  amount: number;
  cap?: number;
  discount?: number;
  rate?: number;
  maturity?: Day | '';
  label: string;
  proRata?: boolean;
  mfn?: boolean;
}

export interface SafeConvertEntry extends EntryBase {
  type: 'safe_convert';
  safeId: string;
  shares?: number;
}

export interface SafeAmendEntry extends EntryBase {
  type: 'safe_amend';
  safeId: string;
  cap?: number;
  discount?: number;
  fromSafeId?: string;
}

/** contract: replay uses the latest correction of an entry; the original stays in the ledger. */
export interface CorrectionEntry extends EntryBase {
  type: 'correction';
  targetId: string;
  action: 'replace' | 'void';
  entry?: LedgerEntry;
  reason: string;
}

/** Two stakeholder records that are one person: entries naming fromId read as toId. */
export interface HolderMergeEntry extends EntryBase {
  type: 'holder_merge';
  fromId: string;
  toId: string;
  fromName: string;
  /** What undoing the merge needs. Older merges have none of these. */
  removed?: Stakeholder;
  copied?: Partial<Stakeholder>;
  movedPromised?: string[];
  movedRows?: { setId: string; row: DraftRow }[];
}

/**
 * A ledger entry as read from a file or a request, before the save check has looked at it. Code that validates or
 * corrects entries takes this; everything else takes LedgerEntry.
 */
export type RawEntry = Record<string, any>;

/** Company data that has not been checked yet. */
export type RawData = Record<string, any>;

/** An entry that could not take effect in full when the ledger was replayed. */
export interface ReplayProblem {
  entryId: string;
  type: string;
  code: string;
  amount: number;
}

export interface ReplayOptions {
  /** Collects the entries that were cut short (see ledgerCheck.js). */
  problems?: ReplayProblem[];
  /** Certificate numbers to keep, so that correcting an earlier issue does not renumber the later ones. */
  labels?: { byId: Map<string, string>; counters: Record<string, number> };
  /** Called after the last entry of each day, with the certificates and plans as they then stand. */
  onDay?: (date: Day, certs: Certificate[], pools: PoolState[], classes: ShareClass[]) => void;
}

/**
 * A preferred class's conversion price lowered by its anti-dilution terms. Liquidation preference is unchanged.
 */
export interface AntiDilutionEntry extends EntryBase {
  type: 'anti_dilution';
  classId: string;
  priceBefore: number;
  priceAfter: number;
  /** 'broad' | 'narrow' | 'ratchet', or words for one recorded by hand. */
  basis?: string;
  /** The price of the round that triggered it. */
  newIssuePrice?: number;
  reason?: string;
}

/** contract: a stock split of one class or of all of them. */
export interface SplitEntry extends EntryBase {
  type: 'split';
  classId: string | 'all';
  numerator: number;
  denominator: number;
  rounding: 'down';
  /** What the class records said when the split was entered; a later edit of the record stands. */
  authorizedBefore?: number | Record<string, number>;
  parBefore?: number | Record<string, number>;
  authorizedAfter?: number | Record<string, number>;
  parAfter?: number | Record<string, number>;
}

/** contract: preferred shares of a certificate converted to another class. */
export interface ConvertClassEntry extends EntryBase {
  type: 'convert_class';
  certId: string;
  shares: number;
  toClassId: string;
  /** The class's conversion ratio when left out. */
  ratio?: number;
}

/** contract: a new price for a grant from this date. */
export interface RepriceEntry extends EntryBase {
  type: 'reprice';
  grantId: string;
  strike: number;
  reason: string;
  approvalRef?: string;
}

/** A later change to an award's offer. 'expired' is never recorded: it follows from the date. */
export interface OfferEntry extends EntryBase {
  type: 'offer';
  grantId: string;
  status: 'offered' | 'accepted' | 'declined';
  expiresOn?: Day;
  envelopeId?: string;
  /** The template versions the award was sent with, by purpose. Empty when it went without company documents. */
  templates?: Record<string, string>;
  /** When an answer given in the portal was given: it is recorded later. */
  answeredAt?: Instant;
  /** What a holder who answered in the portal was shown, and how they answered. */
  acceptance?: {
    email: string;
    name: string;
    method: 'typed' | 'signature' | 'decline';
    at: Instant;
    termsHash: string;
    terms: Record<string, unknown>;
  };
}

/** The approval of a grant made earlier. */
export interface ApprovalEntry extends EntryBase {
  type: 'approval';
  grantId: string;
  consentId?: string;
  approvedOn?: Day;
  ref?: string;
}

/** contract: vested units cancelled for a recorded payout. */
export interface CashOutEntry extends EntryBase {
  type: 'cash_out';
  /** Set by the request and payment workflow; the replay does not read them. */
  requestId?: string;
  payment?: Record<string, unknown>;
  grantId: string;
  units: number;
  pricePerUnit: number;
  amount: number;
}

/** contract: the outcome of a performance condition; pct 0 means it was not met. */
export interface PerformanceEntry extends EntryBase {
  type: 'performance';
  grantId: string;
  conditionId: string;
  pct: number;
}

export type LedgerEntry =
  | IssueEntry
  | TransferEntry
  | CancelCertEntry
  | PoolEntry
  | GrantEntry
  | ExerciseEntry
  | SettleEntry
  | AntiDilutionEntry
  | ForfeitEntry
  | RepurchaseEntry
  | TerminateEntry
  | VestingAmendEntry
  | ChangeOfControlEntry
  | SafeEntry
  | SafeConvertEntry
  | SafeAmendEntry
  | CorrectionEntry
  | HolderMergeEntry
  | SplitEntry
  | ConvertClassEntry
  | RepriceEntry
  | CashOutEntry
  | PerformanceEntry
  | OfferEntry
  | ApprovalEntry;

export type LedgerEntryType = LedgerEntry['type'];

export interface DroppedFraction {
  certId: string;
  label: string;
  holderId: string;
  classId: string;
  fraction: number;
}

export interface Certificate {
  id: string;
  label: string;
  holderId: string;
  classId: string;
  shares: number;
  price: number;
  date: Day;
  status: 'outstanding' | 'transferred' | 'cancelled' | 'repurchased' | 'converted';
  /** The number and price as issued, kept when a split changes them; holds only if id is this certificate's. */
  issued?: { id: string; shares: number; price: number };
  source: string;
  poolId?: string;
  awardType?: 'RSA';
  awardLabel?: string;
  /** The restricted stock award these shares were issued for. */
  awardId?: string;
  /** The grant these shares were bought from before vesting. */
  earlyFrom?: string;
  /** Issued by a net exercise: no cash was paid for them. */
  netExercise?: boolean;
  restricted?: Restriction;
  /** Set on restricted certificates only. */
  vested?: number;
  unvested?: number;
  accelerated?: number;
  accelReason?: string;
  accelDate?: Day | null;
  pendingUntil?: Day | null;
}

export interface Grant extends Omit<GrantEntry, 'awardType' | 'optionType'> {
  awardType: AwardType;
  optionType: AwardType;
  exercised: number;
  settled: number;
  cancelled: number;
  forfeited: number;
  forfeitedUnvested: number;
  forfeitedVested: number;
  cashedOut: number;
  performanceMissed: number;
  /** Conditioned units with no result yet. */
  undecided?: number;
  outcomes?: Record<string, { date: Day; pct: number; units: number }>;
  offerStatus?: '' | 'offered' | 'accepted' | 'declined' | 'expired';
  /** Units returned because the offer was declined or ran out. */
  refused?: number;
  withheldReturned?: number;
  cashPaid: number;
  sharesIssued: number;
  terminatedOn: Day | null;
  terminationReason?: TerminationReason;
  vested: number;
  outstanding: number;
  exercisable: number;
  accelerated: number;
  accelReason: string;
  accelDate: Day | null;
  accelWindowEnd: Day | null;
  pendingUntil?: Day | null;
  expired?: boolean;
  /** Units that lapsed: at expiry, or when the exercise window closed. */
  lapsed?: number;
  /** The price first granted at, once repriced; and each change. */
  originalStrike?: number;
  strikeHistory?: { date: Day; from: number; to: number }[];
  /** The departure's own last day to exercise. */
  exercisableUntil?: Day;
  /** The last day the holder can exercise after leaving; '' or absent when there is none. */
  windowClosesOn?: Day;
  /** The part of lapsed due to the exercise window. */
  windowLapsed?: number;
  /** Units exercised by entries saved before the window was enforced. */
  lateExercised?: number;
}

export interface Safe extends Omit<SafeEntry, 'type'> {
  type: 'safe';
  status: 'outstanding' | 'converted';
  amendedOn?: Day;
  amendedFrom?: string | null;
}

export interface Repurchase {
  /** The number in today's shares, after a later split. */
  sharesNow?: number;
  id: string;
  certId: string;
  certLabel: string;
  holderId: string;
  classId: string;
  shares: number;
  price: number;
  amount: number;
  date: Day;
  reason: string;
}

export interface Forfeit {
  id: string;
  grantId: string;
  label: string;
  awardType: AwardType;
  holderId: string;
  shares: number;
  date: Day;
  reason: string;
}

export interface Payout {
  id: string;
  grantId: string;
  label: string;
  holderId: string;
  date: Day;
  units: number;
  base: number;
  fmv: number;
  spread: number;
  mode: 'cash' | 'shares';
  cash: number;
  shares: number;
}

/** What deriveState returns: the company as of one day. */
export interface RsaAward {
  id: string;
  holderId: string;
  label: string;
  date: Day;
  shares: number;
  strike: number;
  poolId?: string;
  terminatedOn: Day | null;
  restricted: Restriction;
  offer?: GrantOffer;
  offerStatus?: string;
  approval?: GrantApproval;
}

export interface CashOut {
  id: string;
  grantId: string;
  label: string;
  holderId: string;
  date: Day;
  units: number;
  pricePerUnit: number;
  amount: number;
}

export interface DerivedState {
  changesOfControl: ChangeOfControlEntry[];
  certs: Certificate[];
  allCerts: Certificate[];
  grants: Grant[];
  /** Cash-settled units, kept apart so that nothing that counts shares picks them up. */
  phantoms: Grant[];
  /** Restricted stock awards as made; the shares are certificates. */
  rsaAwards: RsaAward[];
  cashOuts: CashOut[];
  safes: Safe[];
  pools: PoolState[];
  repurchases: Repurchase[];
  forfeits: Forfeit[];
  payouts: Payout[];
  /** Option and warrant exercises, at the price and share count of their day. */
  exercises: {
    id: string; grantId: string; date: Day; units: number; strike: number; classId: string;
    method?: 'net'; fmv?: number; withheld?: number; issued?: number; early?: boolean;
  }[];
  /** Each split applied, with the fractions of a share it dropped (for cash in lieu). */
  splits: { id: string; date: Day; dropped: DroppedFraction[] }[];
  /** Anti-dilution adjustments applied by the date. */
  adjustments: { id: string; date: Day; classId: string }[];
  /** Share classes with their terms as of the date, after any split. */
  classes: ShareClass[];
  asOf: Day;
}

export interface Fmv {
  id: string;
  date: Day;
  value: number;
  type?: 'independent' | 'board' | 'internal';
  source?: string;
  appraiser?: string;
  reportDate?: Day;
  expiresOn?: Day;
  note?: string;
  by?: string;
  recordedAt?: Instant;
  runId?: string;
  runValue?: number;
}

export interface DraftRow {
  holderId: string;
  shares: number;
  classId?: string;
  price?: number;
  poolId?: string;
  strike?: number;
  optionType?: AwardType;
  vestStart?: Day;
  months?: number;
  cliffMonths?: number;
  every?: number;
  promiseId?: string;
}

export interface DraftSet {
  id: string;
  name: string;
  kind: 'options' | 'shares';
  /** 'awaiting' is a set sent to the board and not yet marked approved. */
  status: 'draft' | 'awaiting' | 'approved' | 'issued';
  /** The board consent the set was sent as. */
  consentId?: string;
  rows: DraftRow[];
  created: Instant;
  updated: Instant;
  issuedOn?: Day;
}

export interface Promise83 {
  id: string;
  holderId: string;
  form: 'options' | 'shares';
  shares: number;
  classId?: string;
  poolId?: string;
  agreedOn: Day;
  waitMonths: number;
  months: number;
  cliffMonths: number;
  every: number;
  agreement?: string;
  note?: string;
  draftId?: string;
  cancelledOn?: Day;
  created?: Instant;
  by?: string;
}

export interface Consent {
  id: string;
  body: 'board' | 'shareholder';
  title: string;
  resolutions: string[];
  threshold: string;
  participants: string[];
  responses: Record<string, { answer: string; date: Day }>;
  created: Instant;
  circulated?: Day;
  withdrawn?: Day;
  /** The draft set this consent approves, and what the set held when it was sent. */
  draftSetId?: string;
  setFingerprint?: string;
}

export interface ConsentTemplate {
  id: string;
  title: string;
  text: string;
}

export type ConsentSetup = Partial<Record<Consent['body'], { participants: string[]; templates: ConsentTemplate[] }>>;

export interface Scenario {
  id: string;
  type: 'waterfall' | 'round';
  name: string;
  date: Day;
  created?: Instant;
  exitValue?: number;
  debt?: number;
  investment?: number;
  preMoney?: number;
  poolPct?: number;
  includeSafes?: boolean;
}

/** A saved pro forma: which SAFEs and notes convert and which awards are exercised, and at what terms. */
export interface ProForma {
  id: string;
  name: string;
  date: Day;
  created?: Instant;
  /** Assumed price per share; 0 or absent when none. */
  price?: number;
  convert: Record<string, { price?: number }>;
  exercise: Record<string, { units?: number; net?: boolean }>;
}

/** The inputs behind one award's fair value, kept with the report. Rates are percentages. */
export interface ExpenseAssumption {
  method: 'black_scholes' | 'intrinsic' | 'entered';
  /** Value per share on the grant date, in the shares of that day. */
  price: number | null;
  volatility: number;
  riskFree: number;
  dividendYield: number;
  /** Expected term in years. */
  term: number;
  /** Fair value per unit when the method is 'entered'. */
  fairValue?: number | null;
  /** Fair value per unit of the part that vests on a market condition. */
  marketValue?: number | null;
  /** Where the value came from. */
  source: string;
  reviewed: boolean;
  /** A warrant issued for services. */
  include?: boolean;
}

/** An award as the expense reports read it, in the units of its grant day. */
export interface ExpenseAward {
  id: string;
  label: string;
  holderId: string;
  type: AwardType;
  date: Day;
  start: Day;
  shares: number;
  strike: number;
  expires: Day;
  classId?: string;
  excluded: '' | 'cash_settled' | 'warrant';
  tranches: { date: Day; units: number }[];
  conditions: { id: string; name: string; kind: PerformanceCondition['kind']; due: Day; units: number }[];
  events: Record<string, any>[];
  /** How many units of a later day one unit of the grant day has become. */
  factor: (date: Day) => number;
}

export interface ExpenseLock {
  id: string;
  through: Day;
  lockedOn: Day;
  by: string;
  periods: { key: string; from: Day; to: Day;
    rows: { id: string; costCentre: string; amount: number; prior: number }[] }[];
  awards: Record<string, { label: string; holderId: string; type: AwardType; costCentre: string; cumulative: number }>;
  /** Cost before the report's first day, kept by the first lock. */
  opening: Record<string, number>;
  policy: Record<string, unknown>;
  assumptions: Record<string, ExpenseAssumption>;
}

export interface ExpenseReport {
  id: string;
  name: string;
  standard: 'asc718' | 'ifrs2';
  from: Day;
  to: Day;
  granularity: 'month' | 'quarter' | 'year';
  attribution: 'straight' | 'graded';
  forfeiture: 'actual' | 'estimate';
  /** Yearly, as a percentage. */
  forfeitureRate: number;
  volatility: number;
  riskFree: number;
  dividendYield: number;
  assumptions?: Record<string, ExpenseAssumption>;
  /** Performance assessments by 'grantId:conditionId'. */
  probability?: Record<string, { date: Day; probable: boolean; pct: number }[]>;
  /** How a forfeit entry is treated; 'cancellation' when absent. */
  treatments?: Record<string, 'forfeiture' | 'cancellation'>;
  locks?: ExpenseLock[];
  created?: Instant;
  by?: string;
}

/** A customised ready-made report (base and opts) or a report-builder definition (source and columns). */
export interface SavedReport {
  id: string;
  name: string;
  base?: string;
  opts?: { from: Day | ''; to: Day | ''; months: number; columns: string[] };
  source?: string;
  columns?: string[];
  filters?: { field: string; op: string; value: string }[];
  sort?: { field: string; dir: 'asc' | 'desc' };
  asOf?: Day;
}

export interface SavedDocument {
  id: string;
  templateId: string;
  title: string;
  values: Record<string, string>;
  created?: Instant;
  updated?: Instant;
}

export interface WordTemplateVersion {
  /** The stored file; a new version is a new file, and a stored file never changes. */
  id: string;
  number: number;
  fileName: string;
  size: number;
  sha256: string;
  fields: string[];
  at: Instant;
  by?: string;
}

/** A company's own Word template. The file is kept apart from the company record (wordStore.js). */
export interface WordTemplate {
  id: string;
  name: string;
  purpose: string;
  retired?: boolean;
  versions: WordTemplateVersion[];
}

/** A document made from a Word template and sent for signature, with the values it was made with. */
export interface WordDocument {
  id: string;
  templateId: string;
  versionId: string;
  purpose: string;
  recordId: string;
  holderId: string;
  title: string;
  values: Record<string, string>;
  schedule: Record<string, string>[];
  created: Instant;
  by?: string;
}

export interface Task {
  id: string;
  title: string;
  date: Day;
  done: boolean;
}

export interface Packet {
  id: string;
  type?: string;
  holderId: string;
  shares: number;
  price: number;
  months?: number;
  cliff?: number;
  accel?: Acceleration;
  date: Day;
  docs?: Record<string, { status: string; sentOn?: Day; signedOn?: Day }>;
  txId?: string;
  voided?: Day;
  election83b?: { mailedOn?: Day | ''; tracking?: string; proofSaved?: boolean };
  [field: string]: unknown;
}

export interface BoardSeat {
  id: string;
  label: string;
  electedBy: string;
  directorId: string | null;
  since?: Day | '';
}

export interface Decision {
  id: string;
  at: Instant;
  actor: string;
  action: string;
  source: string;
  summary: string;
  [field: string]: unknown;
}

export interface VestingTemplate {
  id: string;
  name: string;
  months: number;
  cliffMonths: number;
  every: number;
  acceleration?: Acceleration;
}

export interface Election83bRecord {
  id: string;
  txId: string;
  filedOn?: Day | '';
  tracking?: string;
  proofSaved?: boolean;
  notNeeded?: boolean;
}

/** One company's whole file. Lists added over time are optional: normalizeData fills the ones it must. */
export interface CompanyData {
  company: Company;
  /** Bank instructions, payment days, net exercise, tax estimate rates and the cash-out window (exerciseTerms.js). */
  exerciseSettings?: Record<string, unknown>;
  /** The price range of the holder portal's value view; absent: the view is off (holderValue.js). */
  holderValueView?: { min: number; max: number };
  /** How many ledger entries are numbered by date; later ones in the order recorded (certNumbers.js). */
  numberedFrom?: number;
  stakeholders: Stakeholder[];
  classes: ShareClass[];
  pools: Pool[];
  ledger: LedgerEntry[];
  fmvs?: Fmv[];
  fxRates?: FxRate[];
  tenderOffers?: TenderOffer[];
  drafts?: DraftSet[];
  promised?: Promise83[];
  consents?: Consent[];
  consentSetup?: ConsentSetup;
  scenarios?: Scenario[];
  proFormas?: ProForma[];
  expenseReports?: ExpenseReport[];
  customReports?: SavedReport[];
  documents?: SavedDocument[];
  wordTemplates?: WordTemplate[];
  wordDocuments?: WordDocument[];
  tasks?: Task[];
  packets?: Packet[];
  board?: { seats: BoardSeat[] };
  decisions?: Decision[];
  vestingTemplates?: VestingTemplate[];
  elections83b?: Election83bRecord[];
  securityColumns?: string[];
  setupStarted?: Day;
  setupDone?: Day;
  /** Lists owned by other modules; type them there when a checked module needs them. */
  [list: string]: unknown;
}

export interface CapRow {
  holderId: string;
  byClass: Record<string, number>;
  options: number;
  shares: number;
  cash: number;
  fd: number;
  pctOutstanding: number;
  pctFD: number;
}

export interface CapTable {
  rows: CapRow[];
  outstanding: number;
  optionsOut: number;
  poolAvailable: number;
  fullyDiluted: number;
  classTotals: Record<string, number>;
  /** The same figures with preferred shares counted as the common they convert into. */
  converted: Record<string, Record<string, number>>;
  convertedTotals: Record<string, number>;
  convertedOutstanding: number;
}

export interface RoundInput {
  preMoney: number;
  investment: number;
  /** A fraction, not a percentage. */
  targetPoolPct: number;
  includeSafes?: boolean;
  extraSafes?: Partial<Safe>[];
  onDate?: Day;
  /** Default true: the anti-dilution shares are counted in the pre-money. */
  antiDilutionInPreMoney?: boolean;
}

export interface RoundModel {
  price: number;
  preFD: number;
  poolAdd: number;
  newShares: number;
  post: number;
  postMoney: number;
  safes: { safe: Safe & { converting: number }; shares: number; amount: number; price: number }[];
  /** Present when a preferred class has price protection. */
  antiDilution?: import('./antiDilution.js').Adjustment & { inPreMoney: boolean; infeasible: boolean };
}

export interface Waterfall {
  commonPer: number;
  classPay: { cls: ShareClass; amount: number; converted: boolean }[];
  safePay: { safe: Safe; amount: number; converted: boolean; cashOut: number; shares: number }[];
  commonPay: number;
  holders: { holderId: string; total: number; parts: { kind: string; amount: number }[] }[];
  optionsInMoney: number;
  unallocated: number;
}

export interface ScenarioRunRound {
  type: 'round';
  date: Day;
  round: RoundModel;
  holders: { holderId: string; before: number; after: number; value: number }[];
  newInvestorPct: number;
  poolPct: number;
}

export interface ScenarioRunSale {
  type: 'waterfall';
  date: Day;
  exitValue: number;
  debt: number;
  net: number;
  commonPer: number;
  holders: { holderId: string; payout: number; share: number }[];
  classPay: Waterfall['classPay'];
}

export interface ConsentTally {
  voters: { holderId: string; weight: number }[];
  total: number;
  yes: number;
  no: number;
  out: number;
  rule: string;
  passed: boolean;
  failed: boolean;
  needed: number;
  status: 'withdrawn' | 'draft' | 'passed' | 'failed' | 'circulating';
}

export interface VestingRow {
  date: Day;
  shares: number;
  cumulative: number;
  accelerated?: boolean;
  reason?: string;
}

export interface StatementGrant {
  id: string;
  label: string;
  type: AwardType;
  granted: number;
  strike: number;
  exercised: number;
  cancelled: number;
  outstanding: number;
  vested: number;
  unvested: number;
  next: VestingRow | null;
  vestEnd: Day;
  terminatedOn: Day | null;
  expires: Day;
  costToExercise: number;
  spreadAtFmv: number;
  spreadAtRound: number;
}

export interface EquityStatement {
  /** Present only when the person holds phantom units. */
  phantoms?: Grant[];
  cashOuts?: CashOut[];
  holderId: string;
  asOf: Day;
  byClass: Record<string, number>;
  shares: number;
  fmv: number;
  fmvDate: Day | null;
  roundPrice: number;
  /** Set when the last preferred class converts at other than one for one: roundPrice is per common share. */
  roundPerCommon?: boolean;
  grants: StatementGrant[];
  options: { outstanding: number; vested: number; unvested: number; costToExercise: number };
  value: { sharesAtFmv: number; optionsAtFmv: number; sharesAtRound: number; optionsAtRound: number };
  scenarios: { exit: number; payout: number; commonPer: number }[];
}

export interface IsoSplitRow {
  grantId: string;
  label: string;
  holderId: string;
  valuePerShare: number;
  isoShares: number;
  nsoShares: number;
}

export interface QsbsRow {
  certId: string;
  label: string;
  holderId: string;
  date: Day;
  years: number;
  pctExcluded: number;
  cap: number;
  fullDate: Day;
  companyOk: boolean;
}

export interface Rule701 {
  since: Day;
  sold: number;
  shares: number;
  grants: number;
  dollarLimit: number;
  shareLimit: number;
  withinLimit: boolean;
  disclosureNeeded: boolean;
}

export interface FranchiseTax {
  authorized: number;
  issued: number;
  byShares: number;
  byPar: number | null;
  assumedPar: number | null;
  capital: number | null;
  due: number;
  reportFee: number;
}

export interface FundingRound {
  kind: 'common' | 'priced' | 'safe' | 'note';
  name: string;
  date: Day;
  close: Day;
  price: number;
  cash: number;
  shares: number;
  investors: number;
  fd: number;
  post: number;
}

export interface Deadline {
  date: Day;
  title: string;
  detail: string;
  link: string;
  kind: string;
  overdue: boolean;
}

export interface Election83b {
  txId: string;
  packetId: string | null;
  recordId: string | null;
  holderId: string;
  shares: number;
  date: Day;
  label: string;
  due: Day;
  daysLeft: number;
  status: 'due' | 'filed' | 'filed late' | 'missed' | 'not needed';
  filedOn: Day | '';
  tracking: string;
  proofSaved: boolean;
  needsProof: boolean;
  manual: boolean;
}

export interface HealthIssue {
  level: 'error' | 'warning' | 'info';
  text: string;
}

export interface Form3921Row {
  holderId: string;
  grantLabel: string;
  grantDate: Day;
  exerciseDate: Day;
  exercisePrice: number;
  fmvOnExercise: number | null;
  shares: number;
  /** Set when the value recorded on the exercise and the 409A record differ. */
  fmvNote?: string;
}

export interface SbcExpense {
  grants: {
    grantId: string;
    label: string;
    holderId: string;
    awardType: PlanAwardType;
    fmvUsed: number | null;
    fmvMissing: boolean;
    /** '' when valued. Otherwise the figures are null and the award is not in the totals. */
    missing: '' | 'no_value' | 'cash_settled';
    perOption: number | null;
    fairValue: number | null;
    recognised: number;
    remaining: number | null;
  }[];
  /** How many awards lack a value. */
  missing: number;
  byYear: { year: string; amount: number }[];
}
