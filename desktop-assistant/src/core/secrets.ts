import { AsyncEntry } from '@napi-rs/keyring';

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

/** macOS 키체인 · Windows 자격 증명 관리자에 보관한다. 앱 파일에는 키를 쓰지 않는다. */
export class KeyringSecretStore implements SecretStore {
  constructor(readonly service = 'desktop-assistant') {}

  private entry(name: string): AsyncEntry {
    return new AsyncEntry(this.service, name);
  }

  async get(name: string): Promise<string | null> {
    return (await this.entry(name).getPassword()) ?? null;
  }

  async set(name: string, value: string): Promise<void> {
    if (!value.trim()) throw new Error('빈 키는 저장하지 않습니다');
    await this.entry(name).setPassword(value.trim());
  }

  async delete(name: string): Promise<void> {
    await this.entry(name).deletePassword();
  }
}

export const apiKeySecretName = (provider: string): string => `apiKey:${provider}`;

const MIN_SECRET_LENGTH = 8;

/** 기록·저장·내보내기 직전에 알려진 비밀값을 가린다. */
export class Redactor {
  private readonly secrets = new Set<string>();

  add(secret: string): void {
    if (secret.length >= MIN_SECRET_LENGTH) this.secrets.add(secret);
  }

  redact(text: string): string {
    let out = text;
    for (const s of this.secrets) out = out.split(s).join('[가림]');
    return out;
  }
}
