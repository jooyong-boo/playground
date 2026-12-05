export type ProviderId = 'codex' | 'claude' | 'gemini';
export type AuthMode = 'account' | 'apiKey';
export interface ProviderChoice {
  provider: ProviderId;
  auth: AuthMode;
}

export type StepId = 'plan' | 'build' | 'preview';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed';
export interface Step {
  id: StepId;
  status: StepStatus;
  provider?: ProviderChoice;
  output?: unknown;
  finishedAt?: string;
}

export type FailureKind = 'limit' | 'disconnected' | 'auth' | 'stopped' | 'invalid_output' | 'other';
export interface Failure {
  kind: FailureKind;
  message: string;
}

export type SessionStatus =
  | 'idle'
  | 'running'
  | 'stopped'
  | 'needs_provider_choice'
  | 'failed'
  | 'done';

export interface LogEntry {
  id: number;
  at: string;
  text: string;
}

export interface Decision {
  at: string;
  kind: 'request' | 'condition' | 'provider' | 'plan';
  text: string;
}

export interface ToolRow {
  row: Record<string, string>;
  label: string;
  reason: string;
}

export interface RunRecord {
  id: string;
  at: string;
  inputFile: string;
  outputFile: string;
  counts: Record<string, number>;
  rows: ToolRow[];
}

export interface ChatMessage {
  at: string;
  role: 'user' | 'assistant';
  text: string;
  basis?: string[];
}

export interface PlanOutput {
  summary: string;
  rules: string[];
  outputLabels: string[];
}

export interface CommandProposal {
  command: string;
  args: string[];
  reason: string;
}

export interface BuildOutput {
  code: string;
  explanation: string;
  commands: CommandProposal[];
}

export const PROJECT_SCHEMA_VERSION = 1;

export interface Project {
  schemaVersion: number;
  id: string;
  name: string;
  workspaceDir: string;
  request: string;
  inputFile: string;
  conditions: string[];
  decisions: Decision[];
  steps: Step[];
  provider: ProviderChoice;
  status: SessionStatus;
  failure?: Failure;
  toolFile?: string;
  runs: RunRecord[];
  log: LogEntry[];
  chat: ChatMessage[];
  createdAt: string;
  updatedAt: string;
}
