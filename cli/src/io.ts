/** Everything the CLI touches outside itself, so that a test can stand in for the terminal. */
export interface Io {
  env: Record<string, string | undefined>;
  home: string;
  /** Whether somebody is there to answer a question. */
  interactive: boolean;
  out(text: string): void;
  err(text: string): void;
  stdin(): Promise<string>;
  ask(question: string, hidden?: boolean): Promise<string>;
  open(url: string): void;
  fetch(url: string, init?: RequestInit): Promise<Response>;
}
