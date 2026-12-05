import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runTool } from '../src/core/toolRunner.js';
import { tempDir } from './helpers.js';

describe('만든 도구 실행', () => {
  it('도구가 결과 직렬화를 망가뜨려도 앱이 멈추지 않고 오류로 끝난다', async () => {
    const toolFile = path.join(await tempDir('tr'), 'tool.js');
    await fs.writeFile(toolFile, `function run(rows) { JSON.stringify = () => '{'; return []; }`);
    await expect(runTool({ toolFile, rows: [], options: {} })).rejects.toThrow('읽을 수 없습니다');
  });
});
