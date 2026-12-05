import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { decodeText, parseCsv, toCsv } from './csv.js';
import type { ProviderCaller } from './providerCaller.js';
import { BUILD_SCHEMA, buildPrompt, EXPLAIN_SCHEMA, explainPrompt, PLAN_SCHEMA, planPrompt, validateBuild, validatePlan, type InputSample } from './prompts.js';
import { PROVIDER_LABELS } from './providers.js';
import type { ProjectStore } from './store.js';
import {
  PROJECT_SCHEMA_VERSION,
  type Failure,
  type Project,
  type ProviderChoice,
  type RunRecord,
  type Step,
  type StepId,
  type ToolRow,
} from './types.js';
import type { WorkspaceGuard } from './workspace.js';

export interface SessionDeps {
  store: ProjectStore;
  guard: WorkspaceGuard;
  callProvider: ProviderCaller;
  runTool: (toolFile: string, rows: Record<string, string>[], options: Record<string, unknown>) => Promise<ToolRow[]>;
  today?: () => string;
}
export interface NewProject {
  name: string;
  workspaceDir: string;
  request: string;
  inputFile: string;
  provider: ProviderChoice;
  id?: string;
}

const STEP_ORDER: StepId[] = ['plan', 'build', 'preview'];
const STEP_NAMES: Record<StepId, string> = { plan: '규칙 정리', build: '도구 만들기', preview: '미리보기' };
const MAX_LOG = 500;
const MAX_SAVED_ROWS = 1000;
const TOOL_FILE = '도구/도구.js';
const RESULT_DIR = '결과';
const EXCEL_BOM = '﻿';

const nowIso = () => new Date().toISOString();
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const providerName = (c: ProviderChoice) => `${PROVIDER_LABELS[c.provider].name} · ${c.auth === 'account' ? '계정' : 'API 키'}`;

class StepFailed extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message);
  }
}

/**
 * 프로젝트 하나의 작업 흐름. 단계(규칙 정리 → 도구 만들기 → 미리보기)를 차례로 실행하고,
 * 바뀔 때마다 저장해 앱을 다시 열어도 같은 지점에서 이어 간다.
 */
export class Session {
  private controller?: AbortController;
  private askController?: AbortController;
  private running?: Promise<void>;
  private restartRequested = false;
  /** 조건이 바뀔 때마다 오른다. 바뀌기 전에 시작한 단계의 결과는 버린다. */
  private generation = 0;
  private saving: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(p: Project) => void>();

  constructor(
    public project: Project,
    readonly deps: SessionDeps,
  ) {}

  static async create(input: NewProject, deps: SessionDeps): Promise<Session> {
    const at = nowIso();
    const project: Project = {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      id: input.id ?? randomUUID(),
      name: input.name,
      workspaceDir: input.workspaceDir,
      request: input.request,
      inputFile: input.inputFile,
      conditions: [],
      decisions: [{ at, kind: 'request', text: input.request }],
      steps: STEP_ORDER.map((id) => ({ id, status: 'pending' })),
      provider: input.provider,
      status: 'idle',
      runs: [],
      log: [],
      chat: [],
      createdAt: at,
      updatedAt: at,
    };
    const s = new Session(project, deps);
    s.addLog(`프로젝트를 만들었습니다. 연결: ${providerName(input.provider)}`);
    await s.persist();
    return s;
  }

