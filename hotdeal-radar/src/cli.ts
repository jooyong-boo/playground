import { join } from 'node:path';
import { createApp, createSender } from './app.js';
import { loadConfig, parseCliArgs } from './config.js';
import { backupDb, openDb } from './db.js';
import { createLogger } from './log.js';
import { buildSources } from './registry.js';

const USAGE = '사용법: tsx src/cli.ts <migrate | collect-once [--live] | notify-test | backup>';

async function main(argv: string[]): Promise<void> {
  const args = parseCliArgs(argv);
  const config = loadConfig(process.env);
  const log = createLogger({ level: config.LOG_LEVEL, secrets: [config.TELEGRAM_BOT_TOKEN] });

  switch (args.command) {
    case 'migrate': {
      openDb(config.DATABASE_PATH).close();
      log.info({ path: config.DATABASE_PATH }, 'migration 완료');
      return;
    }
    case 'collect-once': {
      // --live 를 붙이지 않으면 DRY_RUN 값과 상관없이 보내지 않는다.
      const sender = createSender(config, args.live, log);
      const { sources, http } = buildSources(config);
      if (sources.length === 0) log.warn('켜진 출처가 없다. docs/sources.md 확인 후 등록하거나 SOURCE_FIXTURES=true 로 시험한다');
      const app = createApp({ config, log, sources, http, sender, outboxMode: args.live ? 'consume' : 'preview' });
      await app.runCycle({ force: true });
      await app.stop();
      log.info({ live: args.live }, 'collect-once 완료');
      return;
    }
    case 'notify-test': {
      const sender = createSender(config, true, log);
      const outcome = await sender.send('[핫딜 레이더] 테스트 알림입니다. 이 메시지가 보이면 Telegram 설정이 끝났습니다.');
      log.info({ outcome }, 'notify-test 결과');
      if (outcome.kind !== 'sent') process.exitCode = 1;
      return;
    }
    case 'backup': {
      const db = openDb(config.DATABASE_PATH);
      const destination = join(config.BACKUP_DIR, `hotdeal-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`);
      await backupDb(db, destination);
      db.close();
      log.info({ destination }, '백업 완료');
      return;
    }
    default:
      throw new Error(USAGE);
  }
}

main(process.argv.slice(2)).catch((error: unknown) => {
  process.stderr.write(`${(error as Error).message}\n`);
  process.exit(1);
});
