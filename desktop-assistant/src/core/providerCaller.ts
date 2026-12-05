import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { runProcess } from './agentProcess.js';
import { buildInvocation, cliFor, parseOutput, type CliName, type ResolvedCli } from './providers.js';
import { apiKeySecretName, type Redactor, type SecretStore } from './secrets.js';
import type { Failure, ProviderChoice } from './types.js';

export interface ProviderCallRequest {
  step: 'plan' | 'build' | 'explain';
  prompt: string;
  schema: object;
  choice: ProviderChoice;
  cwd: string;
}
export type ProviderCallResult = { ok: true; data: unknown } | { ok: false; failure: Failure };
export type ProviderCaller = (req: ProviderCallRequest, signal: AbortSignal) => Promise<ProviderCallResult>;
export interface ProviderCallerOptions {
  resolveCli: (name: CliName) => ResolvedCli;
  secrets: SecretStore;
  redactor?: Redactor;
  scratchDir: string;
  baseEnv?: NodeJS.ProcessEnv;
  extraEnv?: Record<string, string>;
}

const CALL_TIMEOUT_MS = 20 * 60_000;

/** 단계 하나를 제공자 CLI 한 번으로 실행하고 구조화된 결과나 실패 종류를 돌려준다. */
export function createProviderCaller(o: ProviderCallerOptions): ProviderCaller {
  return async (req, signal) => {
    const callDir = path.join(o.scratchDir, `${req.step}-${randomUUID().slice(0, 8)}`);
    await fs.mkdir(callDir, { recursive: true });
    try {
      const schemaFile = path.join(callDir, 'schema.json');
      const outputFile = path.join(callDir, 'last-message.txt');
      await fs.writeFile(schemaFile, JSON.stringify(req.schema));
      let apiKey: string | undefined;
      if (req.choice.auth === 'apiKey') {
        apiKey = (await o.secrets.get(apiKeySecretName(req.choice.provider))) ?? undefined;
        if (!apiKey) return { ok: false, failure: { kind: 'auth', message: 'API 키가 저장돼 있지 않습니다. 연결 화면에서 키를 넣어 주세요.' } };
        o.redactor?.add(apiKey);
      }
      const cliName = cliFor(req.choice);
      const cli = o.resolveCli(cliName);
      const inv = buildInvocation({
        choice: req.choice,
        prompt: req.prompt,
        schema: req.schema,
        schemaFile,
        outputFile,
        cwd: req.cwd,
        cli,
        apiKey,
        baseEnv: o.baseEnv ?? process.env,
      });
      const res = await runProcess(inv.command, inv.args, {
        cwd: req.cwd,
        env: { ...inv.env, ...o.extraEnv },
        signal,
        timeoutMs: CALL_TIMEOUT_MS,
      });
      if (res.aborted) {
        return { ok: false, failure: { kind: signal.aborted ? 'stopped' : 'disconnected', message: signal.aborted ? '사용자가 멈췄습니다' : '응답이 너무 오래 걸려 끊었습니다' } };
      }
      const last = await fs.readFile(outputFile, 'utf8').catch(() => undefined);
      const parsed = parseOutput(cliName, res.code, res.stdout, res.stderr, last);
      if (parsed.ok || !o.redactor) return parsed;
      return { ok: false, failure: { ...parsed.failure, message: o.redactor.redact(parsed.failure.message) } };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { ok: false, failure: { kind: 'other', message: o.redactor?.redact(message) ?? message } };
    } finally {
      await fs.rm(callDir, { recursive: true, force: true });
    }
  };
}
