// What a feature module gets from the app. Read the members inside the functions that use them: `data`, `user`
// and the rest change while the app runs.
import type { CompanyData } from './types.js';

export interface Ui {
  asOf: string;
  exit: number;
  roundForm: {
    preMoney: number | string;
    investment: number | string;
    targetPoolPct: number | string;
    includeSafes: boolean;
    proRataTake?: boolean;
    adAfter?: boolean;
    className: string;
    investor: string;
  };
  [key: string]: any;
}

export interface PageContext {
  /** The company that is open. */
  readonly data: CompanyData;
  readonly user: { email: string };
  readonly ui: Ui;
  /** The app's root element. */
  readonly app: HTMLElement;

  /** Escapes a value for HTML. */
  esc(value: unknown): string;
  num(value: number): string;
  money(value: number, decimals?: number): string;
  price(value: number): string;
  pct(value: number, decimals?: number): string;
  holderName(id: string): string;
  clsName(id: string): string;
  today(): string;

  query(): URLSearchParams;
  route(): string[];
  go(path: string): void;
  withQuery(base: string, changes: Record<string, unknown>): string;
  render(): void;
  keepFocus(redraw: () => void): void;

  save(): void;
  /** Sends the unsaved changes now. */
  flush(): Promise<void>;
  syncStatus(): { state: string, message: string, problems?: { message: string }[] };
  addTx(entry: Record<string, unknown>): void;

  sure(message: string, options?: object): Promise<boolean>;
  alert(message: string): void;
  toast(message: string, kind?: string): void;

  kpi(label: string, value: unknown): string;
  emptyState(title: string, text: string, actions?: string): string;
  rowMenu(label: string, items: string): string;
  asOfBar(): string;
  selAttrs(id: string): string;
  splitView(page: string, list: string): string;
  protectiveNote(state: object, keys: string[]): string;

  sigCell(kind: string, recordId: string, docId?: string): string;
  sigFor(kind: string, recordId: string, docId?: string): any;
  sigEnvs(): any[];
  sigWriter(): boolean;
  menuFor(envelope: unknown): string;
  pillOf(envelope: unknown): string;
  signSendBtn(kind: string, docId: string, recordId: string, embedded?: boolean): string;
  sigMenu(kind: string, recordId: string, docId?: string): string;
  signaturesSection(): string;

  showHtml(html: string, title?: string): void;
  download(name: string, text: string, type: string): void;
  downloadRows(name: string, head: string[], rows: unknown[][]): void;
  openDoc(kind: string, id: string): void;

  drafts(): NonNullable<CompanyData['drafts']>;
  readonly DRAFT_STATUS: Record<string, string>;
  uploadInbox(): string;
  uploadsSection(): string;
  /** True when a file waits for review in the holder portal's upload box. */
  portalUploadsWaiting(): boolean;
}

/** What an event of the app's click, change and input listeners comes from: a control, or something inside one. */
export type AppControl = Omit<HTMLElement, 'closest' | 'dataset'> & {
  dataset: Record<string, string>;
  name: string;
  value: string;
  checked: boolean;
  closest(selector: string): (AppControl & HTMLFormElement) | null;
};

export type AppEvent = Event & { target: AppControl };