  onChange(cb: (p: Project) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private update(patch: Partial<Project>): void {
    this.project = { ...this.project, ...patch, updatedAt: nowIso() };
    for (const cb of this.listeners) cb(this.project);
  }

  private setStep(id: StepId, patch: Partial<Step>): void {
    this.update({ steps: this.project.steps.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  }

  /** 저장은 차례로 한다. 한 번 실패해도(파일 잠김 등) 다음 저장이 최신 상태 전체를 다시 쓴다. */
  private persist(): Promise<void> {
    const snapshot = this.project;
    this.saving = this.saving.then(() => this.deps.store.save(snapshot)).catch((e: unknown) => {
      this.addLog(`작업 상태를 저장하지 못했습니다. 다음 단계에서 다시 저장합니다: ${e instanceof Error ? e.message : String(e)}`);
    });
    return this.saving;
  }

  addLog(text: string): void {
    const safe = this.deps.store.redactor?.redact(text) ?? text;
    const id = (this.project.log.at(-1)?.id ?? 0) + 1;
    this.update({ log: [...this.project.log, { id, at: nowIso(), text: safe }].slice(-MAX_LOG) });
  }

  private today(): string {
    return this.deps.today?.() ?? localToday();
  }

  private async readInput(file: string): Promise<InputSample> {
    const table = parseCsv(decodeText(await fs.readFile(file)));
    if (!table.headers.length) throw new StepFailed({ kind: 'other', message: '입력 파일이 비어 있습니다' });
    return table;
  }

  /** 남은 단계를 실행한다. 이미 실행 중이면 그 실행을 기다린다. */
  start(): Promise<void> {
    if (!this.running) {
      this.running = this.loop().finally(() => {
        this.running = undefined;
      });
    }
    return this.running;
  }

  whenIdle(): Promise<void> {
    return this.running ?? Promise.resolve();
  }

  private async loop(): Promise<void> {
    do {
      this.restartRequested = false;
      this.controller = new AbortController();
      await this.runSteps(this.controller.signal, this.generation);
    } while (this.restartRequested);
    // 다시 시작을 기다리던 중에 멈추기를 누르면 아무 단계도 status 를 바꾸지 않는다
    if (this.project.status === 'running') await this.afterAbort();
  }

  private async runSteps(signal: AbortSignal, gen: number): Promise<void> {
    this.update({ status: 'running', failure: undefined });
    await this.persist();
    for (const id of STEP_ORDER) {
      if (this.project.steps.find((s) => s.id === id)?.status === 'done') continue;
      if (signal.aborted || gen !== this.generation) return this.afterAbort();
      const choice = this.project.provider;
      this.setStep(id, { status: 'running', provider: id === 'preview' ? undefined : choice });
      this.addLog(`${STEP_NAMES[id]} 시작${id === 'preview' ? '' : ` (${providerName(choice)})`}`);
      await this.persist();
      try {
        const output = await this.runStep(id, signal);
        if (gen !== this.generation) return this.afterAbort();
        this.setStep(id, { status: 'done', output, finishedAt: nowIso() });
        this.addLog(`${STEP_NAMES[id]} 완료`);
        await this.persist();
      } catch (e) {
        const failure: Failure = e instanceof StepFailed ? e.failure : { kind: 'other', message: e instanceof Error ? e.message : String(e) };
        return this.onFailure(id, failure, gen);
      }
    }
    this.update({ status: 'done' });
    this.addLog('모든 단계를 마쳤습니다');
    await this.persist();
  }

  private async afterAbort(): Promise<void> {
    if (!this.restartRequested) {
      this.update({ status: 'stopped' });
      this.addLog('사용자가 멈췄습니다. 완료한 단계는 그대로 남아 있습니다');
    }
    await this.persist();
  }

  private async onFailure(id: StepId, failure: Failure, gen: number): Promise<void> {
    if (failure.kind === 'stopped' || gen !== this.generation) {
      this.setStep(id, { status: 'pending' });
      return this.afterAbort();
    }
    if (failure.kind === 'limit' || failure.kind === 'disconnected') {
      this.setStep(id, { status: 'pending' });
      this.update({ status: 'needs_provider_choice', failure });
      const why = failure.kind === 'limit' ? '사용량 한도에 걸렸습니다' : '연결이 끊겼습니다';
      this.addLog(`${STEP_NAMES[id]} 중 ${why}. 이어서 실행할 제공자를 골라 주세요. 완료한 단계는 보존했습니다`);
    } else {
      this.setStep(id, { status: 'failed' });
      this.update({ status: 'failed', failure });
      this.addLog(`${STEP_NAMES[id]} 실패: ${failure.message}`);
    }
    await this.persist();
  }

  private async callProvider<T>(step: 'plan' | 'build', prompt: string, schema: object, validate: (d: unknown) => T, signal: AbortSignal): Promise<T> {
    const res = await this.deps.callProvider({ step, prompt, schema, choice: this.project.provider, cwd: this.project.workspaceDir }, signal);
    if (!res.ok) throw new StepFailed(res.failure);
    try {
      return validate(res.data);
    } catch (e) {
      throw new StepFailed({ kind: 'invalid_output', message: (e as Error).message });
    }
  }

  private async runStep(id: StepId, signal: AbortSignal): Promise<unknown> {
    const sample = await this.readInput(this.project.inputFile);
    if (id === 'plan') {
      const plan = await this.callProvider('plan', planPrompt(this.project, sample, this.today()), PLAN_SCHEMA, validatePlan, signal);
      this.update({ decisions: [...this.project.decisions, { at: nowIso(), kind: 'plan', text: `${plan.summary}\n${plan.rules.map((r) => `- ${r}`).join('\n')}` }] });
      return plan;
    }
    if (id === 'build') {
      const build = await this.callProvider('build', buildPrompt(this.project, sample, this.today()), BUILD_SCHEMA, validateBuild, signal);
      const toolFile = await this.deps.guard.writeFile(TOOL_FILE, build.code, `tool-${Date.now()}`, '도구 만들기');
      this.update({ toolFile });
      return build;
    }
    const run = await this.execute(this.project.inputFile, sample);
    return { runId: run.id };
  }

  private async execute(inputFile: string, table?: InputSample): Promise<RunRecord> {
    if (!this.project.toolFile) throw new StepFailed({ kind: 'other', message: '아직 만든 도구가 없습니다' });
    const input = table ?? (await this.readInput(inputFile));
    const rows = await this.deps.runTool(this.project.toolFile, input.rows, { today: this.today(), conditions: this.project.conditions });
    const id = `${Date.now()}-${randomUUID().slice(0, 4)}`;
    const base = path.basename(inputFile, path.extname(inputFile));
    const csv = toCsv([...input.headers, '판정', '이유'], rows.map((r) => ({ ...r.row, 판정: r.label, 이유: r.reason })));
    const outputFile = await this.deps.guard.writeFile(`${RESULT_DIR}/${base}-결과-${id}.csv`, EXCEL_BOM + csv, `run-${id}`, '결과 저장');
    const counts: Record<string, number> = {};
    for (const r of rows) counts[r.label] = (counts[r.label] ?? 0) + 1;
    // ponytail: 화면·저장용으로 앞 1000행만 둔다. 전체는 결과 CSV 에 있다.
    const record: RunRecord = { id, at: nowIso(), inputFile, outputFile, counts, rows: rows.slice(0, MAX_SAVED_ROWS) };
    this.update({ runs: [...this.project.runs, record] });
    this.addLog(`${path.basename(inputFile)} 실행: ${Object.entries(counts).map(([k, v]) => `${k} ${v}건`).join(', ')}`);
    return record;
  }

  /** 실행을 멈춘다. 완료한 단계는 남고, 진행 중이던 단계는 다음 실행 때 다시 한다. */
  stop(): void {
    this.restartRequested = false;
    this.controller?.abort();
    this.askController?.abort();
  }

  /** 조건을 더하고 규칙부터 다시 만든다. 실행 중이면 지금 단계를 끊고 새 조건으로 다시 시작한다. */
  async changeConditions(text: string): Promise<void> {
    const condition = text.trim();
    if (!condition) return;
    this.generation++;
    this.update({
      conditions: [...this.project.conditions, condition],
      decisions: [...this.project.decisions, { at: nowIso(), kind: 'condition', text: condition }],
      steps: this.project.steps.map((s) => ({ ...s, status: 'pending' })),
    });
    this.addLog(`조건을 바꿨습니다: ${condition}. 규칙 정리부터 다시 합니다`);
    await this.persist();
    if (this.running) {
      this.restartRequested = true;
      this.controller?.abort();
    } else {
      void this.start();
    }
  }

  /** 작업 기록을 근거로 설명을 받는다. 실행은 멈추지 않는다. */
  async ask(question: string): Promise<string> {
    const q = question.trim();
    this.update({ chat: [...this.project.chat, { at: nowIso(), role: 'user', text: q }] });
    const res = await this.deps.callProvider(
      { step: 'explain', prompt: explainPrompt(this.project, q), schema: EXPLAIN_SCHEMA, choice: this.project.provider, cwd: this.project.workspaceDir },
      (this.askController = new AbortController()).signal,
    );
    const data = res.ok ? (res.data as { answer?: unknown; basis?: unknown }) : undefined;
    const answer = typeof data?.answer === 'string' ? data.answer : `설명을 받지 못했습니다: ${res.ok ? '형식이 맞지 않습니다' : res.failure.message}`;
    const basis = Array.isArray(data?.basis) ? data.basis.map(String) : [];
    this.update({ chat: [...this.project.chat, { at: nowIso(), role: 'assistant', text: answer, basis }] });
    await this.persist();
    return answer;
  }

  /** 한도·끊김·중지 뒤 사용자가 고른 제공자로 남은 단계부터 이어 간다. */
  async resume(choice: ProviderChoice): Promise<void> {
    this.update({ provider: choice, decisions: [...this.project.decisions, { at: nowIso(), kind: 'provider', text: providerName(choice) }] });
    this.addLog(`${providerName(choice)}(으)로 이어서 실행합니다`);
    await this.persist();
    return this.start();
  }

  /** 만든 도구를 새 입력 파일로 다시 실행한다. AI 를 부르지 않는다. */
  /** 진행 중인 실행이 끝나고 남은 저장이 디스크에 닿을 때까지 기다린다(앱 종료 전). */
  async flush(): Promise<void> {
    await this.running?.catch(() => undefined);
    await this.saving;
  }

  async rerun(inputFile: string): Promise<RunRecord> {
    const record = await this.execute(inputFile);
    await this.persist();
    return record;
  }
}
