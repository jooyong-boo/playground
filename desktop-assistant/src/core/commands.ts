import { randomUUID } from 'node:crypto';
import { runProcess } from './agentProcess.js';
import type { CommandProposal } from './types.js';
import type { WorkspaceGuard } from './workspace.js';

export class CommandNotApprovedError extends Error {
  constructor(id: string) {
    super(`승인하지 않은 명령이라 실행하지 않았습니다: ${id}`);
    this.name = 'CommandNotApprovedError';
  }
}

export type CommandState = 'proposed' | 'approved' | 'rejected' | 'done';
export interface PendingCommand extends CommandProposal {
  id: string;
  state: CommandState;
}

const COMMAND_TIMEOUT_MS = 10 * 60_000;
/** 명령에 넘기는 환경변수. API 키 같은 비밀값은 넘기지 않는다. */
const PASS_ENV = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL'];

/** AI 가 제안한 명령은 사용자가 승인한 것만, 승인 한 번에 한 번, 작업 폴더에서 셸 없이 실행한다. */
export class CommandGate {
  private readonly items = new Map<string, PendingCommand>();

  constructor(readonly guard: WorkspaceGuard) {}

  propose(p: CommandProposal): PendingCommand {
    const item: PendingCommand = { command: p.command, args: [...p.args], reason: p.reason, id: randomUUID().slice(0, 8), state: 'proposed' };
    this.items.set(item.id, item);
    return { ...item };
  }

  private setState(id: string, from: CommandState, to: CommandState): void {
    const item = this.items.get(id);
    if (!item || item.state !== from) throw new CommandNotApprovedError(id);
    this.items.set(id, { ...item, state: to });
  }

  approve(id: string): void {
    this.setState(id, 'proposed', 'approved');
  }

  reject(id: string): void {
    this.setState(id, 'proposed', 'rejected');
  }

  list(): PendingCommand[] {
    return [...this.items.values()].map((i) => ({ ...i }));
  }

  async run(id: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const item = this.items.get(id);
    if (!item || item.state !== 'approved') throw new CommandNotApprovedError(id);
    this.items.set(id, { ...item, state: 'done' });
    await this.guard.snapshotTree(`cmd-${id}`, `명령 실행 전: ${item.command} ${item.args.join(' ')}`);
    const env = Object.fromEntries(PASS_ENV.filter((k) => process.env[k]).map((k) => [k, process.env[k] as string]));
    const res = await runProcess(item.command, item.args, { cwd: this.guard.root, env, timeoutMs: COMMAND_TIMEOUT_MS });
    return { code: res.code, stdout: res.stdout, stderr: res.stderr };
  }
}
